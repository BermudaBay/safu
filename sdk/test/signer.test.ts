import assert from 'node:assert/strict';
import { test } from 'node:test';
import { concat, encodeAbiParameters, getContractAddress, keccak256, pad, slice, stringToHex, zeroAddress, zeroHash, type Address, type Hex } from 'viem';
import {
  creationCode, deployments, earlierDeployments, factoryScheme, initSync, keyGen, keyGenN16, keyOwners, keyProofDigest, LocalSigner, ownerAddress, ownerDigest,
  ownerFactories, ownerKey, registrationHash, safeMessageHash, safeTxHash, safuScheme, Signer, toSafeTx, verify, verifyN16, type Scheme,
} from '../src/index.ts';
import { Signer as WasmSigner } from '../src/wasm/lean_sphincs_signer.js';

initSync();
const seed = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const other = seed.map((b) => b ^ 1);
const msg = keccak256(stringToHex('safu'));
const SAFE: Address = '0x2222222222222222222222222222222222222222';
const FACTORY_205: Address = '0x3f4Aa8446D2BcA8B3A7D80fA7696e06AFafcd695';
const VERIFIER_205: Address = '0x920115EeEDc9CF2A6F0f3E169FDd921090ee7931';
const tx = toSafeTx({ to: zeroAddress, value: 1n, data: '0x', operation: 0 }, 7n);

/** The SafuOwner at its CREATE2 address: Safu 2.0.6's takes (verifier, bytes20 PK.seed, bytes20 PK.root), Safu 2.0.5's (verifier, bytes32 publicKey). */
function create2Owner(factory: Address, verifier: Address, code: Hex, publicKey: Hex): Address {
  const args = code === creationCode.SafuOwnerN16
    ? encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [verifier, publicKey])
    : encodeAbiParameters([{ type: 'address' }, { type: 'bytes20' }, { type: 'bytes20' }], [verifier, slice(publicKey, 0, 20), slice(publicKey, 20)]);
  return getContractAddress({ opcode: 'CREATE2', from: factory, salt: zeroHash, bytecode: concat([code, args]) });
}

test('Safu 2.0.5 is the earlier deployment, with the n16 scheme; Safu 2.0.6 has the n20 one', () => {
  assert.equal(safuScheme, 'n20');
  assert.deepEqual(earlierDeployments, [{
    name: 'Safu', version: '2.0.5', singleton: '0x55d142b5b04289EC9d70ffA91CA71A1ce9c96366', migration: '0xdC1D82c91521aaC92ab3FB8E0bC4112D2C8C5D04',
    factory: FACTORY_205, verifier: VERIFIER_205, scheme: 'n16', offchainMessages: true,
  }]);
  assert.deepEqual(ownerFactories, [deployments.SafuOwnerFactory, FACTORY_205]);
  assert.deepEqual(ownerFactories.map(factoryScheme), ['n20', 'n16']);
  assert.throws(() => factoryScheme(SAFE), /Unknown owner factory/);
});

test("an owner address is the CREATE2 address of its factory's SafuOwner: Safu 2.0.6's for the n20 key, Safu 2.0.5's for the n16 key", () => {
  assert.equal(keccak256(creationCode.SafuOwner), '0x9923827e24fe5bda54640e56403e7b15d9c56cda27a67274aa4d64dfae97ffad');
  assert.equal(keccak256(creationCode.SafuOwnerN16), '0xb59d91ee1d28f79cfc74a1d52f27247acb7ebb748fd4b9e8c70ea06c2e56d6e2');
  const publicKey = keyGen(seed);
  const publicKeyN16 = keyGenN16(seed);
  assert.equal(ownerAddress(publicKey), create2Owner(deployments.SafuOwnerFactory, deployments.LeanSphincsVerifier, creationCode.SafuOwner, publicKey));
  assert.equal(ownerAddress(publicKeyN16, FACTORY_205), create2Owner(FACTORY_205, VERIFIER_205, creationCode.SafuOwnerN16, publicKeyN16));
  assert.notEqual(ownerAddress(publicKey), ownerAddress(keyGen(other)));
  // Each factory takes its own scheme's keys only.
  assert.throws(() => ownerAddress(publicKeyN16), /not an n20 public key/);
  assert.throws(() => ownerAddress(publicKey, FACTORY_205), /not an n16 public key/);
  assert.throws(() => ownerAddress(publicKey, SAFE), /Unknown owner factory/);
});

test('keyOwners lists the owners of a key under the factories of its scheme only', () => {
  assert.deepEqual(keyOwners(keyGen(seed), 'n20'), [ownerAddress(keyGen(seed))]);
  assert.deepEqual(keyOwners(keyGenN16(seed), 'n16'), [ownerAddress(keyGenN16(seed), FACTORY_205)]);
  assert.deepEqual(keyOwners(keyGen(seed), undefined as unknown as Scheme), []);
});

test('ownerKey finds the account key and scheme that sign as an owner: the n20 key for its current owner, the n16 key for its Safu 2.0.5 owner', () => {
  const keys = { publicKey: keyGen(seed), legacyPublicKey: keyGenN16(seed) };
  assert.deepEqual(ownerKey(ownerAddress(keys.publicKey), keys), { scheme: 'n20', publicKey: keys.publicKey });
  assert.deepEqual(ownerKey(ownerAddress(keys.legacyPublicKey, FACTORY_205), keys), { scheme: 'n16', publicKey: keys.legacyPublicKey });
  assert.equal(ownerKey(ownerAddress(keyGen(other)), keys), undefined);
  assert.equal(ownerKey(ownerAddress(keyGenN16(other), FACTORY_205), keys), undefined);
  assert.equal(ownerKey(SAFE, keys), undefined);
});

test('ownerDigest binds the signature to the owner: bytes8(0) ‖ keccak256(owner, hash) for n20, the bare keccak256 for n16', () => {
  const owner = '0x1111111111111111111111111111111111111111';
  assert.equal(ownerDigest(owner, msg, 'n16'), keccak256(concat([pad(owner), msg])));
  assert.equal(ownerDigest(owner, msg), concat(['0x0000000000000000', keccak256(concat([pad(owner), msg]))]));
  assert.equal(ownerDigest(owner, msg, 'n20'), ownerDigest(owner, msg));
  const s = new LocalSigner(seed);
  const { owner: o, signature } = s.signSafeTx({ chainId: 1, safe: SAFE, tx });
  assert.equal(o, s.owner);
  assert.equal(verify(s.publicKey, ownerDigest(s.owner, safeTxHash({ chainId: 1, safe: SAFE, tx })), signature), true);
  assert.equal(verify(s.publicKey, ownerDigest(SAFE, safeTxHash({ chainId: 1, safe: SAFE, tx })), signature), false);
  const m = s.signSafeMessage({ chainId: 1, safe: SAFE, hash: msg });
  assert.equal(m.owner, s.owner);
  assert.equal(verify(s.publicKey, ownerDigest(s.owner, safeMessageHash({ chainId: 1, safe: SAFE, hash: msg })), m.signature), true);
  assert.equal(verify(s.publicKey, ownerDigest(s.owner, safeMessageHash({ chainId: 100, safe: SAFE, hash: msg })), m.signature), false);
  s.dispose();
});

test('a LocalSigner holds both keys of its seed and signs its KeyProof with the n20 key as its current owner', () => {
  const s = new LocalSigner(seed);
  assert.equal(s.publicKey, keyGen(seed));
  assert.equal(s.legacyPublicKey, keyGenN16(seed));
  assert.equal(s.owner, ownerAddress(s.publicKey));
  assert.equal(verify(s.publicKey, keyProofDigest(s.publicKey), s.keyProof()), true);
  const signer = new Signer(seed);
  assert.equal(signer.sign(keyProofDigest(s.publicKey)), s.keyProof());
  signer.dispose();
  s.dispose();
});

test('a LocalSigner signs as its Safu 2.0.5 owner with the n16 key, and only as its own owners', () => {
  const s = new LocalSigner(seed);
  const hash = safeTxHash({ chainId: 100, safe: SAFE, tx });
  const old = ownerAddress(s.legacyPublicKey, FACTORY_205);
  const { owner, signature } = s.signSafeTx({ chainId: 100, safe: SAFE, tx, owner: old });
  assert.equal(owner, old);
  assert.equal(verifyN16(s.legacyPublicKey, ownerDigest(old, hash, 'n16'), signature), true);
  assert.equal(verify(s.publicKey, ownerDigest(old, hash), signature), false);
  const m = s.signSafeMessage({ chainId: 100, safe: SAFE, hash: msg, owner: old });
  assert.equal(verifyN16(s.legacyPublicKey, ownerDigest(old, safeMessageHash({ chainId: 100, safe: SAFE, hash: msg }), 'n16'), m.signature), true);
  assert.throws(() => s.signSafeTx({ chainId: 100, safe: SAFE, tx, owner: SAFE }), /not an owner of this key/);
  assert.throws(() => s.signSafeMessage({ chainId: 100, safe: SAFE, hash: msg, owner: ownerAddress(keyGenN16(other), FACTORY_205) }), /not an owner of this key/);
  assert.throws(() => s.signSafeTx({ chainId: 100, safe: SAFE, tx, owner: ownerAddress(keyGen(other)) }), /not an owner of this key/);
  s.dispose();
});

test("a LocalSigner registers its n20 key for a Safe as the owner it holds there, signing with that owner's scheme", () => {
  const s = new LocalSigner(seed);
  const old = ownerAddress(s.legacyPublicKey, FACTORY_205);
  const hash = registrationHash({ chainId: 100, safe: SAFE, publicKey: s.publicKey });
  const reg = s.signRegistration({ chainId: 100, safe: SAFE, owner: old });
  assert.deepEqual({ ...reg, signature: undefined }, { safe: SAFE, publicKey: s.publicKey, signer: old, signature: undefined });
  assert.equal(verifyN16(s.legacyPublicKey, ownerDigest(old, hash, 'n16'), reg.signature), true);
  assert.equal(verifyN16(s.legacyPublicKey, ownerDigest(old, registrationHash({ chainId: 1, safe: SAFE, publicKey: s.publicKey }), 'n16'), reg.signature), false);
  const current = s.signRegistration({ chainId: 100, safe: SAFE, owner: s.owner });
  assert.equal(current.signer, s.owner);
  assert.equal(verify(s.publicKey, ownerDigest(s.owner, hash), current.signature), true);
  assert.throws(() => s.signRegistration({ chainId: 100, safe: SAFE, owner: SAFE }), /not an owner of this key/);
  s.dispose();
});

test('a disposed LocalSigner refuses to sign with either key', () => {
  const s = new LocalSigner(seed);
  s.dispose();
  assert.throws(() => s.signSafeTx({ chainId: 1, safe: SAFE, tx }), /lean-sphincs: signer disposed/);
  assert.throws(() => s.signSafeMessage({ chainId: 1, safe: SAFE, hash: msg }), /lean-sphincs: signer disposed/);
  assert.throws(() => s.signSafeTx({ chainId: 1, safe: SAFE, tx, owner: ownerAddress(s.legacyPublicKey, FACTORY_205) }), /lean-sphincs: signer disposed/);
  assert.throws(() => s.keyProof(), /lean-sphincs: signer disposed/);
});

test('a LocalSigner frees its n16 key even when freeing its n20 key throws', () => {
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
  assert.throws(() => s.signSafeTx({ chainId: 1, safe: SAFE, tx }), /lean-sphincs: signer disposed/);
  assert.throws(() => s.signSafeTx({ chainId: 1, safe: SAFE, tx, owner: ownerAddress(s.legacyPublicKey, FACTORY_205) }), /lean-sphincs: signer disposed/);
});
