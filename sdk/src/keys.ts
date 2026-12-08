import { validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { concat, sha256, toBytes, type Hex } from 'viem';
import { safuScheme } from './deployments.ts';
import { init, keyGen, legacyKeyGen, type Scheme } from './lean-sphincs.ts';

/** One seed's public keys: `publicKey` (PK.seed ‖ PK.root) owns through Safu 2.0.5 owners, `legacyPublicKey` (root ‖ P) through earlier ones. */
export type AccountKeys = { publicKey: Hex; legacyPublicKey: Hex };

/** 32 bytes from the platform CSPRNG: the whole private key. Never derive it from an ECDSA key or signature. */
export function randomSeed(): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(32));
}

/** Both public keys of a seed (two key generations, ~110 ms). */
export async function publicKeysOf(seed: Uint8Array): Promise<AccountKeys> {
  await init();
  return { publicKey: keyGen(seed), legacyPublicKey: legacyKeyGen(seed) };
}

/** The account's key of `scheme`. */
export function schemeKey(keys: AccountKeys, scheme: Scheme): Hex {
  return scheme === safuScheme ? keys.publicKey : keys.legacyPublicKey;
}

// Backup: 25 words from the BIP-39 English list. Words 1-24 carry the seed and the BIP-39 checksum byte inverted, so
// they are never a valid wallet phrase (nor is a wallet phrase ever a backup); word 25 is 11 bits of
// sha256(tag ‖ seed), a domain tag and extra typo check.
const BACKUP_TAG = toBytes('safu/backup/v1');
const INDEX = new Map(wordlist.map((w, i) => [w, i]));
const tagWord = (seed: Uint8Array) => {
  const h = sha256(concat([BACKUP_TAG, seed]), 'bytes');
  return wordlist[((h[0] << 3) | (h[1] >> 5)) & 0x7ff];
};
const checkByte = (seed: Uint8Array) => sha256(seed, 'bytes')[0] ^ 0xff;

/** The 25-word backup of a seed. Not a wallet seed phrase. */
export function seedToWords(seed: Uint8Array): string {
  if (seed.length !== 32) throw new TypeError('seed: expected 32 bytes');
  const bytes = new Uint8Array(33);
  bytes.set(seed);
  bytes[32] = checkByte(seed);
  const words: string[] = [];
  for (let i = 0; i < 24; i++) {
    let v = 0;
    for (let b = i * 11; b < i * 11 + 11; b++) v = (v << 1) | ((bytes[b >> 3] >> (7 - (b & 7))) & 1);
    words.push(wordlist[v]);
  }
  bytes.fill(0);
  return `${words.join(' ')} ${tagWord(seed)}`;
}

export function wordsToSeed(words: string): Uint8Array<ArrayBuffer> {
  const w = words.trim().toLowerCase().split(/\s+/);
  const wallet = new TypeError('This is a wallet seed phrase, not a safu backup');
  if ([12, 15, 18, 21, 24].includes(w.length)) throw wallet;
  if (w.length !== 25) throw new TypeError('expected 25 words');
  const bytes = new Uint8Array(33);
  for (let i = 0; i < 24; i++) {
    const v = INDEX.get(w[i]);
    if (v === undefined) throw new TypeError(`word ${i + 1} is not in the word list`);
    for (let b = 0; b < 11; b++) if ((v >> (10 - b)) & 1) bytes[(i * 11 + b) >> 3] |= 0x80 >> ((i * 11 + b) & 7);
  }
  const seed = bytes.slice(0, 32);
  const ok = bytes[32] === checkByte(seed) && tagWord(seed) === w[24];
  bytes.fill(0);
  if (ok) return seed;
  seed.fill(0);
  if (validateMnemonic(w.slice(0, 24).join(' '), wordlist)) throw wallet;
  throw new TypeError('not a safu backup: check the words');
}

/** A seed sealed by an earlier SDK, its AAD binding `publicKey`, the legacy key: it still opens, and sealing the seed again gives a SealedSeed. */
export type SealedSeedV1 = { v: 1; kdf: 'PBKDF2-SHA256'; iterations: number; salt: string; iv: string; ct: string; publicKey: Hex };
/** A seed sealed with PBKDF2-SHA256 and AES-256-GCM, its AAD binding both public keys. */
export type SealedSeed = { v: 2; kdf: 'PBKDF2-SHA256'; iterations: number; salt: string; iv: string; ct: string } & AccountKeys;

const enc = new TextEncoder();
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const aad = (rec: SealedSeed | SealedSeedV1) =>
  enc.encode(rec.v === 1 ? `safu/leansphincs-seed/v1:${rec.publicKey}` : `safu/leansphincs-seed/v2:${rec.publicKey}:${rec.legacyPublicKey}`);

async function kek(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number, usage: KeyUsage) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, { name: 'AES-GCM', length: 256 }, false, [usage]);
}

/** PBKDF2-SHA256 (600k) -> AES-256-GCM; both public keys of the seed are bound as AAD. */
export async function seal(seed: Uint8Array, keys: AccountKeys, password: string, iterations = 600_000): Promise<SealedSeed> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const rec: SealedSeed = {
    v: 2, kdf: 'PBKDF2-SHA256', iterations, salt: b64(salt), iv: b64(iv), ct: '',
    publicKey: keys.publicKey.toLowerCase() as Hex, legacyPublicKey: keys.legacyPublicKey.toLowerCase() as Hex,
  };
  const key = await kek(password, salt, iterations, 'encrypt');
  const pt = Uint8Array.from(seed);
  try {
    rec.ct = b64(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(rec) }, key, pt)));
  } finally {
    pt.fill(0);
  }
  return rec;
}

/** The seed of a SealedSeed or SealedSeedV1; throws on a wrong password or any tampering, including a swapped public key. */
export async function open(rec: SealedSeed | SealedSeedV1, password: string): Promise<Uint8Array<ArrayBuffer>> {
  if ((rec.v !== 1 && rec.v !== 2) || rec.kdf !== 'PBKDF2-SHA256') throw new Error('unsupported keystore record');
  const key = await kek(password, unb64(rec.salt), rec.iterations, 'decrypt');
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(rec.iv), additionalData: aad(rec) }, key, unb64(rec.ct));
  return new Uint8Array(pt);
}
