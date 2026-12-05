import {
  BaseError, createPublicClient, defineChain, fallback, http, HttpRequestError, keccak256, LimitExceededRpcError, ResourceUnavailableRpcError,
  TimeoutError, type Address, type Chain, type Hex, type PublicClient, type Transport,
} from 'viem';
import chainList from './chains.json' with { type: 'json' };

export type ChainInfo = {
  id: number;
  name: string;
  testnet?: boolean;
  nativeCurrency: { name: string; symbol: string; decimals: number };
  rpcUrls: string[];
  /** Block explorer base URL (`/tx/<hash>`, `/address/<address>`). */
  explorer?: string;
};

/** Curated chains with free, CORS-enabled public RPCs (checked when the list was written). */
export const chains: ChainInfo[] = chainList;

export const ARACHNID_DEPLOYER: Address = '0x4e59b44847b379578588920cA78FbF26c0B4956C';
const TIMEOUT = 5_000;
const PROBE_TIMEOUT = 3_000;
const MAX_LAG = 5n;

/** No usable RPC for the chain: the free pool is down or empty. Apps ask the user for an RPC URL. */
export class RpcUnavailableError extends Error {
  name = 'RpcUnavailableError';
  chainId: number;
  constructor(chainId: number, options?: { cause?: unknown }) {
    super(`No RPC available for chain ${chainId}`, options);
    this.chainId = chainId;
  }
}

/** The RpcUnavailableError anywhere in an error's cause chain. */
export function rpcUnavailable(e: unknown): RpcUnavailableError | undefined {
  for (let x = e; x; x = (x as { cause?: unknown }).cause) if (x instanceof RpcUnavailableError) return x;
}

export function chainFor(chainId: number, rpcUrl?: string): Chain {
  const c = chains.find((x) => x.id === chainId);
  return defineChain({
    id: chainId,
    name: c?.name ?? `Chain ${chainId}`,
    nativeCurrency: c?.nativeCurrency ?? { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: rpcUrl ? [rpcUrl] : (c?.rpcUrls ?? []) } },
    testnet: c?.testnet,
  });
}

async function call(url: string, method: string): Promise<Hex> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [] }),
    signal: AbortSignal.timeout(PROBE_TIMEOUT),
  });
  const { result } = await res.json();
  if (!res.ok || typeof result !== 'string') throw new Error(`${url}: ${method} failed`);
  return result as Hex;
}

const pools = new Map<string, Promise<string[]>>();

/** The chain's usable URLs: probed once in parallel; drops failing, wrong-chain and lagging (> 5 blocks) URLs. */
export function pool(chainId: number, urls: string[]): Promise<string[]> {
  const key = `${chainId} ${urls.join(' ')}`;
  let p = pools.get(key);
  if (!p) {
    p = Promise.all(urls.map(async (url) => {
      try {
        const [id, head] = await Promise.all([call(url, 'eth_chainId'), call(url, 'eth_blockNumber')]);
        return BigInt(id) === BigInt(chainId) ? { url, head: BigInt(head) } : undefined;
      } catch {
        return undefined;
      }
    })).then((res) => {
      const ok = res.filter((r) => r !== undefined);
      // The median head is the reference, so one URL reporting a far-ahead head cannot evict the others.
      const heads = ok.map((r) => r.head).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const median = heads[heads.length >> 1] ?? 0n;
      const live = ok.filter((r) => r.head + MAX_LAG >= median && r.head <= median + MAX_LAG).map((r) => r.url);
      if (!live.length) throw new RpcUnavailableError(chainId);
      return live;
    });
    pools.set(key, p);
    p.catch(() => pools.delete(key));
  }
  return p;
}

const unavailable = (e: unknown) =>
  e instanceof BaseError &&
  !!e.walk((x) => x instanceof HttpRequestError || x instanceof TimeoutError || x instanceof LimitExceededRpcError || x instanceof ResourceUnavailableRpcError);

type Inner = ReturnType<Transport>;
const inners = new Map<string, Promise<Inner>>();

/** A user-set `rpcUrl` alone, else a ranked viem fallback over the chain's probed free RPCs (`urls` overrides the list).
 *  Throws RpcUnavailableError when no URL survives the probe or every URL fails a request. */
export function transport(chainId: number, { rpcUrl, urls }: { rpcUrl?: string; urls?: string[] } = {}): Transport {
  if (rpcUrl) return http(rpcUrl, { timeout: TIMEOUT, retryCount: 1 });
  const list = urls ?? chains.find((c) => c.id === chainId)?.rpcUrls ?? [];
  const key = `${chainId} ${list.join(' ')}`;
  return ({ chain, pollingInterval }) => {
    const inner = () => {
      let p = inners.get(key);
      if (!p) {
        p = pool(chainId, list).then((live) => fallback(live.map((u) => http(u, { timeout: TIMEOUT })), {
          rank: { interval: 60_000, timeout: 2_000, ping: ({ transport: t }) => t.request({ method: 'eth_blockNumber' }) },
          retryCount: 1,
        })({ chain, pollingInterval }));
        inners.set(key, p);
        p.catch(() => inners.delete(key));
      }
      return p;
    };
    const request: Inner['request'] = async (args, options) => {
      const t = await inner();
      try {
        return await t.request(args, options);
      } catch (e) {
        if (unavailable(e)) throw new RpcUnavailableError(chainId, { cause: e });
        throw e;
      }
    };
    return { config: { key: 'pool', name: 'RPC pool', type: 'pool', request, retryCount: 0, retryDelay: 150, timeout: TIMEOUT }, request, value: undefined };
  };
}

/** A public client for any EVM chain: the free pool, or the user's RPC URL for that chain. */
export function publicClient({ chainId, rpcUrl, urls }: { chainId: number; rpcUrl?: string; urls?: string[] }): PublicClient {
  return createPublicClient({ chain: chainFor(chainId, rpcUrl), transport: transport(chainId, { rpcUrl, urls }) });
}

export type DeploymentStatus = {
  arachnid: boolean;
  /** Every official Safe v1.5.0 contract safu reuses is there with its canonical codehash (safu does not deploy them). */
  safe: boolean;
  /** `safe`, and the 4 safu contracts are deployed. */
  deployed: boolean;
  contracts: { name: string; official: boolean; address: Address; status: 'ok' | 'missing' | 'mismatch' }[];
};

/** Whether the Arachnid deployer exists, the official Safe v1.5.0 contracts are there and every safu contract is at its
 *  canonical address with its codehash. */
export async function deploymentStatus(client: PublicClient): Promise<DeploymentStatus> {
  const list: readonly { name: string; official: boolean; address: Address; codehash: Hex }[] = (await import('./payloads.ts')).payloads;
  const has = async (address: Address) => {
    const code = await client.getCode({ address });
    return code && code !== '0x' ? code : undefined;
  };
  const [arachnid, contracts] = await Promise.all([
    has(ARACHNID_DEPLOYER).then(Boolean),
    Promise.all(list.map(async ({ name, official, address, codehash }) => {
      const code = await has(address);
      const status = !code ? 'missing' : keccak256(code) === codehash.toLowerCase() ? 'ok' : 'mismatch';
      return { name, official, address, status } as const;
    })),
  ]);
  const safe = contracts.filter((c) => c.official).every((c) => c.status === 'ok');
  return { arachnid, safe, deployed: safe && contracts.some((c) => !c.official) && contracts.every((c) => c.status === 'ok'), contracts };
}
