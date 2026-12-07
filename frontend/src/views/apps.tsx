import { balances, batch, knownTokens, messageHash, safeMessageHash, signMessageCall, type Call, type QueuedTx, type SafeMessage } from '@safu/sdk';
import { ArrowLeft, ExternalLink } from 'lucide-react';
import { useContext, useEffect, useRef, useState } from 'react';
import { getAddress, isAddress, isHex, zeroAddress, type Hex, type TypedDataDefinition } from 'viem';
import { saveMessage } from '../lib/messages.ts';
import { useApp, useSafe } from '../lib/state.tsx';
import { cn, errMsg } from '../lib/utils.ts';
import { Button, Card, Field, Input, Notice, ShellCtx, Sheet } from '../ui/kit.tsx';
import { useCustomTokens } from './assets.tsx';
import { OffchainSign } from './messages.tsx';
import { Review, validSigs } from './tx.tsx';

/**
 * A dapp that speaks the Safe Apps SDK; `chains`: where it runs. `icon`: the app's own logo, bundled under /apps/ (same
 * origin: no request to the app's site until it is opened). `allowlist`: the app trusts only Safe's own origins, so it
 * stays disabled until it allowlists safu.
 */
export type SafeApp = { name: string; url: string; description: string; chains: number[]; icon?: string; allowlist?: boolean };

export const APPS: SafeApp[] = [
  { name: 'Transaction Builder', url: 'https://apps-portal.safe.global/tx-builder', description: 'Compose batches of contract calls from an ABI.', chains: [1, 100], icon: '/apps/tx-builder.png' },
  { name: 'CSV Airdrop', url: 'https://apps-portal.safe.global/csv', description: 'Send many token transfers from one CSV file.', chains: [1, 100], icon: '/apps/csv-airdrop.svg' },
  { name: 'CoW Swap', url: 'https://swap.cow.fi/', description: 'Swap tokens with MEV protection.', chains: [1, 100], icon: '/apps/cow-swap.png', allowlist: true },
  { name: 'Uniswap', url: 'https://app.uniswap.org/', description: 'Swap tokens and provide liquidity.', chains: [1], icon: '/apps/uniswap.png', allowlist: true },
  { name: 'Aave', url: 'https://app.aave.com/', description: 'Lend and borrow assets.', chains: [1, 100], icon: '/apps/aave.svg', allowlist: true },
  { name: 'Spark', url: 'https://app.spark.fi/', description: 'Savings and lending.', chains: [1, 100], icon: '/apps/spark.png', allowlist: true },
  { name: 'Lido', url: 'https://stake.lido.fi/', description: 'Stake ETH.', chains: [1], icon: '/apps/lido.svg', allowlist: true },
  { name: 'ENS', url: 'https://app.ens.domains/', description: 'Register and manage .eth names.', chains: [1], icon: '/apps/ens.svg', allowlist: true },
  { name: 'Snapshot', url: 'https://snapshot.box/', description: 'Vote in DAO proposals.', chains: [1, 100], icon: '/apps/snapshot.svg' },
];

/** The version our replies carry: the Safe Apps SDK drops replies below major version 1. */
const SDK_VERSION = '9.1.0';

/** Read-only JSON-RPC methods an app may send through the Safe's RPC. */
const RPC_METHODS = new Set([
  'eth_blockNumber', 'eth_call', 'eth_chainId', 'eth_estimateGas', 'eth_feeHistory', 'eth_gasPrice', 'eth_getBalance', 'eth_getBlockByHash',
  'eth_getBlockByNumber', 'eth_getCode', 'eth_getLogs', 'eth_getStorageAt', 'eth_getTransactionByHash', 'eth_getTransactionCount',
  'eth_getTransactionReceipt', 'eth_maxPriorityFeePerGas', 'net_version', 'web3_clientVersion',
]);

const MAX_TXS = 50;

/** An app URL we frame: https, or http on localhost for development; no credentials. */
export function appUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error('Enter an http(s) URL');
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('Apps must use https');
  if (u.username || u.password) throw new Error('No credentials in app URLs');
  return u;
}

/** The plain calls of a `sendTransactions` request; anything malformed throws. */
export function appCalls(params: unknown): Call[] {
  const txs = (params as { txs?: unknown } | null)?.txs;
  if (!Array.isArray(txs) || txs.length === 0) throw new Error('No transactions');
  if (txs.length > MAX_TXS) throw new Error(`More than ${MAX_TXS} transactions`);
  return txs.map((t: { to?: unknown; value?: unknown; data?: unknown } | null) => {
    if (typeof t?.to !== 'string' || !isAddress(t.to, { strict: false })) throw new Error('Bad to address');
    const data = t.data === undefined || t.data === null || t.data === '' ? '0x' : t.data;
    if (typeof data !== 'string' || !isHex(data) || data.length % 2) throw new Error('Bad data');
    const raw = t.value ?? '0';
    if (typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'bigint') throw new Error('Bad value');
    const value = BigInt(raw === '' ? 0 : raw);
    if (value < 0n) throw new Error('Bad value');
    return { to: getAddress(t.to), value, data, operation: 0 };
  });
}

type Pending =
  | { call: Call; message?: boolean; resolve: (q: QueuedTx) => void; reject: (e: Error) => void }
  | { sign: SafeMessage; resolve: (signature: Hex) => void; reject: (e: Error) => void };

/** Plain JSON (BigInts as decimal strings): what postMessage may carry, made storable and hashable alike. */
const plainJson = <T,>(v: T): T => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x)));

/**
 * The app in an iframe and its Safe Apps SDK bridge: messages count only from that frame's window and origin,
 * and replies go to that origin. Every transaction and message opens a review; only Sign answers the app.
 */
function AppFrame({ app, onClose }: { app: SafeApp; onClose: () => void }) {
  const ctx = useApp();
  const safe = useSafe();
  const custom = useCustomTokens();
  const compact = useContext(ShellCtx) === 'compact';
  const frame = useRef<HTMLIFrameElement>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  const signatures = useRef(new Map<string, Hex>());
  const live = useRef({ ctx, safe, custom });
  live.current = { ctx, safe, custom };
  const origin = new URL(app.url).origin;

  useEffect(() => {
    const reply = (msg: object) => frame.current?.contentWindow?.postMessage({ ...msg, version: SDK_VERSION }, origin);

    const handle = async (method: string, params: unknown): Promise<unknown> => {
      const { ctx, safe, custom } = live.current;
      const { info } = safe;
      const p = (params ?? {}) as Record<string, unknown>;
      switch (method) {
        case 'getSafeInfo':
          if (!info) throw new Error('Safe not loaded yet');
          return {
            safeAddress: info.address, chainId: ctx.chainId, threshold: info.threshold, owners: info.owners.map((o) => o.address),
            isReadOnly: !(info.isPQ && ctx.served), nonce: Number(info.nonce), implementation: info.singleton, modulesEnabled: info.modules,
            fallbackHandler: info.fallbackHandler, guard: info.guards[0] ?? zeroAddress, version: info.version,
            network: ctx.chainId === 1 ? 'MAINNET' : 'XDAI',
          };
        case 'getChainInfo': {
          const ex = ctx.chain.explorer ?? '';
          return {
            chainName: ctx.chain.name, chainId: String(ctx.chainId), shortName: ctx.chainId === 1 ? 'eth' : 'gno',
            nativeCurrency: { ...ctx.chain.nativeCurrency, logoUri: '' },
            blockExplorerUriTemplate: { address: `${ex}/address/{{address}}`, txHash: `${ex}/tx/{{txHash}}`, api: '' },
          };
        }
        case 'getEnvironmentInfo':
          return { origin: location.origin };
        case 'rpcCall': {
          const call = p.call;
          if (typeof call !== 'string' || !RPC_METHODS.has(call)) throw new Error(`RPC method ${String(call)} not allowed`);
          const request = ctx.client.request as (a: { method: string; params?: unknown }) => Promise<unknown>;
          return request({ method: call, params: Array.isArray(p.params) ? p.params : [] });
        }
        case 'getSafeBalances': {
          const { native, tokens } = await balances(ctx.client, safe.address, knownTokens(ctx.chainId), custom);
          const { name, symbol, decimals } = ctx.chain.nativeCurrency;
          const item = (type: string, address: string, t: { name: string; symbol: string; decimals: number }, balance: bigint) => ({
            tokenInfo: { type, address, decimals: t.decimals, symbol: t.symbol, name: t.name, logoUri: '' },
            balance: String(balance), fiatBalance: '0', fiatConversion: '0',
          });
          return {
            fiatTotal: '0',
            items: [item('NATIVE_TOKEN', zeroAddress, { name, symbol, decimals }, native), ...tokens.filter((t) => t.balance > 0n).map((t) => item('ERC20', t.address, t, t.balance))],
          };
        }
        case 'getTxBySafeTxHash': {
          const hash = p.safeTxHash;
          if (typeof hash !== 'string' || !isHex(hash)) throw new Error('Bad safeTxHash');
          if (!ctx.served) throw new Error('No backend here');
          const q = await ctx.api.tx(ctx.chainId, hash);
          const sigs = info ? validSigs(q, info).length : 0;
          return {
            safeAddress: q.safe, txId: q.safeTxHash, executedAt: null, txHash: q.executionTxHash,
            txStatus: q.executed ? (q.failed ? 'FAILED' : 'SUCCESS') : info && sigs >= info.threshold ? 'AWAITING_EXECUTION' : 'AWAITING_CONFIRMATIONS',
            txData: { to: { value: q.tx.to }, value: q.tx.value, hexData: q.tx.data, operation: q.tx.operation },
          };
        }
        case 'sendTransactions': {
          if (!info?.isPQ) throw new Error('This Safe needs leanSPHINCS owners first');
          if (!ctx.served) throw new Error('No backend here');
          if (pendingRef.current) throw new Error('Another transaction is waiting for review');
          const call = batch(appCalls(params));
          const q = await new Promise<QueuedTx>((resolve, reject) => {
            pendingRef.current = { call, resolve, reject };
            setPending(pendingRef.current);
          });
          return { safeTxHash: q.safeTxHash };
        }
        case 'requestAddressBook':
        case 'wallet_getPermissions':
          return [];
        case 'signMessage':
        case 'signTypedMessage': {
          // Safu: signed off chain, the app gets the signature. Earlier deployments: a SignMessageLib tx through the
          // usual review; the app gets its safeTxHash and, once executed, isValidSignature(hash, 0x) holds.
          if (!info?.isPQ) throw new Error('This Safe needs leanSPHINCS owners first');
          if (!info.offchainMessages && !ctx.served) throw new Error('No backend here');
          if (pendingRef.current) throw new Error('Another request is waiting for review');
          let message: SafeMessage;
          if (method === 'signMessage') {
            if (typeof p.message !== 'string') throw new Error('Bad message');
            message = { kind: 'text', text: p.message };
          } else {
            if (!p.typedData || typeof p.typedData !== 'object') throw new Error('Bad typed data');
            message = { kind: 'typed', typedData: plainJson(p.typedData) as TypedDataDefinition };
          }
          const hash = messageHash(message);
          if (info.offchainMessages) {
            const signature = await new Promise<Hex>((resolve, reject) => {
              pendingRef.current = { sign: message, resolve, reject };
              setPending(pendingRef.current);
            });
            const safeHash = safeMessageHash({ chainId: ctx.chainId, safe: info.address, hash });
            signatures.current.set(safeHash.toLowerCase(), signature);
            return { messageHash: safeHash, signature };
          }
          await saveMessage(ctx.platform.storage, hash, message, origin);
          const q = await new Promise<QueuedTx>((resolve, reject) => {
            pendingRef.current = { call: signMessageCall(hash), message: true, resolve, reject };
            setPending(pendingRef.current);
          });
          return { safeTxHash: q.safeTxHash };
        }
        case 'getOffChainSignature':
          if (!info?.offchainMessages) throw new Error('Messages are signed on chain here: once executed, isValidSignature(hash, 0x) holds');
          return typeof params === 'string' ? signatures.current.get(params.toLowerCase()) ?? '' : '';
        case 'setSafeSettings':
          return { offChainSigning: !!info?.offchainMessages };
        default:
          throw new Error(`Method ${method} not supported`);
      }
    };

    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || e.origin !== origin) return;
      const m = e.data as { id?: unknown; method?: unknown; params?: unknown } | null;
      if (!m || typeof m !== 'object' || (typeof m.id !== 'string' && typeof m.id !== 'number') || typeof m.method !== 'string') return;
      const { id, method } = m;
      handle(method, m.params).then(
        (data) => reply({ id, success: true, data }),
        (error) => reply({ id, success: false, error: errMsg(error) }),
      );
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      pendingRef.current?.reject(new Error('App closed'));
      pendingRef.current = null;
    };
  }, [origin]);

  /** Answers the app: the proposal or the signature, else a rejection. */
  const settle = (v?: QueuedTx | Hex) => {
    const p = pendingRef.current;
    pendingRef.current = null;
    setPending(null);
    if (!p) return;
    if ('sign' in p) {
      if (typeof v === 'string') p.resolve(v);
      else p.reject(new Error('Message was rejected'));
    } else if (v && typeof v === 'object') p.resolve(v);
    else p.reject(new Error('Transaction was rejected'));
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex min-w-0 items-center gap-2">
        <Button variant="secondary" size="sm" onClick={onClose}><ArrowLeft />Apps</Button>
        <p className="truncate font-semibold">{app.name}</p>
        <span className="truncate text-xs text-mute">{origin}</span>
        <a href={app.url} target="_blank" rel="noreferrer" aria-label="Open in a new tab" title="Open in a new tab" className="ml-auto shrink-0 rounded p-1 text-mute hover:bg-surface-soft hover:text-ink">
          <ExternalLink className="size-4" />
        </a>
      </div>
      <iframe
        ref={frame}
        title={app.name}
        src={app.url}
        className={cn('w-full rounded-lg border border-border bg-white', compact ? 'h-[70dvh]' : 'h-[calc(100dvh-13rem)] min-h-[32rem]')}
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
        allow="clipboard-write"
      />
      {pending && ('sign' in pending ? (
        <Sheet title={`Message from ${app.name}`} onClose={() => settle()}>
          <OffchainSign message={pending.sign} origin={origin} cancel="Reject" onSigned={(sig) => settle(sig)} onCancel={() => settle()} />
        </Sheet>
      ) : (
        <Sheet title={`${pending.message ? 'Message' : 'Transaction'} from ${app.name}`} onClose={() => settle()}>
          <Review call={pending.call} onBack={() => settle()} onDone={(q) => settle(q)} />
        </Sheet>
      ))}
    </div>
  );
}

/** Curated Safe Apps on this chain, any app by URL, and the open app. */
export function Apps() {
  const app = useApp();
  const [open, setOpen] = useState<SafeApp | null>(null);
  const [url, setUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  if (open) return <AppFrame key={open.url} app={open} onClose={() => setOpen(null)} />;

  const openUrl = () => {
    try {
      const u = appUrl(url);
      setOpen({ name: u.host, url: u.href, description: '', chains: [app.chainId] });
    } catch (e) {
      setError(errMsg(e));
    }
  };
  return (
    <div className="flex flex-col gap-4">
      {!app.served && <Notice>No backend here: apps can read this Safe but cannot propose.</Notice>}
      <Notice title="Third-party apps">
        Apps run on their own sites. Each transaction an app asks for opens here, decoded, and becomes a proposal only when you sign it.
        Apps that only trust app.safe.global will not connect.
      </Notice>
      <div className="grid gap-3 @2xl/main:grid-cols-2 @5xl/main:grid-cols-3">
        {APPS.filter((a) => a.chains.includes(app.chainId)).map((a) => {
          const body = (
            <>
              {a.icon ? (
                <img src={a.icon} alt="" className="size-10 shrink-0 rounded-lg bg-white object-contain p-1" />
              ) : (
                <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-surface-pressed text-sm font-bold">{a.name[0]}</span>
              )}
              <span className="min-w-0">
                <span className="block font-semibold">{a.name}</span>
                <span className="block text-sm text-body">{a.description}</span>
                <span className="block truncate text-xs text-mute">{new URL(a.url).host}</span>
              </span>
            </>
          );
          if (!a.allowlist) return (
            <button key={a.url} type="button" onClick={() => setOpen(a)} className="card flex items-start gap-3 p-4 text-left transition-colors hover:bg-surface-soft">{body}</button>
          );
          return (
            <div key={a.url} tabIndex={0} aria-disabled aria-describedby={`allowlist-${new URL(a.url).host}`} className="card group relative flex cursor-not-allowed items-start gap-3 p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink">
              <span className="contents [&>*]:opacity-50">{body}</span>
              <span id={`allowlist-${new URL(a.url).host}`} role="tooltip" className="pointer-events-none absolute inset-x-3 bottom-full z-10 mb-2 rounded-lg bg-ink p-2.5 text-xs font-medium leading-snug text-on-ink opacity-0 shadow-raised transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                The safu frontend needs to be allowlisted by {a.name} first.
              </span>
            </div>
          );
        })}
      </div>
      <Card title="Open an app by URL">
        <Field label="App URL" htmlFor="app-url" error={error}>
          <Input id="app-url" mono placeholder="https://…" value={url} onChange={(e) => { setUrl(e.target.value); setError(null); }} onKeyDown={(e) => e.key === 'Enter' && url.trim() && openUrl()} />
        </Field>
        <Button className="self-end" disabled={!url.trim()} onClick={openUrl}>Open</Button>
      </Card>
    </div>
  );
}
