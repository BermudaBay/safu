import { entropyToMnemonic, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Hex } from 'viem';
import { initSync, keyGen, legacyKeyGen, open, publicKeysOf, schemeKey, seal, seedToWords, wordsToSeed, type SealedSeed, type SealedSeedV1 } from '../src/index.ts';

initSync();
const seed = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const keys = { publicKey: keyGen(seed), legacyPublicKey: legacyKeyGen(seed) };
const sealedV1: SealedSeedV1 = {
  v: 1, kdf: 'PBKDF2-SHA256', iterations: 1000, salt: 'jwb1tugXAJU308tCkMsBkQ==', iv: 'RNii7U7nFy8OUWEO',
  ct: 'dwsQfF+5dJCdKx1UShKhInuBf6BI2lPBRRxAwogSJ5KECrBxqzSCbnRZJqw0IZFi', publicKey: '0xc0aa80527590e38b07b72a6c6806558e3e97b8c0c732d98eafb31e7e1bfab698',
};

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

test('one seed gives both public keys, and schemeKey picks the key of a scheme', async () => {
  assert.deepEqual(await publicKeysOf(seed), keys);
  assert.notEqual(keys.publicKey, keys.legacyPublicKey);
  assert.equal(schemeKey(keys, 'leanvm'), keys.publicKey);
  assert.equal(schemeKey(keys, 'legacy'), keys.legacyPublicKey);
});

test('seal binds both public keys as AAD, and open refuses a wrong password or any swapped key', async () => {
  const upper = { publicKey: keys.publicKey.toUpperCase().replace('0X', '0x') as Hex, legacyPublicKey: keys.legacyPublicKey.toUpperCase().replace('0X', '0x') as Hex };
  const rec = await seal(seed, upper, 'correct horse', 1000);
  assert.deepEqual({ v: rec.v, kdf: rec.kdf, iterations: rec.iterations, publicKey: rec.publicKey, legacyPublicKey: rec.legacyPublicKey },
    { v: 2, kdf: 'PBKDF2-SHA256', iterations: 1000, ...keys });
  assert.deepEqual(await open(rec, 'correct horse'), seed);
  await assert.rejects(open(rec, 'wrong'));
  const otherKeys = await publicKeysOf(new Uint8Array(32));
  await assert.rejects(open({ ...rec, publicKey: otherKeys.publicKey }, 'correct horse'));
  await assert.rejects(open({ ...rec, legacyPublicKey: otherKeys.legacyPublicKey }, 'correct horse'));
  await assert.rejects(open({ ...rec, publicKey: rec.legacyPublicKey, legacyPublicKey: rec.publicKey }, 'correct horse'));
  await assert.rejects(open({ ...rec, v: 1 } as unknown as SealedSeed, 'correct horse'));
  await assert.rejects(open({ ...rec, v: 3 } as unknown as SealedSeed, 'correct horse'), /unsupported keystore record/);
  await assert.rejects(open({ ...rec, kdf: 'scrypt' } as unknown as SealedSeed, 'correct horse'), /unsupported keystore record/);
});

test('a seed sealed by the earlier SDK still opens, and sealing it again binds both of its keys', async () => {
  assert.equal(sealedV1.publicKey, keys.legacyPublicKey);
  const opened = await open(sealedV1, 'correct horse');
  assert.deepEqual(opened, seed);
  await assert.rejects(open(sealedV1, 'wrong'));
  await assert.rejects(open({ ...sealedV1, publicKey: keys.publicKey }, 'correct horse'));
  await assert.rejects(open({ ...sealedV1, v: 2, legacyPublicKey: keys.legacyPublicKey } as unknown as SealedSeed, 'correct horse'));
  const resealed = await seal(opened, await publicKeysOf(opened), 'correct horse', 1000);
  assert.deepEqual({ v: resealed.v, publicKey: resealed.publicKey, legacyPublicKey: resealed.legacyPublicKey }, { v: 2, ...keys });
  assert.deepEqual(await open(resealed, 'correct horse'), seed);
});
