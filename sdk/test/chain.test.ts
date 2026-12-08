import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { bytesToHex, createPublicClient, createWalletClient, encodeFunctionData, hexToBytes, http, keccak256, stringToHex, zeroAddress, type Address, type Hex, type PublicClient } from 'viem';
import {
  deployments, earlierDeployments, initSync, LegacySigner, LocalSigner, ownerAddress, ownerDigest, ownerFactoryAbi, ownerPublicKey, RELAY_GAS, registrationHash,
  safeMessageHash, safeTxHash, safuOwnerAbi, Signer, toSafeTx, verifyKeyProof, verifyRegistration,
} from '../src/index.ts';
import { payloads } from '../src/payloads.ts';

type Payload = { name: string; to: Address; data: Hex; address: Address; codehash: Hex };

initSync();
const legacyPayloads = JSON.parse(readFileSync(new URL('./fixtures/safu-2.0.4-owners.json', import.meta.url), 'utf8')) as Payload[];
const currentPayloads = payloads.filter((p) => p.name === 'LeanSphincsVerifier' || p.name === 'SafuOwnerFactory') as unknown as Payload[];
const SAFU_204 = earlierDeployments[5];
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
let currentOwner: Address;
let legacyOwner: Address;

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

function signWith(Scheme: typeof Signer | typeof LegacySigner, keySeed: Uint8Array, digest: Hex): Hex {
  const s = new Scheme(keySeed);
  try {
    return s.sign(digest);
  } finally {
    s.dispose();
  }
}

function flip(hex: Hex, at: number): Hex {
  const b = hexToBytes(hex);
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
  for (const p of [...currentPayloads, ...legacyPayloads]) await send(p.to, p.data);
  signer = new LocalSigner(seed);
  currentOwner = ownerAddress(signer.publicKey);
  legacyOwner = ownerAddress(signer.legacyPublicKey, SAFU_204.factory);
  await send(deployments.SafuOwnerFactory, encodeFunctionData({ abi: ownerFactoryAbi, functionName: 'deploy', args: [signer.publicKey] }));
  await send(SAFU_204.factory, encodeFunctionData({ abi: ownerFactoryAbi, functionName: 'deploy', args: [signer.legacyPublicKey] }));
});

after(() => {
  signer?.dispose();
  anvil?.kill();
});

test("the payloads deploy Safu 2.0.5's verifier and owner factory, the fixture Safu 2.0.4's, at their deployment addresses", { skip }, async () => {
  assert.deepEqual(currentPayloads.map((p) => p.address), [deployments.LeanSphincsVerifier, deployments.SafuOwnerFactory]);
  assert.deepEqual(legacyPayloads.map((p) => [p.name, p.address]), [['LeanSphincsLayeredAsm', SAFU_204.verifier], ['SafuOwnerFactory', SAFU_204.factory]]);
  for (const p of [...currentPayloads, ...legacyPayloads]) assert.equal(keccak256((await client.getCode({ address: p.address }))!), p.codehash, p.name);
  assert.equal(await client.readContract({ address: deployments.SafuOwnerFactory, abi: ownerFactoryAbi, functionName: 'VERIFIER' }), deployments.LeanSphincsVerifier);
  assert.equal(await client.readContract({ address: SAFU_204.factory, abi: ownerFactoryAbi, functionName: 'VERIFIER' }), SAFU_204.verifier);
});

test('each factory deploys a SafuOwner where the SDK derives it, from its own creation code', { skip }, async () => {
  for (const [factory, publicKey, owner] of [[deployments.SafuOwnerFactory, signer.publicKey, currentOwner], [SAFU_204.factory, signer.legacyPublicKey, legacyOwner]] as const) {
    assert.equal(await client.readContract({ address: factory, abi: ownerFactoryAbi, functionName: 'ownerOf', args: [publicKey] }), owner);
    assert.equal(await client.readContract({ address: factory, abi: ownerFactoryAbi, functionName: 'isSafuOwner', args: [owner] }), true);
    assert.equal(await client.readContract({ address: owner, abi: safuOwnerAbi, functionName: 'VERIFIER' }), factory === SAFU_204.factory ? SAFU_204.verifier : deployments.LeanSphincsVerifier);
  }
  assert.equal(await client.readContract({ address: SAFU_204.factory, abi: ownerFactoryAbi, functionName: 'ownerOf', args: [signer.publicKey] }), ownerAddress(signer.publicKey, SAFU_204.factory));
});

test('ownerPublicKey reads the key back from both owner layouts, with or without the factory', { skip }, async () => {
  assert.equal(await ownerPublicKey(client, currentOwner), signer.publicKey);
  assert.equal(await ownerPublicKey(client, currentOwner, deployments.SafuOwnerFactory), signer.publicKey);
  assert.equal(await ownerPublicKey(client, currentOwner, SAFU_204.factory), undefined);
  assert.equal(await ownerPublicKey(client, legacyOwner), signer.legacyPublicKey);
  assert.equal(await ownerPublicKey(client, legacyOwner, SAFU_204.factory), signer.legacyPublicKey);
  assert.equal(await ownerPublicKey(client, legacyOwner, deployments.SafuOwnerFactory), undefined);
  assert.equal(await ownerPublicKey(client, EOA), undefined);
  assert.equal(await ownerPublicKey(client, deployments.SafuOwnerFactory), undefined);
});

test("a SafuOwner accepts signatures of its own scheme's key only", { skip }, async () => {
  const tx = toSafeTx({ to: zeroAddress, value: 1n, data: '0x', operation: 0 }, 0n);
  const hash = keccak256(stringToHex('safu'));
  const txHash = safeTxHash({ chainId: CHAIN_ID, safe: SAFE, tx });
  for (const owner of [currentOwner, legacyOwner]) {
    const { signature } = signer.signSafeTx({ chainId: CHAIN_ID, safe: SAFE, tx, owner });
    assert.equal(await isValidSignature(owner, txHash, signature), MAGIC);
    assert.equal(await isValidSignature(owner, hash, signature), INVALID);
    assert.equal(await isValidSignature(owner, txHash, flip(signature, 4300)), INVALID);
  }
  assert.equal(await isValidSignature(currentOwner, hash, signWith(Signer, seed, ownerDigest(currentOwner, hash))), MAGIC);
  assert.equal(await isValidSignature(currentOwner, hash, signWith(LegacySigner, seed, ownerDigest(currentOwner, hash))), INVALID);
  assert.equal(await isValidSignature(currentOwner, hash, signWith(Signer, otherSeed, ownerDigest(currentOwner, hash))), INVALID);
  assert.equal(await isValidSignature(legacyOwner, hash, signWith(LegacySigner, seed, ownerDigest(legacyOwner, hash))), MAGIC);
  assert.equal(await isValidSignature(legacyOwner, hash, signWith(Signer, seed, ownerDigest(legacyOwner, hash))), INVALID);
  assert.equal(await isValidSignature(legacyOwner, hash, signWith(LegacySigner, otherSeed, ownerDigest(legacyOwner, hash))), INVALID);
});

test("verifyKeyProof accepts the current key's KeyProof under the current verifier only", { skip }, async () => {
  const proof = signer.keyProof();
  assert.equal(await verifyKeyProof(client, signer.publicKey, proof), true);
  assert.equal(await verifyKeyProof(client, signer.publicKey, flip(proof, 7000)), false);
  assert.equal(await verifyKeyProof(client, signer.legacyPublicKey, proof), false);
  const other = await LocalSigner.create(otherSeed);
  assert.equal(await verifyKeyProof(client, other.publicKey, proof), false);
  other.dispose();
});

test("a rekey Safe's legacy owner registers its account's new key by ERC-1271, and verifyRegistration checks it on chain", { skip }, async () => {
  const reg = signer.signRegistration({ chainId: CHAIN_ID, safe: SAFE, owner: legacyOwner });
  assert.equal(reg.publicKey, signer.publicKey);
  const owners = [EOA, legacyOwner] as const;
  const check = (args: Partial<Parameters<typeof verifyRegistration>[0]>) => verifyRegistration({ chainId: CHAIN_ID, safe: SAFE, owners, reg, client, ...args });
  assert.equal(await check({}), true);
  assert.equal(await check({ client: undefined }), false);
  assert.equal(await check({ chainId: 1 }), false);
  assert.equal(await check({ safe: EOA }), false);
  assert.equal(await check({ owners: [EOA] }), false);
  assert.equal(await check({ reg: { ...reg, publicKey: signer.legacyPublicKey } }), false);
  assert.equal(await check({ reg: { ...reg, signature: flip(reg.signature, 5000) } }), false);
  const other = await LocalSigner.create(otherSeed);
  assert.equal(await check({ reg: { ...reg, signature: other.signRegistration({ chainId: CHAIN_ID, safe: SAFE, owner: ownerAddress(other.legacyPublicKey, SAFU_204.factory) }).signature } }), false);
  other.dispose();
  const digest = ownerDigest(legacyOwner, registrationHash({ chainId: CHAIN_ID, safe: SAFE, publicKey: signer.publicKey }));
  assert.equal(await check({ reg: { ...reg, signature: signWith(Signer, seed, digest) } }), false);
  const current = signer.signRegistration({ chainId: CHAIN_ID, safe: SAFE, owner: currentOwner });
  assert.equal(await verifyRegistration({ chainId: CHAIN_ID, safe: SAFE, owners: [currentOwner], reg: current, client }), true);
});

test("RELAY_GAS.pqVerify covers a PQ signer's verifier frame under either verifier with Safu's per-signer overhead", { skip }, async () => {
  for (const owner of [currentOwner, legacyOwner]) {
    let most = 0n;
    for (let i = 0; i < 6; i++) {
      const hash = keccak256(stringToHex(`message ${i}`));
      const { signature } = signer.signSafeMessage({ chainId: CHAIN_ID, safe: SAFE, hash, owner });
      const data = encodeFunctionData({ abi: safuOwnerAbi, functionName: 'isValidSignature', args: [safeMessageHash({ chainId: CHAIN_ID, safe: SAFE, hash }), signature] });
      const trace = (await client.request({ method: 'debug_traceCall', params: [{ from, to: owner, data }, 'latest', { tracer: 'callTracer' }] } as never)) as {
        output: Hex; calls: { to: Address; gasUsed: Hex }[];
      };
      assert.equal(trace.output.slice(0, 10), MAGIC);
      assert.equal(trace.calls[0].to.toLowerCase(), (owner === legacyOwner ? SAFU_204.verifier : deployments.LeanSphincsVerifier).toLowerCase());
      if (BigInt(trace.calls[0].gasUsed) > most) most = BigInt(trace.calls[0].gasUsed);
    }
    assert.ok(most + SAFU_SIGNER_OVERHEAD <= RELAY_GAS.pqVerify, `${owner}: ${most}`);
  }
});
