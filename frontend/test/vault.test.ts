import { dispatch, ModuleWorker } from './browser.ts';
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import {
  ethTransfer, keyProofDigest, LocalSigner, open, ownerDigest, publicKeyOf, safeTxHash, seal, seedToWords, toSafeTx, verify, type SealedSeed,
} from '@safu/sdk';
import type { Address, Hex } from 'viem';
import { browserVault, IDLE_MS, type BrowserVault } from '../src/lib/vault.ts';
import { oldPassword, oldSeed, safuClient, sealedV2, v1Record } from './fixtures.ts';

mock.timers.enable({ apis: ['setInterval', 'Date'] });

const KEY = 'safu:vault';
const seed = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);
const words = seedToWords(seed);
const pw = 'correct horse battery';
const publicKey = await publicKeyOf(seed);
const local = await LocalSigner.create(seed);
const safe: Address = '0x1111111111111111111111111111111111111111';
const bob: Address = '0x2222222222222222222222222222222222222222';
const client = safuClient(safe);
const tx = toSafeTx(ethTransfer(bob, 1n), 0n);

let prompts = 0;
const record = () => JSON.parse(localStorage.getItem(KEY) ?? 'null') as (SealedSeed & { proof: Hex }) | null;
/** A vault whose password prompt unlocks with `password`, else is dismissed. */
const make = (password?: string) => {
  const vault: BrowserVault = browserVault({
    client: () => client,
    relay: async () => undefined,
    async prompt() {
      prompts++;
      if (password) await vault.unlock(password);
      return !!password;
    },
  });
  return vault;
};
const worker = () => ModuleWorker.spawned.at(-1)!;

beforeEach(() => {
  localStorage.clear();
  prompts = 0;
});

test('a new key is sealed as version 3 with its public key and KeyProof, and stays unlocked in a worker', async () => {
  const vault = make();
  assert.deepEqual(await vault.state(), { status: 'none' });
  assert.equal(vault.account(), null);
  await assert.rejects(vault.save(words, 'short'), /Password too short/);
  await vault.save(words, pw);
  const rec = record()!;
  assert.deepEqual(Object.keys(rec).sort(), ['ct', 'iterations', 'iv', 'kdf', 'proof', 'publicKey', 'salt', 'v']);
  assert.deepEqual({ v: rec.v, publicKey: rec.publicKey, iterations: rec.iterations }, { v: 3, publicKey, iterations: 600_000 });
  assert.deepEqual(await open(rec, pw), seed);
  assert.ok(verify(publicKey, keyProofDigest(publicKey), rec.proof));
  assert.equal(rec.proof, local.keyProof());
  assert.deepEqual(vault.account(), { publicKey, owner: local.owner, proof: rec.proof });
  assert.deepEqual(await vault.state(), { status: 'unlocked', publicKey });
  assert.equal(worker().terminated, false);
  await assert.rejects(vault.save(words, pw), /already exists/);
});

test('a version 2 record is the key as it is: its account while locked, and signing unlocks it, never sealing it again', async () => {
  const signer = await LocalSigner.create(oldSeed);
  assert.equal(sealedV2.publicKey, signer.publicKey);
  const stored = { ...sealedV2, proof: signer.keyProof() };
  localStorage.setItem(KEY, JSON.stringify(stored));
  const vault = make(oldPassword);
  const account = { publicKey: signer.publicKey, owner: signer.owner, proof: stored.proof };
  assert.deepEqual(vault.account(), account);
  assert.deepEqual(await vault.state(), { status: 'locked', publicKey: signer.publicKey });
  await assert.rejects(vault.unlock('wrong password'), /Wrong password/);

  const sig = await vault.sign({ chainId: 100, safe, owner: signer.owner, tx });
  assert.equal(sig, signer.signSafeTx({ chainId: 100, safe, tx }).signature);
  assert.equal(prompts, 1);
  assert.deepEqual(await vault.state(), { status: 'unlocked', publicKey: signer.publicKey });
  assert.deepEqual(vault.account(), account);
  assert.deepEqual(record(), stored);
  assert.equal(await vault.backup(oldPassword), seedToWords(oldSeed));
});

test('a version 1 record is no key, so a key can be added or restored over it', async () => {
  localStorage.setItem(KEY, JSON.stringify(v1Record));
  const vault = make(oldPassword);
  assert.equal(vault.account(), null);
  assert.deepEqual(await vault.state(), { status: 'none' });
  await assert.rejects(vault.unlock(oldPassword), /No key/);
  await assert.rejects(vault.sign({ chainId: 100, safe, owner: local.owner, tx }), /No key/);
  assert.equal(prompts, 0);
  await vault.save(words, pw);
  assert.deepEqual(vault.account(), { publicKey, owner: local.owner, proof: record()!.proof });
});

test('a record whose public key is not its seed\'s is refused and kept, and its worker is terminated', async () => {
  const rec = { ...(await seal(seed, await publicKeyOf(oldSeed), pw, 1000)), proof: local.keyProof() };
  localStorage.setItem(KEY, JSON.stringify(rec));
  const vault = make();
  const spawned = ModuleWorker.spawned.length;
  await assert.rejects(vault.unlock(pw), /Key mismatch/);
  assert.equal(ModuleWorker.spawned.length, spawned + 1);
  assert.equal(worker().terminated, true);
  assert.deepEqual(record(), rec);
  assert.equal((await vault.state()).status, 'locked');
});

test('lock, page hide, idle, erase and a key changed in another tab each terminate the worker', async () => {
  const drops: [string, (vault: ReturnType<typeof make>) => unknown][] = [
    ['lock', (vault) => vault.lock()],
    ['page hide', () => dispatch('pagehide', {})],
    ['idle', () => mock.timers.tick(IDLE_MS + 60_000)],
    ['erase', (vault) => vault.erase()],
    ['another tab', () => dispatch('storage', { key: KEY })],
  ];
  for (const [what, drop] of drops) {
    localStorage.clear();
    const vault = make();
    await vault.save(words, pw);
    const w = worker();
    mock.timers.tick(IDLE_MS - 60_000);
    dispatch('storage', { key: 'safu:settings' });
    assert.equal(w.terminated, false, what);
    await drop(vault);
    assert.equal(w.terminated, true, what);
    assert.equal((await vault.state()).status, what === 'erase' ? 'none' : 'locked', what);
  }
});

test('signing checks the owner and the signing policy, and asks for the password only while locked', async () => {
  const vault = make();
  await vault.save(words, pw);
  const hash = safeTxHash({ chainId: 100, safe, tx });
  const sig = await vault.sign({ chainId: 100, safe, owner: local.owner, tx });
  assert.ok(verify(publicKey, ownerDigest(local.owner, hash), sig));
  assert.equal(sig, local.signSafeTx({ chainId: 100, safe, tx }).signature);
  assert.equal(await vault.signMessage({ chainId: 100, safe, owner: local.owner, hash }), local.signSafeMessage({ chainId: 100, safe, hash }).signature);
  await assert.rejects(vault.sign({ chainId: 100, safe, owner: bob, tx }), /not an owner of this key/);
  await assert.rejects(vault.signMessage({ chainId: 100, safe, owner: bob, hash }), /not an owner of this key/);
  await assert.rejects(vault.sign({ chainId: 100, safe, owner: local.owner, tx: { ...tx, gasPrice: 1n } }), /without a relayer/);
  assert.equal(prompts, 0);

  await vault.lock();
  await assert.rejects(vault.sign({ chainId: 100, safe, owner: local.owner, tx }), /Key locked/);
  assert.equal(prompts, 1);
});

test('a locked key keeps its account, and signing unlocks it through the password prompt', async () => {
  const vault = make(pw);
  await vault.save(words, pw);
  await vault.lock();
  assert.deepEqual(vault.account(), { publicKey, owner: local.owner, proof: record()!.proof });
  assert.deepEqual(await vault.state(), { status: 'locked', publicKey });
  const hash = safeTxHash({ chainId: 100, safe, tx });
  assert.equal(await vault.signMessage({ chainId: 100, safe, owner: local.owner, hash }), local.signSafeMessage({ chainId: 100, safe, hash }).signature);
  assert.equal(prompts, 1);
  assert.deepEqual(await vault.state(), { status: 'unlocked', publicKey });
});
