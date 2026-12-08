import { entropyToMnemonic, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Hex } from 'viem';
import { initSync, keyGen, open, publicKeyOf, seal, seedToWords, wordsToSeed, type SealedSeed, type SealedSeedV2 } from '../src/index.ts';

initSync();
const seed = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const publicKey = keyGen(seed);
const sealedV1 = {
  v: 1, kdf: 'PBKDF2-SHA256', iterations: 1000, salt: 'jwb1tugXAJU308tCkMsBkQ==', iv: 'RNii7U7nFy8OUWEO',
  ct: 'dwsQfF+5dJCdKx1UShKhInuBf6BI2lPBRRxAwogSJ5KECrBxqzSCbnRZJqw0IZFi', publicKey: '0xc0aa80527590e38b07b72a6c6806558e3e97b8c0c732d98eafb31e7e1bfab698',
};
const sealedV2: SealedSeedV2 = {
  v: 2, kdf: 'PBKDF2-SHA256', iterations: 1000, salt: '5haa7DL+CAcSh1C+2st1SA==', iv: 'L6P95b8vLUOBJCrE',
  ct: 'yd0rOgI1RBpIe0uSilYEMGcekqK9EKKCzazhGe+7R53iFc+Oz9xIMXrG84EIXvXO', publicKey: '0x1b4018df89fcd1e863a1194597e633f4d78bcbabefb2a33996ece5eed2ffd527',
  legacyPublicKey: '0xc0aa80527590e38b07b72a6c6806558e3e97b8c0c732d98eafb31e7e1bfab698',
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

test('publicKeyOf gives the public key of a seed', async () => {
  assert.equal(await publicKeyOf(seed), publicKey);
  assert.notEqual(await publicKeyOf(new Uint8Array(32)), publicKey);
});

test('seal binds the public key as AAD, and open refuses a wrong password or a swapped key', async () => {
  const rec = await seal(seed, publicKey.toUpperCase().replace('0X', '0x') as Hex, 'correct horse', 1000);
  assert.deepEqual({ v: rec.v, kdf: rec.kdf, iterations: rec.iterations, publicKey: rec.publicKey }, { v: 3, kdf: 'PBKDF2-SHA256', iterations: 1000, publicKey });
  assert.deepEqual(await open(rec, 'correct horse'), seed);
  await assert.rejects(open(rec, 'wrong'));
  await assert.rejects(open({ ...rec, publicKey: await publicKeyOf(new Uint8Array(32)) }, 'correct horse'));
  await assert.rejects(open({ ...rec, v: 2, legacyPublicKey: publicKey }, 'correct horse'));
  await assert.rejects(open({ ...rec, v: 4 } as unknown as SealedSeed, 'correct horse'), /unsupported keystore record/);
  await assert.rejects(open({ ...rec, kdf: 'scrypt' } as unknown as SealedSeed, 'correct horse'), /unsupported keystore record/);
});

test('a v2 record still opens, and sealing its seed again binds the public key only', async () => {
  assert.equal(sealedV2.publicKey, publicKey);
  const opened = await open(sealedV2, 'correct horse');
  assert.deepEqual(opened, seed);
  await assert.rejects(open(sealedV2, 'wrong'));
  await assert.rejects(open({ ...sealedV2, publicKey: sealedV2.legacyPublicKey }, 'correct horse'));
  await assert.rejects(open({ ...sealedV2, legacyPublicKey: publicKey }, 'correct horse'));
  await assert.rejects(open({ ...sealedV2, v: 3 } as unknown as SealedSeed, 'correct horse'));
  const resealed = await seal(opened, await publicKeyOf(opened), 'correct horse', 1000);
  assert.deepEqual({ v: resealed.v, publicKey: resealed.publicKey }, { v: 3, publicKey });
  assert.equal('legacyPublicKey' in resealed, false);
  assert.deepEqual(await open(resealed, 'correct horse'), seed);
});

test('a v1 record is refused', async () => {
  await assert.rejects(open(sealedV1 as unknown as SealedSeed, 'correct horse'), /unsupported keystore record/);
});
