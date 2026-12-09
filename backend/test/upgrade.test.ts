import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import {
  concat, createPublicClient, createWalletClient, encodeFunctionData, getAddress, hashTypedData, http, keccak256, pad, zeroAddress, type Address, type Hex, type PublicClient,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  apiClient, ApiError, creationCode, deleteProposalHash, deployments, earlierDeployments, editOwners, ethTransfer, getSafe, LocalSigner, migrationAbi, ownerAddress,
  ownerDigest, ownerFactoryAbiN16, packPqSignatures, prepareExecution, registrationHash, safeAbi, safeTxFromJson, safeTxHash, safuOwnerAbi, Signer, SignerN16, toSafeTx,
  type Api, type Registration,
} from '@safu/sdk';
import { payloads } from '@safu/sdk/payloads';
import { createApp, loadConfig } from '../src/app.ts';
import { openDb } from '../src/db.ts';

type Payload = { name: string; to: Address; data: Hex; address: Address; codehash: Hex };

const SAFU_205 = earlierDeployments.find((d) => d.version === '2.0.5')!;
const CHAIN_ID = 31337;
const MAGIC = '0x1626ba7e';
const oldPayloads = JSON.parse(readFileSync(new URL('./fixtures/safu-2.0.5.json', import.meta.url), 'utf8')) as Payload[];
const currentPayloads = payloads.filter((p) => !p.official) as unknown as Payload[];
const seeds = [1, 2, 3].map((i) => new Uint8Array(32).fill(i));
/** Safu 2.0.5's KeyProof and registration, of a 32-byte (n16) key. */
const keyProof205 = (publicKey: Hex) =>
  ({ domain: { name: 'safu', version: '1' }, types: { KeyProof: [{ name: 'publicKey', type: 'bytes32' }] }, primaryType: 'KeyProof', message: { publicKey } }) as const;
const registration205 = (safe: Address, publicKey: Hex) => ({
  domain: { name: 'safu', version: '1', chainId: CHAIN_ID },
  types: { PQOwnerRegistration: [{ name: 'safe', type: 'address' }, { name: 'publicKey', type: 'bytes32' }] },
  primaryType: 'PQOwnerRegistration',
  message: { safe, publicKey },
}) as const;
const skip = (() => {
  try {
    execFileSync('anvil', ['--version'], { stdio: 'ignore' });
    return false;
  } catch {
    return 'needs anvil (Foundry) on PATH';
  }
})();

let anvil: ChildProcess | undefined;
let server: ReturnType<typeof createApp> | undefined;
let client: PublicClient;
let api: Api;
let from: Address;
let send: (to: Address, data: Hex) => Promise<Hex>;
let a: LocalSigner;
let b: LocalSigner;
let c: LocalSigner;
/** The Safu 2.0.5 owners of a, b and c's n16 keys. */
let oldA: Address;
let oldB: Address;
let oldC: Address;
let safe: Address;
let proof205: Hex;
let ecdsaRegistration205: Registration;

const rejects = (p: Promise<unknown>, status: number, message: RegExp) =>
  assert.rejects(p, (e) => e instanceof ApiError && e.status === status && message.test(e.message));

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

function signWith(Scheme: typeof Signer | typeof SignerN16, seed: Uint8Array, digest: Hex): Hex {
  const s = new Scheme(seed);
  try {
    return s.sign(digest);
  } finally {
    s.dispose();
  }
}

/** A registration of `publicKey` signed by the n16 key of `seed` as its Safu 2.0.5 owner `signer`. */
function registrationByOldOwner(seed: Uint8Array, signer: Address, publicKey: Hex): Registration {
  return { safe, publicKey, signer, signature: signWith(SignerN16, seed, ownerDigest(signer, registrationHash({ chainId: CHAIN_ID, safe, publicKey }), 'n16')) };
}

before(async () => {
  if (skip) return;
  const port = await freePort();
  anvil = spawn('anvil', ['--port', String(port), '--chain-id', String(CHAIN_ID), '--quiet'], { stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}`;
  client = createPublicClient({ transport: http(url), pollingInterval: 100 }) as PublicClient;
  for (let i = 0; ; i++) {
    try {
      await client.getChainId();
      break;
    } catch (e) {
      if (i > 150) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  const wallet = createWalletClient({ transport: http(url) });
  [from] = await wallet.getAddresses();
  const mined = async (hash: Hex) => {
    const receipt = await client.waitForTransactionReceipt({ hash });
    assert.equal(receipt.status, 'success');
    return receipt;
  };
  send = async (to, data) => (await mined(await wallet.sendTransaction({ account: from, chain: null, to, data }))).transactionHash;
  for (const p of [...currentPayloads, ...oldPayloads]) await send(p.to, p.data);

  [a, b, c] = await Promise.all(seeds.map((s) => LocalSigner.create(s)));
  [oldA, oldB, oldC] = [a, b, c].map((s) => ownerAddress(s.legacyPublicKey, SAFU_205.factory));
  for (const s of [a, b, c]) {
    await send(SAFU_205.factory, encodeFunctionData({ abi: ownerFactoryAbiN16, functionName: 'deploy', args: [s.legacyPublicKey] }));
  }
  const proxy = await mined(await wallet.sendTransaction({ account: from, chain: null, data: concat([creationCode.SafeProxy, pad(SAFU_205.singleton)]) }));
  safe = getAddress(proxy.contractAddress!);
  await send(safe, encodeFunctionData({
    abi: safeAbi, functionName: 'setup', args: [[oldA, oldB], 2n, zeroAddress, '0x', zeroAddress, zeroAddress, 0n, zeroAddress],
  }));

  // A database from Safu 2.0.5's backend: a's n16 KeyProof under the 2.0.5 verifier and an ECDSA registration of that key.
  proof205 = signWith(SignerN16, seeds[0], ownerDigest(oldA, hashTypedData(keyProof205(a.legacyPublicKey)), 'n16'));
  const eoa = privateKeyToAccount(generatePrivateKey());
  ecdsaRegistration205 = { safe, publicKey: a.legacyPublicKey, signer: eoa.address, signature: await eoa.signTypedData(registration205(safe, a.legacyPublicKey)) };
  const dbPath = join(mkdtempSync(join(tmpdir(), 'safu-upgrade-')), 'safu.sqlite');
  openDb(dbPath).close();
  const raw = new DatabaseSync(dbPath);
  raw.prepare('insert into keys (public_key, proof, verifier) values (?, ?, ?)').run(a.legacyPublicKey, proof205, SAFU_205.verifier);
  raw.prepare('insert into registrations (chain_id, safe, signer, public_key, signature) values (?, ?, ?, ?, ?)')
    .run(CHAIN_ID, ecdsaRegistration205.safe, ecdsaRegistration205.signer, ecdsaRegistration205.publicKey, ecdsaRegistration205.signature);
  raw.close();

  server = createApp(loadConfig({
    CHAINS: String(CHAIN_ID), [`RPC_URLS_${CHAIN_ID}`]: url, DB_PATH: dbPath, RELAYER: 'on', RELAYER_KEY: generatePrivateKey(), RELAY_FEE_BPS: '5',
  }));
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  api = apiClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
});

after(() => {
  server?.close();
  for (const s of [a, b, c]) s?.dispose();
  anvil?.kill();
});

test("the payloads deploy Safu 2.0.6, the fixture Safu 2.0.5's verifier, owner factory and singleton, and the Safe is a rekey Safe of two n16 owners", { skip }, async () => {
  assert.deepEqual(oldPayloads.map((p) => [p.name, p.address]), [
    ['LeanSphincsVerifier', SAFU_205.verifier], ['SafuOwnerFactory', SAFU_205.factory], ['Safu', SAFU_205.singleton],
  ]);
  assert.deepEqual(currentPayloads.map((p) => p.address), [deployments.LeanSphincsVerifier, deployments.SafuOwnerFactory, deployments.Safu, deployments.SafuMigration]);
  for (const p of [...currentPayloads, ...oldPayloads]) assert.equal(keccak256((await client.getCode({ address: p.address }))!), p.codehash, p.name);
  const info = await getSafe(client, safe);
  assert.deepEqual([info.version, info.rekey, info.threshold], ['2.0.5', true, 2]);
  assert.deepEqual(info.owners, [{ address: oldA, publicKey: a.legacyPublicKey }, { address: oldB, publicKey: b.legacyPublicKey }]);
});

test('only n18 KeyProofs under the current verifier prove a key; a Safu 2.0.5 one, stored or sent, proves nothing', { skip }, async () => {
  assert.equal(await client.readContract({
    address: oldA, abi: safuOwnerAbi, functionName: 'isValidSignature', args: [hashTypedData(keyProof205(a.legacyPublicKey)), proof205],
  }), MAGIC);
  await rejects(api.key(a.legacyPublicKey), 400, /bad publicKey/);
  await rejects(api.putKey(a.legacyPublicKey, proof205), 400, /bad publicKey/);
  await rejects(api.putKey(a.publicKey, proof205), 400, /bad proof/);
  await rejects(api.putKey(c.publicKey, a.keyProof()), 400, /bad proof/);
  for (const s of [a, c]) assert.deepEqual(await api.putKey(s.publicKey, s.keyProof()), { proven: true });
  assert.deepEqual(await api.key(a.publicKey), { proven: true, proof: a.keyProof() });
  assert.deepEqual(await api.key(b.publicKey), { proven: false });
});

test("a Safu 2.0.5 SafuOwner registers its holder's n18 key by ERC-1271; the key, owner, proven-key, signature and superseded checks hold", { skip }, async () => {
  // The registration stored for 2.0.5 is of a key no KeyProof proves any more.
  assert.deepEqual(await api.registrations(CHAIN_ID, safe), []);
  const regA = a.signRegistration({ chainId: CHAIN_ID, safe, owner: oldA });
  assert.equal(regA.publicKey, a.publicKey);
  await rejects(api.putRegistration(CHAIN_ID, ecdsaRegistration205), 400, /bad publicKey/);
  await rejects(api.putRegistration(CHAIN_ID, { ...regA, publicKey: a.legacyPublicKey }), 400, /bad publicKey/);
  await rejects(api.putRegistration(CHAIN_ID, c.signRegistration({ chainId: CHAIN_ID, safe, owner: oldC })), 400, /not an owner/);
  // The n18 key cannot sign for its n16 owner, nor one owner for another.
  const digest = ownerDigest(oldA, registrationHash({ chainId: CHAIN_ID, safe, publicKey: a.publicKey }));
  await rejects(api.putRegistration(CHAIN_ID, { ...regA, signature: signWith(Signer, seeds[0], digest) }), 400, /bad signature/);
  await rejects(api.putRegistration(CHAIN_ID, { ...regA, signer: oldB }), 400, /bad signature/);
  assert.deepEqual(await api.putRegistration(CHAIN_ID, regA), regA);

  const regB = b.signRegistration({ chainId: CHAIN_ID, safe, owner: oldB });
  await rejects(api.putRegistration(CHAIN_ID, regB), 400, /key not proven/);
  assert.deepEqual(await api.putKey(b.publicKey, b.keyProof()), { proven: true });
  const regBOfC = registrationByOldOwner(seeds[1], oldB, c.publicKey);
  assert.deepEqual(await api.putRegistration(CHAIN_ID, regBOfC), regBOfC);
  assert.deepEqual(await api.putRegistration(CHAIN_ID, regB), regB);
  await rejects(api.putRegistration(CHAIN_ID, regBOfC), 400, /registration superseded/);
  assert.deepEqual(await api.registrations(CHAIN_ID, safe), [regA, regB].sort((x, y) => (x.signer < y.signer ? -1 : 1)));
});

test('a migrate on a rekey Safe that installs an n16 key is refused by the proven-key rule and by the signing policy', { skip }, async () => {
  assert.throws(() => editOwners([a.legacyPublicKey, b.publicKey], 2), /bad public key/);
  const data = encodeFunctionData({ abi: migrationAbi, functionName: 'migrate', args: [[a.legacyPublicKey, b.publicKey], 2n] });
  const tx = toSafeTx({ to: deployments.SafuMigration, value: 0n, data, operation: 1 }, 0n);
  await rejects(api.proposeTx(CHAIN_ID, safe, tx, { ...a.signSafeTx({ chainId: CHAIN_ID, safe, tx, owner: oldA }), kind: 'pq' }), 400, new RegExp(`key not proven: ${a.legacyPublicKey}`));
  await rejects(api.relayQuote(CHAIN_ID, safe, tx), 400, new RegExp(`^bad public key ${a.legacyPublicKey}$`));
  assert.deepEqual(await api.txs(CHAIN_ID, safe), []);
});

test("n16 owners' signatures verify on chain: the upgrade to the registered n18 keys is proposed, signed and executed", { skip }, async () => {
  const tx = toSafeTx(editOwners([a.publicKey, b.publicKey], 2), 0n);
  const hash = safeTxHash({ chainId: CHAIN_ID, safe, tx });
  const sigA = { ...a.signSafeTx({ chainId: CHAIN_ID, safe, tx, owner: oldA }), kind: 'pq' as const };
  assert.equal(sigA.signature.length, 2 + 2 * 7740);
  await rejects(api.proposeTx(CHAIN_ID, safe, tx, { ...a.signSafeTx({ chainId: CHAIN_ID, safe, tx }), kind: 'pq' }), 400, /not an owner/);
  await rejects(api.proposeTx(CHAIN_ID, safe, tx, { ...sigA, signature: signWith(Signer, seeds[0], ownerDigest(oldA, hash)) }), 400, /bad signature/);
  await rejects(api.proposeTx(CHAIN_ID, safe, tx, { ...sigA, signature: signWith(SignerN16, seeds[0], hash) }), 400, /bad signature/);
  const queued = await api.proposeTx(CHAIN_ID, safe, tx, sigA);
  assert.equal(queued.safeTxHash, hash);
  assert.equal(queued.proposer, oldA);
  await rejects(api.addSignature(CHAIN_ID, hash, { ...sigA, owner: oldB }), 400, /bad signature/);
  const signed = await api.addSignature(CHAIN_ID, hash, { ...b.signSafeTx({ chainId: CHAIN_ID, safe, tx, owner: oldB }), kind: 'pq' });
  assert.deepEqual(signed.signatures.map((s) => s.owner).sort(), [oldA, oldB].sort());

  const other = toSafeTx(ethTransfer(from, 0n), 0n);
  const otherHash = safeTxHash({ chainId: CHAIN_ID, safe, tx: other });
  await api.proposeTx(CHAIN_ID, safe, other, { ...b.signSafeTx({ chainId: CHAIN_ID, safe, tx: other, owner: oldB }), kind: 'pq' });
  const consent = b.signSafeMessage({ chainId: CHAIN_ID, safe, hash: deleteProposalHash({ chainId: CHAIN_ID, safe, safeTxHash: otherHash }), owner: oldB });
  assert.deepEqual(await api.deleteTx(CHAIN_ID, otherHash, { ...consent, kind: 'pq' }), { deleted: true });

  const exec = await prepareExecution(client, { safe, tx: safeTxFromJson(signed.tx), signatures: packPqSignatures(signed.signatures), from });
  const txHash = await send(exec.to, exec.data);
  const info = await getSafe(client, safe);
  assert.deepEqual([info.version, info.rekey, info.threshold], ['2.0.6', false, 2]);
  assert.deepEqual(info.owners, [{ address: a.owner, publicKey: a.publicKey }, { address: b.owner, publicKey: b.publicKey }]);
  let done = await api.tx(CHAIN_ID, hash);
  for (let i = 0; i < 40 && !done.executed; i++) {
    await new Promise((r) => setTimeout(r, 250));
    done = await api.tx(CHAIN_ID, hash);
  }
  assert.deepEqual([done.executed, done.executionTxHash], [true, txHash]);

  // From now on only the n18 owners sign, with 9,930-byte signatures.
  const next = toSafeTx(ethTransfer(from, 0n), 1n);
  await rejects(api.proposeTx(CHAIN_ID, safe, next, { ...a.signSafeTx({ chainId: CHAIN_ID, safe, tx: next, owner: oldA }), kind: 'pq' }), 400, /not an owner/);
  const sigNext = { ...a.signSafeTx({ chainId: CHAIN_ID, safe, tx: next }), kind: 'pq' as const };
  assert.equal(sigNext.signature.length, 2 + 2 * 9930);
  assert.equal((await api.proposeTx(CHAIN_ID, safe, next, sigNext)).proposer, a.owner);
});
