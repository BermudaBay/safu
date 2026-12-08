// End-to-end proof on an anvil fork of Ethereum (block 26566000) or Gnosis (block 49640000): starts anvil (:8603,
// FORK_URL must serve that block) and the backend (:8788, relayer on with anvil account #1), deploys Safu 2.0.5 from the
// payloads, then runs the flows through @safu/sdk and the backend HTTP API. On both chains: KeyProofs, a 2-of-3 Safu,
// proposals, PQ-signed transfers, key rotation and a relayed transfer; on Ethereum also batches through WETH, relayed USDC
// transfers, approvals and failing calls, and the migration of a Safe 1.4.1 with ECDSA owners. A random anvil-funded EOA
// stands in for the user's wallet: it sends and pays, with no authority over any Safu.
// Usage: node scripts/e2e.mjs [ethereum|gnosis]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  createTestClient, createWalletClient, encodeAbiParameters, encodeFunctionData, http, keccak256, parseAbi, parseEther, parseEventLogs, toHex, zeroAddress,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  apiClient, applyRelayQuote, batch, buildCreateSafe, buildMigrationTx, chainFor, checkSigningPolicy, contractCall, deploymentStatus, editOwners,
  encodeExecTransaction, erc20Abi, erc20Transfer, ethTransfer, getSafe, init, LocalSigner, maxGasRefund, packEcdsaSignatures, packPqSignatures,
  PolicyError, prepareExecution, proxyFactoryAbi, publicClient, randomSeed, registrationTypedData, relayQuote, safeAbi, safeTxFromJson, safeTxToJson,
  safeTxTypedData, safuVersion, toSafeTx,
} from '@safu/sdk';
import { payloads } from '@safu/sdk/payloads';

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
  const pq = (signer, safe) => async (tx) => ({ ...signer.signSafeTx({ chainId: CHAIN_ID, safe, tx }), kind: 'pq' });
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

  console.log('\ngas used (receipts):');
  for (const [k, v] of Object.entries(gas)) console.log(`  ${k.padEnd(56)} ${v.toLocaleString('en-US')}`);
  console.log('\nrelayed (wei): safeTxGas / baseGas / gasPrice ceiling, refund paid, relayer cost');
  for (const [k, { quote, refund, cost }] of Object.entries(fees)) {
    console.log(`  ${k.padEnd(20)} ${quote.safeTxGas} / ${quote.baseGas} / ${quote.gasPrice}, refund ${refund}, cost ${cost} (+${((Number(refund - cost) / Number(cost)) * 100).toFixed(1)}%)`);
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
