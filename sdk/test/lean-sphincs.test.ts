import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bytesToHex, concat, hexToBytes, keccak256, stringToBytes, stringToHex, type Hex } from 'viem';
import { initSync, keyGen as legacyKeyGen, leanSphincs, Signer as LegacySigner } from '../src/index.ts';
import { initSync as initWasmSync, Signer as WasmSigner } from '../src/wasm/lean_sphincs_signer.js';
import { WASM_BASE64 } from '../src/wasm/lean_sphincs_signer_inline.ts';

initSync();
leanSphincs.initSync();
const wasmMemory = initWasmSync({ module: Uint8Array.from(atob(WASM_BASE64), (c) => c.charCodeAt(0)) }).memory;
const WASM_DIR = fileURLToPath(new URL('../wasm/', import.meta.url));
const CLI = `${WASM_DIR}target-cli/release/lean-sphincs-signer`;
const [knownPublicKey, knownSignature] = readFileSync(`${WASM_DIR}vendor/leanvm/lean_sphincs/tests/lean_sphincs/known_answer.hex`, 'utf8')
  .trim()
  .split('\n')
  .map((line) => `0x${line}` as Hex);
const seed = Uint8Array.from({ length: 32 }, (_, i) => 37 * i + 11);
const message = bytesToHex(Uint8Array.from({ length: 32 }, (_, i) => 7 * i + 3));
let built = false;

function cli(...args: string[]): string {
  if (!built) {
    execFileSync('cargo', ['build', '--release', '--locked', '-p', 'lean-sphincs-signer', '--bin', 'lean-sphincs-signer'], {
      cwd: WASM_DIR, env: { ...process.env, CARGO_TARGET_DIR: `${WASM_DIR}target-cli` }, stdio: 'ignore',
    });
    built = true;
  }
  return execFileSync(CLI, args, { encoding: 'utf8' });
}

function fragmentCounts(secret: Uint8Array): number[] {
  const memory = Buffer.from(wasmMemory.buffer);
  const counts: number[] = [];
  for (let at = 0; at < secret.length; at += 8) {
    const fragment = secret.subarray(at, at + 8);
    let count = 0;
    for (let i = memory.indexOf(fragment); i !== -1; i = memory.indexOf(fragment, i + 1)) count++;
    counts.push(count);
  }
  return counts;
}

function flip(hex: Hex, at: number): Hex {
  const b = hexToBytes(hex);
  b[at] ^= 1;
  return bytesToHex(b);
}

test('the signer reproduces the leanVM b813e67 known answer', () => {
  const signer = new leanSphincs.Signer(seed);
  assert.equal(signer.publicKey, knownPublicKey);
  assert.equal(signer.sign(message), knownSignature);
  assert.equal(leanSphincs.keyGen(seed), knownPublicKey);
  signer.dispose();
});

test('one signer signs message after message as fresh signers do', () => {
  const signer = new leanSphincs.Signer(seed);
  const messages = [keccak256('0x01'), keccak256('0x02'), message];
  const signatures = messages.map((m) => signer.sign(m));
  messages.forEach((m, i) => {
    const fresh = new leanSphincs.Signer(seed);
    assert.equal(fresh.sign(m), signatures[i]);
    fresh.dispose();
    assert.equal(leanSphincs.verify(signer.publicKey, m, signatures[i]), true);
  });
  assert.equal(new Set(signatures.map((s) => s.slice(-320))).size, messages.length);
  signer.dispose();
});

test('a live signer holds the only copy of its seed and SK.prf in wasm memory, and dispose() and keyGen() leave none', () => {
  const secret = Uint8Array.from({ length: 32 }, (_, i) => 255 - 3 * i);
  const prf = keccak256(concat([stringToBytes('leanSPHINCS'), secret, Uint8Array.of(1)]), 'bytes');
  const signer = new leanSphincs.Signer(secret);
  assert.deepEqual(fragmentCounts(secret), [1, 1, 1, 1]);
  assert.deepEqual(fragmentCounts(prf), [1, 1, 1, 1]);
  signer.sign(message);
  assert.deepEqual(fragmentCounts(secret), [1, 1, 1, 1]);
  assert.deepEqual(fragmentCounts(prf), [1, 1, 1, 1]);
  signer.dispose();
  assert.deepEqual(fragmentCounts(secret), [0, 0, 0, 0]);
  assert.deepEqual(fragmentCounts(prf), [0, 0, 0, 0]);
  leanSphincs.keyGen(secret);
  assert.deepEqual(fragmentCounts(secret), [0, 0, 0, 0]);
  assert.deepEqual(fragmentCounts(prf), [0, 0, 0, 0]);
});

test('a signature verifies under its public key and message only', () => {
  assert.equal(leanSphincs.verify(knownPublicKey, message, knownSignature), true);
  assert.equal(leanSphincs.verify(knownPublicKey, keccak256(message), knownSignature), false);
  assert.equal(leanSphincs.verify(leanSphincs.keyGen(new Uint8Array(32)), message, knownSignature), false);
});

test('a signature with a flipped bit in any section or a flipped public key bit is rejected', () => {
  for (const at of [0, 16, 4239, 4240, 4244, 5268, 5396, 5400, 6424, 6552, 6556, 7580, 7739]) {
    assert.equal(leanSphincs.verify(knownPublicKey, message, flip(knownSignature, at)), false, `signature byte ${at}`);
  }
  for (const at of [0, 16, 31]) {
    assert.equal(leanSphincs.verify(flip(knownPublicKey, at), message, knownSignature), false, `public key byte ${at}`);
  }
});

test('verify is false for a signature of the wrong length and throws for a public key or message of the wrong length', () => {
  assert.equal(leanSphincs.verify(knownPublicKey, message, `${knownSignature}00`), false);
  assert.equal(leanSphincs.verify(knownPublicKey, message, knownSignature.slice(0, -2) as Hex), false);
  assert.equal(leanSphincs.verify(knownPublicKey, message, '0x'), false);
  assert.throws(() => leanSphincs.verify(knownPublicKey.slice(0, -2) as Hex, message, knownSignature), /publicKey: expected 32 bytes, got 31/);
  assert.throws(() => leanSphincs.verify(knownPublicKey, `${message}00`, knownSignature), /message: expected 32 bytes, got 33/);
});

test('a seed or message of the wrong length throws', () => {
  assert.throws(() => new leanSphincs.Signer(new Uint8Array(31)), /seed: expected 32 bytes, got 31/);
  assert.throws(() => leanSphincs.keyGen(new Uint8Array(33)), /seed: expected 32 bytes, got 33/);
  const signer = new leanSphincs.Signer(seed);
  assert.throws(() => signer.sign('0x00'), /message: expected 32 bytes, got 1/);
  signer.dispose();
});

test('a disposed signer refuses to sign', () => {
  const signer = new leanSphincs.Signer(seed);
  signer.dispose();
  assert.throws(() => signer.sign(message), /lean-sphincs: signer disposed/);
});

test('a signer whose wasm free() throws is disposed all the same', () => {
  const signer = new leanSphincs.Signer(seed);
  const { free } = WasmSigner.prototype;
  WasmSigner.prototype.free = function (this: WasmSigner) {
    free.call(this);
    throw new Error('free() threw');
  };
  try {
    assert.throws(() => signer.dispose(), /free\(\) threw/);
  } finally {
    WasmSigner.prototype.free = free;
  }
  assert.throws(() => signer.sign(message), /lean-sphincs: signer disposed/);
});

test('initSync() overtaking init() keeps the instance that signers live in', () => {
  const script = `import * as leanSphincs from ${JSON.stringify(new URL('../src/lean-sphincs.ts', import.meta.url).href)};
const pending = leanSphincs.init();
leanSphincs.initSync();
const signer = new leanSphincs.Signer(Uint8Array.from(${JSON.stringify([...seed])}));
await pending;
process.stdout.write(signer.sign(${JSON.stringify(message)}));`;
  assert.equal(execFileSync(process.execPath, ['--input-type=module', '--eval', script], { encoding: 'utf8' }), knownSignature);
});

test('calls before init throw, and init() resolves to a usable module', async () => {
  const fresh: typeof leanSphincs = await import(`../src/lean-sphincs.ts?${'uninitialized'}`);
  assert.throws(() => fresh.keyGen(seed), /lean-sphincs: call init\(\) or initSync\(\) first/);
  assert.throws(() => new fresh.Signer(seed), /lean-sphincs: call init\(\) or initSync\(\) first/);
  assert.throws(() => fresh.verify(knownPublicKey, message, knownSignature), /lean-sphincs: call init\(\) or initSync\(\) first/);
  await fresh.init();
  assert.equal(fresh.keyGen(seed), knownPublicKey);
});

test('the wasm signs, derives keys and verifies as the native CLI does', () => {
  const other = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
  const otherHex = bytesToHex(other);
  const digest = keccak256(stringToHex('safu'));
  const signer = new leanSphincs.Signer(other);
  const signature = signer.sign(digest);
  assert.equal(cli('keygen', otherHex), signer.publicKey);
  assert.equal(cli('sign', otherHex, digest), signature);
  assert.equal(cli('verify', signer.publicKey, digest, signature), 'true');
  assert.equal(cli('verify', signer.publicKey, digest, flip(signature, 100)), 'false');
  assert.equal(leanSphincs.verify(signer.publicKey, digest, signature), true);
  signer.dispose();
});

test("the legacy signer still reproduces leanVM's pre-FIPS 205 known answer, under another public key", () => {
  const legacy = new LegacySigner(seed);
  assert.equal(legacy.publicKey, '0x7f080a37309884a96e9b79a6927773cb91067a5d0d6a57f3e450c6b961253e53');
  assert.equal(createHash('sha256').update(hexToBytes(legacy.sign(message))).digest('hex'), 'b087cf8652cf73e155d0fb85e12f03c28491fadbd6dc21be83e583230fdad95e');
  assert.equal(legacyKeyGen(seed), legacy.publicKey);
  assert.notEqual(legacy.publicKey, leanSphincs.keyGen(seed));
  legacy.dispose();
});
