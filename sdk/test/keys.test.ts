import { entropyToMnemonic, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Hex } from 'viem';
import {
  initSync, keyGen, keyGenN16, open, publicKeysOf, schemeKey, seal, sealedN16Key, seedToWords, wordsToSeed, type SealedSeed, type SealedSeedV2,
  type SealedSeedV3,
} from '../src/index.ts';

initSync();
const seed = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const keys = { publicKey: keyGen(seed), legacyPublicKey: keyGenN16(seed) };
const sealedV1 = {
  v: 1, kdf: 'PBKDF2-SHA256', iterations: 1000, salt: 'jwb1tugXAJU308tCkMsBkQ==', iv: 'RNii7U7nFy8OUWEO',
  ct: 'dwsQfF+5dJCdKx1UShKhInuBf6BI2lPBRRxAwogSJ5KECrBxqzSCbnRZJqw0IZFi', publicKey: '0xc0aa80527590e38b07b72a6c6806558e3e97b8c0c732d98eafb31e7e1bfab698',
};
/** Sealed before Safu 2.0.5: the n16 key and the EthLib key. */
const sealedV2: SealedSeedV2 = {
  v: 2, kdf: 'PBKDF2-SHA256', iterations: 1000, salt: '5haa7DL+CAcSh1C+2st1SA==', iv: 'L6P95b8vLUOBJCrE',
  ct: 'yd0rOgI1RBpIe0uSilYEMGcekqK9EKKCzazhGe+7R53iFc+Oz9xIMXrG84EIXvXO', publicKey: '0x1b4018df89fcd1e863a1194597e633f4d78bcbabefb2a33996ece5eed2ffd527',
  legacyPublicKey: '0xc0aa80527590e38b07b72a6c6806558e3e97b8c0c732d98eafb31e7e1bfab698',
};
/** Sealed for Safu 2.0.5: the n16 key only. */
const sealedV3: SealedSeedV3 = {
  v: 3, kdf: 'PBKDF2-SHA256', iterations: 1000, salt: 'Klk0ah9nP5OLy6ym5JbHng==', iv: 'eoTD5Tjj8S5XCR+d',
  ct: 'dAUdCYDn/SGBMaamYzKYBiDcT0l/T76ZcDd7jqwW+ic5uzKyaUkDGXhIvTC2WfYj', publicKey: '0x1b4018df89fcd1e863a1194597e633f4d78bcbabefb2a33996ece5eed2ffd527',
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

test('publicKeysOf gives both keys of a seed: n18 (36 bytes) and n16 (32 bytes)', async () => {
  assert.deepEqual(await publicKeysOf(seed), keys);
  assert.equal((keys.publicKey.length - 2) / 2, 36);
  assert.equal(keys.legacyPublicKey, sealedV2.publicKey);
  assert.equal(schemeKey(keys, 'n18'), keys.publicKey);
  assert.equal(schemeKey(keys, 'n16'), keys.legacyPublicKey);
  assert.notDeepEqual(await publicKeysOf(new Uint8Array(32)), keys);
});

test('seal binds both keys as AAD, and open refuses a wrong password or a swapped key', async () => {
  const upper = (h: Hex) => h.toUpperCase().replace('0X', '0x') as Hex;
  const rec = await seal(seed, { publicKey: upper(keys.publicKey), legacyPublicKey: upper(keys.legacyPublicKey) }, 'correct horse', 1000);
  assert.deepEqual({ v: rec.v, kdf: rec.kdf, iterations: rec.iterations, publicKey: rec.publicKey, legacyPublicKey: rec.legacyPublicKey }, {
    v: 4, kdf: 'PBKDF2-SHA256', iterations: 1000, ...keys,
  });
  assert.equal(sealedN16Key(rec), keys.legacyPublicKey);
  assert.deepEqual(await open(rec, 'correct horse'), seed);
  await assert.rejects(open(rec, 'wrong'));
  const other = await publicKeysOf(new Uint8Array(32));
  await assert.rejects(open({ ...rec, publicKey: other.publicKey }, 'correct horse'));
  await assert.rejects(open({ ...rec, legacyPublicKey: other.legacyPublicKey }, 'correct horse'));
  await assert.rejects(open({ ...rec, publicKey: keys.legacyPublicKey, legacyPublicKey: keys.publicKey }, 'correct horse'));
  await assert.rejects(open({ ...rec, v: 3 } as unknown as SealedSeed, 'correct horse'));
  await assert.rejects(open({ ...rec, v: 5 } as unknown as SealedSeed, 'correct horse'), /unsupported keystore record/);
  await assert.rejects(open({ ...rec, kdf: 'scrypt' } as unknown as SealedSeed, 'correct horse'), /unsupported keystore record/);
});

for (const [name, record] of [['v3', sealedV3], ['v2', sealedV2]] as const) {
  test(`a ${name} record still opens, binds the n16 key, and sealing its seed again gives a v4 record`, async () => {
    assert.equal(sealedN16Key(record), keys.legacyPublicKey);
    const opened = await open(record, 'correct horse');
    assert.deepEqual(opened, seed);
    await assert.rejects(open(record, 'wrong'));
    await assert.rejects(open({ ...record, publicKey: keys.publicKey }, 'correct horse'));
    await assert.rejects(open({ ...record, v: 4, legacyPublicKey: keys.legacyPublicKey } as SealedSeed, 'correct horse'));
    const resealed = await seal(opened, await publicKeysOf(opened), 'correct horse', 1000);
    assert.deepEqual({ v: resealed.v, publicKey: resealed.publicKey, legacyPublicKey: resealed.legacyPublicKey }, { v: 4, ...keys });
    assert.deepEqual(await open(resealed, 'correct horse'), seed);
  });
}

test('a v2 record with its keys swapped is refused', async () => {
  await assert.rejects(open({ ...sealedV2, publicKey: sealedV2.legacyPublicKey, legacyPublicKey: sealedV2.publicKey }, 'correct horse'));
});

test('a v1 record is refused', async () => {
  await assert.rejects(open(sealedV1 as unknown as SealedSeed, 'correct horse'), /unsupported keystore record/);
});
