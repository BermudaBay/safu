// Browser key (no extension): the SealedSeed in localStorage; while unlocked the key lives only in the SDK worker.
// Locks after 30 min idle, on page hide and when another tab changes the stored key. The app's Review screen is the confirmation.
import {
  checkSigningPolicy, getSafe, init, isMultiSend, keyOwnerOf, keyProofDigest, open as unseal, ownerAddress, ownerDigest, ownerKey, PolicyError, registrationHash,
  safeMessageHash, safeTxHash, safuScheme, seal, sealedN16Key, seedToWords, verifyWith, wordsToSeed, WorkerSigner, type AccountKeys, type Registration,
  type RelayInfo, type Scheme, type SealedSeed, type SealedSeedV2, type SealedSeedV3,
} from '@safu/sdk';
import type { Address, Hex, PublicClient } from 'viem';
import type { KeysApi, KeyState, PqAccount, SignRegistrationRequest, SignSafeMessageRequest, SignSafeTxRequest } from '../platform.ts';
import { sameHex } from './utils.ts';

/** The sealed seed (version 4, both keys) and its n18 key's KeyProof. */
type VaultRecord = SealedSeed & { proof: Hex };
/** Also a record an earlier app sealed: version 3 (Safu 2.0.5) or 2, of the n16 key, its KeyProof one Safu 2.0.6 does not take. */
type StoredRecord = VaultRecord | ((SealedSeedV3 | SealedSeedV2) & { proof: Hex });
type SigningKey = { scheme: Scheme; publicKey: Hex };
export type BrowserVault = KeysApi & {
  /** Whether a key is stored, sealed by this app or an earlier one. */
  stored(): boolean;
  /** The public account, also while locked; null without a key or before a key sealed by an earlier app is first unlocked. */
  account(): PqAccount | null;
  sign(req: SignSafeTxRequest): Promise<Hex>;
  signMessage(req: SignSafeMessageRequest): Promise<Hex>;
  /** Reads the Safe on chain; only for a Safu 2.0.5 Safe the n16 key's owner owns, and only while unlocked. */
  signRegistration(req: SignRegistrationRequest): Promise<Registration>;
};
type Env = {
  client(chainId: number): PublicClient;
  relay(chainId: number): Promise<RelayInfo | undefined>;
  /** Asks for the password; true once unlocked. */
  prompt(): Promise<boolean>;
};

const KEY = 'safu:vault';
export const IDLE_MS = 30 * 60_000;

function parseRecord(json: string | null): StoredRecord | undefined {
  try {
    const r = JSON.parse(json ?? 'null');
    const keys = r?.v === 4 || r?.v === 2 ? typeof r.publicKey === 'string' && typeof r.legacyPublicKey === 'string' : r?.v === 3 && typeof r.publicKey === 'string';
    return keys && typeof r.proof === 'string' ? r : undefined;
  } catch {
    return undefined;
  }
}

const read = () => parseRecord(localStorage.getItem(KEY));
const current = (): VaultRecord | undefined => {
  const r = read();
  return r?.v === 4 ? r : undefined;
};

function need(): StoredRecord {
  const r = read();
  if (!r) throw new Error('No key');
  return r;
}

function keysOf(): AccountKeys {
  const r = current();
  if (!r) throw new Error(read() ? 'Key locked' : 'No key');
  return { publicKey: r.publicKey, legacyPublicKey: r.legacyPublicKey };
}

/** The key that signs as `owner` and its scheme; throws unless `owner` is one of the account's owner addresses. */
function signingKey(keys: AccountKeys, owner: Address): SigningKey {
  const key = ownerKey(owner, keys);
  if (!key) throw new Error(`${owner} is not an owner of this key (${ownerAddress(keys.publicKey)})`);
  return key;
}

async function selfCheck({ scheme, publicKey }: SigningKey, digest: Hex, signature: Hex) {
  await init();
  if (!verifyWith(scheme, publicKey, digest, signature)) throw new Error('signature self-check failed');
}

async function opened(rec: StoredRecord, password: string): Promise<Uint8Array> {
  try {
    return await unseal(rec, password);
  } catch (e) {
    throw e instanceof DOMException ? new Error('Wrong password') : e;
  }
}

async function sealed(s: WorkerSigner, seed: Uint8Array, password: string): Promise<VaultRecord> {
  const keys = { publicKey: s.publicKey, legacyPublicKey: s.legacyPublicKey };
  const key: SigningKey = { scheme: safuScheme, publicKey: keys.publicKey };
  const digest = keyProofDigest(keys.publicKey);
  const proof = await s.sign(digest, key.scheme);
  await selfCheck(key, digest, proof);
  return { ...(await seal(seed, keys, password)), proof };
}

/** The browser key; a key sealed by an earlier app is checked against the n16 key its record binds and sealed again as version 4 at its first unlock. */
export function browserVault(env: Env): BrowserVault {
  let signer: WorkerSigner | undefined;
  let seen = 0;
  const lock = () => {
    signer?.terminate();
    signer = undefined;
  };
  /** The worker, if it holds the stored key and has not idled out. */
  const live = () => {
    const rec = current();
    if (signer && Date.now() - seen > IDLE_MS) lock();
    return rec && signer && sameHex(signer.publicKey, rec.publicKey) && sameHex(signer.legacyPublicKey, rec.legacyPublicKey) ? signer : undefined;
  };
  const load = async (seed: Uint8Array, expect: Partial<AccountKeys>) => {
    const s = await WorkerSigner.create(seed);
    if ((expect.publicKey && !sameHex(s.publicKey, expect.publicKey)) || (expect.legacyPublicKey && !sameHex(s.legacyPublicKey, expect.legacyPublicKey))) {
      s.terminate();
      throw new Error('Key mismatch');
    }
    lock();
    signer = s;
    seen = Date.now();
    return s;
  };
  /** Signs in the worker and verifies; while locked it asks for the password only if `ask`. */
  const signDigest = async (key: SigningKey, digest: Hex, ask: boolean) => {
    let s = live();
    if (!s && ask && (await env.prompt())) s = live();
    if (!s) throw new Error('Key locked');
    const signature = await s.sign(digest, key.scheme);
    await selfCheck(key, digest, signature);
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
      if (!rec) return { status: 'none' };
      return rec.v === 4 ? { status: live() ? 'unlocked' : 'locked', publicKey: rec.publicKey } : { status: 'locked' };
    },
    async save(words, password) {
      if (read()) throw new Error('A key already exists. Erase it first.');
      if (password.length < 8) throw new Error('Password too short');
      const seed = wordsToSeed(words);
      try {
        localStorage.setItem(KEY, JSON.stringify(await sealed(await load(seed, {}), seed, password)));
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
        if (rec.v === 4) {
          await load(seed, rec);
          return;
        }
        const next = await sealed(await load(seed, { legacyPublicKey: sealedN16Key(rec) }), seed, password);
        localStorage.setItem(KEY, JSON.stringify(next));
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
    stored: () => !!read(),
    account() {
      const rec = current();
      return rec ? { publicKey: rec.publicKey, legacyPublicKey: rec.legacyPublicKey, owner: ownerAddress(rec.publicKey), proof: rec.proof } : null;
    },
    /** Recomputes the hashes, applies the signing policy, unlocks if needed, signs with the owner's scheme in the worker and verifies. */
    async sign(req) {
      const key = signingKey(keysOf(), req.owner);
      if (req.tx.operation === 0 && isMultiSend(req.tx.to)) throw new PolicyError('a batch must be a delegatecall to MultiSend');
      await checkSigningPolicy(env.client(req.chainId), req.safe, req.tx, req.tx.gasPrice > 0n ? await env.relay(req.chainId) : undefined);
      return signDigest(key, ownerDigest(req.owner, safeTxHash(req), key.scheme), true);
    },
    async signMessage(req) {
      const key = signingKey(keysOf(), req.owner);
      return signDigest(key, ownerDigest(req.owner, safeMessageHash(req), key.scheme), true);
    },
    async signRegistration({ chainId, safe }) {
      const keys = keysOf();
      if (!live()) throw new Error('Key locked');
      const info = await getSafe(env.client(chainId), safe);
      const owner = info.rekey ? keyOwnerOf(info, keys) : undefined;
      if (!owner) throw new Error('Your key is not an owner of this Safe');
      const key = signingKey(keys, owner);
      const digest = ownerDigest(owner, registrationHash({ chainId, safe, publicKey: keys.publicKey }), key.scheme);
      return { safe, publicKey: keys.publicKey, signer: owner, signature: await signDigest(key, digest, false) };
    },
  };
}
