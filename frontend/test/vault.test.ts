import { dispatch, ModuleWorker } from './browser.ts';
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import {
  deployments, earlierDeployments, ethTransfer, keyProofDigest, LocalSigner, open, ownerAddress, ownerDigest, publicKeysOf, registrationHash, safeTxHash, seal,
  SCHEMES, seedToWords, toSafeTx, verify, verifyN16, type SealedSeed,
} from '@safu/sdk';
import { size, type Address, type Hex, type PublicClient } from 'viem';
import { browserVault, IDLE_MS, type BrowserVault } from '../src/lib/vault.ts';
import { n16Proof, oldPassword, oldSeed, safeClient, sealedV2, sealedV3, sealV3, v1Record } from './fixtures.ts';

mock.timers.enable({ apis: ['setInterval', 'Date'] });

const KEY = 'safu:vault';
const seed = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);
const words = seedToWords(seed);
const pw = 'correct horse battery';
const keys = await publicKeysOf(seed);
const local = await LocalSigner.create(seed);
const other = await publicKeysOf(new Uint8Array(32).fill(9));
const SAFU_205 = earlierDeployments.find((d) => d.version === '2.0.5')!;
const safe: Address = '0x1111111111111111111111111111111111111111';
const bob: Address = '0x2222222222222222222222222222222222222222';
const tx = toSafeTx(ethTransfer(bob, 1n), 0n);
/** The account's and a co-owner's owner in a Safu 2.0.5 Safe: their n16 keys under Safu 2.0.5's factory. */
const n16Owner = ownerAddress(keys.legacyPublicKey, SAFU_205.factory);
const coOwner = ownerAddress(other.legacyPublicKey, SAFU_205.factory);
const n16Keys = new Map([[n16Owner, keys.legacyPublicKey], [coOwner, other.legacyPublicKey]]);
const safuSafe = safeClient({ safe, singleton: deployments.Safu, owners: [local.owner] });
const safe205 = safeClient({ safe, singleton: SAFU_205.singleton, owners: [coOwner, n16Owner], n16Keys });

let client: PublicClient;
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
  client = safuSafe;
});

test('a new key is sealed as version 4 with both public keys and its n18 KeyProof, and stays unlocked in a worker', async () => {
  const vault = make();
  assert.deepEqual(await vault.state(), { status: 'none' });
  assert.equal(vault.stored(), false);
  assert.equal(vault.account(), null);
  await assert.rejects(vault.save(words, 'short'), /Password too short/);
  await vault.save(words, pw);
  const rec = record()!;
  assert.deepEqual(Object.keys(rec).sort(), ['ct', 'iterations', 'iv', 'kdf', 'legacyPublicKey', 'proof', 'publicKey', 'salt', 'v']);
  assert.deepEqual({ v: rec.v, publicKey: rec.publicKey, legacyPublicKey: rec.legacyPublicKey, iterations: rec.iterations }, { v: 4, ...keys, iterations: 600_000 });
  assert.equal(size(rec.publicKey), SCHEMES.n18.publicKeyLength);
  assert.deepEqual(await open(rec, pw), seed);
  assert.equal(size(rec.proof), SCHEMES.n18.signatureLength);
  assert.ok(verify(keys.publicKey, keyProofDigest(keys.publicKey), rec.proof));
  assert.equal(rec.proof, local.keyProof());
  assert.deepEqual(vault.account(), { ...keys, owner: local.owner, proof: rec.proof });
  assert.deepEqual(await vault.state(), { status: 'unlocked', publicKey: keys.publicKey });
  assert.equal(vault.stored(), true);
  assert.equal(worker().terminated, false);
  await assert.rejects(vault.save(words, pw), /already exists/);
});

for (const [name, sealed] of [['3 (Safu 2.0.5)', sealedV3], ['2', sealedV2]] as const) {
  test(`a version ${name} record gives no account until its first unlock, which checks its n16 key and seals it again as version 4`, async () => {
    const signer = await LocalSigner.create(oldSeed);
    assert.equal(sealed.publicKey, signer.legacyPublicKey);
    const stored = { ...sealed, proof: n16Proof };
    localStorage.setItem(KEY, JSON.stringify(stored));
    const vault = make(oldPassword);
    assert.equal(vault.stored(), true);
    assert.equal(vault.account(), null);
    assert.deepEqual(await vault.state(), { status: 'locked' });
    await assert.rejects(vault.sign({ chainId: 100, safe, owner: signer.owner, tx }), /Key locked/);
    await assert.rejects(vault.unlock('wrong password'), /Wrong password/);
    assert.deepEqual(record(), stored);
    assert.equal(prompts, 0);

    await vault.unlock(oldPassword);
    const rec = record()!;
    assert.deepEqual(
      { v: rec.v, publicKey: rec.publicKey, legacyPublicKey: rec.legacyPublicKey, proof: rec.proof },
      { v: 4, publicKey: signer.publicKey, legacyPublicKey: sealed.publicKey, proof: signer.keyProof() },
    );
    assert.deepEqual(await open(rec, oldPassword), oldSeed);
    assert.deepEqual(vault.account(), { publicKey: signer.publicKey, legacyPublicKey: signer.legacyPublicKey, owner: signer.owner, proof: rec.proof });
    assert.deepEqual(await vault.state(), { status: 'unlocked', publicKey: signer.publicKey });
    assert.equal(await vault.backup(oldPassword), seedToWords(oldSeed));
  });
}

test('a version 1 record is no key, so a key can be added or restored over it', async () => {
  localStorage.setItem(KEY, JSON.stringify(v1Record));
  const vault = make(oldPassword);
  assert.equal(vault.stored(), false);
  assert.equal(vault.account(), null);
  assert.deepEqual(await vault.state(), { status: 'none' });
  await assert.rejects(vault.unlock(oldPassword), /No key/);
  await assert.rejects(vault.sign({ chainId: 100, safe, owner: local.owner, tx }), /No key/);
  assert.equal(prompts, 0);
  await vault.save(words, pw);
  assert.deepEqual(vault.account(), { ...keys, owner: local.owner, proof: record()!.proof });
});

test('a record whose public keys are not its seed\'s is refused and kept, and its worker is terminated', async () => {
  const records = [
    { ...(await seal(seed, await publicKeysOf(oldSeed), pw, 1000)), proof: local.keyProof() },
    { ...(await seal(seed, { ...keys, legacyPublicKey: other.legacyPublicKey }, pw, 1000)), proof: local.keyProof() },
    await sealV3(Uint8Array.from(seed), other.legacyPublicKey, pw),
  ];
  for (const rec of records) {
    localStorage.setItem(KEY, JSON.stringify(rec));
    const vault = make();
    const spawned = ModuleWorker.spawned.length;
    await assert.rejects(vault.unlock(pw), /Key mismatch/);
    assert.equal(ModuleWorker.spawned.length, spawned + 1);
    assert.equal(worker().terminated, true);
    assert.deepEqual(record(), rec);
    assert.equal((await vault.state()).status, 'locked');
  }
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

test('signing uses the key of the owner\'s scheme, checks the owner and the signing policy, and asks for the password only while locked', async () => {
  const vault = make();
  await vault.save(words, pw);
  const hash = safeTxHash({ chainId: 100, safe, tx });

  const sig = await vault.sign({ chainId: 100, safe, owner: local.owner, tx });
  assert.equal(size(sig), SCHEMES.n18.signatureLength);
  assert.ok(verify(keys.publicKey, ownerDigest(local.owner, hash), sig));
  assert.equal(sig, local.signSafeTx({ chainId: 100, safe, tx }).signature);
  assert.equal(await vault.signMessage({ chainId: 100, safe, owner: local.owner, hash }), local.signSafeMessage({ chainId: 100, safe, hash }).signature);

  client = safe205;
  const n16Sig = await vault.sign({ chainId: 100, safe, owner: n16Owner, tx });
  assert.equal(size(n16Sig), SCHEMES.n16.signatureLength);
  assert.ok(verifyN16(keys.legacyPublicKey, ownerDigest(n16Owner, hash, 'n16'), n16Sig));
  assert.equal(n16Sig, local.signSafeTx({ chainId: 100, safe, tx, owner: n16Owner }).signature);
  assert.equal(
    await vault.signMessage({ chainId: 100, safe, owner: n16Owner, hash }),
    local.signSafeMessage({ chainId: 100, safe, hash, owner: n16Owner }).signature,
  );

  for (const owner of [bob, coOwner]) {
    await assert.rejects(vault.sign({ chainId: 100, safe, owner, tx }), /not an owner of this key/);
    await assert.rejects(vault.signMessage({ chainId: 100, safe, owner, hash }), /not an owner of this key/);
  }
  await assert.rejects(vault.sign({ chainId: 100, safe, owner: n16Owner, tx: { ...tx, gasPrice: 1n } }), /without a relayer/);
  assert.equal(prompts, 0);

  await vault.lock();
  await assert.rejects(vault.sign({ chainId: 100, safe, owner: n16Owner, tx }), /Key locked/);
  assert.equal(prompts, 1);
});

test('a locked key keeps its account, and signing unlocks it through the password prompt', async () => {
  const vault = make(pw);
  await vault.save(words, pw);
  await vault.lock();
  assert.deepEqual(vault.account(), { ...keys, owner: local.owner, proof: record()!.proof });
  assert.deepEqual(await vault.state(), { status: 'locked', publicKey: keys.publicKey });
  const hash = safeTxHash({ chainId: 100, safe, tx });
  assert.equal(await vault.signMessage({ chainId: 100, safe, owner: local.owner, hash }), local.signSafeMessage({ chainId: 100, safe, hash }).signature);
  assert.equal(prompts, 1);
  assert.deepEqual(await vault.state(), { status: 'unlocked', publicKey: keys.publicKey });
});

test('the n18 key is registered only while unlocked, without asking, and only with a Safu 2.0.5 Safe the n16 key\'s owner owns', async () => {
  const vault = make(pw);
  client = safe205;
  await assert.rejects(vault.signRegistration({ chainId: 100, safe }), /No key/);
  await vault.save(words, pw);
  const reg = await vault.signRegistration({ chainId: 100, safe });
  assert.deepEqual(reg, local.signRegistration({ chainId: 100, safe, owner: n16Owner }));
  assert.deepEqual({ safe: reg.safe, publicKey: reg.publicKey, signer: reg.signer }, { safe, publicKey: keys.publicKey, signer: n16Owner });
  assert.ok(verifyN16(keys.legacyPublicKey, ownerDigest(n16Owner, registrationHash({ chainId: 100, safe, publicKey: keys.publicKey }), 'n16'), reg.signature));

  for (const c of [safuSafe, safeClient({ safe, singleton: SAFU_205.singleton, owners: [coOwner], n16Keys })]) {
    client = c;
    await assert.rejects(vault.signRegistration({ chainId: 100, safe }), /not an owner of this Safe/);
  }

  client = safe205;
  await vault.lock();
  await assert.rejects(vault.signRegistration({ chainId: 100, safe }), /Key locked/);
  assert.equal(prompts, 0);
});
