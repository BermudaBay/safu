import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import {
  bytesToHex, createPublicClient, createWalletClient, encodeFunctionData, hashTypedData, hexToBytes, http, keccak256, stringToHex, zeroAddress, type Address, type Hex,
  type PublicClient,
} from 'viem';
import {
  deployments, initSync, LocalSigner, ownerAddress, ownerDigest, ownerFactoryAbi, ownerPublicKey, RELAY_GAS, registrationTypedData, safeMessageHash, safeTxHash,
  safuOwnerAbi, Signer, toSafeTx, verifyKeyProof, verifyRegistration,
} from '../src/index.ts';
import { payloads } from '../src/payloads.ts';

type Payload = { name: string; to: Address; data: Hex; address: Address; codehash: Hex };

initSync();
const ownerPayloads = payloads.filter((p) => p.name === 'LeanSphincsVerifier' || p.name === 'SafuOwnerFactory') as unknown as Payload[];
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
let owner: Address;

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

function signWith(keySeed: Uint8Array, digest: Hex): Hex {
  const s = new Signer(keySeed);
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

const isValidSignature = (hash: Hex, signature: Hex) =>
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
  for (const p of ownerPayloads) await send(p.to, p.data);
  signer = new LocalSigner(seed);
  owner = ownerAddress(signer.publicKey);
  await send(deployments.SafuOwnerFactory, encodeFunctionData({ abi: ownerFactoryAbi, functionName: 'deploy', args: [signer.publicKey] }));
});

after(() => {
  signer?.dispose();
  anvil?.kill();
});

test("the payloads deploy Safu 2.0.5's verifier and owner factory at their deployment addresses", { skip }, async () => {
  assert.deepEqual(ownerPayloads.map((p) => p.address), [deployments.LeanSphincsVerifier, deployments.SafuOwnerFactory]);
  for (const p of ownerPayloads) assert.equal(keccak256((await client.getCode({ address: p.address }))!), p.codehash, p.name);
  assert.equal(await client.readContract({ address: deployments.SafuOwnerFactory, abi: ownerFactoryAbi, functionName: 'VERIFIER' }), deployments.LeanSphincsVerifier);
});

test('the factory deploys a SafuOwner where the SDK derives it', { skip }, async () => {
  assert.equal(await client.readContract({ address: deployments.SafuOwnerFactory, abi: ownerFactoryAbi, functionName: 'ownerOf', args: [signer.publicKey] }), owner);
  assert.equal(await client.readContract({ address: deployments.SafuOwnerFactory, abi: ownerFactoryAbi, functionName: 'isSafuOwner', args: [owner] }), true);
  assert.equal(await client.readContract({ address: owner, abi: safuOwnerAbi, functionName: 'VERIFIER' }), deployments.LeanSphincsVerifier);
});

test('ownerPublicKey reads the key back from a SafuOwner, and none from anything else', { skip }, async () => {
  assert.equal(await ownerPublicKey(client, owner), signer.publicKey);
  assert.equal(await ownerPublicKey(client, EOA), undefined);
  assert.equal(await ownerPublicKey(client, deployments.SafuOwnerFactory), undefined);
});

test("a SafuOwner accepts its key's signatures of the hash it is asked about only", { skip }, async () => {
  const tx = toSafeTx({ to: zeroAddress, value: 1n, data: '0x', operation: 0 }, 0n);
  const hash = keccak256(stringToHex('safu'));
  const txHash = safeTxHash({ chainId: CHAIN_ID, safe: SAFE, tx });
  const { signature } = signer.signSafeTx({ chainId: CHAIN_ID, safe: SAFE, tx });
  assert.equal(await isValidSignature(txHash, signature), MAGIC);
  assert.equal(await isValidSignature(hash, signature), INVALID);
  assert.equal(await isValidSignature(txHash, flip(signature, 4300)), INVALID);
  assert.equal(await isValidSignature(hash, signWith(seed, ownerDigest(owner, hash))), MAGIC);
  assert.equal(await isValidSignature(hash, signWith(seed, hash)), INVALID);
  assert.equal(await isValidSignature(hash, signWith(otherSeed, ownerDigest(owner, hash))), INVALID);
});

test("verifyKeyProof accepts a key's own KeyProof only", { skip }, async () => {
  const proof = signer.keyProof();
  assert.equal(await verifyKeyProof(client, signer.publicKey, proof), true);
  assert.equal(await verifyKeyProof(client, signer.publicKey, flip(proof, 7000)), false);
  const other = await LocalSigner.create(otherSeed);
  assert.equal(await verifyKeyProof(client, other.publicKey, proof), false);
  other.dispose();
});

test("verifyRegistration checks a contract owner's signature on chain by ERC-1271", { skip }, async () => {
  const publicKey = keccak256(stringToHex('new key'));
  const signature = signWith(seed, ownerDigest(owner, hashTypedData(registrationTypedData({ chainId: CHAIN_ID, safe: SAFE, publicKey }))));
  const reg = { safe: SAFE, publicKey, signer: owner, signature } as const;
  const check = (args: Partial<Parameters<typeof verifyRegistration>[0]>) => verifyRegistration({ chainId: CHAIN_ID, safe: SAFE, owners: [EOA, owner], reg, client, ...args });
  assert.equal(await check({}), true);
  assert.equal(await check({ client: undefined }), false);
  assert.equal(await check({ chainId: 1 }), false);
  assert.equal(await check({ safe: EOA }), false);
  assert.equal(await check({ owners: [EOA] }), false);
  assert.equal(await check({ reg: { ...reg, publicKey: keccak256(publicKey) } }), false);
  assert.equal(await check({ reg: { ...reg, signature: flip(signature, 5000) } }), false);
});

test("RELAY_GAS.pqVerify covers a PQ signer's verifier frame with Safu's per-signer overhead", { skip }, async () => {
  let most = 0n;
  for (let i = 0; i < 6; i++) {
    const hash = keccak256(stringToHex(`message ${i}`));
    const { signature } = signer.signSafeMessage({ chainId: CHAIN_ID, safe: SAFE, hash });
    const data = encodeFunctionData({ abi: safuOwnerAbi, functionName: 'isValidSignature', args: [safeMessageHash({ chainId: CHAIN_ID, safe: SAFE, hash }), signature] });
    const trace = (await client.request({ method: 'debug_traceCall', params: [{ from, to: owner, data }, 'latest', { tracer: 'callTracer' }] } as never)) as {
      output: Hex; calls: { to: Address; gasUsed: Hex }[];
    };
    assert.equal(trace.output.slice(0, 10), MAGIC);
    assert.equal(trace.calls[0].to.toLowerCase(), deployments.LeanSphincsVerifier.toLowerCase());
    if (BigInt(trace.calls[0].gasUsed) > most) most = BigInt(trace.calls[0].gasUsed);
  }
  assert.ok(most + SAFU_SIGNER_OVERHEAD <= RELAY_GAS.pqVerify, `${most}`);
});
