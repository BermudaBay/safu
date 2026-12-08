import assert from 'node:assert/strict';
import { test } from 'node:test';
import { concat, encodeAbiParameters, getContractAddress, keccak256, pad, stringToHex, zeroAddress, zeroHash, type Address } from 'viem';
import {
  creationCode, deployments, initSync, keyGen, keyProofDigest, LocalSigner, ownerAddress, ownerDigest, safeMessageHash, safeTxHash, Signer, toSafeTx, verify,
} from '../src/index.ts';
import { Signer as WasmSigner } from '../src/wasm/lean_sphincs_signer.js';

initSync();
const seed = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const msg = keccak256(stringToHex('safu'));
const SAFE: Address = '0x2222222222222222222222222222222222222222';
const tx = toSafeTx({ to: zeroAddress, value: 1n, data: '0x', operation: 0 }, 7n);

test("an owner address is the CREATE2 address of Safu 2.0.5's SafuOwner under SafuOwnerFactory", () => {
  assert.equal(keccak256(creationCode.SafuOwner), '0xb59d91ee1d28f79cfc74a1d52f27247acb7ebb748fd4b9e8c70ea06c2e56d6e2');
  const publicKey = keyGen(seed);
  const args = encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [deployments.LeanSphincsVerifier, publicKey]);
  assert.equal(
    ownerAddress(publicKey),
    getContractAddress({ opcode: 'CREATE2', from: deployments.SafuOwnerFactory, salt: zeroHash, bytecode: concat([creationCode.SafuOwner, args]) }),
  );
  assert.notEqual(ownerAddress(publicKey), ownerAddress(keyGen(seed.map((b) => b ^ 1))));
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
  assert.equal(m.owner, s.owner);
  assert.equal(verify(s.publicKey, ownerDigest(s.owner, safeMessageHash({ chainId: 1, safe: SAFE, hash: msg })), m.signature), true);
  assert.equal(verify(s.publicKey, ownerDigest(s.owner, safeMessageHash({ chainId: 100, safe: SAFE, hash: msg })), m.signature), false);
  s.dispose();
});

test('a LocalSigner holds the key of its seed and signs its KeyProof as its owner', () => {
  const s = new LocalSigner(seed);
  assert.equal(s.publicKey, keyGen(seed));
  assert.equal(s.owner, ownerAddress(s.publicKey));
  assert.equal(verify(s.publicKey, keyProofDigest(s.publicKey), s.keyProof()), true);
  const signer = new Signer(seed);
  assert.equal(signer.sign(keyProofDigest(s.publicKey)), s.keyProof());
  signer.dispose();
  s.dispose();
});

test('a disposed LocalSigner refuses to sign', () => {
  const s = new LocalSigner(seed);
  s.dispose();
  assert.throws(() => s.signSafeTx({ chainId: 1, safe: SAFE, tx }), /lean-sphincs: signer disposed/);
  assert.throws(() => s.signSafeMessage({ chainId: 1, safe: SAFE, hash: msg }), /lean-sphincs: signer disposed/);
  assert.throws(() => s.keyProof(), /lean-sphincs: signer disposed/);
});

test('a LocalSigner whose wasm free() throws is disposed all the same', () => {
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
});
