// Browser key (no extension): the SealedSeed in localStorage; while unlocked the key lives only in the SDK worker.
// Locks after 30 min idle and on page hide. The app's Review screen is the confirmation.
import {
  checkSigningPolicy, init, isMultiSend, keyOwners, keyProofDigest, open as unseal, ownerAddress, ownerDigest, PolicyError, safeMessageHash, safeTxHash, seal, seedToWords,
  verify, wordsToSeed, WorkerSigner, type RelayInfo, type SealedSeed,
} from '@safu/sdk';
import { isAddressEqual, type Address, type Hex, type PublicClient } from 'viem';
import type { KeysApi, KeyState, PqAccount, SignSafeMessageRequest, SignSafeTxRequest } from '../platform.ts';

type VaultRecord = SealedSeed & { proof: Hex };
export type BrowserVault = KeysApi & {
  /** The public account, also while locked; null without a key. */
  account(): PqAccount | null;
  sign(req: SignSafeTxRequest): Promise<Hex>;
  signMessage(req: SignSafeMessageRequest): Promise<Hex>;
};
type Env = {
  client(chainId: number): PublicClient;
  relay(chainId: number): Promise<RelayInfo | undefined>;
  /** Asks for the password; true once unlocked. */
  prompt(): Promise<boolean>;
};

const KEY = 'safu:vault';
export const IDLE_MS = 30 * 60_000;

function read(): VaultRecord | undefined {
  try {
    const r = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    return r?.v === 1 && typeof r.publicKey === 'string' && typeof r.proof === 'string' ? r : undefined;
  } catch {
    return undefined;
  }
}

function need(): VaultRecord {
  const r = read();
  if (!r) throw new Error('No key');
  return r;
}

async function selfCheck(publicKey: Hex, digest: Hex, signature: Hex) {
  await init();
  if (!verify(publicKey, digest, signature)) throw new Error('signature self-check failed');
}

async function opened(rec: VaultRecord, password: string): Promise<Uint8Array> {
  try {
    return await unseal(rec, password);
  } catch (e) {
    throw e instanceof DOMException ? new Error('Wrong password') : e;
  }
}

export function browserVault(env: Env): BrowserVault {
  let signer: WorkerSigner | undefined;
  let seen = 0;
  const lock = () => {
    signer?.terminate();
    signer = undefined;
  };
  /** The record, if the worker holds its key and has not idled out. */
  const live = () => {
    const rec = read();
    if (signer && Date.now() - seen > IDLE_MS) lock();
    return rec && signer && signer.publicKey.toLowerCase() === rec.publicKey.toLowerCase() ? signer : undefined;
  };
  const load = async (seed: Uint8Array, publicKey?: Hex) => {
    const s = await WorkerSigner.create(seed);
    if (publicKey && s.publicKey.toLowerCase() !== publicKey.toLowerCase()) {
      s.terminate();
      throw new Error('Key mismatch');
    }
    lock();
    signer = s;
    seen = Date.now();
    return s;
  };
  /** Unlocks if needed, signs in the worker and verifies. */
  const signDigest = async (publicKey: Hex, digest: Hex) => {
    let s = live();
    if (!s && (await env.prompt())) s = live();
    if (!s) throw new Error('Key locked');
    const signature = await s.sign(digest);
    await selfCheck(publicKey, digest, signature);
    seen = Date.now();
    return signature;
  };
  setInterval(live, 60_000);
  addEventListener('pagehide', lock);

  return {
    async state(): Promise<KeyState> {
      const rec = read();
      return rec ? { status: live() ? 'unlocked' : 'locked', publicKey: rec.publicKey } : { status: 'none' };
    },
    async save(words, password) {
      if (read()) throw new Error('A key already exists. Erase it first.');
      if (password.length < 8) throw new Error('Password too short');
      const seed = wordsToSeed(words);
      try {
        const s = await load(seed);
        const publicKey = s.publicKey.toLowerCase() as Hex;
        const digest = keyProofDigest(publicKey);
        const proof = await s.sign(digest);
        await selfCheck(publicKey, digest, proof);
        const rec: VaultRecord = { ...(await seal(seed, publicKey, password)), proof };
        localStorage.setItem(KEY, JSON.stringify(rec));
      } catch (e) {
        lock();
        throw e;
      } finally {
        seed.fill(0);
      }
    },
    async unlock(password) {
      const rec = need();
      const seed = await opened(rec, password);
      try {
        await load(seed, rec.publicKey);
      } finally {
        seed.fill(0);
      }
    },
    async lock() {
      lock();
    },
    async backup(password) {
      const seed = await opened(need(), password);
      try {
        return seedToWords(seed);
      } finally {
        seed.fill(0);
      }
    },
    async erase() {
      localStorage.removeItem(KEY);
      lock();
    },
    account() {
      const rec = read();
      return rec ? { publicKey: rec.publicKey, owner: ownerAddress(rec.publicKey), proof: rec.proof } : null;
    },
    /** Recomputes the hashes, applies the signing policy, unlocks if needed, signs in the worker and verifies. */
    async sign(req) {
      const { publicKey } = need();
      const owner = ownerOfKey(publicKey, req.owner);
      if (req.tx.operation === 0 && isMultiSend(req.tx.to)) throw new PolicyError('a batch must be a delegatecall to MultiSend');
      await checkSigningPolicy(env.client(req.chainId), req.safe, req.tx, req.tx.gasPrice > 0n ? await env.relay(req.chainId) : undefined);
      return signDigest(publicKey, ownerDigest(owner, safeTxHash(req)));
    },
    async signMessage(req) {
      const { publicKey } = need();
      const owner = ownerOfKey(publicKey, req.owner);
      return signDigest(publicKey, ownerDigest(owner, safeMessageHash(req)));
    },
  };
}

/** `owner` if it is one of the key's owner addresses (a Safe on an earlier deployment keeps an earlier one). */
function ownerOfKey(publicKey: Hex, owner: Address): Address {
  if (!keyOwners(publicKey).some((o) => isAddressEqual(o, owner))) throw new Error(`${owner} is not an owner of this key (${ownerAddress(publicKey)})`);
  return owner;
}
