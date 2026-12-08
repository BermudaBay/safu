import assert from 'node:assert/strict';
import { test } from 'node:test';
import { concat, encodeAbiParameters, getContractAddress, keccak256, pad, stringToHex, zeroAddress, zeroHash, type Address, type Hex } from 'viem';
import {
  creationCode, deployments, earlierDeployments, factoryScheme, initSync, keyGen, keyOwners, keyProofDigest, legacyKeyGen, legacyVerify, LocalSigner, ownerAddress,
  ownerDigest, ownerFactories, ownerKey, registrationHash, safeMessageHash, safeTxHash, safuScheme, Signer, toSafeTx, verify, type Scheme,
} from '../src/index.ts';
import { Signer as WasmSigner } from '../src/wasm/lean_sphincs_signer.js';

initSync();
const seed = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const other = seed.map((b) => b ^ 1);
const msg = keccak256(stringToHex('safu'));
const SAFE: Address = '0x2222222222222222222222222222222222222222';
const FACTORY_200: Address = '0x7721d84A589eA0587D7139Ea99d034e2a0BF7359';
const FACTORY_203: Address = '0xe65c2c0a34333606e3389BC2Db03D07f6FC8c701';
const FACTORY_204: Address = '0x365E56bA2709d63c87541AD59bc40c0C0E1A1FAa';
const tx = toSafeTx({ to: zeroAddress, value: 1n, data: '0x', operation: 0 }, 7n);

function create2Owner(factory: Address, verifier: Address, code: Hex, publicKey: Hex): Address {
  const args = encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [verifier, publicKey]);
  return getContractAddress({ opcode: 'CREATE2', from: factory, salt: zeroHash, bytecode: concat([code, args]) });
}

test('earlier deployments carry the legacy scheme, Safu 2.0.5 the leanVM one', () => {
  assert.equal(safuScheme, 'leanvm');
  assert.deepEqual(earlierDeployments.map((d) => [d.name, d.version, d.scheme]), [
    ['SafePQ', '1.5.0', 'legacy'], ['Safu', '2.0.0', 'legacy'], ['Safu', '2.0.1', 'legacy'], ['Safu', '2.0.2', 'legacy'], ['Safu', '2.0.3', 'legacy'], ['Safu', '2.0.4', 'legacy'],
  ]);
  assert.deepEqual(earlierDeployments[5], {
    name: 'Safu', version: '2.0.4', singleton: '0x8a9730cf19808ab004759F6f14139C87b48C40DA', migration: '0xd76761422A02958848370e17664a1e1ccA884046',
    factory: FACTORY_204, verifier: '0x97440A65BAb301038c26c5A94a4762693145091a', scheme: 'legacy', offchainMessages: true,
  });
  assert.deepEqual(ownerFactories, [deployments.SafuOwnerFactory, FACTORY_200, FACTORY_203, FACTORY_204]);
  assert.deepEqual(ownerFactories.map(factoryScheme), ['leanvm', 'legacy', 'legacy', 'legacy']);
  assert.throws(() => factoryScheme(SAFE), /Unknown owner factory/);
});

test("an owner address is the CREATE2 address of its factory's SafuOwner: Safu 2.0.5's for the current factory, the frozen legacy one for earlier factories", () => {
  assert.equal(keccak256(creationCode.SafuOwner), '0xb59d91ee1d28f79cfc74a1d52f27247acb7ebb748fd4b9e8c70ea06c2e56d6e2');
  assert.equal(keccak256(creationCode.LegacySafuOwner), '0x79c0aa08b298fdb712400909abd84a71a489e8a913184e1344d2a15ff055daa9');
  const publicKey = keyGen(seed);
  const legacyPublicKey = legacyKeyGen(seed);
  assert.equal(ownerAddress(publicKey), create2Owner(deployments.SafuOwnerFactory, deployments.LeanSphincsVerifier, creationCode.SafuOwner, publicKey));
  for (const d of earlierDeployments) {
    assert.equal(ownerAddress(legacyPublicKey, d.factory), create2Owner(d.factory, d.verifier, creationCode.LegacySafuOwner, legacyPublicKey));
  }
  assert.throws(() => ownerAddress(publicKey, SAFE), /Unknown owner factory/);
});

test('keyOwners lists the owners of a key under the factories of its scheme only', () => {
  const publicKey = keyGen(seed);
  assert.deepEqual(keyOwners(publicKey, 'leanvm'), [ownerAddress(publicKey)]);
  assert.deepEqual(keyOwners(publicKey, 'legacy'), [FACTORY_200, FACTORY_203, FACTORY_204].map((f) => ownerAddress(publicKey, f)));
  assert.deepEqual(keyOwners(publicKey, undefined as unknown as Scheme), []);
});

test("ownerKey finds the account key and scheme that sign as an owner: the current key for the current owner, the legacy key for earlier owners", () => {
  const keys = { publicKey: keyGen(seed), legacyPublicKey: legacyKeyGen(seed) };
  assert.deepEqual(ownerKey(ownerAddress(keys.publicKey), keys), { scheme: 'leanvm', publicKey: keys.publicKey });
  for (const f of [FACTORY_200, FACTORY_203, FACTORY_204]) {
    assert.deepEqual(ownerKey(ownerAddress(keys.legacyPublicKey, f), keys), { scheme: 'legacy', publicKey: keys.legacyPublicKey });
    assert.equal(ownerKey(ownerAddress(keys.publicKey, f), keys), undefined);
  }
  assert.equal(ownerKey(ownerAddress(keys.legacyPublicKey), keys), undefined);
  assert.equal(ownerKey(ownerAddress(keyGen(other)), keys), undefined);
  assert.equal(ownerKey(SAFE, keys), undefined);
});

test('ownerDigest binds the signature to the owner', () => {
  const owner = '0x1111111111111111111111111111111111111111';
  assert.equal(ownerDigest(owner, msg), keccak256(concat([pad(owner), msg])));
  const s = new LocalSigner(seed);
  const { owner: o, signature } = s.signSafeTx({ chainId: 1, safe: SAFE, tx });
  assert.equal(o, s.owner);
  assert.equal(verify(s.publicKey, ownerDigest(s.owner, safeTxHash({ chainId: 1, safe: SAFE, tx })), signature), true);
  assert.equal(verify(s.publicKey, ownerDigest(SAFE, safeTxHash({ chainId: 1, safe: SAFE, tx })), signature), false);
  const m = s.signSafeMessage({ chainId: 1, safe: SAFE, hash: msg });
  assert.equal(verify(s.publicKey, ownerDigest(s.owner, safeMessageHash({ chainId: 1, safe: SAFE, hash: msg })), m.signature), true);
  assert.equal(verify(s.publicKey, ownerDigest(s.owner, safeMessageHash({ chainId: 100, safe: SAFE, hash: msg })), m.signature), false);
  s.dispose();
});

test('a LocalSigner holds both keys of its seed and signs its KeyProof with the current key as its current owner', () => {
  const s = new LocalSigner(seed);
  assert.equal(s.publicKey, keyGen(seed));
  assert.equal(s.legacyPublicKey, legacyKeyGen(seed));
  assert.equal(s.owner, ownerAddress(s.publicKey));
  assert.equal(verify(s.publicKey, keyProofDigest(s.publicKey), s.keyProof()), true);
  const signer = new Signer(seed);
  assert.equal(signer.sign(keyProofDigest(s.publicKey)), s.keyProof());
  signer.dispose();
  s.dispose();
});

test('a LocalSigner signs as its earlier owners with the legacy key, and only as its own owners', () => {
  const s = new LocalSigner(seed);
  const hash = safeTxHash({ chainId: 100, safe: SAFE, tx });
  for (const factory of [FACTORY_200, FACTORY_203, FACTORY_204]) {
    const earlier = ownerAddress(s.legacyPublicKey, factory);
    const { owner, signature } = s.signSafeTx({ chainId: 100, safe: SAFE, tx, owner: earlier });
    assert.equal(owner, earlier);
    assert.equal(legacyVerify(s.legacyPublicKey, ownerDigest(earlier, hash), signature), true);
    assert.equal(verify(s.publicKey, ownerDigest(earlier, hash), signature), false);
    const m = s.signSafeMessage({ chainId: 100, safe: SAFE, hash: msg, owner: earlier });
    assert.equal(legacyVerify(s.legacyPublicKey, ownerDigest(earlier, safeMessageHash({ chainId: 100, safe: SAFE, hash: msg })), m.signature), true);
    assert.throws(() => s.signSafeTx({ chainId: 100, safe: SAFE, tx, owner: ownerAddress(s.publicKey, factory) }), /not an owner of this key/);
  }
  assert.throws(() => s.signSafeTx({ chainId: 100, safe: SAFE, tx, owner: ownerAddress(s.legacyPublicKey) }), /not an owner of this key/);
  assert.throws(() => s.signSafeTx({ chainId: 100, safe: SAFE, tx, owner: SAFE }), /not an owner of this key/);
  assert.throws(() => s.signSafeMessage({ chainId: 100, safe: SAFE, hash: msg, owner: ownerAddress(legacyKeyGen(other), FACTORY_204) }), /not an owner of this key/);
  s.dispose();
});

test("a LocalSigner registers its current key for a Safe as the owner it holds there, signing with that owner's scheme", () => {
  const s = new LocalSigner(seed);
  const legacyOwner = ownerAddress(s.legacyPublicKey, FACTORY_204);
  const hash = registrationHash({ chainId: 100, safe: SAFE, publicKey: s.publicKey });
  const reg = s.signRegistration({ chainId: 100, safe: SAFE, owner: legacyOwner });
  assert.deepEqual({ ...reg, signature: undefined }, { safe: SAFE, publicKey: s.publicKey, signer: legacyOwner, signature: undefined });
  assert.equal(legacyVerify(s.legacyPublicKey, ownerDigest(legacyOwner, hash), reg.signature), true);
  assert.equal(legacyVerify(s.legacyPublicKey, ownerDigest(legacyOwner, registrationHash({ chainId: 1, safe: SAFE, publicKey: s.publicKey })), reg.signature), false);
  const current = s.signRegistration({ chainId: 100, safe: SAFE, owner: s.owner });
  assert.equal(current.signer, s.owner);
  assert.equal(verify(s.publicKey, ownerDigest(s.owner, hash), current.signature), true);
  assert.throws(() => s.signRegistration({ chainId: 100, safe: SAFE, owner: ownerAddress(s.publicKey, FACTORY_204) }), /not an owner of this key/);
  s.dispose();
});

test('a disposed LocalSigner refuses to sign with either key', () => {
  const s = new LocalSigner(seed);
  s.dispose();
  assert.throws(() => s.signSafeTx({ chainId: 1, safe: SAFE, tx }), /lean-sphincs: signer disposed/);
  assert.throws(() => s.signSafeTx({ chainId: 1, safe: SAFE, tx, owner: ownerAddress(s.legacyPublicKey, FACTORY_204) }), /lean-sphincs: signer disposed/);
});

test('a LocalSigner frees its legacy key even when freeing its current key throws', () => {
  const s = new LocalSigner(seed);
  const { free } = WasmSigner.prototype;
  WasmSigner.prototype.free = function (this: WasmSigner) {
    free.call(this);
    throw new Error('free() threw');
  };
  try {
    assert.throws(() => s.dispose(), /free\(\) threw/);
  } finally {
    WasmSigner.prototype.free = free;
  }
  assert.throws(() => s.signSafeTx({ chainId: 1, safe: SAFE, tx, owner: ownerAddress(s.legacyPublicKey, FACTORY_204) }), /lean-sphincs: signer disposed/);
});
