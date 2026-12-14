import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bytesToHex, concat, hexToBytes, keccak256, stringToBytes, stringToHex, type Hex } from 'viem';
import { initSync, keyGen, keyGenN16, SCHEMES, Signer, SignerN16, verifierArgs, verify, verifyN16, verifyWith, type Scheme } from '../src/index.ts';
import { initSync as initWasmSync, Signer as WasmSigner } from '../src/wasm/lean_sphincs_signer.js';
import { WASM_BASE64 } from '../src/wasm/lean_sphincs_signer_inline.ts';

initSync();
const wasmMemory = initWasmSync({ module: Uint8Array.from(atob(WASM_BASE64), (c) => c.charCodeAt(0)) }).memory;
const WASM_DIR = fileURLToPath(new URL('../wasm/', import.meta.url));
let built = false;

const knownAnswer = (dir: string) => {
  const [publicKey, signature] = readFileSync(`${WASM_DIR}vendor/${dir}/lean_sphincs/tests/lean_sphincs/known_answer.hex`, 'utf8')
    .trim()
    .split('\n')
    .map((line) => `0x${line}` as Hex);
  return { publicKey, signature };
};
const seed = Uint8Array.from({ length: 32 }, (_, i) => 37 * i + 11);
const messageOf = (length: number) => bytesToHex(Uint8Array.from({ length }, (_, i) => 7 * i + 3));

/** Each scheme's calls and vendored known answer (seed 37i + 11, message 7i + 3: n20's written by the patched crate in
 *  vendor/leanvm, n16's leanVM b813e67's), and the top layer's authentication path in a signature: the 10 nodes of the
 *  key's own subtree for n20 (the 10 above them are the same in every signature). */
const schemes = {
  n20: { Signer, keyGen, verify, cliScheme: 'n20', ...knownAnswer('leanvm'), message: messageOf(40), topPath: [6372, 6572] },
  n16: { Signer: SignerN16, keyGen: keyGenN16, verify: verifyN16, cliScheme: 'n16', ...knownAnswer('leanvm-b813e67'), message: messageOf(32), topPath: [7580, 7740] },
} as const;
const each = Object.entries(schemes) as [Scheme, (typeof schemes)[Scheme]][];

function cli(...args: string[]): string {
  if (!built) {
    execFileSync('cargo', ['build', '--release', '--locked', '-p', 'lean-sphincs-signer', '--bin', 'lean-sphincs-signer'], {
      cwd: WASM_DIR, env: { ...process.env, CARGO_TARGET_DIR: `${WASM_DIR}target-cli` }, stdio: 'ignore',
    });
    built = true;
  }
  return execFileSync(`${WASM_DIR}target-cli/release/lean-sphincs-signer`, args, { encoding: 'utf8' }).trim();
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

/** SK.prf of a seed: n16 Keccak-256("leanSPHINCS" ‖ SK.seed ‖ 1); n20 the last 32 of the n + 32 bytes of
 *  SHAKE256(KEYS_PREFIX ‖ ADRSc(KEYS) ‖ SK.seed), KEYS_PREFIX being the name, zeros and the kept height 10 (n bytes). */
function skPrf(scheme: Scheme, secret: Uint8Array): Uint8Array {
  if (scheme === 'n16') return keccak256(concat([stringToBytes('leanSPHINCS'), secret, Uint8Array.of(1)]), 'bytes');
  const n = SCHEMES[scheme].publicKeyLength / 2;
  const prefix = new Uint8Array(n);
  prefix.set(stringToBytes('leanSPHINCS'));
  prefix[n - 1] = 10;
  const adrs = new Uint8Array(22);
  adrs[9] = 9;
  return createHash('shake256', { outputLength: n + 32 }).update(prefix).update(adrs).update(secret).digest().subarray(n);
}

function flip(hex: Hex, at: number): Hex {
  const b = hexToBytes(hex);
  if (at >= b.length) throw new RangeError(`flip: byte ${at} of ${b.length}`);
  b[at] ^= 1;
  return bytesToHex(b);
}

test('the scheme lengths are those of the verifier contracts', () => {
  assert.deepEqual(SCHEMES, {
    n20: { publicKeyLength: 40, messageLength: 40, signatureLength: 6772 },
    n16: { publicKeyLength: 32, messageLength: 32, signatureLength: 7740 },
  });
});

test("verifierArgs puts an n20 key's halves and the message's last 8 bytes at the start of zeroed words", () => {
  const { publicKey, message, signature } = schemes.n20;
  const [P, root, m0, m1, sig] = verifierArgs(publicKey, message, signature);
  assert.equal(P, `0x${publicKey.slice(2, 42)}${'00'.repeat(12)}`);
  assert.equal(root, `0x${publicKey.slice(42)}${'00'.repeat(12)}`);
  assert.equal(m0, `0x${message.slice(2, 66)}`);
  assert.equal(m1, `0x${message.slice(66)}${'00'.repeat(24)}`);
  assert.equal(sig, signature);
  const length = /expected a 40-byte public key and a 40-byte message/;
  assert.throws(() => verifierArgs(schemes.n16.publicKey, message, signature), length);
  assert.throws(() => verifierArgs(publicKey, schemes.n16.message, signature), length);
});

for (const [scheme, s] of each) {
  test(`${scheme}: the signer reproduces the vendored known answer`, () => {
    const signer = new s.Signer(seed);
    assert.equal(signer.publicKey, s.publicKey);
    assert.equal(signer.sign(s.message), s.signature);
    assert.equal(s.keyGen(seed), s.publicKey);
    assert.equal(s.verify(s.publicKey, s.message, s.signature), true);
    signer.dispose();
  });

  test(`${scheme}: one signer signs message after message as fresh signers do`, () => {
    const signer = new s.Signer(seed);
    const messages = [concat([keccak256('0x01'), s.message]), concat([keccak256('0x02'), s.message]), s.message].map(
      (m) => m.slice(0, 2 + 2 * SCHEMES[scheme].messageLength) as Hex,
    );
    const signatures = messages.map((m) => signer.sign(m));
    messages.forEach((m, i) => {
      const fresh = new s.Signer(seed);
      assert.equal(fresh.sign(m), signatures[i]);
      fresh.dispose();
      assert.equal(s.verify(signer.publicKey, m, signatures[i]), true);
    });
    const [start, end] = s.topPath;
    assert.equal(new Set(signatures.map((sig) => sig.slice(2 + 2 * start, 2 + 2 * end))).size, messages.length);
    signer.dispose();
  });

  test(`${scheme}: a live signer holds the only copy of its seed and SK.prf in wasm memory, and dispose() and keyGen() leave none`, () => {
    const secret = Uint8Array.from({ length: 32 }, (_, i) => 255 - 3 * i);
    const prf = skPrf(scheme, secret);
    const signer = new s.Signer(secret);
    assert.deepEqual(fragmentCounts(secret), [1, 1, 1, 1]);
    assert.deepEqual(fragmentCounts(prf), [1, 1, 1, 1]);
    signer.sign(s.message);
    assert.deepEqual(fragmentCounts(secret), [1, 1, 1, 1]);
    assert.deepEqual(fragmentCounts(prf), [1, 1, 1, 1]);
    signer.dispose();
    assert.deepEqual(fragmentCounts(secret), [0, 0, 0, 0]);
    assert.deepEqual(fragmentCounts(prf), [0, 0, 0, 0]);
    s.keyGen(secret);
    assert.deepEqual(fragmentCounts(secret), [0, 0, 0, 0]);
    assert.deepEqual(fragmentCounts(prf), [0, 0, 0, 0]);
  });

  test(`${scheme}: a signature verifies under its public key and message only`, () => {
    assert.equal(s.verify(s.publicKey, flip(s.message, 0), s.signature), false);
    assert.equal(s.verify(s.keyGen(new Uint8Array(32)), s.message, s.signature), false);
  });

  test(`${scheme}: a signature with a flipped bit anywhere or a flipped public key bit is rejected`, () => {
    const length = SCHEMES[scheme].signatureLength;
    for (let at = 0; at < length; at += 331) assert.equal(s.verify(s.publicKey, s.message, flip(s.signature, at)), false, `signature byte ${at}`);
    assert.equal(s.verify(s.publicKey, s.message, flip(s.signature, length - 1)), false, 'last signature byte');
    for (let at = 0; at < SCHEMES[scheme].publicKeyLength; at += 5) {
      assert.equal(s.verify(flip(s.publicKey, at), s.message, s.signature), false, `public key byte ${at}`);
    }
  });

  test(`${scheme}: verify is false for an input of the wrong length`, () => {
    assert.equal(s.verify(s.publicKey, s.message, `${s.signature}00`), false);
    assert.equal(s.verify(s.publicKey, s.message, s.signature.slice(0, -2) as Hex), false);
    assert.equal(s.verify(s.publicKey, s.message, '0x'), false);
    assert.equal(s.verify(s.publicKey.slice(0, -2) as Hex, s.message, s.signature), false);
    assert.equal(s.verify(s.publicKey, `${s.message}00`, s.signature), false);
  });

  test(`${scheme}: a seed or message of the wrong length throws`, () => {
    assert.throws(() => new s.Signer(new Uint8Array(31)), /seed: expected 32 bytes, got 31/);
    assert.throws(() => s.keyGen(new Uint8Array(33)), /seed: expected 32 bytes, got 33/);
    const signer = new s.Signer(seed);
    const length = SCHEMES[scheme].messageLength;
    assert.throws(() => signer.sign('0x00'), new RegExp(`message: expected ${length} bytes, got 1`));
    signer.dispose();
  });

  test(`${scheme}: a disposed signer refuses to sign`, () => {
    const signer = new s.Signer(seed);
    signer.dispose();
    assert.throws(() => signer.sign(s.message), /lean-sphincs: signer disposed/);
  });

  test(`${scheme}: the wasm signs, derives keys and verifies as the native CLI does`, () => {
    const other = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const otherHex = bytesToHex(other);
    const digest = `0x${concat(['0xe5f60718', keccak256(stringToHex('safu')), '0xa1b2c3d4']).slice(-2 * SCHEMES[scheme].messageLength)}` as Hex;
    const signer = new s.Signer(other);
    const signature = signer.sign(digest);
    assert.equal(cli('--scheme', s.cliScheme, 'keygen', otherHex), signer.publicKey);
    assert.equal(cli('--scheme', s.cliScheme, 'sign', otherHex, digest), signature);
    assert.equal(cli('--scheme', s.cliScheme, 'verify', signer.publicKey, digest, signature), 'true');
    assert.equal(cli('--scheme', s.cliScheme, 'verify', signer.publicKey, digest, flip(signature, 100)), 'false');
    assert.equal(s.verify(signer.publicKey, digest, signature), true);
    signer.dispose();
  });
}

test('one seed has one key per scheme, and neither verifies the other scheme\'s signature', () => {
  const n20 = schemes.n20;
  const n16 = schemes.n16;
  assert.notEqual(n20.publicKey.slice(0, 66), n16.publicKey);
  assert.equal(verifyWith('n20', n20.publicKey, n20.message, n20.signature), true);
  assert.equal(verifyWith('n16', n16.publicKey, n16.message, n16.signature), true);
  assert.equal(verifyWith('n16', n20.publicKey, n20.message, n20.signature), false);
  assert.equal(verifyWith('n20', n16.publicKey, n16.message, n16.signature), false);
  assert.equal(verifyWith('n16', n16.publicKey, n16.message, n20.signature), false);
});

test('a signer whose wasm free() throws is disposed all the same', () => {
  const signer = new Signer(seed);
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
  assert.throws(() => signer.sign(schemes.n20.message), /lean-sphincs: signer disposed/);
});

test('initSync() overtaking init() keeps the instance that signers live in', () => {
  const script = `import { init, initSync, Signer } from ${JSON.stringify(new URL('../src/lean-sphincs.ts', import.meta.url).href)};
const pending = init();
initSync();
const signer = new Signer(Uint8Array.from(${JSON.stringify([...seed])}));
await pending;
process.stdout.write(signer.sign(${JSON.stringify(schemes.n20.message)}));`;
  assert.equal(execFileSync(process.execPath, ['--input-type=module', '--eval', script], { encoding: 'utf8' }), schemes.n20.signature);
});

test('calls before init throw, and init() resolves to a working module', async () => {
  const fresh: typeof import('../src/lean-sphincs.ts') = await import(`../src/lean-sphincs.ts?${'uninitialized'}`);
  const uninitialized = /lean-sphincs: call init\(\) or initSync\(\) first/;
  assert.throws(() => fresh.keyGen(seed), uninitialized);
  assert.throws(() => fresh.keyGenN16(seed), uninitialized);
  assert.throws(() => new fresh.Signer(seed), uninitialized);
  assert.throws(() => new fresh.SignerN16(seed), uninitialized);
  assert.throws(() => fresh.verify(schemes.n20.publicKey, schemes.n20.message, schemes.n20.signature), uninitialized);
  await fresh.init();
  assert.equal(fresh.keyGen(seed), schemes.n20.publicKey);
  assert.equal(fresh.keyGenN16(seed), schemes.n16.publicKey);
});
