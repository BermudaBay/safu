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
  apiClient, ApiError, creationCode, deleteProposalHash, deployments, earlierDeployments, editOwners, ethTransfer, getSafe, keyProofTypedData, LegacySigner,
  LocalSigner, ownerAddress, ownerDigest, ownerFactoryAbi, packPqSignatures, prepareExecution, registrationHash, registrationTypedData, safeAbi, safeTxFromJson,
  safeTxHash, safuOwnerAbi, Signer, toSafeTx, type Api, type Registration,
} from '@safu/sdk';
import { payloads } from '@safu/sdk/payloads';
import { createApp, loadConfig } from '../src/app.ts';

type Payload = { name: string; to: Address; data: Hex; address: Address; codehash: Hex };

const SAFU_204 = earlierDeployments.find((d) => d.version === '2.0.4')!;
const CHAIN_ID = 31337;
const MAGIC = '0x1626ba7e';
const legacyPayloads = JSON.parse(readFileSync(new URL('./fixtures/safu-2.0.4.json', import.meta.url), 'utf8')) as Payload[];
const currentPayloads = payloads.filter((p) => !p.official) as unknown as Payload[];
const previousSchema = readFileSync(new URL('./fixtures/schema-before-key-verifier.sql', import.meta.url), 'utf8');
const seeds = [1, 2, 3].map((i) => new Uint8Array(32).fill(i));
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
let legacyA: Address;
let legacyB: Address;
let legacyC: Address;
let safe: Address;
let legacyProof: Hex;
let ecdsaRegistration: Registration;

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

function signWith(Scheme: typeof Signer | typeof LegacySigner, seed: Uint8Array, digest: Hex): Hex {
  const s = new Scheme(seed);
  try {
    return s.sign(digest);
  } finally {
    s.dispose();
  }
}

function registrationByLegacyOwner(seed: Uint8Array, signer: Address, publicKey: Hex): Registration {
  return { safe, publicKey, signer, signature: signWith(LegacySigner, seed, ownerDigest(signer, registrationHash({ chainId: CHAIN_ID, safe, publicKey }))) };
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
  for (const p of [...currentPayloads, ...legacyPayloads]) await send(p.to, p.data);

  [a, b, c] = await Promise.all(seeds.map((s) => LocalSigner.create(s)));
  [legacyA, legacyB, legacyC] = [a, b, c].map((s) => ownerAddress(s.legacyPublicKey, SAFU_204.factory));
  for (const s of [a, b, c]) {
    await send(SAFU_204.factory, encodeFunctionData({ abi: ownerFactoryAbi, functionName: 'deploy', args: [s.legacyPublicKey] }));
  }
  const proxy = await mined(await wallet.sendTransaction({ account: from, chain: null, data: concat([creationCode.SafeProxy, pad(SAFU_204.singleton)]) }));
  safe = getAddress(proxy.contractAddress!);
  await send(safe, encodeFunctionData({
    abi: safeAbi, functionName: 'setup', args: [[legacyA, legacyB], 2n, zeroAddress, '0x', zeroAddress, zeroAddress, 0n, zeroAddress],
  }));

  legacyProof = signWith(LegacySigner, seeds[0], ownerDigest(legacyA, hashTypedData(keyProofTypedData(a.legacyPublicKey))));
  const eoa = privateKeyToAccount(generatePrivateKey());
  ecdsaRegistration = {
    safe, publicKey: a.legacyPublicKey, signer: eoa.address,
    signature: await eoa.signTypedData(registrationTypedData({ chainId: CHAIN_ID, safe, publicKey: a.legacyPublicKey })),
  };
  const dbPath = join(mkdtempSync(join(tmpdir(), 'safu-upgrade-')), 'safu.sqlite');
  const raw = new DatabaseSync(dbPath);
  raw.exec(previousSchema);
  raw.prepare('insert into keys (public_key, proof) values (?, ?)').run(a.legacyPublicKey, legacyProof);
  raw.prepare('insert into registrations (chain_id, safe, signer, public_key, signature) values (?, ?, ?, ?, ?)')
    .run(CHAIN_ID, ecdsaRegistration.safe, ecdsaRegistration.signer, ecdsaRegistration.publicKey, ecdsaRegistration.signature);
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

test("the payloads deploy Safu 2.0.5, the fixture Safu 2.0.4's verifier, owner factory and singleton, and the Safe is a rekey Safe of two legacy owners", { skip }, async () => {
  assert.deepEqual(legacyPayloads.map((p) => [p.name, p.address]), [
    ['LeanSphincsLayeredAsm', SAFU_204.verifier], ['SafuOwnerFactory', SAFU_204.factory], ['Safu', SAFU_204.singleton],
  ]);
  assert.deepEqual(currentPayloads.map((p) => p.address), [deployments.LeanSphincsVerifier, deployments.SafuOwnerFactory, deployments.Safu, deployments.SafuMigration]);
  for (const p of [...currentPayloads, ...legacyPayloads]) assert.equal(keccak256((await client.getCode({ address: p.address }))!), p.codehash, p.name);
  const info = await getSafe(client, safe);
  assert.deepEqual([info.version, info.rekey, info.threshold], ['2.0.4', true, 2]);
  assert.deepEqual(info.owners, [{ address: legacyA, publicKey: a.legacyPublicKey }, { address: legacyB, publicKey: b.legacyPublicKey }]);
});

test('only KeyProofs under the current verifier prove a key; one stored before the verifier column proves nothing', { skip }, async () => {
  assert.equal(await client.readContract({
    address: legacyA, abi: safuOwnerAbi, functionName: 'isValidSignature', args: [hashTypedData(keyProofTypedData(a.legacyPublicKey)), legacyProof],
  }), MAGIC);
  assert.deepEqual(await api.key(a.legacyPublicKey), { proven: false });
  await rejects(api.putKey(a.legacyPublicKey, legacyProof), 400, /bad proof/);
  assert.deepEqual(await api.key(a.legacyPublicKey), { proven: false });
  await rejects(api.putKey(c.publicKey, a.keyProof()), 400, /bad proof/);
  for (const s of [a, c]) assert.deepEqual(await api.putKey(s.publicKey, s.keyProof()), { proven: true });
  assert.deepEqual(await api.key(a.publicKey), { proven: true, proof: a.keyProof() });
  assert.deepEqual(await api.key(b.publicKey), { proven: false });
});

test("a rekey Safe's legacy SafuOwner registers its holder's new key by ERC-1271; the owner, proven-key, signature and superseded checks hold", { skip }, async () => {
  assert.deepEqual(await api.registrations(CHAIN_ID, safe), []);
  const regA = a.signRegistration({ chainId: CHAIN_ID, safe, owner: legacyA });
  assert.equal(regA.publicKey, a.publicKey);
  await rejects(api.putRegistration(CHAIN_ID, registrationByLegacyOwner(seeds[0], legacyA, a.legacyPublicKey)), 400, /key not proven/);
  await rejects(api.putRegistration(CHAIN_ID, ecdsaRegistration), 400, /key not proven/);
  await rejects(api.putRegistration(CHAIN_ID, c.signRegistration({ chainId: CHAIN_ID, safe, owner: legacyC })), 400, /not an owner/);
  const digest = ownerDigest(legacyA, registrationHash({ chainId: CHAIN_ID, safe, publicKey: a.publicKey }));
  await rejects(api.putRegistration(CHAIN_ID, { ...regA, signature: signWith(Signer, seeds[0], digest) }), 400, /bad signature/);
  await rejects(api.putRegistration(CHAIN_ID, { ...regA, signer: legacyB }), 400, /bad signature/);
  assert.deepEqual(await api.putRegistration(CHAIN_ID, regA), regA);

  const regB = b.signRegistration({ chainId: CHAIN_ID, safe, owner: legacyB });
  await rejects(api.putRegistration(CHAIN_ID, regB), 400, /key not proven/);
  assert.deepEqual(await api.putKey(b.publicKey, b.keyProof()), { proven: true });
  const regBOfC = registrationByLegacyOwner(seeds[1], legacyB, c.publicKey);
  assert.deepEqual(await api.putRegistration(CHAIN_ID, regBOfC), regBOfC);
  assert.deepEqual(await api.putRegistration(CHAIN_ID, regB), regB);
  await rejects(api.putRegistration(CHAIN_ID, regBOfC), 400, /registration superseded/);
  assert.deepEqual(await api.registrations(CHAIN_ID, safe), [regA, regB].sort((x, y) => (x.signer < y.signer ? -1 : 1)));
});

test('a migrate on a rekey Safe that installs a legacy key is refused by the proven-key rule and by the signing policy', { skip }, async () => {
  const tx = toSafeTx(editOwners([a.legacyPublicKey, b.publicKey], 2), 0n);
  await rejects(api.proposeTx(CHAIN_ID, safe, tx, { ...a.signSafeTx({ chainId: CHAIN_ID, safe, tx, owner: legacyA }), kind: 'pq' }), 400, new RegExp(`key not proven: ${a.legacyPublicKey}`));
  await rejects(api.relayQuote(CHAIN_ID, safe, tx), 400, /^an earlier-scheme key cannot own Safu 2\.0\.5: use its owner's new key$/);
  assert.deepEqual(await api.txs(CHAIN_ID, safe), []);
});

test("legacy owners' signatures verify on chain: the upgrade to the registered new keys is proposed, signed and executed", { skip }, async () => {
  const tx = toSafeTx(editOwners([a.publicKey, b.publicKey], 2), 0n);
  const hash = safeTxHash({ chainId: CHAIN_ID, safe, tx });
  const sigA = { ...a.signSafeTx({ chainId: CHAIN_ID, safe, tx, owner: legacyA }), kind: 'pq' as const };
  await rejects(api.proposeTx(CHAIN_ID, safe, tx, { ...a.signSafeTx({ chainId: CHAIN_ID, safe, tx }), kind: 'pq' }), 400, /not an owner/);
  await rejects(api.proposeTx(CHAIN_ID, safe, tx, { ...sigA, signature: signWith(Signer, seeds[0], ownerDigest(legacyA, hash)) }), 400, /bad signature/);
  const queued = await api.proposeTx(CHAIN_ID, safe, tx, sigA);
  assert.equal(queued.safeTxHash, hash);
  assert.equal(queued.proposer, legacyA);
  await rejects(api.addSignature(CHAIN_ID, hash, { ...sigA, owner: legacyB }), 400, /bad signature/);
  const signed = await api.addSignature(CHAIN_ID, hash, { ...b.signSafeTx({ chainId: CHAIN_ID, safe, tx, owner: legacyB }), kind: 'pq' });
  assert.deepEqual(signed.signatures.map((s) => s.owner).sort(), [legacyA, legacyB].sort());

  const other = toSafeTx(ethTransfer(from, 0n), 0n);
  const otherHash = safeTxHash({ chainId: CHAIN_ID, safe, tx: other });
  await api.proposeTx(CHAIN_ID, safe, other, { ...b.signSafeTx({ chainId: CHAIN_ID, safe, tx: other, owner: legacyB }), kind: 'pq' });
  const consent = b.signSafeMessage({ chainId: CHAIN_ID, safe, hash: deleteProposalHash({ chainId: CHAIN_ID, safe, safeTxHash: otherHash }), owner: legacyB });
  assert.deepEqual(await api.deleteTx(CHAIN_ID, otherHash, { ...consent, kind: 'pq' }), { deleted: true });

  const exec = await prepareExecution(client, { safe, tx: safeTxFromJson(signed.tx), signatures: packPqSignatures(signed.signatures), from });
  const txHash = await send(exec.to, exec.data);
  const info = await getSafe(client, safe);
  assert.deepEqual([info.version, info.rekey, info.threshold], ['2.0.5', false, 2]);
  assert.deepEqual(info.owners, [{ address: a.owner, publicKey: a.publicKey }, { address: b.owner, publicKey: b.publicKey }]);
  let done = await api.tx(CHAIN_ID, hash);
  for (let i = 0; i < 40 && !done.executed; i++) {
    await new Promise((r) => setTimeout(r, 250));
    done = await api.tx(CHAIN_ID, hash);
  }
  assert.deepEqual([done.executed, done.executionTxHash], [true, txHash]);

  const next = toSafeTx(ethTransfer(from, 0n), 1n);
  await rejects(api.proposeTx(CHAIN_ID, safe, next, { ...a.signSafeTx({ chainId: CHAIN_ID, safe, tx: next, owner: legacyA }), kind: 'pq' }), 400, /not an owner/);
  assert.equal((await api.proposeTx(CHAIN_ID, safe, next, { ...a.signSafeTx({ chainId: CHAIN_ID, safe, tx: next }), kind: 'pq' })).proposer, a.owner);
});
