// End-to-end proof on an anvil fork of Ethereum (block 26566000) or Gnosis (block 49640000): starts anvil (:8603,
// FORK_URL must serve that block) and the backend (:8788, relayer on with anvil account #1), deploys Safu 2.0.6 from the
// payloads and Safu 2.0.5 from its recorded payloads (contracts/test/fixtures), then runs the flows through @safu/sdk and
// the backend HTTP API. On both chains: KeyProofs, a 2-of-3 Safu, proposals, PQ-signed transfers, key rotation, a relayed
// transfer, and the upgrade of Safu 2.0.5 Safes to 2.0.6 with their owners' n18 keys; on Ethereum also batches through
// WETH, relayed USDC transfers, approvals and failing calls, and the migration of a Safe 1.4.1 with ECDSA owners. A random
// anvil-funded EOA stands in for the user's wallet: it sends and pays, with no authority over any Safu.
// Usage: node scripts/e2e.mjs [ethereum|gnosis]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
  createTestClient, createWalletClient, encodeAbiParameters, encodeFunctionData, getAddress, http, keccak256, parseAbi, parseEther, parseEventLogs, toHex,
  zeroAddress,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  apiClient, applyRelayQuote, batch, buildCreateSafe, buildMigrationTx, chainFor, checkSigningPolicy, contractCall, deploymentStatus, deployments,
  earlierDeployments, editOwners, encodeExecTransaction, erc20Abi, erc20Transfer, ethTransfer, getSafe, init, LocalSigner, maxGasRefund, migrationAbi,
  ownerAddress, ownerFactoryAbi, ownerFactoryAbiN16, packEcdsaSignatures, packPqSignatures, PolicyError, prepareExecution, proxyFactoryAbi, publicClient,
  randomSeed, registrationTypedData, relayQuote, safeAbi, safeTxFromJson, safeTxToJson, safeTxTypedData, safuVersion, toSafeTx, verifyRegistration,
} from '@safu/sdk';
import { payloads } from '@safu/sdk/payloads';
import { attestedKeys, upgradeOwners } from '../frontend/src/lib/registrations.ts';

const CHAINS = {
  ethereum: { chainId: 1, forkUrl: 'https://mainnet.gateway.tenderly.co', forkBlock: '26566000' },
  gnosis: { chainId: 100, forkUrl: 'https://rpc.gnosischain.com', forkBlock: '49640000' },
};
const CHAIN = CHAINS[process.argv[2] ?? 'ethereum'];
if (!CHAIN) throw new Error(`usage: node scripts/e2e.mjs [${Object.keys(CHAINS).join('|')}]`);
const CHAIN_ID = CHAIN.chainId;
const FORK_URL = process.env.FORK_URL || CHAIN.forkUrl;
const RPC = 'http://127.0.0.1:8603';
const API = 'http://127.0.0.1:8788';
const root = new URL('..', import.meta.url).pathname;
// Mainnet Safe 1.4.1: singleton, proxy factory, CompatibilityFallbackHandler.
const SAFE_141 = '0x41675C099F32341bf84BFc5382aF534df5C7461a';
const FACTORY_141 = '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67';
const CFH_141 = '0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99';
const WETH = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2';
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const USDC_BALANCES_SLOT = 9n;
// Relayer: anvil account #1 (public test key), 5 bps, min fee 0.0000063 of the native coin, fees to a separate receiver.
const RELAYER_KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
const RELAY_FEE_BPS = 5n;
const RELAY_MIN_FEE = 6_300_000_000_000n;
// Safu 2.0.5: its addresses, its recorded deployment payloads, and its migration, whose owners hold 32-byte (n16) keys.
const SAFU_205 = earlierDeployments.find((d) => d.version === '2.0.5');
const PAYLOADS_205 = JSON.parse(readFileSync(new URL('../contracts/test/fixtures/deployments-2.0.5.json', import.meta.url), 'utf8')).filter((p) => !p.official);
const MIGRATION_205_ABI = parseAbi(['function deployOwners(bytes32[] publicKeys)']);
const ACCEPT_ALL_GUARD_INITCODE = '0x69600160005260206000f3600052600a6016f3';
const safeEvents = parseAbi(['event ExecutionSuccess(bytes32 indexed txHash, uint256 payment)', 'event ExecutionFailure(bytes32 indexed txHash, uint256 payment)']);

const children = [];
function start(cmd, args, env) {
  const p = spawn(cmd, args, { cwd: root, env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'ignore', 'inherit'] });
  children.push(p);
  return p;
}
async function until(what, fn) {
  for (let i = 0; i < 300; i++) {
    if (await fn().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const gas = {};
const fees = {};
const log = (s) => console.log(`ok  ${s}`);

async function main() {
  start('anvil', ['--fork-url', FORK_URL, '--fork-block-number', CHAIN.forkBlock, '--port', '8603']);
  const receiver = privateKeyToAccount(generatePrivateKey()).address;
  start(process.execPath, ['--disable-warning=ExperimentalWarning', 'backend/src/main.ts'], {
    PORT: '8788', CHAINS: String(CHAIN_ID), [`RPC_URLS_${CHAIN_ID}`]: RPC, DB_PATH: ':memory:', WRITE_LIMIT: '1000', RELAYER: 'on', RELAYER_KEY,
    RELAY_CHAINS: String(CHAIN_ID), RELAY_FEE_BPS: String(RELAY_FEE_BPS), [`RELAY_MIN_FEE_${CHAIN_ID}`]: String(RELAY_MIN_FEE), RELAY_FEE_RECEIVER: receiver,
  });
  const client = publicClient({ chainId: CHAIN_ID, rpcUrl: RPC });
  const api = apiClient(API);
  await until('anvil', async () => (await client.getChainId()) === CHAIN_ID);
  await until('backend', async () => (await api.chains()).some((c) => c.chainId === CHAIN_ID));
  const terms = (await api.chains()).find((c) => c.chainId === CHAIN_ID)?.relay;
  assert.deepEqual(terms, { feeBps: Number(RELAY_FEE_BPS), minFee: String(RELAY_MIN_FEE), receiver });

  const chain = chainFor(CHAIN_ID, RPC);
  const testClient = createTestClient({ chain, mode: 'anvil', transport: http(RPC) });
  const eoa = privateKeyToAccount(generatePrivateKey());
  const wallet = createWalletClient({ account: eoa, chain, transport: http(RPC) });
  await testClient.setBalance({ address: eoa.address, value: parseEther('100') });
  const send = async (label, req) => {
    const receipt = await client.waitForTransactionReceipt({ hash: await wallet.sendTransaction(req), pollingInterval: 100 });
    if (label) gas[label] = (gas[label] ?? 0n) + receipt.gasUsed;
    return receipt;
  };
  const nonceOf = (safe) => client.readContract({ address: safe, abi: safeAbi, functionName: 'nonce' });
  const random = () => privateKeyToAccount(generatePrivateKey()).address;

  /** Sign & propose (the proposer's signature is the first confirmation), collect the other signatures, execute from the
   *  EOA, and wait until the backend indexes it. */
  async function execute(label, safe, call, sign) {
    const tx = toSafeTx(call, await nonceOf(safe));
    let queued = await api.proposeTx(CHAIN_ID, safe, tx, await sign[0](tx));
    assert.equal(queued.signatures.length, 1);
    const { safeTxHash } = queued;
    for (const s of sign.slice(1)) queued = await api.addSignature(CHAIN_ID, safeTxHash, await s(tx));
    assert.equal(queued.signatures.length, sign.length);
    const pack = queued.signatures[0].kind === 'pq' ? packPqSignatures : packEcdsaSignatures;
    const exec = await prepareExecution(client, { safe, tx: safeTxFromJson(queued.tx), signatures: pack(queued.signatures), from: eoa.address });
    const receipt = await send(label, exec);
    assert.equal(receipt.status, 'success', label);
    await until(`${label} indexed`, async () => (await api.tx(CHAIN_ID, safeTxHash)).executionTxHash === receipt.transactionHash);
    return { tx, safeTxHash };
  }
  /** `owner`: the signer's owner in the Safe, by default its n18 key's (its n16 key's Safu 2.0.5 owner signs with that key). */
  const pq = (signer, safe, owner) => async (tx) => ({ ...signer.signSafeTx({ chainId: CHAIN_ID, safe, tx, owner }), kind: 'pq' });
  const ecdsa = (account, safe) => async (tx) =>
    ({ owner: account.address, signature: await account.signTypedData(safeTxTypedData({ chainId: CHAIN_ID, safe, tx })), kind: 'ecdsa' });

  // 1. Deploy safu's 4 contracts from the prebuilt payloads (the app's "Deploy PQAI Safe here"), on top of the
  //    official Safe v1.5.0 contracts already on chain.
  assert.ok((await deploymentStatus(client)).safe);
  for (const p of payloads) {
    if (p.official) continue;
    const code = await client.getCode({ address: p.address });
    if (!code || code === '0x') await send('deploy safu (4 contracts)', { to: p.to, data: p.data });
  }
  assert.ok((await deploymentStatus(client)).deployed);
  log(`deployed the 4 Safu ${safuVersion} contracts on the official Safe v1.5.0 ones; codehashes match`);
  assert.deepEqual(PAYLOADS_205.map((p) => p.address), [SAFU_205.verifier, SAFU_205.factory, SAFU_205.singleton, SAFU_205.migration]);
  for (const p of PAYLOADS_205) {
    const code = await client.getCode({ address: p.address });
    if (!code || code === '0x') await send('deploy Safu 2.0.5 (4 contracts)', { to: p.to, data: p.data });
    assert.equal(keccak256(await client.getCode({ address: p.address })), p.codehash, p.name);
  }
  log('Safu 2.0.5 on chain from its recorded payloads; codehashes match');
  await init();

  // 2. Three PQ keys with KeyProofs.
  const newKey = async () => {
    const s = new LocalSigner(randomSeed());
    assert.deepEqual(await api.putKey(s.publicKey, s.keyProof()), { proven: true });
    return s;
  };
  const [s1, s2, s3] = [await newKey(), await newKey(), await newKey()];
  log('3 PQ keys proven (KeyProof verified by the backend through the verifier)');

  // 3. Create a 2-of-3 Safu from the EOA, index it, fund it.
  const create = buildCreateSafe({ publicKeys: [s1.publicKey, s2.publicKey, s3.publicKey], threshold: 2 });
  const created = await send('create 2-of-3 Safu', { to: create.to, data: create.data });
  assert.equal(created.status, 'success');
  // The SDK predicts the address with the official Safe v1.5.0 SafeProxyFactory's proxy creation code.
  const [creation] = parseEventLogs({ abi: parseAbi(['event ProxyCreation(address indexed proxy, address singleton)']), logs: created.logs });
  assert.equal(creation.address.toLowerCase(), create.to.toLowerCase());
  assert.equal(creation.args.proxy, create.safe);
  const safe = create.safe;
  await api.putSafe(CHAIN_ID, safe);
  assert.deepEqual(await api.safes(CHAIN_ID, s1.owner), [safe]);
  await send('', { to: safe, value: parseEther('2') });
  const info = await getSafe(client, safe);
  assert.ok(info.isPQ && info.threshold === 2 && info.owners.length === 3);
  log(`created 2-of-3 Safu ${safe} and funded it`);

  // 4. Proposals need an owner signature; then an ETH send, 2 PQ signatures (the proposer's counts), executed by the EOA.
  const alice = random();
  const unsigned = toSafeTx(ethTransfer(alice, 1n), 0n);
  const raw = await fetch(`${API}/api/${CHAIN_ID}/txs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ safe, tx: safeTxToJson(unsigned) }) });
  assert.equal(raw.status, 400);
  const outsider = await newKey();
  await assert.rejects(api.proposeTx(CHAIN_ID, safe, unsigned, await pq(outsider, safe)(unsigned)), /not an owner/);
  assert.deepEqual(await api.txs(CHAIN_ID, safe), []);
  log('unsigned and non-owner proposals rejected');
  await execute('ETH send, 2-of-3', safe, ethTransfer(alice, parseEther('0.1')), [pq(s1, safe), pq(s2, safe)]);
  assert.equal(await client.getBalance({ address: alice }), parseEther('0.1'));
  log('ETH send with 2 PQ signatures executed');

  // 5. On Ethereum, a batch whose 2nd sub-tx reverts (WETH transfer without balance) does not land; a valid batch does.
  if (CHAIN_ID === 1) {
    const bob = random();
    const failing = toSafeTx(batch([ethTransfer(bob, 1n), erc20Transfer(WETH, bob, 1n)]), await nonceOf(safe));
    const failingSigs = [s1, s2].map((s) => s.signSafeTx({ chainId: CHAIN_ID, safe, tx: failing }));
    const { safeTxHash: failingHash } = await api.proposeTx(CHAIN_ID, safe, failing, { ...failingSigs[0], kind: 'pq' });
    await api.addSignature(CHAIN_ID, failingHash, { ...failingSigs[1], kind: 'pq' });
    const failingData = encodeExecTransaction(failing, packPqSignatures(failingSigs));
    await assert.rejects(client.estimateGas({ account: eoa.address, to: safe, data: failingData }));
    const reverted = await send('failing batch (reverted)', { to: safe, data: failingData, gas: 2_000_000n });
    assert.equal(reverted.status, 'reverted');
    assert.equal(await nonceOf(safe), failing.nonce);
    assert.equal(await client.getBalance({ address: bob }), 0n);
    log('batch with a reverting 2nd sub-tx does not land; nonce unchanged');
    const deposit = contractCall(WETH, encodeFunctionData({ abi: [{ type: 'function', name: 'deposit', inputs: [], outputs: [], stateMutability: 'payable' }], functionName: 'deposit' }), parseEther('0.2'));
    await execute('batch: WETH deposit + transfer', safe, batch([deposit, erc20Transfer(WETH, bob, parseEther('0.05'))]), [pq(s2, safe), pq(s3, safe)]);
    assert.equal(await client.readContract({ address: WETH, abi: erc20Abi, functionName: 'balanceOf', args: [bob] }), parseEther('0.05'));
    assert.equal(await nonceOf(safe), failing.nonce + 1n);
    log('valid batch (WETH deposit + transfer) landed at the same nonce');
  }

  // 6. Key rotation via SafuMigration.migrate: s3 -> s4; then s4 signs.
  const s4 = await newKey();
  await execute('key rotation (migrate on Safu)', safe, editOwners([s1.publicKey, s2.publicKey, s4.publicKey], 2), [pq(s1, safe), pq(s2, safe)]);
  const keys = (await getSafe(client, safe)).owners.map((o) => o.publicKey).sort();
  assert.deepEqual(keys, [s1.publicKey, s2.publicKey, s4.publicKey].sort());
  await execute('ETH send after rotation', safe, ethTransfer(alice, 1n), [pq(s2, safe), pq(s4, safe)]);
  log('rotated s3 -> s4; s4 signs');

  // 7. On Ethereum, migrate a Safe from the real mainnet 1.4.1 singleton and factory with 2 ECDSA owners.
  if (CHAIN_ID === 1) {
    assert.notEqual(await client.getCode({ address: CFH_141 }), undefined);
    const owners = [privateKeyToAccount(generatePrivateKey()), privateKeyToAccount(generatePrivateKey())];
    const initializer = encodeFunctionData({
      abi: safeAbi, functionName: 'setup', args: [owners.map((o) => o.address), 2n, zeroAddress, '0x', CFH_141, zeroAddress, 0n, zeroAddress],
    });
    const createArgs = [SAFE_141, initializer, BigInt(Date.now())];
    const { result: safe141 } = await client.simulateContract({ account: eoa.address, address: FACTORY_141, abi: proxyFactoryAbi, functionName: 'createProxyWithNonce', args: createArgs });
    await send('create Safe 1.4.1 (2 ECDSA owners)', { to: FACTORY_141, data: encodeFunctionData({ abi: proxyFactoryAbi, functionName: 'createProxyWithNonce', args: createArgs }) });
    await send('', { to: safe141, value: parseEther('1') });
    assert.equal((await getSafe(client, safe141)).version, '1.4.1');
    await api.putSafe(CHAIN_ID, safe141);
    const [s5, s6] = [await newKey(), await newKey()];
    for (const [owner, s] of [[owners[0], s5], [owners[1], s6]]) {
      const signature = await owner.signTypedData(registrationTypedData({ chainId: CHAIN_ID, safe: safe141, publicKey: s.publicKey }));
      await api.putRegistration(CHAIN_ID, { safe: safe141, publicKey: s.publicKey, signer: owner.address, signature });
    }
    assert.equal((await api.registrations(CHAIN_ID, safe141)).length, 2);
    await execute('migrate Safe 1.4.1 -> Safu (2 ECDSA sigs)', safe141, buildMigrationTx({ safe: safe141, publicKeys: [s5.publicKey, s6.publicKey], threshold: 2 }),
      owners.map((o) => ecdsa(o, safe141)));
    const migrated = await getSafe(client, safe141);
    assert.ok(migrated.isPQ && migrated.nonce === 1n && migrated.threshold === 2 && !migrated.guards.length && !migrated.modules.length);
    assert.deepEqual(migrated.owners.map((o) => o.publicKey), [s5.publicKey, s6.publicKey]);
    log(`migrated Safe 1.4.1 ${safe141} to Safu (attestations, KeyProofs, ECDSA-signed migration)`);

    await execute('ETH send on the migrated Safe, 2-of-2', safe141, ethTransfer(alice, 2n), [pq(s5, safe141), pq(s6, safe141)]);
    const ecdsaTx = toSafeTx(ethTransfer(alice, 3n), await nonceOf(safe141));
    const ecdsaSigs = await Promise.all(owners.map(async (o) => ({ owner: o.address, signature: await o.signTypedData(safeTxTypedData({ chainId: CHAIN_ID, safe: safe141, tx: ecdsaTx })) })));
    await assert.rejects(
      client.estimateGas({ account: eoa.address, to: safe141, data: encodeExecTransaction(ecdsaTx, packEcdsaSignatures(ecdsaSigs)) }),
      (e) => /GS029/.test(String(e?.message)),
    );
    log('after migration a PQ tx executes and an ECDSA-signed tx fails with GS029');
  }

  // 8. Relayer: quote, Sign & propose the relayed form, second signature, POST /relay; exact balances at the receiver.
  const ceilFee = (amount) => (amount * RELAY_FEE_BPS + 9999n) / 10000n;
  /** Relays `call` on `safe` (signed by s1 and s2) and returns the receiver's native delta, the Safe's refund and the relayer's cost. */
  async function relay(label, call) {
    const tx = toSafeTx(call, await nonceOf(safe));
    const quote = await relayQuote(api, CHAIN_ID, safe, tx);
    const relayed = applyRelayQuote(tx, quote);
    await checkSigningPolicy(client, safe, relayed, terms);
    const queued = await api.proposeTx(CHAIN_ID, safe, relayed, await pq(s1, safe)(relayed));
    await api.addSignature(CHAIN_ID, queued.safeTxHash, await pq(s2, safe)(relayed));
    const eth0 = await client.getBalance({ address: receiver });
    const { txHash } = await api.relay(CHAIN_ID, queued.safeTxHash);
    const receipt = await client.waitForTransactionReceipt({ hash: txHash, pollingInterval: 100 });
    assert.equal(receipt.status, 'success', label);
    assert.equal(await nonceOf(safe), relayed.nonce + 1n, `${label}: nonce used`);
    const [event] = parseEventLogs({ abi: safeEvents, logs: receipt.logs.filter((l) => l.address.toLowerCase() === safe.toLowerCase()) });
    const cost = receipt.gasUsed * receipt.effectiveGasPrice;
    const refund = event.args.payment;
    assert.ok(refund >= cost, `${label}: refund ${refund} < relayer cost ${cost}`);
    assert.ok(refund <= maxGasRefund(relayed));
    gas[`relayed: ${label}`] = receipt.gasUsed;
    fees[label] = { quote, refund, cost };
    await until(`${label} indexed`, async () => (await api.tx(CHAIN_ID, queued.safeTxHash)).executionTxHash === txHash);
    return { event: event.eventName, refund, cost, eth: (await client.getBalance({ address: receiver })) - eth0 };
  }

  const carol = random();
  const ethAmount = parseEther('0.3');
  const r1 = await relay('ETH send', ethTransfer(carol, ethAmount));
  assert.equal(r1.event, 'ExecutionSuccess');
  assert.equal(await client.getBalance({ address: carol }), ethAmount);
  assert.equal(r1.eth, r1.refund + ceilFee(ethAmount));
  log(`relayed ETH send: receiver got refund ${r1.refund} (>= relayer cost ${r1.cost}) + fee ${ceilFee(ethAmount)} wei (5 bps)`);

  // On Ethereum, a relayed USDC transfer and approve, then a relayed tx whose inner call fails.
  if (CHAIN_ID === 1) {
    const usdcBalance = (a) => client.readContract({ address: USDC, abi: erc20Abi, functionName: 'balanceOf', args: [a] });
    const setUsdc = async (a, amount) => {
      const slot = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [a, USDC_BALANCES_SLOT]));
      await testClient.setStorageAt({ address: USDC, index: slot, value: toHex(amount, { size: 32 }) });
      assert.equal(await usdcBalance(a), amount);
    };

    await setUsdc(safe, 5_000_000_000n);
    const usdcAmount = 1_234_567_891n;
    const r2 = await relay('USDC transfer', erc20Transfer(USDC, carol, usdcAmount));
    assert.equal(await usdcBalance(carol), usdcAmount);
    assert.equal(await usdcBalance(receiver), ceilFee(usdcAmount));
    assert.equal(r2.eth, r2.refund);
    log(`relayed USDC transfer: receiver got refund ${r2.refund} wei (>= cost ${r2.cost}) + fee ${ceilFee(usdcAmount)} USDC units (5 bps, rounded up)`);

    const approve = contractCall(USDC, encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [carol, 10n ** 12n] }));
    const r3 = await relay('USDC approve', approve);
    assert.equal(r3.eth, r3.refund + RELAY_MIN_FEE);
    assert.equal(await usdcBalance(receiver), ceilFee(usdcAmount));
    log(`relayed approve: receiver got refund ${r3.refund} + min fee ${RELAY_MIN_FEE} wei`);

    const carolUsdc = await usdcBalance(carol);
    // The inner call now fails: the relayer re-measures its cost and refuses; the wallet executes it (nonce used, no markup).
    const failingTx = toSafeTx(erc20Transfer(USDC, carol, 1_000_000n), await nonceOf(safe));
    const relayedFailing = applyRelayQuote(failingTx, await relayQuote(api, CHAIN_ID, safe, failingTx));
    const fq = await api.proposeTx(CHAIN_ID, safe, relayedFailing, await pq(s1, safe)(relayedFailing));
    const signed = await api.addSignature(CHAIN_ID, fq.safeTxHash, await pq(s2, safe)(relayedFailing));
    await setUsdc(safe, 0n);
    await assert.rejects(api.relay(CHAIN_ID, fq.safeTxHash), (e) => e.status === 409 && /baseGas below the relayer cost/.test(e.message));
    const [eth4, usdc4] = [await client.getBalance({ address: receiver }), await usdcBalance(receiver)];
    const exec4 = await prepareExecution(client, { safe, tx: relayedFailing, signatures: packPqSignatures(signed.signatures), from: eoa.address });
    const receipt4 = await send('', exec4);
    const [event4] = parseEventLogs({ abi: safeEvents, logs: receipt4.logs.filter((l) => l.address.toLowerCase() === safe.toLowerCase()) });
    assert.equal(event4.eventName, 'ExecutionFailure');
    assert.equal(await nonceOf(safe), relayedFailing.nonce + 1n);
    assert.equal(await usdcBalance(carol), carolUsdc);
    assert.equal(await usdcBalance(receiver), usdc4);
    assert.equal((await client.getBalance({ address: receiver })) - eth4, event4.args.payment);
    await until('failing tx indexed', async () => (await api.tx(CHAIN_ID, fq.safeTxHash)).failed === true);
    log(`relayed tx whose inner call now fails: relayer refuses (409); wallet-executed: nonce used, refund ${event4.args.payment} to the receiver, no markup`);
  }

  const small = toSafeTx(ethTransfer(carol, 1n), await nonceOf(safe));
  const zeroReceiver = { ...applyRelayQuote(small, await relayQuote(api, CHAIN_ID, safe, small)), refundReceiver: zeroAddress };
  await assert.rejects(checkSigningPolicy(client, safe, zeroReceiver, terms), (e) => e instanceof PolicyError && /refundReceiver/.test(e.message));
  await assert.rejects(api.proposeTx(CHAIN_ID, safe, zeroReceiver, await pq(s1, safe)(zeroReceiver)), /refundReceiver/);
  log('refundReceiver 0 refused by the SDK policy and the backend');

  // 9. Safu 2.0.5 Safes upgrade to 2.0.6: their n16 owners register and sign, and the same seeds' n18 keys take over.
  await upgradeFlows();

  console.log('\ngas used (receipts):');
  for (const [k, v] of Object.entries(gas)) console.log(`  ${k.padEnd(56)} ${v.toLocaleString('en-US')}`);
  console.log('\nrelayed (wei): safeTxGas / baseGas / gasPrice ceiling, refund paid, relayer cost');
  for (const [k, { quote, refund, cost }] of Object.entries(fees)) {
    console.log(`  ${k.padEnd(20)} ${quote.safeTxGas} / ${quote.baseGas} / ${quote.gasPrice}, refund ${refund}, cost ${cost} (+${((Number(refund - cost) / Number(cost)) * 100).toFixed(1)}%)`);
  }

  async function upgradeFlows() {
    assert.equal(await client.readContract({ address: SAFU_205.singleton, abi: safeAbi, functionName: 'VERSION' }), '2.0.5');
    assert.equal(await client.readContract({ address: SAFU_205.factory, abi: ownerFactoryAbiN16, functionName: 'VERIFIER' }), SAFU_205.verifier);
    const [a, b, c] = [new LocalSigner(randomSeed()), new LocalSigner(randomSeed()), new LocalSigner(randomSeed())];
    const n16Owner = (s) => ownerAddress(s.legacyPublicKey, SAFU_205.factory);
    const keysOf = (s) => ({ publicKey: s.publicKey, legacyPublicKey: s.legacyPublicKey });
    for (const s of [a, b, c]) assert.deepEqual(await api.putKey(s.publicKey, s.keyProof()), { proven: true });

    /** A 2-of-3 Safu 2.0.5 of a, b and c's n16 keys, created as the 2.0.5 app did: its setup deploys the owners through Safu 2.0.5's migration. */
    const createSafu205 = async () => {
      const initializer = encodeFunctionData({
        abi: safeAbi, functionName: 'setup',
        args: [
          [a, b, c].map(n16Owner), 2n, SAFU_205.migration,
          encodeFunctionData({ abi: MIGRATION_205_ABI, functionName: 'deployOwners', args: [[a, b, c].map((s) => s.legacyPublicKey)] }),
          deployments.CompatibilityFallbackHandler, zeroAddress, 0n, zeroAddress,
        ],
      });
      const args = [SAFU_205.singleton, initializer, BigInt(Date.now())];
      const { result: safe } = await client.simulateContract({
        account: eoa.address, address: deployments.SafeProxyFactory, abi: proxyFactoryAbi, functionName: 'createProxyWithNonce', args,
      });
      const data = encodeFunctionData({ abi: proxyFactoryAbi, functionName: 'createProxyWithNonce', args });
      await send('create Safu 2.0.5 (3 n16 owners)', { to: deployments.SafeProxyFactory, data });
      await send('', { to: safe, value: parseEther('1') });
      await api.putSafe(CHAIN_ID, safe);
      const info = await getSafe(client, safe);
      assert.deepEqual([info.version, info.singleton, info.isPQ, info.outdated, info.rekey, info.threshold], ['2.0.5', SAFU_205.singleton, true, true, true, 2]);
      assert.deepEqual(info.owners, [a, b, c].map((s) => ({ address: n16Owner(s), publicKey: s.legacyPublicKey })));
      for (const s of [a, b, c]) assert.ok((await api.safes(CHAIN_ID, n16Owner(s))).includes(safe), 'listed under its n16 owners');
      return safe;
    };
    const register = async (safe, s) => {
      const reg = s.signRegistration({ chainId: CHAIN_ID, safe, owner: n16Owner(s) });
      assert.equal(reg.publicKey, s.publicKey);
      assert.deepEqual(await api.putRegistration(CHAIN_ID, reg), reg);
    };
    const registrations = async (info) => {
      const regs = await api.registrations(CHAIN_ID, info.address);
      const owners = info.owners.map((o) => o.address);
      for (const reg of regs) assert.ok(await verifyRegistration({ chainId: CHAIN_ID, safe: info.address, owners, reg, client }), `registration by ${reg.signer}`);
      return regs;
    };
    const unattested = (info, regs, signer, keys) => {
      const attested = attestedKeys(info, regs, keysOf(signer));
      return keys.filter((k) => !attested.has(k.toLowerCase()));
    };
    const assertUpgraded = async (safe, signers) => {
      const info = await getSafe(client, safe);
      assert.deepEqual(
        [info.version, info.singleton, info.isPQ, info.outdated, info.rekey, info.threshold], [safuVersion, deployments.Safu, true, false, false, 2],
      );
      assert.deepEqual(info.owners, signers.map((s) => ({ address: s.owner, publicKey: s.publicKey })));
      assert.deepEqual([info.modules, info.guards, info.moduleGuards], [[], [], []]);
    };
    const newKeys = [a, b, c].map((s) => s.publicKey);
    const payee = random();

    const relayedSafe = await createSafu205();
    for (const s of [a, b, c]) await register(relayedSafe, s);
    const before = await getSafe(client, relayedSafe);
    const regs = await registrations(before);
    assert.deepEqual(regs.map((r) => [r.signer, r.publicKey]).sort(), [a, b, c].map((s) => [n16Owner(s), s.publicKey]).sort());
    assert.deepEqual(upgradeOwners(before, regs, keysOf(a)).map((o) => o.status), ['you', 'registered', 'registered']);
    log(`Safu 2.0.5 ${relayedSafe}: 3 n16 owners, threshold 2; each owner registered its n18 key through its 2.0.5 SafuOwner (ERC-1271)`);

    // An n16 key cannot own Safu 2.0.6: the SDK will not build such a migrate, so it is encoded by hand.
    const smuggledKeys = [a.publicKey, b.publicKey, c.legacyPublicKey];
    assert.throws(() => editOwners(smuggledKeys, 2), /bad public key/);
    const smuggledCall = { to: deployments.SafuMigration, value: 0n, data: encodeFunctionData({ abi: migrationAbi, functionName: 'migrate', args: [smuggledKeys, 2n] }), operation: 1 };
    const smuggled = toSafeTx(smuggledCall, await nonceOf(relayedSafe));
    await assert.rejects(
      checkSigningPolicy(client, relayedSafe, smuggled), (e) => e instanceof PolicyError && e.message === `bad public key ${c.legacyPublicKey}`,
    );
    await assert.rejects(api.relayQuote(CHAIN_ID, relayedSafe, smuggled), (e) => e.status === 400 && e.message === `bad public key ${c.legacyPublicKey}`);
    await assert.rejects(
      api.proposeTx(CHAIN_ID, relayedSafe, smuggled, await pq(a, relayedSafe, n16Owner(a))(smuggled)), new RegExp(`key not proven: ${c.legacyPublicKey}`),
    );
    assert.deepEqual(unattested(before, regs, a, [c.legacyPublicKey]), [c.legacyPublicKey]);
    log('a migrate that installs an n16 key: refused by the signing policy, the relayer and the backend; the app flags it');

    for (const s of [a, b]) assert.deepEqual(unattested(before, regs, s, newKeys), []);
    const upgrade = toSafeTx(editOwners(newKeys, 2), await nonceOf(relayedSafe));
    await assert.rejects(relayQuote(api, CHAIN_ID, relayedSafe, upgrade), /call too heavy to relay: execute from your wallet/);
    for (const s of [a, b, c]) {
      const data = encodeFunctionData({ abi: ownerFactoryAbi, functionName: 'deploy', args: [s.publicKey] });
      await send(`deploy 3 Safu ${safuVersion} owners`, { to: deployments.SafuOwnerFactory, data });
    }
    log('the relayer refuses the upgrade while it deploys 3 owners; anyone may deploy them first');
    const quote = await relayQuote(api, CHAIN_ID, relayedSafe, upgrade);
    const relayed = applyRelayQuote(upgrade, quote);
    await checkSigningPolicy(client, relayedSafe, relayed, terms);
    const queued = await api.proposeTx(CHAIN_ID, relayedSafe, relayed, await pq(a, relayedSafe, n16Owner(a))(relayed));
    await api.addSignature(CHAIN_ID, queued.safeTxHash, await pq(b, relayedSafe, n16Owner(b))(relayed));
    const { txHash } = await api.relay(CHAIN_ID, queued.safeTxHash);
    const receipt = await client.waitForTransactionReceipt({ hash: txHash, pollingInterval: 100 });
    assert.equal(receipt.status, 'success');
    const [event] = parseEventLogs({ abi: safeEvents, logs: receipt.logs.filter((l) => l.address.toLowerCase() === relayedSafe.toLowerCase()) });
    assert.equal(event.eventName, 'ExecutionSuccess');
    const cost = receipt.gasUsed * receipt.effectiveGasPrice;
    assert.ok(event.args.payment >= cost, `upgrade: refund ${event.args.payment} < relayer cost ${cost}`);
    gas[`relayed: upgrade Safu 2.0.5 -> ${safuVersion}, 3 owners`] = receipt.gasUsed;
    fees[`upgrade to ${safuVersion}`] = { quote, refund: event.args.payment, cost };
    await until('upgrade indexed', async () => (await api.tx(CHAIN_ID, queued.safeTxHash)).executionTxHash === txHash);
    await assertUpgraded(relayedSafe, [a, b, c]);
    log(`relayed upgrade signed by 2 n16 keys: Safu ${safuVersion}, owned 2-of-3 by the owners of the n18 keys`);

    await execute('ETH send by the n18 keys (relayed upgrade)', relayedSafe, ethTransfer(payee, parseEther('0.1')), [pq(a, relayedSafe), pq(c, relayedSafe)]);
    assert.equal(await client.getBalance({ address: payee }), parseEther('0.1'));
    const late = toSafeTx(ethTransfer(payee, 1n), await nonceOf(relayedSafe));
    await assert.rejects(api.proposeTx(CHAIN_ID, relayedSafe, late, await pq(b, relayedSafe, n16Owner(b))(late)), /not an owner/);
    log('the n18 keys sign a transfer; the n16 keys no longer can');

    const walletSafe = await createSafu205();
    const n16Signers = [pq(a, walletSafe, n16Owner(a)), pq(b, walletSafe, n16Owner(b))];
    const module = random();
    const guard = getAddress((await send('', { data: ACCEPT_ALL_GUARD_INITCODE })).contractAddress);
    const self = (functionName, args) => contractCall(walletSafe, encodeFunctionData({ abi: safeAbi, functionName, args }));
    const extras = batch([self('enableModule', [module]), self('setGuards', [[guard]]), self('setModuleGuards', [[guard]])]);
    await execute('Safu 2.0.5: module, guard and module guard', walletSafe, extras, n16Signers);
    for (const s of [a, b]) await register(walletSafe, s);
    const info = await getSafe(client, walletSafe);
    assert.deepEqual([info.modules, info.guards, info.moduleGuards], [[module], [guard], [guard]]);
    const walletRegs = await registrations(info);
    assert.deepEqual(upgradeOwners(info, walletRegs, keysOf(a)).map((o) => o.status), ['you', 'registered', 'waiting']);
    for (const s of [a, b]) assert.deepEqual(unattested(info, walletRegs, s, newKeys), [c.publicKey]);
    const kept = [a.publicKey, b.publicKey];
    for (const s of [a, b]) assert.deepEqual(unattested(info, walletRegs, s, kept), []);
    log(`Safu 2.0.5 ${walletSafe} with a module and guards: the owner without a registration for it blocks Sign until it is left out`);

    await execute(`upgrade Safu 2.0.5 -> ${safuVersion}, 2 of 3 owners kept`, walletSafe, editOwners(kept, 2), n16Signers);
    await assertUpgraded(walletSafe, [a, b]);
    await execute('ETH send by the n18 keys (wallet upgrade)', walletSafe, ethTransfer(payee, 1n), [pq(a, walletSafe), pq(b, walletSafe)]);
    assert.equal(await client.getBalance({ address: payee }), parseEther('0.1') + 1n);
    log(`wallet-executed upgrade: Safu ${safuVersion}, owned 2-of-2 by the owners of the registered n18 keys, which sign a transfer; module and guards cleared`);
  }
}

let code = 0;
try {
  await main();
  console.log('\ne2e passed');
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  for (const p of children) p.kill('SIGTERM');
}
process.exit(code);
