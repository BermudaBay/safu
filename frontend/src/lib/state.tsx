import {
  apiClient, balances, chainFor, chains, getSafe, knownTokens, loadBook, publicClient, rpcUnavailable, verifyKeyProof, verifyRegistration, withContacts,
  type AddressBook, type Api, type ChainEntry, type Contact, type ChainInfo, type QueuedTx, type Registration, type RelayInfo, type SafeInfo, type TokenBalance,
} from '@safu/sdk';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { createWalletClient, custom, getAddress, toHex, type Address, type Hex, type PublicClient, type WalletClient } from 'viem';
import { useLocation } from 'wouter';
import type { Eip1193, PqAccount, Platform } from '../platform.ts';
import { NamesCtx } from '../ui/kit.tsx';
import { changesKeys, keyRegistrar } from './registrations.ts';
import { useTheme } from './theme.ts';
import { errMsg, sameHex } from './utils.ts';

export type Shell = 'web' | 'compact';
/** `tokens`: the user's token addresses per chain id (metadata is always read on chain). */
export type Settings = { backendUrl?: string; rpc: Record<string, string>; tokens?: Record<string, Address[]> };

/** The chains the app offers; new visitors start on Gnosis. */
export const CHAINS = chains.filter((c) => c.id === 1 || c.id === 100);
const START_CHAIN = 100;

type AppState = {
  platform: Platform;
  shell: Shell;
  theme: ReturnType<typeof useTheme>;
  chainId: number;
  chain: ChainInfo;
  setChainId(id: number): void;
  settings: Settings;
  saveSettings(patch: Partial<Settings>): Promise<void>;
  backendUrl: string;
  rpcUrl?: string;
  client: PublicClient;
  api: Api;
  /** undefined while loading, null when the backend is unreachable. */
  backendChains: ChainEntry[] | null | undefined;
  served: boolean;
  /** The backend relayer's terms on this chain, when it relays here. */
  relay?: RelayInfo;
  wallet: { address?: Address; chainId?: number };
  connectWallet(): Promise<Address>;
  walletClient(): Promise<{ address: Address; wc: WalletClient }>;
  confirm(hash: Hex): Promise<void>;
  account: PqAccount | null;
  connectKey(): Promise<PqAccount | null>;
  refreshAccount(): Promise<void>;
  epoch: number;
  refresh(): void;
  fail(e: unknown): void;
  rpcPrompt: number | null;
  closeRpcPrompt(): void;
  /** The browser key's unlock sheet is open. */
  unlockPrompt: boolean;
  endUnlock(ok: boolean): void;
  savedSafes: Address[];
  saveSafe(a: Address): Promise<void>;
  /** The address book on this chain (checksummed address -> name), and every chain's (for export). */
  addressBook: Record<Address, string>;
  addressBooks: AddressBook;
  nameOf(address?: string): string | undefined;
  /** Sets names (an empty name removes the address), on any chain. */
  saveContacts(contacts: readonly Contact[]): Promise<void>;
  forgetSafe(a: Address): Promise<void>;
  unproven(keys: Hex[]): Promise<Hex[]>;
};

const Ctx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const c = useContext(Ctx);
  if (!c) throw new Error('no app context');
  return c;
}

const rpcCode = (e: unknown) => (e as { code?: number } | null)?.code;

/**
 * Switches the wallet to `chainId`, adding the chain when the wallet does not know it. MetaMask grants chains per site:
 * adding a chain does not grant it, and a chain the site may not use fails with 4100. Then the site asks for its
 * permissions again (the wallet's connect dialog, where the chain can be ticked) and switches once more.
 */
async function ensureChain(provider: Eip1193, chainId: number, rpcUrl?: string) {
  const current = async () => Number(await provider.request({ method: 'eth_chainId' }));
  if ((await current()) === chainId) return;
  const c = chainFor(chainId, rpcUrl);
  const regrant = () => provider.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] });
  const switchTo = async () => {
    try {
      await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: toHex(chainId) }] });
    } catch (e) {
      if (rpcCode(e) !== 4100) throw e;
      await regrant();
      await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: toHex(chainId) }] });
    }
  };
  try {
    await switchTo();
  } catch (e) {
    if (rpcCode(e) !== 4902) throw e;
    await provider.request({
      method: 'wallet_addEthereumChain',
      params: [{ chainId: toHex(chainId), chainName: c.name, nativeCurrency: c.nativeCurrency, rpcUrls: c.rpcUrls.default.http.slice(0, 1) }],
    }).catch((e2: unknown) => { if (rpcCode(e2) !== 4100) throw e2; });
    await switchTo();
  }
  if ((await current()) !== chainId) throw new Error(`Switch your wallet to ${c.name}, then try again.`);
}

export function AppProvider({ platform, shell, children }: { platform: Platform; shell: Shell; children: ReactNode }) {
  const theme = useTheme();
  const [, navigate] = useLocation();
  const [ready, setReady] = useState(false);
  const [settings, setSettings] = useState<Settings>({ rpc: {} });
  const [chainId, setChain] = useState(START_CHAIN);
  const [savedSafes, setSavedSafes] = useState<Address[]>([]);
  const [book, setBook] = useState<AddressBook>({});
  /** Address book saves, one at a time. */
  const saving = useRef<Promise<void>>(Promise.resolve());
  const [backendChains, setBackendChains] = useState<ChainEntry[] | null | undefined>(undefined);
  const [wallet, setWallet] = useState<{ address?: Address; chainId?: number }>({});
  const [walletEpoch, setWalletEpoch] = useState(0);
  const [account, setAccount] = useState<PqAccount | null>(null);
  const [epoch, setEpoch] = useState(0);
  const [rpcPrompt, setRpcPrompt] = useState<number | null>(null);
  const [unlock, setUnlock] = useState<{ resolve: (ok: boolean) => void } | null>(null);
  useEffect(() => platform.setUnlockPrompt?.(() => new Promise<boolean>((resolve) => setUnlock((prev) => (prev?.resolve(false), { resolve })))), [platform]);

  useEffect(() => {
    Promise.all([platform.storage.get('settings'), platform.storage.get('chain'), platform.storage.get('addressBook')]).then(([s, c, b]) => {
      if (s && typeof s === 'object') setSettings({ rpc: {}, ...(s as Partial<Settings>) });
      if (CHAINS.some((x) => x.id === c)) setChain(c as number);
      setBook(loadBook(b));
      setReady(true);
    });
  }, [platform]);

  useEffect(() => {
    const reload = () => {
      if (document.visibilityState === 'visible') platform.storage.get('addressBook').then((b) => setBook(loadBook(b)), () => {});
    };
    document.addEventListener('visibilitychange', reload);
    return () => document.removeEventListener('visibilitychange', reload);
  }, [platform]);

  const chain = CHAINS.find((c) => c.id === chainId) ?? CHAINS[0];
  const addressBook = useMemo(() => book[String(chainId)] ?? {}, [book, chainId]);
  const nameOf = useMemo(() => {
    const byLower = new Map(Object.entries(addressBook).map(([a, n]) => [a.toLowerCase(), n]));
    return (a?: string) => (a ? byLower.get(a.toLowerCase()) : undefined);
  }, [addressBook]);
  const backendUrl = settings.backendUrl ?? platform.defaults.backendUrl;
  const rpcUrl = settings.rpc[chainId] || platform.defaults.rpcUrls[chainId] || undefined;
  const client = useMemo(() => publicClient({ chainId, rpcUrl }), [chainId, rpcUrl]);
  const api = useMemo(() => apiClient(backendUrl), [backendUrl]);
  const entry = backendChains?.find((c) => c.chainId === chainId);
  const served = !!entry;
  const relay = entry?.relay;

  useEffect(() => {
    if (!ready) return;
    setBackendChains(undefined);
    api.chains().then((c) => setBackendChains(Array.isArray(c) ? c : null), () => setBackendChains(null));
  }, [api, ready, epoch]);

  useEffect(() => {
    if (!ready) return;
    platform.storage.get(`safes:${chainId}`).then((v) => setSavedSafes(Array.isArray(v) ? v : []));
  }, [platform, chainId, ready]);

  const fail = useCallback((e: unknown) => {
    const rpc = rpcUnavailable(e);
    if (rpc) setRpcPrompt(rpc.chainId);
    else toast.error(errMsg(e));
  }, []);

  useEffect(() => {
    const p = platform.wallet();
    if (!p) return;
    let live = true;
    const onAccounts = (a: string[]) => live && setWallet((w) => ({ ...w, address: a[0] ? getAddress(a[0]) : undefined }));
    const onChain = (c: string) => live && setWallet((w) => ({ ...w, chainId: Number(c) }));
    p.request({ method: 'eth_accounts' }).then((a) => onAccounts(a as string[]), () => {});
    p.request({ method: 'eth_chainId' }).then((c) => onChain(c as string), () => {});
    p.on?.('accountsChanged', onAccounts as (a: never) => void);
    p.on?.('chainChanged', onChain as (a: never) => void);
    return () => {
      live = false;
      p.removeListener?.('accountsChanged', onAccounts as (a: never) => void);
      p.removeListener?.('chainChanged', onChain as (a: never) => void);
    };
  }, [platform, walletEpoch]);

  const refreshAccount = useCallback(async () => {
    try {
      setAccount(await platform.pq.account(false));
    } catch {
      setAccount(null);
    }
  }, [platform]);
  useEffect(() => void refreshAccount(), [refreshAccount]);
  // The extension can arrive after load (fresh install injects into open tabs): re-render and pick up its key.
  const [, setExtSeen] = useState(0);
  useEffect(() => {
    const on = () => { setExtSeen((n) => n + 1); void refreshAccount(); };
    window.addEventListener('safu#initialized', on);
    return () => window.removeEventListener('safu#initialized', on);
  }, [refreshAccount]);

  useEffect(() => {
    if (!account || !ready) return;
    api.key(account.publicKey).then((r) => (r.proven ? undefined : api.putKey(account.publicKey, account.proof))).catch(() => {});
  }, [account, api, ready]);

  const providerOrThrow = () => {
    const p = platform.wallet();
    if (!p) throw new Error(platform.webAppUrl ? 'No wallet here. Continue in the web app.' : 'No wallet found');
    return p;
  };

  const value: AppState = {
    platform, shell, theme, chainId, chain, settings, backendUrl, rpcUrl, client, api, backendChains, served, relay,
    wallet, account, epoch, rpcPrompt, savedSafes, fail, unlockPrompt: !!unlock, addressBook, addressBooks: book, nameOf,
    saveContacts(contacts) {
      // Merge into what is stored now: another tab or the extension's side panel may have saved since this one loaded.
      const run = saving.current.then(async () => {
        const next = withContacts(loadBook(await platform.storage.get('addressBook')), contacts);
        await platform.storage.set('addressBook', next);
        setBook(next);
      });
      saving.current = run.catch(() => {});
      return run;
    },
    endUnlock(ok) {
      unlock?.resolve(ok);
      setUnlock(null);
    },
    setChainId(id) {
      if (id === chainId) return;
      setChain(id);
      platform.storage.set('chain', id);
      navigate('/');
    },
    async saveSettings(patch) {
      const next = { ...settings, ...patch };
      setSettings(next);
      await platform.storage.set('settings', next);
    },
    async connectWallet() {
      const p = providerOrThrow();
      const [a] = (await p.request({ method: 'eth_requestAccounts' })) as string[];
      if (!a) throw new Error('No account');
      setWalletEpoch((n) => n + 1);
      return getAddress(a);
    },
    async walletClient() {
      const p = providerOrThrow();
      const address = await value.connectWallet();
      await ensureChain(p, chainId, rpcUrl);
      const wc = createWalletClient({ account: address, chain: chainFor(chainId, rpcUrl), transport: custom(p as Parameters<typeof custom>[0]) });
      return { address, wc };
    },
    async confirm(hash) {
      const r = await client.waitForTransactionReceipt({ hash });
      if (r.status !== 'success') throw new Error(`Transaction ${hash} reverted`);
    },
    async connectKey() {
      const acc = await platform.pq.account(true);
      setAccount(acc);
      return acc;
    },
    refreshAccount,
    refresh: () => setEpoch((n) => n + 1),
    closeRpcPrompt: () => setRpcPrompt(null),
    async saveSafe(a) {
      const next = savedSafes.some((s) => sameHex(s, a)) ? savedSafes : [...savedSafes, a];
      setSavedSafes(next);
      await platform.storage.set(`safes:${chainId}`, next);
      if (served) api.putSafe(chainId, a).catch(() => {});
    },
    async forgetSafe(a) {
      const next = savedSafes.filter((s) => !sameHex(s, a));
      setSavedSafes(next);
      await platform.storage.set(`safes:${chainId}`, next);
    },
    async unproven(keys) {
      const out: Hex[] = [];
      for (const k of keys) {
        let ok = !!account && sameHex(k, account.publicKey) && (await verifyKeyProof(client, k, account.proof));
        if (!ok) {
          const proof = await api.key(k).then((r) => (r as { proof?: unknown }).proof, () => undefined);
          ok = typeof proof === 'string' && (await verifyKeyProof(client, k, proof as Hex));
        }
        if (!ok) out.push(k);
      }
      return out;
    },
  };

  if (!ready) return null;
  return <Ctx.Provider value={value}><NamesCtx.Provider value={nameOf}>{children}</NamesCtx.Provider></Ctx.Provider>;
}

export type Load<T> = { data?: T; error?: unknown; loading: boolean; reload(): void; refresh(): void };

/**
 * Loads on mount, on dependency change and on app refresh; an unavailable RPC opens the RPC prompt. `refresh` loads
 * again in the background: no loading state, and on failure what is shown stays (and no prompt).
 */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]): Load<T> {
  const { epoch, fail } = useApp();
  const [n, setN] = useState(0);
  const quiet = useRef(false);
  const key = deps.map(String).join('|');
  const [state, setState] = useState<{ key: string; data?: T; error?: unknown; loading: boolean }>({ key, loading: true });
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    let live = true;
    const background = quiet.current;
    quiet.current = false;
    if (!background) setState((s) => (s.key === key ? { ...s, loading: true } : { key, loading: true }));
    fnRef.current().then(
      (data) => live && setState({ key, data, loading: false }),
      (error) => {
        if (!live) return;
        if (background) return setState((s) => (s.key === key ? s : { key, error, loading: false }));
        setState({ key, error, loading: false });
        if (rpcUnavailable(error)) fail(error);
      },
    );
    return () => {
      live = false;
    };
  }, [key, n, epoch, fail]);
  const fresh = state.key === key;
  return {
    data: fresh ? state.data : undefined, error: fresh ? state.error : undefined, loading: !fresh || state.loading,
    reload: () => setN((x) => x + 1),
    refresh: () => { quiet.current = true; setN((x) => x + 1); },
  };
}

/** The native coin (no address) or a token, with the Safe's balance; `custom` when the user added it. */
export type Asset = Omit<TokenBalance, 'address'> & { address?: Address; custom?: boolean };

/** How often the open Safe (details, queue, balances) is read again while the page is visible. */
const POLL_MS = 20_000;

type SafeState = {
  address: Address;
  info?: SafeInfo;
  error?: unknown;
  /** null when no backend serves this chain. */
  txs?: QueuedTx[] | null;
  /** Native coin first, then the curated and the user's tokens, with balances: one load shared by every view. */
  assets: Load<Asset[]>;
  /** The verified registrations of a Safe that changes keys; null for other Safes and without a backend. */
  registrations: Load<Registration[] | null>;
  reload(): void;
};

const SafeCtx = createContext<SafeState | null>(null);

function useKeyRegistration(info: SafeInfo | undefined, registrations: Load<Registration[] | null>) {
  const { account, platform, api, chainId } = useApp();
  const register = useMemo(() => keyRegistrar(api, (req) => platform.pq.signRegistration(req)), [api, platform]);
  const regs = registrations.data;
  const reload = registrations.reload;
  useEffect(() => {
    if (info && regs && account) void register(chainId, info, regs, account).then((done) => done && reload());
  }, [register, chainId, info, regs, account]);
}

export function useSafe(): SafeState {
  const c = useContext(SafeCtx);
  if (!c) throw new Error('no Safe context');
  return c;
}

/** The open Safe (none off Safe routes); always mounted so the shell is not remounted between routes. */
export function SafeProvider({ address, children }: { address?: Address; children: ReactNode }) {
  const { client, api, chainId, chain, served, backendChains, rpcUrl, backendUrl, settings } = useApp();
  const info = useLoad(() => (address ? getSafe(client, address) : Promise.resolve(undefined)), [address, chainId, rpcUrl]);
  const txs = useLoad(
    () => (address && served ? api.txs(chainId, address) : Promise.resolve(null)),
    [address, chainId, served, backendUrl, backendChains === undefined],
  );
  const custom = settings.tokens?.[chainId] ?? [];
  const assets = useLoad(async (): Promise<Asset[]> => {
    if (!address) return [];
    const { native, tokens } = await balances(client, address, knownTokens(chainId), custom);
    const { name, symbol, decimals } = chain.nativeCurrency;
    return [{ name, symbol, decimals, balance: native }, ...tokens.map((t) => ({ ...t, custom: custom.some((c) => sameHex(c, t.address)) }))];
  }, [address, chainId, rpcUrl, custom.join()]);
  const owners = info.data?.owners.map((o) => o.address).join();
  const registrations = useLoad(
    async () => (address && served && info.data && changesKeys(info.data) ? verifiedRegistrations(api, client, chainId, info.data) : null),
    [address, chainId, rpcUrl, served, backendUrl, info.data?.singleton, owners],
  );
  useKeyRegistration(info.data, registrations);
  // Funds sent to the Safe, other owners' signatures and registrations, and executed txs show up without a reload:
  // balances (one eth_call), the queue and the registrations are read again in the background every POLL_MS while the
  // page is visible, the Safe's details (several calls) every third time; all of them when the page becomes visible again.
  const loads = useRef({ info, txs, assets, registrations });
  loads.current = { info, txs, assets, registrations };
  useEffect(() => {
    if (!address) return;
    let n = 0;
    const tick = (all: boolean) => {
      if (document.visibilityState !== 'visible') return;
      loads.current.assets.refresh();
      loads.current.txs.refresh();
      loads.current.registrations.refresh();
      if (all || ++n % 3 === 0) loads.current.info.refresh();
    };
    const timer = setInterval(() => tick(false), POLL_MS);
    const back = () => tick(true);
    document.addEventListener('visibilitychange', back);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', back);
    };
  }, [address]);
  const value: SafeState | null = address
    ? {
        address, info: info.data, error: info.error, txs: txs.data, assets, registrations,
        reload() {
          info.reload();
          txs.reload();
          assets.reload();
          registrations.reload();
        },
      }
    : null;
  return <SafeCtx.Provider value={value}>{children}</SafeCtx.Provider>;
}

/** The backend's registrations for a Safe that verify: signed (EIP-712) for this Safe and chain by a current owner, an ECDSA owner or a SafuOwner (ERC-1271, on chain). */
export async function verifiedRegistrations(api: Api, client: PublicClient, chainId: number, info: SafeInfo): Promise<Registration[]> {
  const regs = await api.registrations(chainId, info.address);
  const owners = info.owners.map((o) => o.address);
  const checked = await Promise.all((Array.isArray(regs) ? regs : []).map(async (r): Promise<Registration[]> => {
    const signer = owners.find((o) => sameHex(o, r.signer));
    if (!signer) return [];
    const reg = { ...r, signer };
    return (await verifyRegistration({ chainId, safe: info.address, owners, reg, client })) ? [reg] : [];
  }).map((p) => p.catch(() => [])));
  return checked.flat();
}

/** The next free nonce: past the on-chain nonce and every queued proposal. */
export function nextNonce(info: SafeInfo, txs?: QueuedTx[] | null): bigint {
  let n = info.nonce;
  for (const t of txs ?? []) if (!t.executed && BigInt(t.tx.nonce) >= n) n = BigInt(t.tx.nonce) + 1n;
  return n;
}

export const useSafeOptional = () => useContext(SafeCtx);
