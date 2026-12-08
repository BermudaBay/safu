// Browser key (no extension): the SealedSeed in localStorage; while unlocked the key lives only in the SDK worker.
// Locks after 30 min idle, on page hide and when another tab changes the stored key. The app's Review screen is the confirmation.
import {
  checkSigningPolicy, init, isMultiSend, keyProofDigest, open as unseal, ownerAddress, ownerDigest, PolicyError, safeMessageHash, safeTxHash, seal,
  seedToWords, verify, wordsToSeed, WorkerSigner, type RelayInfo, type SealedSeed, type SealedSeedV2,
} from '@safu/sdk';
import type { Address, Hex, PublicClient } from 'viem';
import type { KeysApi, KeyState, PqAccount, SignSafeMessageRequest, SignSafeTxRequest } from '../platform.ts';
import { sameHex } from './utils.ts';

/** The sealed seed and its key's KeyProof: version 3, or version 2 as the previous app sealed it, used as it is. */
type VaultRecord = (SealedSeed | SealedSeedV2) & { proof: Hex };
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

function parseRecord(json: string | null): VaultRecord | undefined {
  try {
    const r = JSON.parse(json ?? 'null');
    return (r?.v === 2 || r?.v === 3) && typeof r.publicKey === 'string' && typeof r.proof === 'string' ? r : undefined;
  } catch {
    return undefined;
  }
}

const read = () => parseRecord(localStorage.getItem(KEY));

function need(): VaultRecord {
  const r = read();
  if (!r) throw new Error('No key');
  return r;
}

/** The stored public key; throws unless `owner` is its owner contract. */
function keyOf(owner: Address): Hex {
  const { publicKey } = need();
  if (!sameHex(owner, ownerAddress(publicKey))) throw new Error(`${owner} is not an owner of this key (${ownerAddress(publicKey)})`);
  return publicKey;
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

async function sealed(s: WorkerSigner, seed: Uint8Array, password: string): Promise<VaultRecord> {
  const digest = keyProofDigest(s.publicKey);
  const proof = await s.sign(digest);
  await selfCheck(s.publicKey, digest, proof);
  return { ...(await seal(seed, s.publicKey, password)), proof };
}

/** The browser key. */
export function browserVault(env: Env): BrowserVault {
  let signer: WorkerSigner | undefined;
  let seen = 0;
  const lock = () => {
    signer?.terminate();
    signer = undefined;
  };
  /** The worker, if it holds the stored key and has not idled out. */
  const live = () => {
    const rec = read();
    if (signer && Date.now() - seen > IDLE_MS) lock();
    return rec && signer && sameHex(signer.publicKey, rec.publicKey) ? signer : undefined;
  };
  const load = async (seed: Uint8Array, publicKey?: Hex) => {
    const s = await WorkerSigner.create(seed);
    if (publicKey && !sameHex(s.publicKey, publicKey)) {
      s.terminate();
      throw new Error('Key mismatch');
    }
    lock();
    signer = s;
    seen = Date.now();
    return s;
  };
  /** Signs in the worker and verifies; while locked it asks for the password. */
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
  addEventListener('storage', (e) => {
    if (e.key === KEY) lock();
  });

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
        localStorage.setItem(KEY, JSON.stringify(await sealed(await load(seed), seed, password)));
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
      } catch (e) {
        lock();
        throw e;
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
      const publicKey = keyOf(req.owner);
      if (req.tx.operation === 0 && isMultiSend(req.tx.to)) throw new PolicyError('a batch must be a delegatecall to MultiSend');
      await checkSigningPolicy(env.client(req.chainId), req.safe, req.tx, req.tx.gasPrice > 0n ? await env.relay(req.chainId) : undefined);
      return signDigest(publicKey, ownerDigest(req.owner, safeTxHash(req)));
    },
    async signMessage(req) {
      return signDigest(keyOf(req.owner), ownerDigest(req.owner, safeMessageHash(req)));
    },
  };
}
