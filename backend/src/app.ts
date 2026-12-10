import { createServer, type IncomingMessage, type Server } from 'node:http';
import { resolve } from 'node:path';
import {
  BaseError, ContractFunctionRevertedError, ContractFunctionZeroDataError, createPublicClient, decodeAbiParameters,
  decodeFunctionData, decodeFunctionResult, encodeFunctionData, fallback, getAddress, hexToNumber, http, isAddress, isAddressEqual, keccak256,
  parseAbi, recoverAddress, size, slice, toEventSelector, toHex, zeroAddress, type Address, type Hex, type LocalAccount, type PublicClient,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  applyRelayQuote, chainFor, chains as knownChains, checkSigningPolicy, deleteProposalHash, deployments, encodeExecTransaction, hasRelayFees, isPQSingleton, maxGasRefund, migrationAbi,
  ownerFactory, ownerPublicKey, packEcdsaSignatures, packPqSignatures, PolicyError, quoteToJson, RELAY_GAS, registrationTypedData, relayBaseGas, relayFees, safeAbi,
  safeMessageHash, safeTxFromJson, safeTxHash, safeTxToJson, safuOwnerAbi, safuScheme, SCHEMES, simulateCall, singletonScheme, toSafeTx, verifyKeyProof,
  type Call, type QueuedTx, type RelayInfo, type SafeTx, type TxSignature,
} from '@safu/sdk';
import { openDb } from './db.ts';
import { loadRebalance, rebalancer, type Rebalance } from './rebalance.ts';
import { serveStatic } from './static.ts';

export type Config = {
  port: number;
  dbPath: string;
  /** chainId -> RPC URLs for the backend's own reads. */
  chains: Map<number, string[]>;
  allowedOrigins: string[];
  trustProxy: boolean;
  /** Writes per IP per minute. */
  writeLimit: number;
  /** RELAYER=on: the relayer account and its fee terms. */
  relay: RelayConfig | null;
  /** WEB_DIR: the built web app, served outside /api. */
  webDir?: string;
};

export type RelayConfig = {
  account: LocalAccount; feeBps: number; minFee: bigint; minFees: Map<number, bigint>; receiver?: Address; chains?: Set<number>;
  rebalance?: Rebalance;
};

const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

/** chains.json from the SDK; RPC_URLS_<chainId> replaces a chain's URLs or adds a chain; CHAINS restricts the set. */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const chains = new Map(knownChains.map((c) => [c.id, c.rpcUrls]));
  for (const [k, v] of Object.entries(env)) {
    const m = /^RPC_URLS_(\d+)$/.exec(k);
    if (m && v) chains.set(Number(m[1]), list(v));
  }
  if (env.CHAINS) {
    const only = new Set(list(env.CHAINS).map(Number));
    for (const id of chains.keys()) if (!only.has(id)) chains.delete(id);
  }
  return {
    relay: loadRelay(env),
    port: Number(env.PORT ?? 8787),
    webDir: env.WEB_DIR ? resolve(env.WEB_DIR) : undefined,
    dbPath: env.DB_PATH ?? 'safu.sqlite',
    chains,
    allowedOrigins: list(env.ALLOWED_ORIGINS ?? ''),
    trustProxy: env.TRUST_PROXY === '1',
    writeLimit: Number(env.WRITE_LIMIT ?? 60),
  };
}

/** RELAYER=on|off, RELAYER_KEY, RELAY_FEE_BPS, RELAY_MIN_FEE (ETH chains), RELAY_MIN_FEE_<chainId>, RELAY_FEE_RECEIVER, RELAY_CHAINS;
 *  REBALANCE* (rebalance.ts). */
function loadRelay(env: Record<string, string | undefined>): RelayConfig | null {
  const on = env.RELAYER || 'off';
  if (on === 'off') return null;
  if (on !== 'on') throw new Error('RELAYER must be on or off');
  const key = (env.RELAYER_KEY ?? '').replace(/^(?!0x)/, '0x');
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error('RELAYER=on needs RELAYER_KEY');
  const wei = (name: string) => {
    const v = env[name] || '0';
    if (!/^\d{1,40}$/.test(v)) throw new Error(`bad ${name}`);
    return BigInt(v);
  };
  const feeBps = Number(env.RELAY_FEE_BPS || 0);
  if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 10_000) throw new Error('bad RELAY_FEE_BPS');
  const minFees = new Map<number, bigint>();
  for (const k of Object.keys(env)) {
    const m = /^RELAY_MIN_FEE_(\d+)$/.exec(k);
    if (m && env[k]) minFees.set(Number(m[1]), wei(k));
  }
  return {
    account: privateKeyToAccount(key as Hex), feeBps, minFee: wei('RELAY_MIN_FEE'), minFees,
    receiver: env.RELAY_FEE_RECEIVER ? getAddress(env.RELAY_FEE_RECEIVER) : undefined,
    chains: env.RELAY_CHAINS ? new Set(list(env.RELAY_CHAINS).map(Number)) : undefined, rebalance: loadRebalance(env),
  };
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
const fail = (status: number, message: string): never => { throw new HttpError(status, message); };
const bad = (message: string) => fail(400, message);

const MAX_BODY = 1 << 20;
const MAX_NONCE_AHEAD = 1000n;
const LOG_CHUNK = 5_000n;
const MAX_SCAN = 50_000n;
const TRACK_INTERVAL = 2_000;
const MAGIC_VALUE = '0x1626ba7e';
const EXECUTION_SUCCESS = toEventSelector('ExecutionSuccess(bytes32,uint256)');
const EXECUTION_FAILURE = toEventSelector('ExecutionFailure(bytes32,uint256)');
const TYPICAL_RELAY_GAS = 1_000_000n;
const RELAY_LIMIT = 10;
/** Most inner-call gas the relayer forwards: bounds what a tx that reverts on chain after a passing simulation costs it. */
const MAX_RELAY_SAFE_TX_GAS = 1_000_000n;
const GUARD_SLOT = '0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8';
const MODULE_GUARD_SLOT = '0xb104e0b93118902c651344349b610029d694cfdec91c589c91ebafbcd0289947';
const SENTINEL = '0x0000000000000000000000000000000000000001';
const READ_LIMIT = 600;
const MAX_HITS = 50_000;
const MAX_OWNERS = 50;
const PRIVATE_IP = /^(?:(?:::ffff:)?(?:10\.|127\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)|::1$|f[cd][0-9a-f]{2}:)/i;
/** Blocks after which a used nonce without an execution log of a tx counts as replaced (provider lag, reorgs). */
const CONFIRMATIONS = 64n;
/** Runtime codehashes of the official SafeProxy: 1.3.0 (and eip155), 1.4.1, 1.5.0 factories. */
const PROXY_CODEHASHES = new Set([
  '0xb89c1b3bdf2cf8827818646bce9a8f6e372885f8c55e5c07acbd307cb133b000',
  '0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c',
  '0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f',
]);
/** Official Safe 1.3.0 (and eip155), 1.4.1 and 1.5.0 singletons, L1 and L2; Safu is added per deployment. */
const SINGLETONS: Address[] = [
  '0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552', '0x3E5c63644E683549055b9Be8653de26E0B4CD36E', '0x69f4D1788e39c87893C980c06EdF4b7f686e2938',
  '0xfb1bffC9d739B8D520DaF37dF666da4C687191EA', '0x41675C099F32341bf84BFc5382aF534df5C7461a', '0x29fcB43b46531BcA003ddC8FCB67FFE91900C762',
  '0xFf51A5898e281Db6DfC7855790607438dF2ca44b', '0xEdd160fEBBD92E350D4D398fb636302fccd67C7e',
];

type Body = Record<string, unknown>;
const address = (v: unknown, what: string): Address => (typeof v === 'string' && isAddress(v, { strict: false }) ? getAddress(v) : bad(`bad ${what}`));
const bytes32 = (v: unknown, what: string): Hex => (typeof v === 'string' && /^0x[0-9a-fA-F]{64}$/.test(v) ? (v.toLowerCase() as Hex) : bad(`bad ${what}`));
/** A public key of the current scheme (n18, 36 bytes): the only keys KeyProofs and registrations take. */
const KEY_HEX = new RegExp(`^0x[0-9a-fA-F]{${2 * SCHEMES[safuScheme].publicKeyLength}}$`);
const publicKey = (v: unknown, what: string): Hex => (typeof v === 'string' && KEY_HEX.test(v) ? (v.toLowerCase() as Hex) : bad(`bad ${what}`));
/** A PQ signature is as long as one of its scheme's; the owner's isValidSignature decides. */
const pqSignatureLength = (signature: Hex) => Object.values(SCHEMES).some((s) => s.signatureLength === size(signature));
const hex = (v: unknown, what: string): Hex => (typeof v === 'string' && /^0x(?:[0-9a-fA-F]{2})*$/.test(v) ? (v.toLowerCase() as Hex) : bad(`bad ${what}`));
const uint = (v: unknown, what: string): string =>
  typeof v === 'string' && /^\d{1,78}$/.test(v) && BigInt(v) < 1n << 256n ? BigInt(v).toString() : bad(`bad ${what}`);

function parseSignature(v: unknown): TxSignature {
  const b = (v && typeof v === 'object' ? v : bad('signature required')) as Body;
  const kind = b.kind === 'pq' || b.kind === 'ecdsa' ? b.kind : bad('bad kind');
  return { owner: address(b.owner, 'owner'), signature: hex(b.signature, 'signature'), kind };
}

const timeout = <T>(p: Promise<T>, ms: number, value: T) => Promise.race([p, new Promise<T>((r) => setTimeout(() => r(value), ms).unref())]);

function parseTx(v: unknown): SafeTx {
  const t = (v && typeof v === 'object' ? v : bad('bad tx')) as Body;
  if (t.operation !== 0 && t.operation !== 1) bad('bad operation');
  return safeTxFromJson({
    to: address(t.to, 'to'), value: uint(t.value, 'value'), data: hex(t.data, 'data'), operation: t.operation as 0 | 1,
    safeTxGas: uint(t.safeTxGas, 'safeTxGas'), baseGas: uint(t.baseGas, 'baseGas'), gasPrice: uint(t.gasPrice, 'gasPrice'),
    gasToken: address(t.gasToken, 'gasToken'), refundReceiver: address(t.refundReceiver, 'refundReceiver'), nonce: uint(t.nonce, 'nonce'),
  });
}

/** A contract call that reverted or hit no code becomes a 400; RPC failures stay errors. */
async function onChain<T>(p: Promise<T>, message: string): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if (e instanceof BaseError && e.walk((x) => x instanceof ContractFunctionRevertedError || x instanceof ContractFunctionZeroDataError)) bad(message);
    throw e;
  }
}

async function readJson(req: IncomingMessage): Promise<Body> {
  // No text/plain "simple" cross-site writes: they would skip the CORS preflight.
  if (!/^application\/json\s*(?:;|$)/i.test(req.headers['content-type'] ?? '')) fail(415, 'content-type must be application/json');
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req as AsyncIterable<Buffer>) {
    if ((n += c.length) > MAX_BODY) fail(413, 'body too large');
    chunks.push(c);
  }
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    bad('invalid JSON');
  }
  return body && typeof body === 'object' && !Array.isArray(body) ? (body as Body) : bad('bad body');
}

/** The safu backend: tx and signature coordination plus a Safe index; every write is verified on-chain first. */
export function createApp(config: Config): Server {
  const db = openDb(config.dbPath);
  const transport = (urls: string[]) => fallback(urls.map((u) => http(u, { timeout: 10_000 })), { retryCount: 1 });
  const clients = new Map([...config.chains].map(([id, urls]) => [id, createPublicClient({ chain: chainFor(id), transport: transport(urls) }) as PublicClient]));
  // KeyProofs verify on the first served chain (chain 1 first) where the verifier is deployed; a missing one is re-probed
  // after 10 minutes.
  const verifierOn = new Map<number, { at: number; p: Promise<boolean> }>();
  async function keyClient(): Promise<PublicClient | undefined> {
    const ids = [...clients.keys()].sort((a, b) => (a === 1 ? -1 : b === 1 ? 1 : 0));
    const probes = await Promise.all(ids.map(async (id) => {
      let v = verifierOn.get(id);
      if (!v || (Date.now() - v.at > 600_000 && !(await v.p))) {
        const code = clients.get(id)!.getCode({ address: deployments.LeanSphincsVerifier }).then((c) => !!c && c !== '0x', () => false);
        v = { at: Date.now(), p: timeout(code, 5_000, false) };
        verifierOn.set(id, v);
      }
      return v.p;
    }));
    const i = (await Promise.all(probes)).indexOf(true);
    return i < 0 ? undefined : clients.get(ids[i]);
  }

  const hits = new Map<string, { n: number; reset: number }>();
  function rateLimit(req: IncomingMessage, bucket = 'write', limit = config.writeLimit) {
    // X-Forwarded-For counts only from a proxy on a private network, so a directly exposed backend cannot be spoofed.
    const peer = req.socket.remoteAddress ?? '';
    const fwd = config.trustProxy && PRIVATE_IP.test(peer) ? String(req.headers['x-forwarded-for'] ?? '').split(',').pop()?.trim() : '';
    const ip = `${bucket}:${fwd || peer}`;
    const now = Date.now();
    let h = hits.get(ip);
    if (!h || h.reset <= now) {
      if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
      if (hits.size > MAX_HITS) hits.clear();
      h = { n: 0, reset: now + 60_000 };
      hits.set(ip, h);
    }
    if (++h.n > limit) fail(429, 'too many requests');
  }

  async function safeState(client: PublicClient, safe: Address) {
    const c = { address: safe, abi: safeAbi } as const;
    const [owners, nonce, threshold, singleton] = await onChain(Promise.all([
      client.readContract({ ...c, functionName: 'getOwners' }),
      client.readContract({ ...c, functionName: 'nonce' }),
      client.readContract({ ...c, functionName: 'getThreshold' }),
      client.getStorageAt({ address: safe, slot: toHex(0, { size: 32 }) }),
    ]), 'not a Safe');
    const master = getAddress(slice(singleton ?? toHex(0, { size: 32 }), 12));
    return { owners, nonce, threshold: Number(threshold), master, isPQ: isPQSingleton(master), scheme: singletonScheme(master) };
  }
  /** Only official SafeProxy code with an official Safe or Safu singleton enters the Safe index. */
  async function genuineOwners(client: PublicClient, safe: Address, state: { owners: readonly Address[]; master: Address }) {
    if (state.owners.length > MAX_OWNERS) bad('too many owners');
    if (!isPQSingleton(state.master) && !SINGLETONS.some((s) => isAddressEqual(s, state.master))) bad('not an official Safe');
    const code = await client.getCode({ address: safe });
    if (!code || !PROXY_CODEHASHES.has(keccak256(code))) bad('not an official Safe proxy');
    return state.owners;
  }
  const isOwner = (owners: readonly Address[], a: Address) => owners.some((o) => isAddressEqual(o, a));

  /** A current owner's signature over safeTxHash: PQ by isValidSignature on a SafuOwner of the owner factory the Safe's
   *  singleton checks (Safu 2.0.5's n16 owners until the Safe upgrades), ECDSA as the Safe reads it (65 bytes, v 27 or 28,
   *  ecrecover equals the owner). */
  async function checkSignature(client: PublicClient, chainId: number, safe: Address, tx: SafeTx, state: Awaited<ReturnType<typeof safeState>>, sig: TxSignature) {
    if (!isOwner(state.owners, sig.owner)) bad('not an owner');
    let valid = false;
    if (sig.kind === 'pq') {
      if (size(sig.signature) !== SCHEMES[state.scheme].signatureLength) bad('bad signature');
      const [publicKey, magic] = await onChain(Promise.all([
        ownerPublicKey(client, sig.owner, ownerFactory(state.master)),
        client.readContract({ address: sig.owner, abi: safuOwnerAbi, functionName: 'isValidSignature', args: [safeTxHash({ chainId, safe, tx }), sig.signature] }),
      ]), 'bad signature');
      valid = !!publicKey && magic === MAGIC_VALUE;
    } else {
      if (size(sig.signature) !== 65 || ![27, 28].includes(hexToNumber(slice(sig.signature, 64)))) bad('bad signature');
      valid = await recoverAddress({ hash: safeTxHash({ chainId, safe, tx }), signature: sig.signature }).then((a) => isAddressEqual(a, sig.owner), () => false);
    }
    if (!valid) bad('bad signature');
  }

  async function policy(client: PublicClient, chainId: number, safe: Address, tx: SafeTx) {
    try {
      await checkSigningPolicy(client, safe, tx, relayInfo(chainId));
    } catch (e) {
      if (e instanceof PolicyError) bad(e.message);
      throw e;
    }
  }

  // Optional relayer: the Safe refunds gas in native coin to `receiver` and pays the markup as explicit fee transfers.
  const relayer = config.relay && { ...config.relay, receiver: config.relay.receiver ?? config.relay.account.address };
  function relayInfo(chainId: number): RelayInfo | undefined {
    if (!relayer || !clients.has(chainId) || (relayer.chains && !relayer.chains.has(chainId))) return undefined;
    const minFee = relayer.minFees.get(chainId) ?? (chainFor(chainId).nativeCurrency.symbol === 'ETH' ? relayer.minFee : 0n);
    return { feeBps: relayer.feeBps, minFee: String(minFee), receiver: relayer.receiver };
  }
  async function gasPrices(client: PublicClient) {
    const [block, tip] = await Promise.all([client.getBlock(), client.estimateMaxPriorityFeePerGas()]);
    const baseFee = block.baseFeePerGas ?? 0n;
    const ceiling = 2n * baseFee + tip;
    return { baseFee, tip, ceiling: ceiling > 0n ? ceiling : 1n };
  }
  /** A chain is relayable while the relayer balance covers a typical relay at the current ceiling (cached 60 s). */
  const funded = new Map<number, { at: number; p: Promise<boolean> }>();
  function relayable(chainId: number): Promise<boolean> {
    const f = funded.get(chainId);
    if (f && Date.now() - f.at < 60_000) return f.p;
    const client = clients.get(chainId)!;
    const check = Promise.all([client.getBalance({ address: relayer!.account.address }), gasPrices(client)])
      .then(([balance, { ceiling }]) => balance >= TYPICAL_RELAY_GAS * ceiling, () => false);
    const p = timeout(check, 3_000, false);
    funded.set(chainId, { at: Date.now(), p });
    return p;
  }

  /** Gas the inner call uses when the Safe runs it (SimulateTxAccessor through the fallback handler's simulate). */
  async function innerGas(client: PublicClient, safe: Address, tx: Call): Promise<readonly [bigint, boolean]> {
    const sim = await simulateCall(client, safe, tx).catch(() => bad('cannot estimate the call'));
    return [sim.gas, sim.success] as const;
  }

  async function quote(chainId: number, client: PublicClient, relay: RelayInfo, safe: Address, t: SafeTx) {
    const call: Call = { to: t.to, value: t.value, data: t.data, operation: t.operation };
    const [{ nonce, threshold, isPQ, scheme }, { ceiling }] = await Promise.all([safeState(client, safe), gasPrices(client)]);
    if (t.nonce < nonce) bad('nonce already used');
    const fees = relayFees(safe, call, relay);
    const draft = applyRelayQuote(toSafeTx(call, t.nonce), { safeTxGas: 1n, baseGas: 0n, gasPrice: ceiling, refundReceiver: relay.receiver, fees });
    await policy(client, chainId, safe, draft);
    const [inner, success] = await innerGas(client, safe, draft);
    if (!success) bad(call.value > (await client.getBalance({ address: safe })) ? 'the Safe holds less than it sends' : 'the call fails');
    // The margin keeps the inner call from being starved by a submitter-chosen gas limit.
    const safeTxGas = (inner * 6n) / 5n + 40_000n;
    if (safeTxGas > MAX_RELAY_SAFE_TX_GAS) bad('call too heavy to relay: execute from your wallet');
    const baseGas = relayBaseGas({ ...draft, safeTxGas }, threshold, isPQ, inner, scheme);
    return quoteToJson({ safeTxGas, baseGas, gasPrice: ceiling, refundReceiver: relay.receiver, fees });
  }

  // One send queue per chain keeps the relayer's nonces in order; one relay per Safe at a time.
  type Inflight = { hash: Hex; txHash: Hex; parties: Address[] };
  const queues = new Map<number, Promise<unknown>>();
  const nextNonce = new Map<number, number>();
  const lastSent = new Map<number, { hash: Hex; at: number }>();
  const inflight = new Map<string, Inflight>();
  const relaying = new Set<string>();
  function enqueue<T>(chainId: number, fn: () => Promise<T>): Promise<T> {
    const p = (queues.get(chainId) ?? Promise.resolve()).then(fn);
    queues.set(chainId, p.catch(() => {}));
    return p;
  }
  /** Clears a relay once it is mined (a revert bars the Safe and its signers) or unknown to the node (dropped). */
  async function settleRelay(chainId: number, client: PublicClient, key: string, r: Inflight) {
    const receipt = await client.getTransactionReceipt({ hash: r.txHash }).catch(() => null);
    if (!receipt && (await client.getTransaction({ hash: r.txHash }).catch(() => null))) return;
    if (receipt?.status === 'reverted') db.deny(chainId, r.parties);
    if (inflight.get(key) === r) inflight.delete(key);
  }

  async function relayTx(chainId: number, client: PublicClient, relay: RelayInfo, q: QueuedTx, key: string): Promise<Hex> {
    if (q.executed) fail(409, 'already executed');
    const tx = safeTxFromJson(q.tx);
    if (tx.gasPrice === 0n || !isAddressEqual(tx.gasToken, zeroAddress) || !isAddressEqual(tx.refundReceiver, relay.receiver)) {
      bad('not relayable: needs gasPrice > 0, gasToken 0 and this relayer as refundReceiver');
    }
    if (!hasRelayFees(q.safe, tx, relay, true)) bad('fee transfers below the relayer fee');
    const c = { address: q.safe, abi: safeAbi } as const;
    const [{ owners, nonce, threshold, isPQ, scheme }, balance, { baseFee, tip }, guard, moduleGuard, [modules]] = await Promise.all([
      safeState(client, q.safe), client.getBalance({ address: q.safe }), gasPrices(client),
      client.getStorageAt({ address: q.safe, slot: GUARD_SLOT }), client.getStorageAt({ address: q.safe, slot: MODULE_GUARD_SLOT }),
      onChain(client.readContract({ ...c, functionName: 'getModulesPaginated', args: [SENTINEL, 1n] }), 'not a Safe'),
    ]);
    if (db.denied(chainId, [q.safe, ...owners])) fail(403, 'relaying refused for this Safe');
    // Guards and modules can make a tx revert on chain after the simulation passed.
    if (BigInt(guard ?? '0x0') || BigInt(moduleGuard ?? '0x0') || modules.length) bad('not relayable: the Safe has a guard or module');
    if (tx.nonce !== nonce) fail(409, tx.nonce < nonce ? 'nonce already used' : `nonce ${nonce} comes first`);
    const sigs = q.signatures.filter((s) => s.kind === (isPQ ? 'pq' : 'ecdsa') && isOwner(owners, s.owner)).slice(0, threshold);
    if (sigs.length < threshold) bad(`needs ${threshold} signatures`);
    if (balance < maxGasRefund(tx)) bad('Safe balance below the max gas refund');
    // Headroom for two blocks of base fee rise, so a relayed tx cannot stall the relayer's nonces.
    if (tx.gasPrice < (baseFee * 81n) / 64n + tip) fail(409, 'gas above quote: re-quote or execute from your wallet');
    const [inner, success] = await innerGas(client, q.safe, tx);
    // As the quote does: a failing call would cost its signers the refund and the nonce for nothing.
    if (!success) fail(409, 'the call now fails: re-propose or execute from your wallet');
    if (tx.safeTxGas > inner * 3n + 50_000n || tx.safeTxGas > MAX_RELAY_SAFE_TX_GAS) bad('safeTxGas above the relayer limit');
    if (tx.baseGas + RELAY_GAS.cushion < relayBaseGas(tx, threshold, isPQ, inner, scheme)) fail(409, 'baseGas below the relayer cost: re-quote');
    const pack = isPQ ? packPqSignatures : packEcdsaSignatures;
    const data = encodeExecTransaction(tx, pack(sigs.map(({ owner, signature }) => ({ owner, signature }))));
    const from = relayer!.account.address;
    const parties = [q.safe, ...sigs.map((s) => s.owner)];
    return enqueue(chainId, async () => {
      const fees = { maxFeePerGas: tx.gasPrice, maxPriorityFeePerGas: tip < tx.gasPrice ? tip : tx.gasPrice };
      let gas = 0n;
      try {
        // Simulated with the fees it pays, so tx.gasprice is what the chain will see.
        gas = ((await client.estimateGas({ account: from, to: q.safe, data, ...fees })) * 6n) / 5n;
        await client.call({ account: from, to: q.safe, data, gas, ...fees });
      } catch (e) {
        bad(`simulation failed: ${e instanceof BaseError ? e.shortMessage : 'reverted'}`);
      }
      if ((await client.getBalance({ address: from })) < gas * tx.gasPrice) fail(503, 'relayer balance too low');
      // Recorded before sending: a send that fails after broadcasting still blocks a second relay for this Safe.
      return send(chainId, client, { to: q.safe, data, gas, ...fees }, (txHash) => inflight.set(key, { hash: q.safeTxHash, txHash, parties }));
    });
  }

  type Send = { to: Address; data: Hex; gas: bigint; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint };
  /** Signs and sends from the relayer; runs inside the chain's queue. */
  async function send(chainId: number, client: PublicClient, tx: Send, signed?: (txHash: Hex) => void): Promise<Hex> {
    // A dropped tx leaves a nonce gap: restart from the node's pending count (not for a fresh tx this node may not have yet).
    const last = lastSent.get(chainId);
    if (last && Date.now() - last.at > 60_000 && !(await client.getTransaction({ hash: last.hash }).catch(() => null))) nextNonce.delete(chainId);
    const pending = await client.getTransactionCount({ address: relayer!.account.address, blockTag: 'pending' });
    const nonce = Math.max(nextNonce.get(chainId) ?? 0, pending);
    const raw = await relayer!.account.signTransaction({ chainId, type: 'eip1559', nonce, value: 0n, ...tx });
    const txHash = keccak256(raw);
    signed?.(txHash);
    lastSent.set(chainId, { hash: txHash, at: Date.now() });
    await client.request({ method: 'eth_sendRawTransaction', params: [raw] });
    nextNonce.set(chainId, nonce + 1);
    return txHash;
  }

  /** Marks due txs executed (ExecutionSuccess of the Safe) or replaced (nonce used by another tx at least CONFIRMATIONS
   *  blocks ago), resuming from scan_from. */
  async function scan(chainId: number, client: PublicClient, safe: Address) {
    if (!db.hasPending(chainId, safe)) return;
    const head = await client.getBlockNumber({ cacheTime: 0 });
    const nonce = await client.readContract({ address: safe, abi: safeAbi, functionName: 'nonce', blockNumber: head });
    const settled = head > CONFIRMATIONS ? head - CONFIRMATIONS : 0n;
    // Txs whose nonce is still open were not executed by `head`; their scans need not start earlier than `settled`.
    db.advance(chainId, safe, nonce, Number(settled));
    const due = db.due(chainId, safe, nonce);
    if (!due.length) return;
    const from = BigInt(Math.min(...due.map((t) => t.scanFrom)));
    if (from > head) return;
    const to = head < from + MAX_SCAN ? head : from + MAX_SCAN - 1n;
    let executed = false;
    for (let b = from; b <= to; b += LOG_CHUNK) {
      const logs = await client.request({
        method: 'eth_getLogs',
        params: [{ address: safe, topics: [[EXECUTION_SUCCESS, EXECUTION_FAILURE]], fromBlock: toHex(b), toBlock: toHex(b + LOG_CHUNK - 1n < to ? b + LOG_CHUNK - 1n : to) }],
      });
      // txHash is indexed since 1.4.0 and in the data on 1.3.0.
      for (const l of logs) {
        const txHash = (l.topics[1] ?? slice(l.data, 0, 32)).toLowerCase() as Hex;
        executed = db.executed(chainId, safe, txHash, l.transactionHash!, l.topics[0] === EXECUTION_FAILURE) || executed;
      }
    }
    // Replaced only if the nonce was already used at `settled`; otherwise rescan from there (provider lag, reorgs).
    const final = to === head
      ? await client.readContract({ address: safe, abi: safeAbi, functionName: 'nonce', blockNumber: settled }).catch(() => 0n)
      : 0n;
    const next = Number(to === head ? (from > settled ? from : settled) : to + 1n);
    for (const t of due) db.settle(chainId, t.hash, to === head && BigInt(t.nonce) < final ? null : next);
    if (executed) db.setOwners(chainId, safe, await genuineOwners(client, safe, await safeState(client, safe)).catch(() => []));
  }
  const tracked = new Map<string, { at: number; p: Promise<void> }>();
  function track(chainId: number, client: PublicClient, safe: Address): Promise<void> {
    const key = `${chainId}:${safe}`;
    const t = tracked.get(key);
    if (t && Date.now() - t.at < TRACK_INTERVAL) return t.p;
    if (tracked.size > 10_000) tracked.clear();
    const p = scan(chainId, client, safe).catch((e) => console.error(`tracking ${key}:`, e));
    tracked.set(key, { at: Date.now(), p });
    return p;
  }

  function requireProvenKeys(tx: SafeTx) {
    if (tx.operation !== 1 || !isAddressEqual(tx.to, deployments.SafuMigration)) return;
    let keys: readonly Hex[] = [];
    try {
      keys = decodeFunctionData({ abi: migrationAbi, data: tx.data }).args[0];
    } catch {
      bad('malformed owner change');
    }
    for (const k of keys) if (!db.hasKey(k.toLowerCase() as Hex)) bad(`key not proven: ${k}`);
  }

  async function chainRoute(method: string, chainId: number, rest: string[], url: URL, body: Body) {
    const client = clients.get(chainId) ?? fail(404, 'chain not served');
    const route = [method, ...rest.map((s, i) => (i === 1 && rest[0] !== 'relay' ? ':' : s))].join(' ');
    const query = (name: string) => address(url.searchParams.get(name) ?? undefined, name);
    switch (route) {
      case 'POST txs': {
        const safe = address(body.safe, 'safe');
        const tx = parseTx(body.tx);
        const sig = parseSignature(body.signature);
        const [head, state] = await Promise.all([client.getBlockNumber(), safeState(client, safe)]);
        const { owners, nonce } = state;
        if (tx.nonce < nonce) bad('nonce already used');
        if (tx.nonce > nonce + MAX_NONCE_AHEAD) bad('nonce too far ahead');
        // An owner's valid signature first: the policy's on-chain reads are for owners only.
        await checkSignature(client, chainId, safe, tx, state, sig);
        requireProvenKeys(tx);
        await genuineOwners(client, safe, state);
        await policy(client, chainId, safe, tx);
        const hash = safeTxHash({ chainId, safe, tx });
        db.propose(chainId, hash, safe, safeTxToJson(tx), Math.max(0, Number(head) - 10), sig);
        db.setOwners(chainId, safe, owners);
        return db.tx(chainId, hash);
      }
      case 'GET txs': {
        const safe = query('safe');
        await track(chainId, client, safe);
        return db.txs(chainId, safe);
      }
      case 'GET txs :': {
        const hash = bytes32(rest[1], 'safeTxHash');
        const q = db.tx(chainId, hash) ?? fail(404, 'unknown tx');
        await track(chainId, client, q.safe);
        return db.tx(chainId, hash);
      }
      case 'POST txs : signatures': {
        const hash = bytes32(rest[1], 'safeTxHash');
        const q = db.tx(chainId, hash) ?? fail(404, 'unknown tx');
        const sig = parseSignature(body);
        if (q.executed) fail(409, 'already executed');
        const state = await safeState(client, q.safe);
        if (BigInt(q.tx.nonce) < state.nonce) fail(409, 'nonce already used');
        await checkSignature(client, chainId, q.safe, safeTxFromJson(q.tx), state, sig);
        db.putSignature(chainId, hash, sig);
        return db.tx(chainId, hash);
      }
      case 'POST txs : delete': {
        // Only the proposer, with a signature over DeleteProposal(safeTxHash) by the owner that proposed.
        const hash = bytes32(rest[1], 'safeTxHash');
        const q = db.tx(chainId, hash) ?? fail(404, 'unknown tx');
        const sig = parseSignature(body);
        if (q.executed) fail(409, 'already executed');
        if (!q.proposer || !isAddressEqual(sig.owner, q.proposer)) fail(403, 'only the proposer can delete');
        const digest = deleteProposalHash({ chainId, safe: q.safe, safeTxHash: hash });
        const valid = sig.kind === 'pq'
          ? pqSignatureLength(sig.signature) && await client.readContract({
            address: sig.owner, abi: safuOwnerAbi, functionName: 'isValidSignature', args: [safeMessageHash({ chainId, safe: q.safe, hash: digest }), sig.signature],
          }).then((m) => m === MAGIC_VALUE, () => false)
          : size(sig.signature) === 65 && await recoverAddress({ hash: digest, signature: sig.signature }).then((a) => isAddressEqual(a, sig.owner), () => false);
        if (!valid) bad('bad signature');
        if (!db.remove(chainId, hash)) fail(409, 'no longer pending');
        return { deleted: true };
      }
      case 'PUT registrations': {
        const reg = {
          safe: address(body.safe, 'safe'), publicKey: publicKey(body.publicKey, 'publicKey'), signer: address(body.signer, 'signer'),
          signature: hex(body.signature, 'signature'),
        };
        if (!db.hasKey(reg.publicKey)) bad('key not proven');
        if (db.superseded(chainId, reg)) bad('registration superseded');
        if (!isOwner((await safeState(client, reg.safe)).owners, reg.signer)) bad('not an owner');
        const typed = registrationTypedData({ chainId, safe: reg.safe, publicKey: reg.publicKey });
        if (!(await client.verifyTypedData({ address: reg.signer, ...typed, signature: reg.signature }))) bad('bad signature');
        db.putRegistration(chainId, reg);
        return reg;
      }
      case 'GET registrations':
        return db.registrations(chainId, query('safe'));
      case 'PUT safes': {
        const safe = address(body.safe, 'safe');
        db.setOwners(chainId, safe, await genuineOwners(client, safe, await safeState(client, safe)));
        return { safe };
      }
      case 'GET safes':
        return db.safes(chainId, query('owner'));
      case 'POST relay quote': {
        const relay = relayInfo(chainId) ?? fail(404, 'no relayer on this chain');
        return quote(chainId, client, relay, address(body.safe, 'safe'), parseTx(body.tx));
      }
      case 'POST relay': {
        const relay = relayInfo(chainId) ?? fail(404, 'no relayer on this chain');
        const hash = bytes32(body.hash, 'hash');
        const q = db.tx(chainId, hash) ?? fail(404, 'unknown tx');
        const key = `${chainId}:${q.safe}`;
        if (relaying.has(key)) fail(409, 'relay in progress');
        relaying.add(key);
        try {
          await Promise.all([...inflight].filter(([k]) => k.startsWith(`${chainId}:`)).map(([k, r]) => settleRelay(chainId, client, k, r)));
          const prior = inflight.get(key);
          if (prior) return prior.hash === hash ? { txHash: prior.txHash } : fail(409, 'relay pending for this Safe');
          return { txHash: await relayTx(chainId, client, relay, q, key) };
        } finally {
          relaying.delete(key);
        }
      }
    }
    return fail(404, 'not found');
  }

  async function handle(req: IncomingMessage, url: URL): Promise<unknown> {
    const method = req.method ?? 'GET';
    const [api, first, ...rest] = url.pathname.split('/').filter(Boolean);
    if (api !== 'api') fail(404, 'not found');
    let body: Body = {};
    if (method === 'POST' || method === 'PUT') {
      rateLimit(req);
      if (method === 'POST' && rest.length === 1 && rest[0] === 'relay') rateLimit(req, 'relay', RELAY_LIMIT);
      body = await readJson(req);
    } else {
      rateLimit(req, 'read', READ_LIMIT);
    }
    if (method === 'GET' && first === 'chains' && !rest.length) {
      return Promise.all([...clients.keys()].map(async (chainId) => {
        const relay = relayInfo(chainId);
        return relay && (await relayable(chainId)) ? { chainId, relay } : { chainId };
      }));
    }
    if (first === 'keys') {
      if (method === 'GET' && rest.length === 1) {
        const proof = db.keyProof(publicKey(rest[0], 'publicKey'));
        return proof ? { proven: true, proof } : { proven: false };
      }
      if (method === 'PUT' && !rest.length) {
        const key = publicKey(body.publicKey, 'publicKey');
        const proof = hex(body.proof, 'proof');
        if (db.hasKey(key)) return { proven: true };
        if (size(proof) !== SCHEMES[safuScheme].signatureLength) bad('bad proof');
        const client = (await keyClient()) ?? fail(503, 'no served chain has the verifier');
        if (!(await verifyKeyProof(client, key, proof))) bad('bad proof');
        db.putKey(key, proof);
        return { proven: true };
      }
    }
    if (first && /^\d{1,12}$/.test(first)) return chainRoute(method, Number(first), rest, url, body);
    return fail(404, 'not found');
  }

  // Rebalancing: below a native low-water mark the relayer converts its fee tokens to native coin (approvals and unwraps
  // go through the relay queue).
  if (relayer?.rebalance && !isAddressEqual(relayer.receiver, relayer.account.address)) {
    console.warn('rebalance: RELAY_FEE_RECEIVER is not the relayer, so fees never reach it; only its own tokens are converted');
  }
  const stopRebalance = relayer?.rebalance && rebalancer(relayer.rebalance, {
    account: relayer.account,
    client: (chainId) => clients.get(chainId)!,
    async send(chainId, tx) {
      const client = clients.get(chainId)!;
      const { tip, ceiling } = await gasPrices(client);
      const fees = { maxFeePerGas: ceiling, maxPriorityFeePerGas: tip };
      const gas = ((await client.estimateGas({ account: relayer.account.address, ...tx, ...fees })) * 6n) / 5n;
      return enqueue(chainId, () => send(chainId, client, { ...tx, gas, ...fees }));
    },
  }).start([...clients.keys()].filter((id) => relayInfo(id)));

  const server = createServer(async (req, res) => {
    const origin = req.headers.origin;
    const cors = origin && config.allowedOrigins.some((o) => o === '*' || o === origin || (o.endsWith('://') && origin.startsWith(o)));
    const headers: Record<string, string> = { vary: 'origin', ...(cors ? { 'access-control-allow-origin': origin } : {}) };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { ...headers, 'access-control-allow-methods': 'GET, POST, PUT', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600' });
      res.end();
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (config.webDir && url.pathname !== '/api' && !url.pathname.startsWith('/api/') && (await serveStatic(config.webDir, req, res, url.pathname))) return;
    let status = 200;
    let out: unknown;
    try {
      out = await handle(req, url);
    } catch (e) {
      status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(e);
      out = { error: e instanceof HttpError ? e.message : 'internal error' };
    }
    res.writeHead(status, { ...headers, 'content-type': 'application/json' });
    res.end(JSON.stringify(out));
  });
  server.on('close', () => {
    stopRebalance?.();
    db.close();
  });
  return server;
}
