import { entropyToMnemonic, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { concat, decodeAbiParameters, keccak256, pad, stringToHex, zeroAddress, type Hex } from 'viem';
import {
  deployments, earlierDeployments, initSync, keyGen, keyOwners, keyProofDigest, keyWords, LocalSigner, open, ownerAddress, ownerDigest, ownerFactories,
  safeMessageHash, safeTxHash, seal, seedToWords, Signer, toSafeTx, verify, wordsToSeed,
} from '../src/index.ts';

initSync();
const WASM_DIR = fileURLToPath(new URL('../wasm/', import.meta.url));
const CLI = `${WASM_DIR}target-cli/release/leansphincs-layered`;
const seed = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const seedHex = `0x${Buffer.from(seed).toString('hex')}` as Hex;
const msg = keccak256(stringToHex('safu'));

function cli(...args: string[]): string {
  if (!existsSync(CLI)) {
    execFileSync('cargo', ['build', '--release', '--locked', '--manifest-path', 'leansphincs/Cargo.toml'], {
      cwd: WASM_DIR, env: { ...process.env, CARGO_TARGET_DIR: `${WASM_DIR}target-cli` }, stdio: 'ignore',
    });
  }
  return execFileSync(CLI, args, { encoding: 'utf8' }).trim();
}

test('WASM signature equals the Rust CLI signature', () => {
  const signer = new Signer(seed);
  const [pkSeed, pkRoot, sig] = decodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'bytes' }], cli('sign', seedHex, msg) as Hex);
  assert.equal(signer.sign(msg), sig);
  assert.equal(signer.publicKey, cli('keygen', seedHex));
  assert.equal(keyGen(seed), signer.publicKey);
  assert.deepEqual(keyWords(signer.publicKey), { pkSeed, pkRoot });
  assert.equal(verify(signer.publicKey, msg, sig), true);
  assert.equal(verify(signer.publicKey, keccak256(msg), sig), false);
  signer.dispose();
});

test('ownerDigest binds the signature to the owner', () => {
  const owner = '0x1111111111111111111111111111111111111111';
  assert.equal(ownerDigest(owner, msg), keccak256(concat([pad(owner), msg])));
  const s = new LocalSigner(seed);
  const tx = toSafeTx({ to: zeroAddress, value: 1n, data: '0x', operation: 0 }, 7n);
  const safe = '0x2222222222222222222222222222222222222222';
  const { owner: o, signature } = s.signSafeTx({ chainId: 1, safe, tx });
  assert.equal(o, s.owner);
  assert.equal(verify(s.publicKey, ownerDigest(s.owner, safeTxHash({ chainId: 1, safe, tx })), signature), true);
  assert.equal(verify(s.publicKey, ownerDigest(safe, safeTxHash({ chainId: 1, safe, tx })), signature), false);
  assert.equal(verify(s.publicKey, keyProofDigest(s.publicKey), s.keyProof()), true);
  const m = s.signSafeMessage({ chainId: 1, safe, hash: msg });
  assert.equal(verify(s.publicKey, ownerDigest(s.owner, safeMessageHash({ chainId: 1, safe, hash: msg })), m.signature), true);
  assert.equal(verify(s.publicKey, ownerDigest(s.owner, safeMessageHash({ chainId: 100, safe, hash: msg })), m.signature), false);
  s.dispose();
});

test("a key signs as its owner under an earlier owner factory, and only as the key's owners", () => {
  const s = new LocalSigner(seed);
  const earlier = earlierDeployments[earlierDeployments.length - 1].factory;
  const first = earlierDeployments[0].factory;
  assert.deepEqual(ownerFactories, [deployments.SafuOwnerFactory, first, earlier]);
  const old = ownerAddress(s.publicKey, earlier);
  assert.notEqual(old, s.owner);
  assert.deepEqual(keyOwners(s.publicKey), [s.owner, ownerAddress(s.publicKey, first), old]);
  const tx = toSafeTx({ to: zeroAddress, value: 1n, data: '0x', operation: 0 }, 0n);
  const safe = '0x2222222222222222222222222222222222222222';
  const { owner, signature } = s.signSafeTx({ chainId: 100, safe, tx, owner: old });
  assert.equal(owner, old);
  assert.equal(verify(s.publicKey, ownerDigest(old, safeTxHash({ chainId: 100, safe, tx })), signature), true);
  assert.equal(verify(s.publicKey, ownerDigest(s.owner, safeTxHash({ chainId: 100, safe, tx })), signature), false);
  assert.throws(() => s.signSafeTx({ chainId: 100, safe, tx, owner: safe }), /not an owner of this key/);
  assert.throws(() => s.signSafeMessage({ chainId: 100, safe, hash: msg, owner: ownerAddress(keyGen(seed.map((b) => b ^ 1)), earlier) }), /not an owner/);
  // A key proof made under the earlier factory binds the earlier owner.
  assert.notEqual(keyProofDigest(s.publicKey, old), keyProofDigest(s.publicKey));
  s.dispose();
});

test('25-word backup round trip; wallet phrases and bad tags are refused', () => {
  const words = seedToWords(seed);
  const w = words.split(' ');
  assert.equal(w.length, 25);
  assert.deepEqual(wordsToSeed(`  ${words.toUpperCase()}\n`), seed);
  assert.throws(() => wordsToSeed(w.slice(0, 24).join(' ')), /wallet seed phrase/);
  assert.equal(validateMnemonic(w.slice(0, 24).join(' '), wordlist), false);
  const phrase = entropyToMnemonic(seed, wordlist);
  assert.throws(() => wordsToSeed(`${phrase} ${w[24]}`), /wallet seed phrase/);
  for (let i = 0; i < 20; i++) {
    const s = crypto.getRandomValues(new Uint8Array(32));
    assert.deepEqual(wordsToSeed(seedToWords(s)), s);
  }
  const typo = [...w];
  typo[3] = typo[3] === 'abandon' ? 'ability' : 'abandon';
  assert.throws(() => wordsToSeed(typo.join(' ')));
  const tag = [...w];
  tag[24] = tag[24] === 'zoo' ? 'zero' : 'zoo';
  assert.throws(() => wordsToSeed(tag.join(' ')), /not a safu backup/);
});

test('seal / open round trip', async () => {
  const pk = keyGen(seed);
  const rec = await seal(seed, pk, 'correct horse');
  assert.deepEqual(await open(rec, 'correct horse'), seed);
  await assert.rejects(open(rec, 'wrong'));
  await assert.rejects(open({ ...rec, publicKey: keyGen(new Uint8Array(32)) }, 'correct horse'));
});
