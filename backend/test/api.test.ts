import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import { createPublicClient, createTestClient, createWalletClient, encodeFunctionData, http, parseEther, zeroAddress, type Hex, type PublicClient } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  apiClient, ApiError, applyRelayQuote, batch, buildCreateSafe, chainFor, contractCall, deleteProposalHash, deployments, deploymentStatus, editOwners, erc20Abi, erc20Transfer,
  ethTransfer, LocalSigner, packPqSignatures, prepareExecution, proxyFactoryAbi, registrationTypedData, relayFees, relayQuote, safeAbi, safeTxFromJson, safeTxHash, toSafeTx,
} from '@safu/sdk';
import { payloads } from '@safu/sdk/payloads';
import { createApp, loadConfig } from '../src/app.ts';

const SAFE_150 = '0xFf51A5898e281Db6DfC7855790607438dF2ca44b';
const RPC = process.env.RPC_URLS_1 ?? 'http://127.0.0.1:8602';
const chain = chainFor(1, RPC);
const client = createPublicClient({ chain, transport: http(RPC), pollingInterval: 200 }) as PublicClient;
const testClient = createTestClient({ chain, mode: 'anvil', transport: http(RPC) });
const deployment = await deploymentStatus(client).catch(() => undefined);
const fork = deployment?.safe && deployment.arachnid ? false : `needs an anvil mainnet fork at ${RPC}`;
const eoa = privateKeyToAccount(generatePrivateKey());
const wallet = createWalletClient({ account: eoa, chain, transport: http(RPC) });
if (!fork) {
  await testClient.setBalance({ address: eoa.address, value: parseEther('10') });
  for (const p of payloads) {
    if (p.official || (await client.getCode({ address: p.address }))) continue;
    assert.equal((await client.waitForTransactionReceipt({ hash: await wallet.sendTransaction({ to: p.to, data: p.data }) })).status, 'success');
  }
  assert.equal((await deploymentStatus(client)).deployed, true);
}

const relayerKey = generatePrivateKey();
const receiver = privateKeyToAccount(generatePrivateKey()).address;
const relayEnv = { RELAYER: 'on', RELAYER_KEY: relayerKey, RELAY_FEE_BPS: '5', RELAY_MIN_FEE: '6300000000000', RELAY_FEE_RECEIVER: receiver };
if (!fork) await testClient.setBalance({ address: privateKeyToAccount(relayerKey).address, value: parseEther('10') });
const server = createApp(loadConfig({ CHAINS: '1', RPC_URLS_1: RPC, DB_PATH: ':memory:', ...relayEnv }));
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const api = apiClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
after(() => server.close());

const rejects = (p: Promise<unknown>, status: number, message: RegExp) =>
  assert.rejects(p, (e) => e instanceof ApiError && e.status === status && message.test(e.message));

const signers = await Promise.all([1, 2, 3, 4].map((i) => LocalSigner.create(new Uint8Array(32).fill(i))));
const [s1, s2, s3, unproven] = signers;
let safe: Hex;

const terms = { feeBps: 5, minFee: '6300000000000', receiver };

test('GET /api/chains and chain config', async () => {
  assert.deepEqual(await api.chains(), fork ? [{ chainId: 1 }] : [{ chainId: 1, relay: terms }]);
  const c = loadConfig({ CHAINS: '1,10,999', RPC_URLS_10: 'http://a, http://b', RPC_URLS_999: 'http://c' });
  assert.deepEqual([...c.chains.keys()], [1, 10, 999]);
  assert.deepEqual(c.chains.get(10), ['http://a', 'http://b']);
  assert.ok(c.chains.get(1)!.length > 0);
  assert.ok(loadConfig({}).chains.size >= 16);
  assert.equal(loadConfig({}).relay, null);
  assert.throws(() => loadConfig({ RELAYER: 'on' }), /RELAYER_KEY/);
  assert.throws(() => loadConfig({ RELAYER: 'yes' }), /on or off/);
  const r = loadConfig({ ...relayEnv, RELAY_FEE_RECEIVER: '', RELAY_MIN_FEE_137: '150000000000000000', RELAY_CHAINS: '1,137' }).relay!;
  assert.equal(r.receiver, undefined);
  assert.deepEqual([r.feeBps, r.minFee, r.minFees.get(137), [...r.chains!]], [5, 6_300_000_000_000n, 150_000_000_000_000_000n, [1, 137]]);
});

test('relay fee math: bps per asset rounded up, min fee without volume, none for delegatecall', () => {
  const safe = receiver;
  const token = '0x7070707070707070707070707070707070707070';
  assert.deepEqual(relayFees(safe, ethTransfer(token, 1n), terms), [{ asset: zeroAddress, amount: 1n }]);
  assert.deepEqual(relayFees(safe, ethTransfer(token, 20_000n), terms), [{ asset: zeroAddress, amount: 10n }]);
  assert.deepEqual(relayFees(safe, batch([erc20Transfer(token, safe, 1_000_001n), ethTransfer(token, 3n)]), terms),
    [{ asset: token, amount: 501n }, { asset: zeroAddress, amount: 1n }]);
  const approve = contractCall(token, encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [safe, 1n] }));
  assert.deepEqual(relayFees(safe, approve, terms), [{ asset: zeroAddress, amount: 6_300_000_000_000n }]);
  assert.deepEqual(relayFees(safe, editOwners([`0x${'01'.repeat(36)}`], 1), terms), []);
});

test('key proofs', { skip: fork }, async () => {
  for (const s of [s1, s2, s3]) assert.deepEqual(await api.putKey(s.publicKey, s.keyProof()), { proven: true });
  assert.deepEqual(await api.key(s1.publicKey), { proven: true, proof: s1.keyProof() });
  await rejects(api.putKey(unproven.publicKey, s1.keyProof()), 400, /bad proof/);
  assert.deepEqual(await api.key(unproven.publicKey), { proven: false });
});

test('create a Safu, propose, 2 PQ signatures, execute from an EOA', { skip: fork }, async () => {
  await testClient.setBalance({ address: eoa.address, value: parseEther('10') });
  const create = buildCreateSafe({ publicKeys: [s1.publicKey, s2.publicKey, s3.publicKey], threshold: 2 });
  const created = await client.waitForTransactionReceipt({ hash: await wallet.sendTransaction({ to: create.to, data: create.data }) });
  assert.equal(created.status, 'success');
  safe = create.safe;
  await testClient.setBalance({ address: safe, value: parseEther('1') });
  await api.putSafe(1, safe);
  assert.deepEqual(await api.safes(1, s1.owner), [safe]);

  const recipient = privateKeyToAccount(generatePrivateKey()).address;
  const tx = toSafeTx(ethTransfer(recipient, parseEther('0.1')), 0n);
  const hash = safeTxHash({ chainId: 1, safe, tx });
  const sig1 = { ...s1.signSafeTx({ chainId: 1, safe, tx }), kind: 'pq' as const };
  const tampered = `${sig1.signature.slice(0, 200)}${sig1.signature[200] === '0' ? '1' : '0'}${sig1.signature.slice(201)}` as Hex;
  const post = (body: unknown, headers: Record<string, string> = { 'content-type': 'application/json' }) =>
    fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/1/txs`, { method: 'POST', body: JSON.stringify(body), headers });
  const body = { safe, tx: { ...tx, value: String(tx.value), safeTxGas: '0', baseGas: '0', gasPrice: '0', nonce: '0' } };
  assert.equal((await post(body)).status, 400);
  assert.equal((await post(body, { 'content-type': 'text/plain' })).status, 415);
  await rejects(api.putSafe(1, deployments.Safu), 400, /not a/);
  await rejects(api.proposeTx(1, safe, tx, { ...sig1, signature: tampered }), 400, /bad signature/);
  await rejects(api.proposeTx(1, safe, tx, { ...unproven.signSafeTx({ chainId: 1, safe, tx }), kind: 'pq' }), 400, /not an owner/);
  assert.deepEqual(await api.txs(1, safe), []);
  const queued = await api.proposeTx(1, safe, tx, sig1);
  assert.equal(queued.safeTxHash, hash);
  assert.deepEqual(queued.signatures.map((s) => s.owner), [s1.owner]);
  assert.deepEqual((await api.txs(1, safe)).map((t) => t.safeTxHash), [hash]);

  await rejects(api.addSignature(1, hash, { ...sig1, signature: tampered }), 400, /bad signature/);
  await rejects(api.addSignature(1, hash, { owner: s2.owner, signature: sig1.signature, kind: 'pq' }), 400, /bad signature/);
  await rejects(api.addSignature(1, hash, { ...sig1, kind: 'ecdsa' }), 400, /bad signature/);
  await rejects(api.addSignature(1, hash, { owner: s1.owner, signature: await eoa.sign({ hash }), kind: 'ecdsa' }), 400, /bad signature/);
  await rejects(api.addSignature(1, hash, { ...unproven.signSafeTx({ chainId: 1, safe, tx }), kind: 'pq' }), 400, /not an owner/);
  const signed = await api.addSignature(1, hash, { ...s2.signSafeTx({ chainId: 1, safe, tx }), kind: 'pq' });
  assert.equal(signed.signatures.length, 2);

  const exec = await prepareExecution(client, { safe, tx: safeTxFromJson(signed.tx), signatures: packPqSignatures(signed.signatures), from: eoa.address });
  const receipt = await client.waitForTransactionReceipt({ hash: await wallet.sendTransaction(exec) });
  assert.equal(receipt.status, 'success');
  assert.equal(await client.getBalance({ address: recipient }), parseEther('0.1'));

  let done = await api.tx(1, hash);
  for (let i = 0; i < 20 && !done.executed; i++) {
    await new Promise((r) => setTimeout(r, 250));
    done = await api.tx(1, hash);
  }
  assert.equal(done.executed, true);
  assert.equal(done.executionTxHash, receipt.transactionHash);
});

test('only the proposer deletes a pending proposal, with its signature over DeleteProposal', { skip: fork }, async () => {
  const tx = toSafeTx(ethTransfer(privateKeyToAccount(generatePrivateKey()).address, 1n), 1n);
  const hash = safeTxHash({ chainId: 1, safe, tx });
  const queued = await api.proposeTx(1, safe, tx, { ...s1.signSafeTx({ chainId: 1, safe, tx }), kind: 'pq' });
  assert.equal(queued.proposer, s1.owner);
  await api.addSignature(1, hash, { ...s2.signSafeTx({ chainId: 1, safe, tx }), kind: 'pq' });
  const digest = deleteProposalHash({ chainId: 1, safe, safeTxHash: hash });
  const consent = (s: LocalSigner) => ({ ...s.signSafeMessage({ chainId: 1, safe, hash: digest }), kind: 'pq' as const });
  await rejects(api.deleteTx(1, hash, consent(s2)), 403, /only the proposer/);
  await rejects(api.deleteTx(1, hash, { ...consent(s1), signature: consent(s2).signature }), 400, /bad signature/);
  // The proposal's own signature (over safeTxHash) is no consent to delete.
  await rejects(api.deleteTx(1, hash, { ...s1.signSafeTx({ chainId: 1, safe, tx }), kind: 'pq' }), 400, /bad signature/);
  assert.deepEqual(await api.deleteTx(1, hash, consent(s1)), { deleted: true });
  assert.equal((await api.txs(1, safe)).some((t) => t.safeTxHash === hash), false);
  await rejects(api.deleteTx(1, hash, consent(s1)), 404, /unknown tx/);
});

test('unproven keys are rejected', { skip: fork }, async () => {
  const edit = toSafeTx(editOwners([s1.publicKey, s2.publicKey, unproven.publicKey], 2), 1n);
  await rejects(api.proposeTx(1, safe, edit, { ...s1.signSafeTx({ chainId: 1, safe, tx: edit }), kind: 'pq' }), 400, /key not proven/);
  const reg = { safe, publicKey: unproven.publicKey, signer: eoa.address, signature: `0x${'11'.repeat(65)}` as Hex };
  await rejects(api.putRegistration(1, reg), 400, /key not proven/);
});

test('an ECDSA owner registers a proven key for its Safe; the owner, signature and superseded checks hold', { skip: fork }, async () => {
  const [owner, other] = [privateKeyToAccount(generatePrivateKey()), privateKeyToAccount(generatePrivateKey())];
  const setup = encodeFunctionData({ abi: safeAbi, functionName: 'setup', args: [[owner.address], 1n, zeroAddress, '0x', zeroAddress, zeroAddress, 0n, zeroAddress] });
  const { result: ecdsaSafe, request } = await client.simulateContract({
    account: eoa, address: deployments.SafeProxyFactory, abi: proxyFactoryAbi, functionName: 'createProxyWithNonce', args: [SAFE_150, setup, 0n],
  });
  assert.equal((await client.waitForTransactionReceipt({ hash: await wallet.writeContract(request) })).status, 'success');
  const register = async (signer: typeof owner, publicKey: Hex) => ({
    safe: ecdsaSafe, publicKey, signer: signer.address, signature: await signer.signTypedData(registrationTypedData({ chainId: 1, safe: ecdsaSafe, publicKey })),
  });
  const first = await register(owner, s1.publicKey);
  await rejects(api.putRegistration(1, await register(other, s1.publicKey)), 400, /not an owner/);
  await rejects(api.putRegistration(1, { ...first, publicKey: s2.publicKey }), 400, /bad signature/);
  assert.deepEqual(await api.putRegistration(1, first), first);
  const second = await register(owner, s2.publicKey);
  assert.deepEqual(await api.putRegistration(1, second), second);
  await rejects(api.putRegistration(1, first), 400, /registration superseded/);
  assert.deepEqual(await api.registrations(1, ecdsaSafe), [second]);
});

test('relay quote and refusals', { skip: fork }, async () => {
  const tx = toSafeTx(ethTransfer(receiver, parseEther('0.01')), 1n);
  const quote = await relayQuote(api, 1, safe, tx);
  assert.equal(quote.refundReceiver, receiver);
  assert.deepEqual(quote.fees, [{ asset: zeroAddress, amount: parseEther('0.000005') }]);
  assert.ok(quote.gasPrice > 0n && quote.safeTxGas > 0n && quote.baseGas > 500_000n);
  const relayed = applyRelayQuote(tx, quote);
  const sign = (t: typeof tx) => ({ ...s1.signSafeTx({ chainId: 1, safe, tx: t }), kind: 'pq' as const });
  for (const [bad, re] of [
    [{ ...relayed, refundReceiver: zeroAddress }, /refundReceiver/],
    [{ ...relayed, refundReceiver: s1.owner }, /refundReceiver/],
    [applyRelayQuote(tx, { ...quote, fees: [{ asset: zeroAddress, amount: 1n }] }), /fee transfers/],
  ] as const) await rejects(api.proposeTx(1, safe, bad, sign(bad)), 400, re);
  const plain = await api.proposeTx(1, safe, tx, sign(tx));
  await rejects(api.relay(1, plain.safeTxHash), 400, /not relayable/);
  const q = await api.proposeTx(1, safe, relayed, sign(relayed));
  await rejects(api.relay(1, q.safeTxHash), 400, /needs 2 signatures/);
  await rejects(api.relay(1, `0x${'00'.repeat(32)}`), 404, /unknown tx/);
  await rejects(api.relayQuote(10, safe, tx), 404, /chain not served/);
});
