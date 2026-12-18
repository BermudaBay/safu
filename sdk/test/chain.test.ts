import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import {
  bytesToHex, concat, createPublicClient, createWalletClient, encodeFunctionData, hexToBytes, http, keccak256, slice, stringToHex, zeroAddress, type Address, type Hex,
  type PublicClient,
} from 'viem';
import {
  deployments, earlierDeployments, initSync, LocalSigner, ownerAddress, ownerDigest, ownerFactoryAbi, ownerFactoryAbiN16, ownerPublicKey, RELAY_GAS, registrationHash,
  safeMessageHash, safeTxHash, safuOwnerAbi, Signer, SignerN16, toSafeTx, verifierAbi, verify, verifyKeyProof, verifyRegistration,
} from '../src/index.ts';
import { payloads } from '../src/payloads.ts';

type Payload = { name: string; to: Address; data: Hex; address: Address; codehash: Hex };

initSync();
const oldPayloads = JSON.parse(readFileSync(new URL('./fixtures/safu-2.0.5-owners.json', import.meta.url), 'utf8')) as Payload[];
const currentPayloads = payloads.filter((p) => p.name === 'LeanSphincsVerifier' || p.name === 'SafuOwnerFactory') as unknown as Payload[];
const SAFU_205 = earlierDeployments[0];
const CHAIN_ID = 31337;
const SAFE = '0x5afe5afe5afe5afe5afe5afe5afe5afe5afe5afe';
const EOA = '0xe0a0e0a0e0a0e0a0e0a0e0a0e0a0e0a0e0a0e0a0';
const MAGIC = '0x1626ba7e';
const INVALID = '0xffffffff';
const SAFU_SIGNER_OVERHEAD = 21_500n;
const seed = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const otherSeed = seed.map((b) => b ^ 1);
const skip = (() => {
  try {
    execFileSync('anvil', ['--version'], { stdio: 'ignore' });
    return false;
  } catch {
    return 'needs anvil (Foundry) on PATH';
  }
})();

let anvil: ChildProcess | undefined;
let client: PublicClient;
let from: Address;
let send: (to: Address, data: Hex) => Promise<void>;
let signer: LocalSigner;
/** The seed's n20 owner (Safu 2.0.6) and its n16 owner (Safu 2.0.5). */
let currentOwner: Address;
let oldOwner: Address;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

function signWith(Scheme: typeof Signer | typeof SignerN16, keySeed: Uint8Array, digest: Hex): Hex {
  const s = new Scheme(keySeed);
  try {
    return s.sign(digest);
  } finally {
    s.dispose();
  }
}

function flip(hex: Hex, at: number): Hex {
  const b = hexToBytes(hex);
  if (at >= b.length) throw new RangeError(`flip: byte ${at} of ${b.length}`);
  b[at] ^= 1;
  return bytesToHex(b);
}

const isValidSignature = (owner: Address, hash: Hex, signature: Hex) =>
  client.readContract({ address: owner, abi: safuOwnerAbi, functionName: 'isValidSignature', args: [hash, signature] });

before(async () => {
  if (skip) return;
  const port = await freePort();
  anvil = spawn('anvil', ['--port', String(port), '--chain-id', String(CHAIN_ID), '--quiet'], { stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}`;
  client = createPublicClient({ transport: http(url) });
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
  send = async (to, data) => {
    const hash = await wallet.sendTransaction({ account: from, chain: null, to, data });
    assert.equal((await client.waitForTransactionReceipt({ hash })).status, 'success');
  };
  for (const p of [...currentPayloads, ...oldPayloads]) await send(p.to, p.data);
  signer = new LocalSigner(seed);
  currentOwner = ownerAddress(signer.publicKey);
  oldOwner = ownerAddress(signer.legacyPublicKey, SAFU_205.factory);
  await send(deployments.SafuOwnerFactory, encodeFunctionData({ abi: ownerFactoryAbi, functionName: 'deploy', args: [signer.publicKey] }));
  await send(SAFU_205.factory, encodeFunctionData({ abi: ownerFactoryAbiN16, functionName: 'deploy', args: [signer.legacyPublicKey] }));
});

after(() => {
  signer?.dispose();
  anvil?.kill();
});

test("the payloads deploy Safu 2.0.6's verifier and owner factory, the fixture Safu 2.0.5's, at their deployment addresses", { skip }, async () => {
  assert.deepEqual(currentPayloads.map((p) => p.address), [deployments.LeanSphincsVerifier, deployments.SafuOwnerFactory]);
  assert.deepEqual(oldPayloads.map((p) => [p.name, p.address]), [['LeanSphincsVerifier', SAFU_205.verifier], ['SafuOwnerFactory', SAFU_205.factory]]);
  for (const p of [...currentPayloads, ...oldPayloads]) assert.equal(keccak256((await client.getCode({ address: p.address }))!), p.codehash, p.name);
  assert.equal(await client.readContract({ address: deployments.SafuOwnerFactory, abi: ownerFactoryAbi, functionName: 'VERIFIER' }), deployments.LeanSphincsVerifier);
  assert.equal(await client.readContract({ address: SAFU_205.factory, abi: ownerFactoryAbiN16, functionName: 'VERIFIER' }), SAFU_205.verifier);
});

test('each factory deploys a SafuOwner where the SDK derives it, from its own creation code', { skip }, async () => {
  assert.equal(await client.readContract({ address: deployments.SafuOwnerFactory, abi: ownerFactoryAbi, functionName: 'ownerOf', args: [signer.publicKey] }), currentOwner);
  assert.equal(await client.readContract({ address: SAFU_205.factory, abi: ownerFactoryAbiN16, functionName: 'ownerOf', args: [signer.legacyPublicKey] }), oldOwner);
  for (const [factory, owner, verifier] of [
    [deployments.SafuOwnerFactory, currentOwner, deployments.LeanSphincsVerifier], [SAFU_205.factory, oldOwner, SAFU_205.verifier],
  ] as const) {
    assert.equal(await client.readContract({ address: factory, abi: ownerFactoryAbi, functionName: 'isSafuOwner', args: [owner] }), true);
    assert.equal(await client.readContract({ address: owner, abi: safuOwnerAbi, functionName: 'VERIFIER' }), verifier);
  }
  assert.equal(await client.readContract({ address: deployments.SafuOwnerFactory, abi: ownerFactoryAbi, functionName: 'isSafuOwner', args: [oldOwner] }), false);
  assert.equal(await client.readContract({ address: SAFU_205.factory, abi: ownerFactoryAbi, functionName: 'isSafuOwner', args: [currentOwner] }), false);
  // Safu 2.0.6 takes 40-byte keys only.
  await assert.rejects(client.readContract({ address: deployments.SafuOwnerFactory, abi: ownerFactoryAbi, functionName: 'ownerOf', args: [signer.legacyPublicKey] }));
});

test('ownerPublicKey reads the key back from both owner layouts, with or without the factory', { skip }, async () => {
  assert.equal(await ownerPublicKey(client, currentOwner), signer.publicKey);
  assert.equal(await ownerPublicKey(client, currentOwner, deployments.SafuOwnerFactory), signer.publicKey);
  assert.equal(await ownerPublicKey(client, currentOwner, SAFU_205.factory), undefined);
  assert.equal(await ownerPublicKey(client, oldOwner), signer.legacyPublicKey);
  assert.equal(await ownerPublicKey(client, oldOwner, SAFU_205.factory), signer.legacyPublicKey);
  assert.equal(await ownerPublicKey(client, oldOwner, deployments.SafuOwnerFactory), undefined);
  assert.equal(await ownerPublicKey(client, EOA), undefined);
  assert.equal(await ownerPublicKey(client, deployments.SafuOwnerFactory), undefined);
});

test("a SafuOwner accepts signatures of its own scheme's key, of the hash it is asked about, only", { skip }, async () => {
  const tx = toSafeTx({ to: zeroAddress, value: 1n, data: '0x', operation: 0 }, 0n);
  const hash = keccak256(stringToHex('safu'));
  const txHash = safeTxHash({ chainId: CHAIN_ID, safe: SAFE, tx });
  for (const owner of [currentOwner, oldOwner]) {
    const { signature } = signer.signSafeTx({ chainId: CHAIN_ID, safe: SAFE, tx, owner });
    assert.equal(await isValidSignature(owner, txHash, signature), MAGIC);
    assert.equal(await isValidSignature(owner, hash, signature), INVALID);
    assert.equal(await isValidSignature(owner, txHash, flip(signature, 4300)), INVALID);
  }
  const n20 = ownerDigest(currentOwner, hash);
  assert.equal(await isValidSignature(currentOwner, hash, signWith(Signer, seed, n20)), MAGIC);
  assert.equal(await isValidSignature(currentOwner, hash, signWith(Signer, seed, concat(['0x0000000000000001', slice(n20, 8)]))), INVALID);
  assert.equal(await isValidSignature(currentOwner, hash, signWith(SignerN16, seed, ownerDigest(currentOwner, hash, 'n16'))), INVALID);
  assert.equal(await isValidSignature(currentOwner, hash, signWith(Signer, otherSeed, n20)), INVALID);
  const n16 = ownerDigest(oldOwner, hash, 'n16');
  assert.equal(await isValidSignature(oldOwner, hash, signWith(SignerN16, seed, n16)), MAGIC);
  assert.equal(await isValidSignature(oldOwner, hash, signWith(Signer, seed, ownerDigest(oldOwner, hash))), INVALID);
  assert.equal(await isValidSignature(oldOwner, hash, signWith(SignerN16, otherSeed, n16)), INVALID);
});

test("the verifier takes the SDK's verify(bytes, bytes, bytes) call and agrees with verify, false for any other length; other calldata reverts", { skip }, async () => {
  const message = ownerDigest(currentOwner, keccak256(stringToHex('safu')));
  const signature = signWith(Signer, seed, message);
  const call = (pk: Hex, m: Hex, sig: Hex) => client.readContract({ address: deployments.LeanSphincsVerifier, abi: verifierAbi, functionName: 'verify', args: [pk, m, sig] });
  for (const [pk, m, sig] of [
    [signer.publicKey, message, signature], [signer.publicKey, flip(message, 39), signature], [signer.publicKey, message, flip(signature, 3000)],
    [signer.legacyPublicKey, message, signature], [signer.publicKey, slice(message, 8), signature], [signer.publicKey, message, slice(signature, 1)],
  ] as const) assert.equal(await call(pk, m, sig), verify(pk, m, sig));
  assert.equal(await call(signer.publicKey, message, signature), true);
  const data = encodeFunctionData({ abi: verifierAbi, functionName: 'verify', args: [signer.publicKey, message, signature] });
  await assert.rejects(client.call({ to: deployments.LeanSphincsVerifier, data: concat([data, '0x00']) }));
});

test("verifyKeyProof accepts the n20 key's KeyProof under the current verifier only", { skip }, async () => {
  const proof = signer.keyProof();
  assert.equal(await verifyKeyProof(client, signer.publicKey, proof), true);
  assert.equal(await verifyKeyProof(client, signer.publicKey, flip(proof, 3000)), false);
  assert.equal(await verifyKeyProof(client, signer.legacyPublicKey, proof), false);
  const other = await LocalSigner.create(otherSeed);
  assert.equal(await verifyKeyProof(client, other.publicKey, proof), false);
  other.dispose();
});

test("a Safu 2.0.5 owner registers its account's n20 key by ERC-1271, and verifyRegistration checks it on chain", { skip }, async () => {
  const reg = signer.signRegistration({ chainId: CHAIN_ID, safe: SAFE, owner: oldOwner });
  assert.equal(reg.publicKey, signer.publicKey);
  const owners = [EOA, oldOwner] as const;
  const check = (args: Partial<Parameters<typeof verifyRegistration>[0]>) => verifyRegistration({ chainId: CHAIN_ID, safe: SAFE, owners, reg, client, ...args });
  assert.equal(await check({}), true);
  assert.equal(await check({ client: undefined }), false);
  assert.equal(await check({ chainId: 1 }), false);
  assert.equal(await check({ safe: EOA }), false);
  assert.equal(await check({ owners: [EOA] }), false);
  assert.equal(await check({ reg: { ...reg, publicKey: signer.legacyPublicKey } }), false);
  assert.equal(await check({ reg: { ...reg, signature: flip(reg.signature, 5000) } }), false);
  const other = await LocalSigner.create(otherSeed);
  const otherOld = ownerAddress(other.legacyPublicKey, SAFU_205.factory);
  assert.equal(await check({ reg: { ...reg, signature: other.signRegistration({ chainId: CHAIN_ID, safe: SAFE, owner: otherOld }).signature } }), false);
  other.dispose();
  // The n20 key cannot sign for its n16 owner.
  assert.equal(await check({ reg: { ...reg, signature: signWith(Signer, seed, ownerDigest(oldOwner, registrationHash({ chainId: CHAIN_ID, safe: SAFE, publicKey: signer.publicKey }))) } }), false);
  const current = signer.signRegistration({ chainId: CHAIN_ID, safe: SAFE, owner: currentOwner });
  assert.equal(await verifyRegistration({ chainId: CHAIN_ID, safe: SAFE, owners: [currentOwner], reg: current, client }), true);
});

test("RELAY_GAS.pqVerify covers a PQ signer's verifier frame of either scheme with Safu's per-signer overhead", { skip }, async () => {
  for (const [scheme, owner, verifier] of [['n20', currentOwner, deployments.LeanSphincsVerifier], ['n16', oldOwner, SAFU_205.verifier]] as const) {
    let most = 0n;
    for (let i = 0; i < 6; i++) {
      const hash = keccak256(stringToHex(`message ${i}`));
      const { signature } = signer.signSafeMessage({ chainId: CHAIN_ID, safe: SAFE, hash, owner });
      const data = encodeFunctionData({ abi: safuOwnerAbi, functionName: 'isValidSignature', args: [safeMessageHash({ chainId: CHAIN_ID, safe: SAFE, hash }), signature] });
      const trace = (await client.request({ method: 'debug_traceCall', params: [{ from, to: owner, data }, 'latest', { tracer: 'callTracer' }] } as never)) as {
        output: Hex; calls: { to: Address; gasUsed: Hex }[];
      };
      assert.equal(trace.output.slice(0, 10), MAGIC);
      assert.equal(trace.calls[0].to.toLowerCase(), verifier.toLowerCase());
      if (BigInt(trace.calls[0].gasUsed) > most) most = BigInt(trace.calls[0].gasUsed);
    }
    assert.ok(most + SAFU_SIGNER_OVERHEAD <= RELAY_GAS.pqVerify[scheme], `${scheme}: ${most}`);
  }
});
