import { apiClient, ownerAddress, publicClient, safeTxToJson, SCHEMES, type AccountKeys, type Registration, type SafeTx } from '@safu/sdk';
import { isHex, size, type Address, type Hex } from 'viem';
import { browserVault } from './lib/vault.ts';

export type Eip1193 = {
  request(args: { method: string; params?: unknown }): Promise<unknown>;
  on?(event: string, listener: (arg: never) => void): void;
  removeListener?(event: string, listener: (arg: never) => void): void;
};

/** The PQ key: its n20 and n16 public keys, the n20 key's owner contract and the n20 key's KeyProof signature. */
export type PqAccount = AccountKeys & { owner: Address; proof: Hex };
export type SignSafeTxRequest = { chainId: number; safe: Address; owner: Address; tx: SafeTx };
export type SignSafeMessageRequest = { chainId: number; safe: Address; owner: Address; hash: Hex };
export type SignRegistrationRequest = { chainId: number; safe: Address };
export type WalletOption = { id: string; name: string; icon?: string };
export type KeyState = { status: 'none' | 'locked' | 'unlocked'; publicKey?: Hex };

/** The vault: the extension's, or the browser key on the web. */
export type KeysApi = {
  state(): Promise<KeyState>;
  /** Creates (after the backup check) or restores the key from its 25 words. */
  save(words: string, password: string): Promise<void>;
  unlock(password: string): Promise<void>;
  lock(): Promise<void>;
  backup(password: string): Promise<string>;
  erase(): Promise<void>;
  /** Origins connected to the key, and revoking one. */
  sites?(): Promise<string[]>;
  revokeSite?(origin: string): Promise<void>;
};

export type Platform = {
  kind: 'web' | 'extension';
  pq: {
    available(): boolean;
    /** null when there is no key, it is locked, or (non-interactive) the site is not connected yet. */
    account(interactive?: boolean): Promise<PqAccount | null>;
    /** The signature of the key `owner` holds (6,772 bytes n20, 7,740 n16); the signer recomputes the hash and applies the signing policy. */
    signSafeTx(req: SignSafeTxRequest): Promise<Hex>;
    /** The signature over the Safe's message hash for `hash` (an off-chain ERC-1271 signature). */
    signSafeMessage(req: SignSafeMessageRequest): Promise<Hex>;
    /** The n20 key's registration for a Safu 2.0.5 Safe, signed by the n16 key's owner in it; only while unlocked, without asking. */
    signRegistration(req: SignRegistrationRequest): Promise<Registration>;
  };
  /** The gas-paying wallet (also the ECDSA owner during migration). */
  wallet(): Eip1193 | null;
  wallets?(): WalletOption[];
  chooseWallet?(id: string): void;
  storage: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> };
  keys?: KeysApi;
  /** Web: the extension next to the browser key. */
  extension?: ExtensionLink;
  /** Web: how the browser key asks for its password when it must sign while locked. */
  setUnlockPrompt?(ask: () => Promise<boolean>): void;
  /** Build-time defaults: backend URL ('' = same origin) and RPC URLs per chain id. */
  defaults: { backendUrl: string; rpcUrls: Record<string, string> };
  /** Extension: asks for the host permission of a custom backend or RPC origin. */
  permit?(url: string): Promise<boolean>;
  webAppUrl?: string;
};

export type ExtensionLink = {
  present(): boolean;
  /** Its store page for this browser, if known. */
  url?: string;
  /** The extension signs (else the browser key). */
  active(): boolean;
  use(on: boolean): void;
};

type Announced = { info: { uuid: string; name: string; icon: string; rdns: string }; provider: Eip1193 };
type Win = Window & { safu?: Eip1193; ethereum?: Eip1193 };

const isKey = (k: unknown, bytes: number): k is Hex => typeof k === 'string' && isHex(k) && size(k) === bytes;

/** An account as this app reads it: both keys, and the owner of the n20 key under Safu's factory (an extension from before n20 fails the check). */
function isAccount(acc: PqAccount): boolean {
  return isKey(acc.publicKey, SCHEMES.n20.publicKeyLength) && isKey(acc.legacyPublicKey, SCHEMES.n16.publicKeyLength)
    && typeof acc.owner === 'string' && acc.owner.toLowerCase() === ownerAddress(acc.publicKey).toLowerCase();
}

/** Web: PQ key from the extension's window.safu or the browser key, wallet via EIP-6963, storage in localStorage. */
export function webPlatform(defaults: Platform['defaults'], extensionUrl?: string): Platform {
  const w = window as Win;
  const found = new Map<string, Announced>();
  window.addEventListener('eip6963:announceProvider', (e) => {
    const d = (e as CustomEvent<Announced>).detail;
    if (d?.info?.rdns && d.provider) found.set(d.info.rdns, d);
  });
  window.dispatchEvent(new Event('eip6963:requestProvider'));
  const ls = {
    get: (k: string) => {
      try {
        const v = localStorage.getItem(`safu:${k}`);
        return v === null ? undefined : JSON.parse(v);
      } catch {
        return undefined;
      }
    },
    set: (k: string, v: unknown) => localStorage.setItem(`safu:${k}`, JSON.stringify(v)),
  };
  const settings = () => (ls.get('settings') ?? {}) as { backendUrl?: string; rpc?: Record<string, string> };
  let prompt = async () => false;
  const vault = browserVault({
    client: (chainId) => publicClient({ chainId, rpcUrl: settings().rpc?.[chainId] || defaults.rpcUrls[chainId] || undefined }),
    async relay(chainId) {
      const c = await apiClient(settings().backendUrl ?? defaults.backendUrl).chains().catch(() => []);
      return Array.isArray(c) ? c.find((x) => x.chainId === chainId)?.relay : undefined;
    },
    prompt: () => prompt(),
  });
  /** The extension signs when present, unless the user keeps a browser key. */
  const extActive = () => !!w.safu && (ls.get('pq-source') !== 'browser' || !vault.stored());
  return {
    kind: 'web',
    pq: {
      available: () => !!w.safu || isSecureContext,
      async account(interactive = false) {
        if (!extActive()) return vault.account();
        if (!w.safu || (!interactive && !ls.get('pq-connected'))) return null;
        const acc = (await w.safu.request({ method: 'pq_requestAccounts' })) as PqAccount | null;
        if (acc && !isAccount(acc)) throw new Error('Update the Haiti Safu extension');
        ls.set('pq-connected', !!acc);
        return acc;
      },
      async signSafeTx({ tx, ...req }) {
        if (!extActive()) return vault.sign({ tx, ...req });
        if (!w.safu) throw new Error('Haiti Safu extension not found');
        return (await w.safu.request({ method: 'pq_signSafeTx', params: [{ ...req, tx: safeTxToJson(tx) }] })) as Hex;
      },
      async signSafeMessage(req) {
        if (!extActive()) return vault.signMessage(req);
        throw new Error('The extension cannot sign messages yet: use the browser key');
      },
      async signRegistration(req) {
        if (!extActive()) return vault.signRegistration(req);
        if (!w.safu) throw new Error('Haiti Safu extension not found');
        return (await w.safu.request({ method: 'pq_signRegistration', params: [req] })) as Registration;
      },
    },
    wallet: () => found.get(ls.get('wallet') as string)?.provider ?? found.values().next().value?.provider ?? w.ethereum ?? null,
    wallets: () => [...found.values()].map(({ info }) => ({ id: info.rdns, name: info.name, icon: info.icon })),
    chooseWallet: (id) => ls.set('wallet', id),
    storage: { get: async (k) => ls.get(k), set: async (k, v) => ls.set(k, v) },
    keys: {
      ...vault,
      async save(words, password) {
        await vault.save(words, password);
        ls.set('pq-source', 'browser');
      },
    },
    extension: { present: () => !!w.safu, url: extensionUrl, active: extActive, use: (on) => ls.set('pq-source', on ? 'extension' : 'browser') },
    setUnlockPrompt: (ask) => void (prompt = ask),
    defaults,
  };
}
