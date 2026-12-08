import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bytesToHex, concat, decodeAbiParameters, hexToBytes, keccak256, pad, slice, stringToBytes, stringToHex, type Hex } from 'viem';
import { initSync, keyGen, legacyKeyGen, LegacySigner, legacyVerify, Signer, verify, verifyWith } from '../src/index.ts';
import { LeanSphincsSigner as LegacyWasmSigner } from '../src/wasm/leansphincs_layered.js';
import { initSync as initWasmSync, Signer as WasmSigner } from '../src/wasm/lean_sphincs_signer.js';
import { WASM_BASE64 } from '../src/wasm/lean_sphincs_signer_inline.ts';

initSync();
const wasmMemory = initWasmSync({ module: Uint8Array.from(atob(WASM_BASE64), (c) => c.charCodeAt(0)) }).memory;
const WASM_DIR = fileURLToPath(new URL('../wasm/', import.meta.url));
const CLI_BUILDS = {
  'lean-sphincs-signer': ['-p', 'lean-sphincs-signer', '--bin', 'lean-sphincs-signer'],
  'leansphincs-layered': ['--manifest-path', 'leansphincs/Cargo.toml'],
} as const;
const built = new Set<string>();
const [knownPublicKey, knownSignature] = readFileSync(`${WASM_DIR}vendor/leanvm/lean_sphincs/tests/lean_sphincs/known_answer.hex`, 'utf8')
  .trim()
  .split('\n')
  .map((line) => `0x${line}` as Hex);
const knownLegacyPublicKey = '0x7f080a37309884a96e9b79a6927773cb91067a5d0d6a57f3e450c6b961253e53';
const knownLegacySignatureSha256 = 'b087cf8652cf73e155d0fb85e12f03c28491fadbd6dc21be83e583230fdad95e';
const seed = Uint8Array.from({ length: 32 }, (_, i) => 37 * i + 11);
const message = bytesToHex(Uint8Array.from({ length: 32 }, (_, i) => 7 * i + 3));

function legacySign(m: Hex): Hex {
  const legacy = new LegacySigner(seed);
  try {
    return legacy.sign(m);
  } finally {
    legacy.dispose();
  }
}

function cli(binary: keyof typeof CLI_BUILDS, ...args: string[]): string {
  if (!built.has(binary)) {
    execFileSync('cargo', ['build', '--release', '--locked', ...CLI_BUILDS[binary]], {
      cwd: WASM_DIR, env: { ...process.env, CARGO_TARGET_DIR: `${WASM_DIR}target-cli` }, stdio: 'ignore',
    });
    built.add(binary);
  }
  return execFileSync(`${WASM_DIR}target-cli/release/${binary}`, args, { encoding: 'utf8' }).trim();
}

function sha256(hex: Hex): string {
  return createHash('sha256').update(hexToBytes(hex)).digest('hex');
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
  const signer = new Signer(seed);
  assert.equal(signer.publicKey, knownPublicKey);
  assert.equal(signer.sign(message), knownSignature);
  assert.equal(keyGen(seed), knownPublicKey);
  signer.dispose();
});

test("the legacy signer reproduces leanVM's pre-FIPS 205 known answer, under another public key", () => {
  const legacy = new LegacySigner(seed);
  assert.equal(legacy.publicKey, knownLegacyPublicKey);
  assert.equal(sha256(legacy.sign(message)), knownLegacySignatureSha256);
  assert.equal(legacyKeyGen(seed), legacy.publicKey);
  assert.notEqual(legacy.publicKey, keyGen(seed));
  legacy.dispose();
});

test('one signer signs message after message as fresh signers do, in both schemes', () => {
  for (const [Scheme, check] of [[Signer, verify], [LegacySigner, legacyVerify]] as const) {
    const signer = new Scheme(seed);
    const messages = [keccak256('0x01'), keccak256('0x02'), message];
    const signatures = messages.map((m) => signer.sign(m));
    messages.forEach((m, i) => {
      const fresh = new Scheme(seed);
      assert.equal(fresh.sign(m), signatures[i]);
      fresh.dispose();
      assert.equal(check(signer.publicKey, m, signatures[i]), true);
    });
    assert.equal(new Set(signatures.map((s) => s.slice(-320))).size, messages.length);
    signer.dispose();
  }
});

test('a live signer holds the only copy of its seed and SK.prf in wasm memory, and dispose() and keyGen() leave none', () => {
  const secret = Uint8Array.from({ length: 32 }, (_, i) => 255 - 3 * i);
  const prf = keccak256(concat([stringToBytes('leanSPHINCS'), secret, Uint8Array.of(1)]), 'bytes');
  const signer = new Signer(secret);
  assert.deepEqual(fragmentCounts(secret), [1, 1, 1, 1]);
  assert.deepEqual(fragmentCounts(prf), [1, 1, 1, 1]);
  signer.sign(message);
  assert.deepEqual(fragmentCounts(secret), [1, 1, 1, 1]);
  assert.deepEqual(fragmentCounts(prf), [1, 1, 1, 1]);
  signer.dispose();
  assert.deepEqual(fragmentCounts(secret), [0, 0, 0, 0]);
  assert.deepEqual(fragmentCounts(prf), [0, 0, 0, 0]);
  keyGen(secret);
  assert.deepEqual(fragmentCounts(secret), [0, 0, 0, 0]);
  assert.deepEqual(fragmentCounts(prf), [0, 0, 0, 0]);
});

test('a signature verifies under its public key, message and scheme only', () => {
  const legacySignature = legacySign(message);
  assert.equal(verify(knownPublicKey, message, knownSignature), true);
  assert.equal(verify(knownPublicKey, keccak256(message), knownSignature), false);
  assert.equal(verify(keyGen(new Uint8Array(32)), message, knownSignature), false);
  assert.equal(legacyVerify(knownLegacyPublicKey, message, legacySignature), true);
  assert.equal(legacyVerify(knownLegacyPublicKey, keccak256(message), legacySignature), false);
  assert.equal(legacyVerify(legacyKeyGen(new Uint8Array(32)), message, legacySignature), false);
  assert.equal(verify(knownPublicKey, message, legacySignature), false);
  assert.equal(verify(knownLegacyPublicKey, message, legacySignature), false);
  assert.equal(legacyVerify(knownLegacyPublicKey, message, knownSignature), false);
  assert.equal(legacyVerify(knownPublicKey, message, knownSignature), false);
  assert.equal(verifyWith('leanvm', knownPublicKey, message, knownSignature), true);
  assert.equal(verifyWith('leanvm', knownLegacyPublicKey, message, legacySignature), false);
  assert.equal(verifyWith('legacy', knownLegacyPublicKey, message, legacySignature), true);
  assert.equal(verifyWith('legacy', knownPublicKey, message, knownSignature), false);
});

test('a signature with a flipped bit in any section or a flipped public key bit is rejected, in both schemes', () => {
  const legacySignature = legacySign(message);
  for (const at of [0, 16, 4239, 4240, 4244, 5268, 5396, 5400, 6424, 6552, 6556, 7580, 7739]) {
    assert.equal(verify(knownPublicKey, message, flip(knownSignature, at)), false, `signature byte ${at}`);
    assert.equal(legacyVerify(knownLegacyPublicKey, message, flip(legacySignature, at)), false, `legacy signature byte ${at}`);
  }
  for (const at of [0, 16, 31]) {
    assert.equal(verify(flip(knownPublicKey, at), message, knownSignature), false, `public key byte ${at}`);
    assert.equal(legacyVerify(flip(knownLegacyPublicKey, at), message, legacySignature), false, `legacy public key byte ${at}`);
  }
});

test('verify is false for a signature of the wrong length and throws for a public key or message of the wrong length', () => {
  assert.equal(verify(knownPublicKey, message, `${knownSignature}00`), false);
  assert.equal(verify(knownPublicKey, message, knownSignature.slice(0, -2) as Hex), false);
  assert.equal(verify(knownPublicKey, message, '0x'), false);
  assert.throws(() => verify(knownPublicKey.slice(0, -2) as Hex, message, knownSignature), /publicKey: expected 32 bytes, got 31/);
  assert.throws(() => verify(knownPublicKey, `${message}00`, knownSignature), /message: expected 32 bytes, got 33/);
  const legacySignature = legacySign(message);
  assert.equal(legacyVerify(knownLegacyPublicKey, message, `${legacySignature}00`), false);
  assert.equal(legacyVerify(knownLegacyPublicKey, message, legacySignature.slice(0, -2) as Hex), false);
  assert.equal(legacyVerify(knownLegacyPublicKey, message, '0x'), false);
  assert.throws(() => legacyVerify(knownLegacyPublicKey.slice(0, -2) as Hex, message, legacySignature), /bad public key size: 31, expected 32/);
  assert.throws(() => legacyVerify(knownLegacyPublicKey, `${message}00`, legacySignature), /bad message size: 33, expected 32/);
});

test('a seed or message of the wrong length throws, in both schemes', () => {
  assert.throws(() => new Signer(new Uint8Array(31)), /seed: expected 32 bytes, got 31/);
  assert.throws(() => keyGen(new Uint8Array(33)), /seed: expected 32 bytes, got 33/);
  assert.throws(() => new LegacySigner(new Uint8Array(31)), /bad seed size: 31, expected 32/);
  assert.throws(() => legacyKeyGen(new Uint8Array(33)), /bad seed size: 33, expected 32/);
  const signer = new Signer(seed);
  assert.throws(() => signer.sign('0x00'), /message: expected 32 bytes, got 1/);
  signer.dispose();
  const legacy = new LegacySigner(seed);
  assert.throws(() => legacy.sign('0x00'), /bad message size: 1, expected 32/);
  legacy.dispose();
});

test('a disposed signer refuses to sign, in both schemes', () => {
  for (const signer of [new Signer(seed), new LegacySigner(seed)]) {
    signer.dispose();
    assert.throws(() => signer.sign(message), /lean-sphincs: signer disposed/);
  }
});

test('a signer whose wasm free() throws is disposed all the same, in both schemes', () => {
  for (const [Scheme, Wasm] of [[Signer, WasmSigner], [LegacySigner, LegacyWasmSigner]] as const) {
    const signer = new Scheme(seed);
    const { free } = Wasm.prototype;
    Wasm.prototype.free = function (this: InstanceType<typeof Wasm>) {
      free.call(this);
      throw new Error('free() threw');
    };
    try {
      assert.throws(() => signer.dispose(), /free\(\) threw/);
    } finally {
      Wasm.prototype.free = free;
    }
    assert.throws(() => signer.sign(message), /lean-sphincs: signer disposed/);
  }
});

test('initSync() overtaking init() keeps the instances that signers of both schemes live in', () => {
  const script = `import { init, initSync, LegacySigner, Signer } from ${JSON.stringify(new URL('../src/lean-sphincs.ts', import.meta.url).href)};
const pending = init();
initSync();
const seed = Uint8Array.from(${JSON.stringify([...seed])});
const signer = new Signer(seed);
const legacy = new LegacySigner(seed);
await pending;
process.stdout.write(JSON.stringify([signer.sign(${JSON.stringify(message)}), legacy.sign(${JSON.stringify(message)})]));`;
  const [signature, legacySignature] = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '--eval', script], { encoding: 'utf8' })) as [Hex, Hex];
  assert.equal(signature, knownSignature);
  assert.equal(sha256(legacySignature), knownLegacySignatureSha256);
});

test('calls before init throw, and init() resolves to a module that serves both schemes', async () => {
  const fresh: typeof import('../src/lean-sphincs.ts') = await import(`../src/lean-sphincs.ts?${'uninitialized'}`);
  const uninitialized = /lean-sphincs: call init\(\) or initSync\(\) first/;
  assert.throws(() => fresh.keyGen(seed), uninitialized);
  assert.throws(() => new fresh.Signer(seed), uninitialized);
  assert.throws(() => fresh.verify(knownPublicKey, message, knownSignature), uninitialized);
  assert.throws(() => fresh.legacyKeyGen(seed), uninitialized);
  assert.throws(() => new fresh.LegacySigner(seed), uninitialized);
  assert.throws(() => fresh.legacyVerify(knownLegacyPublicKey, message, knownSignature), uninitialized);
  await fresh.init();
  assert.equal(fresh.keyGen(seed), knownPublicKey);
  assert.equal(fresh.legacyKeyGen(seed), knownLegacyPublicKey);
});

test('the wasm signs, derives keys and verifies as the native CLI does', () => {
  const other = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
  const otherHex = bytesToHex(other);
  const digest = keccak256(stringToHex('safu'));
  const signer = new Signer(other);
  const signature = signer.sign(digest);
  assert.equal(cli('lean-sphincs-signer', 'keygen', otherHex), signer.publicKey);
  assert.equal(cli('lean-sphincs-signer', 'sign', otherHex, digest), signature);
  assert.equal(cli('lean-sphincs-signer', 'verify', signer.publicKey, digest, signature), 'true');
  assert.equal(cli('lean-sphincs-signer', 'verify', signer.publicKey, digest, flip(signature, 100)), 'false');
  assert.equal(verify(signer.publicKey, digest, signature), true);
  signer.dispose();
});

test('the legacy wasm signs and derives keys as the legacy native CLI does', () => {
  const other = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
  const otherHex = bytesToHex(other);
  const digest = keccak256(stringToHex('safu'));
  const legacy = new LegacySigner(other);
  const [pkSeed, pkRoot, signature] = decodeAbiParameters(
    [{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'bytes' }], cli('leansphincs-layered', 'sign', otherHex, digest) as Hex,
  );
  assert.equal(legacy.sign(digest), signature);
  assert.equal(cli('leansphincs-layered', 'keygen', otherHex), legacy.publicKey);
  assert.equal(legacyKeyGen(other), legacy.publicKey);
  assert.deepEqual([pkRoot, pkSeed], [pad(slice(legacy.publicKey, 0, 16), { dir: 'right' }), pad(slice(legacy.publicKey, 16, 32), { dir: 'right' })]);
  assert.equal(legacyVerify(legacy.publicKey, digest, signature), true);
  assert.equal(legacyVerify(legacy.publicKey, keccak256(digest), signature), false);
  legacy.dispose();
});
