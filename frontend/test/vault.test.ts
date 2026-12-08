import { dispatch, ModuleWorker } from './browser.ts';
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import {
  deployments, earlierDeployments, ethTransfer, keyProofDigest, legacyVerify, LocalSigner, open, ownerAddress, ownerDigest, publicKeysOf, safeTxHash, seedToWords,
  toSafeTx, verify, type SealedSeed,
} from '@safu/sdk';
import type { Address, Hex, PublicClient } from 'viem';
import { browserVault, IDLE_MS } from '../src/lib/vault.ts';
import { safeClient, sealV1, v1Password, v1Record, v1Seed } from './fixtures.ts';

mock.timers.enable({ apis: ['setInterval', 'Date'] });

const KEY = 'safu:vault';
const seed = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);
const words = seedToWords(seed);
const pw = 'correct horse battery';
const keys = await publicKeysOf(seed);
const local = await LocalSigner.create(seed);
const other = await publicKeysOf(new Uint8Array(32).fill(9));
const SAFU_204 = earlierDeployments.find((d) => d.version === '2.0.4')!;
const safe: Address = '0x1111111111111111111111111111111111111111';
const bob: Address = '0x2222222222222222222222222222222222222222';
const legacyOwner = ownerAddress(keys.legacyPublicKey, SAFU_204.factory);
const coOwner = ownerAddress(other.legacyPublicKey, SAFU_204.factory);
const legacyKeys = new Map([[legacyOwner, keys.legacyPublicKey], [coOwner, other.legacyPublicKey]]);
const rekeySafe = safeClient({ safe, singleton: SAFU_204.singleton, owners: [coOwner, legacyOwner], legacyKeys });

let client: PublicClient;
let prompts = 0;
const record = () => JSON.parse(localStorage.getItem(KEY) ?? 'null') as (SealedSeed & { proof: Hex }) | null;
const make = () => browserVault({ client: () => client, relay: async () => undefined, prompt: async () => (prompts++, false) });
const worker = () => ModuleWorker.spawned.at(-1)!;

beforeEach(() => {
  localStorage.clear();
  prompts = 0;
  client = rekeySafe;
});

test('a new key is sealed as version 2 with both public keys and its KeyProof, and stays unlocked in a worker', async () => {
  const vault = make();
  assert.deepEqual(await vault.state(), { status: 'none' });
  assert.equal(vault.stored(), false);
  assert.equal(vault.account(), null);
  await assert.rejects(vault.save(words, 'short'), /Password too short/);
  await vault.save(words, pw);
  const rec = record()!;
  assert.deepEqual({ v: rec.v, publicKey: rec.publicKey, legacyPublicKey: rec.legacyPublicKey, iterations: rec.iterations }, { v: 2, ...keys, iterations: 600_000 });
  assert.deepEqual(await open(rec, pw), seed);
  assert.ok(verify(keys.publicKey, keyProofDigest(keys.publicKey), rec.proof));
  assert.equal(rec.proof, local.keyProof());
  assert.deepEqual(vault.account(), { ...keys, owner: ownerAddress(keys.publicKey), proof: rec.proof });
  assert.deepEqual(await vault.state(), { status: 'unlocked', publicKey: keys.publicKey });
  assert.equal(vault.stored(), true);
  assert.equal(worker().terminated, false);
  await assert.rejects(vault.save(words, pw), /already exists/);
});

test('a key sealed by an earlier app gives no account until its first unlock, which checks its legacy key and seals it again as version 2', async () => {
  const v1Keys = await publicKeysOf(v1Seed);
  localStorage.setItem(KEY, JSON.stringify(v1Record));
  const vault = make();
  assert.equal(vault.stored(), true);
  assert.equal(vault.account(), null);
  assert.deepEqual(await vault.state(), { status: 'locked' });
  await assert.rejects(vault.signRegistration({ chainId: 100, safe }), /Key locked/);
  await assert.rejects(vault.unlock('wrong password'), /Wrong password/);
  assert.deepEqual(record(), v1Record);

  await vault.unlock(v1Password);
  const rec = record()!;
  assert.deepEqual({ v: rec.v, publicKey: rec.publicKey, legacyPublicKey: rec.legacyPublicKey, iterations: rec.iterations }, { v: 2, ...v1Keys, iterations: 600_000 });
  assert.equal(rec.legacyPublicKey, v1Record.publicKey);
  assert.notEqual(rec.salt, v1Record.salt);
  assert.deepEqual(await open(rec, v1Password), v1Seed);
  assert.ok(verify(rec.publicKey, keyProofDigest(rec.publicKey), rec.proof));
  assert.deepEqual(vault.account(), { ...v1Keys, owner: ownerAddress(v1Keys.publicKey), proof: rec.proof });
  assert.deepEqual(await vault.state(), { status: 'unlocked', publicKey: v1Keys.publicKey });
  assert.equal(await vault.backup(v1Password), seedToWords(v1Seed));
});

test('a key sealed by an earlier app whose key is not its seed\'s legacy key is refused and kept, and its worker is terminated', async () => {
  const rec = await sealV1(Uint8Array.from(seed), other.legacyPublicKey, pw);
  localStorage.setItem(KEY, JSON.stringify(rec));
  const vault = make();
  const spawned = ModuleWorker.spawned.length;
  await assert.rejects(vault.unlock(pw), /Key mismatch/);
  assert.equal(ModuleWorker.spawned.length, spawned + 1);
  assert.equal(worker().terminated, true);
  assert.deepEqual(record(), rec);
  assert.deepEqual(await vault.state(), { status: 'locked' });
  assert.equal(vault.account(), null);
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

test('signing uses the key of the owner\'s scheme and asks for the password only while locked', async () => {
  const vault = make();
  await vault.save(words, pw);
  const tx = toSafeTx(ethTransfer(bob, 1n), 0n);
  const hash = safeTxHash({ chainId: 100, safe, tx });

  client = safeClient({ safe, singleton: deployments.Safu, owners: [local.owner] });
  const sig = await vault.sign({ chainId: 100, safe, owner: local.owner, tx });
  assert.ok(verify(keys.publicKey, ownerDigest(local.owner, hash), sig));
  assert.equal(sig, local.signSafeTx({ chainId: 100, safe, tx }).signature);

  client = rekeySafe;
  const legacySig = await vault.sign({ chainId: 100, safe, owner: legacyOwner, tx });
  assert.ok(legacyVerify(keys.legacyPublicKey, ownerDigest(legacyOwner, hash), legacySig));
  assert.equal(legacySig, local.signSafeTx({ chainId: 100, safe, tx, owner: legacyOwner }).signature);

  for (const owner of [coOwner, ownerAddress(keys.publicKey, SAFU_204.factory), ownerAddress(keys.legacyPublicKey)]) {
    await assert.rejects(vault.sign({ chainId: 100, safe, owner, tx }), /not an owner of this key/);
  }
  assert.equal(prompts, 0);

  await vault.lock();
  await assert.rejects(vault.sign({ chainId: 100, safe, owner: legacyOwner, tx }), /Key locked/);
  assert.equal(prompts, 1);
});

test('a registration is signed only while unlocked, without asking, and only for a rekey Safe the legacy key\'s owner owns', async () => {
  const vault = make();
  await assert.rejects(vault.signRegistration({ chainId: 100, safe }), /No key/);
  await vault.save(words, pw);
  assert.deepEqual(await vault.signRegistration({ chainId: 100, safe }), local.signRegistration({ chainId: 100, safe, owner: legacyOwner }));

  const refused = [
    safeClient({ safe, singleton: deployments.Safu, owners: [local.owner] }),
    safeClient({ safe, singleton: SAFU_204.singleton, owners: [coOwner], legacyKeys }),
    safeClient({ safe, singleton: SAFU_204.singleton, owners: [ownerAddress(keys.publicKey, SAFU_204.factory)], legacyKeys: new Map([[ownerAddress(keys.publicKey, SAFU_204.factory), keys.publicKey]]) }),
  ];
  for (const c of refused) {
    client = c;
    await assert.rejects(vault.signRegistration({ chainId: 100, safe }), /not an owner of this Safe/);
  }

  client = rekeySafe;
  await vault.lock();
  await assert.rejects(vault.signRegistration({ chainId: 100, safe }), /Key locked/);
  assert.equal(prompts, 0);
});
