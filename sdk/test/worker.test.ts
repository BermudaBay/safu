import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Worker as ThreadWorker } from 'node:worker_threads';
import { concat, keccak256, stringToHex } from 'viem';
import { initSync, keyGen, keyGenN16, verify, verifyN16, WorkerSigner, type Scheme } from '../src/index.ts';

initSync();
const seed = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
/** An n16 message is 32 bytes; an n20 message is 40. */
const messageN16 = keccak256(stringToHex('safu'));
const message = concat(['0x0000000000000000', messageN16]);

class ModuleWorker {
  static spawned: ModuleWorker[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { error?: unknown; message: string }) => void) | null = null;
  terminated = false;
  #thread: ThreadWorker;

  constructor(url: URL, options: { type?: string }) {
    assert.equal(options.type, 'module');
    const bootstrap = `import { parentPort } from 'node:worker_threads';
globalThis.self = { onmessage: null, postMessage: (message) => parentPort.postMessage(message) };
parentPort.on('message', (data) => globalThis.self.onmessage({ data }));
await import(${JSON.stringify(url.href)});`;
    this.#thread = new ThreadWorker(new URL(`data:text/javascript,${encodeURIComponent(bootstrap)}`));
    this.#thread.on('message', (data) => this.onmessage?.({ data }));
    this.#thread.on('error', (error: Error) => this.onerror?.({ error, message: error.message }));
    ModuleWorker.spawned.push(this);
  }

  postMessage(message: unknown, transfer: Transferable[] = []): void {
    this.#thread.postMessage(message, transfer as ArrayBuffer[]);
  }

  terminate(): void {
    this.terminated = true;
    void this.#thread.terminate();
  }
}

globalThis.Worker = ModuleWorker as unknown as typeof Worker;

test('a worker signer loads both keys of a seed and signs with the key of the scheme asked for', async () => {
  const caller = Uint8Array.from(seed);
  const signer = await WorkerSigner.create(caller);
  assert.deepEqual(caller, seed);
  assert.equal(signer.publicKey, keyGen(seed));
  assert.equal(signer.legacyPublicKey, keyGenN16(seed));
  const [signature, signatureN16] = await Promise.all([signer.sign(message, 'n20'), signer.sign(messageN16, 'n16')]);
  assert.equal(verify(signer.publicKey, message, signature), true);
  assert.equal(verifyN16(signer.legacyPublicKey, messageN16, signatureN16), true);
  assert.equal(verify(signer.publicKey, concat(['0x0000000000000001', messageN16]), signature), false);
  assert.equal(verify(signer.publicKey, message, signatureN16), false);
  assert.equal(verifyN16(signer.legacyPublicKey, messageN16, signature), false);
  await assert.rejects(signer.sign(message, 'other' as Scheme), /unknown scheme other/);
  await assert.rejects(signer.sign(messageN16, 'n20'), /message: expected 40 bytes, got 32/);
  await assert.rejects(signer.sign(message, 'n16'), /message: expected 32 bytes, got 40/);
  signer.terminate();
});

test('terminate() kills the worker and rejects pending and later calls', async () => {
  const signer = await WorkerSigner.create(seed);
  const worker = ModuleWorker.spawned.at(-1)!;
  const pending = signer.sign(message, 'n20');
  signer.terminate();
  assert.equal(worker.terminated, true);
  await assert.rejects(pending, /worker signer terminated/);
  await assert.rejects(signer.sign(messageN16, 'n16'), /worker signer terminated/);
});

test('a failed load rejects and terminates the worker', async () => {
  const before = ModuleWorker.spawned.length;
  await assert.rejects(WorkerSigner.create(new Uint8Array(31)), /seed: expected 32 bytes, got 31/);
  assert.equal(ModuleWorker.spawned.length, before + 1);
  assert.equal(ModuleWorker.spawned.at(-1)!.terminated, true);
});

test('a worker that errors rejects the pending calls', async () => {
  const signer = await WorkerSigner.create(seed);
  const worker = ModuleWorker.spawned.at(-1)!;
  const pending = signer.sign(message, 'n20');
  worker.onerror?.({ message: 'worker crashed' });
  await assert.rejects(pending, /worker crashed/);
  signer.terminate();
});

function request(worker: ModuleWorker, id: number, op: string, arg: unknown): Promise<unknown> {
  return new Promise((resolve) => {
    worker.onmessage = ({ data }) => resolve(data);
    worker.postMessage([id, op, arg]);
  });
}

test('the worker holds one seed for its life, wipes the copy it is given, and refuses anything else', async () => {
  const worker = new ModuleWorker(new URL('../src/worker.ts', import.meta.url), { type: 'module' });
  assert.deepEqual(await request(worker, 1, 'sign', [message, 'n20']), [1, undefined, 'no key loaded']);
  const shared = new Uint8Array(new SharedArrayBuffer(32));
  shared.set(seed);
  assert.deepEqual(await request(worker, 2, 'load', shared), [2, { publicKey: keyGen(seed), legacyPublicKey: keyGenN16(seed) }]);
  assert.ok(shared.every((b) => b === 0));
  assert.deepEqual(await request(worker, 3, 'load', Uint8Array.from(seed)), [3, undefined, 'a key is loaded']);
  assert.deepEqual(await request(worker, 4, 'wipe', null), [4, undefined, 'unknown op wipe']);
  worker.terminate();
});
