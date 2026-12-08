// Back to ECDSA owners, proven on an anvil fork of Ethereum (block 26566000) or Gnosis (block 49640000), where the
// official Safe 1.5.0 contracts and SafeMigration are deployed: deploys Safu 2.0.5 from the payloads, then a 2-of-3 Safu
// signs one downgrade batch with two leanSPHINCS keys, ends up a standard Safe 1.5.0 (SafeL2 1.5.0 off Ethereum) owned
// 2-of-2 by two ECDSA keys, which then move funds, while the old keys no longer can.
// Usage: node scripts/e2e-downgrade.mjs [ethereum|gnosis]   (FORK_URL must serve that block)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createTestClient, createWalletClient, http, parseEther, parseEventLogs, parseAbi, getAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  buildCreateSafe, buildDowngradeTx, chainFor, checkSigningPolicy, deploymentStatus, ethTransfer, getSafe, init, LocalSigner, packEcdsaSignatures,
  packPqSignatures, prepareExecution, publicClient, randomSeed, safeAbi, safeTxTypedData, safuVersion, toSafeTx,
} from '@safu/sdk';
import { payloads } from '@safu/sdk/payloads';

const CHAINS = {
  ethereum: { chainId: 1, forkUrl: 'https://mainnet.gateway.tenderly.co', forkBlock: '26566000' },
  gnosis: { chainId: 100, forkUrl: 'https://rpc.gnosischain.com', forkBlock: '49640000' },
};
const CHAIN = CHAINS[process.argv[2] ?? 'ethereum'];
if (!CHAIN) throw new Error(`usage: node scripts/e2e-downgrade.mjs [${Object.keys(CHAINS).join('|')}]`);
const CHAIN_ID = CHAIN.chainId;
const FORK_URL = process.env.FORK_URL || CHAIN.forkUrl;
const RPC = 'http://127.0.0.1:8604';
const SAFE_150 = '0xFf51A5898e281Db6DfC7855790607438dF2ca44b';
const SAFE_L2_150 = '0xEdd160fEBBD92E350D4D398fb636302fccd67C7e';
const SINGLETON = CHAIN_ID === 1 ? SAFE_150 : SAFE_L2_150;
const CFH_150 = '0x3EfCBb83A4A7AfcB4F68D501E2c2203a38be77f4';
const FALLBACK_HANDLER_SLOT = '0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5';
const events = parseAbi(['event ExecutionSuccess(bytes32 indexed txHash, uint256 payment)', 'event ChangedMasterCopy(address singleton)']);
const log = (s) => console.log(`ok  ${s}`);

const anvil = spawn('anvil', ['--fork-url', FORK_URL, '--fork-block-number', CHAIN.forkBlock, '--port', '8604'], { stdio: ['ignore', 'ignore', 'inherit'] });
try {
  const client = publicClient({ chainId: CHAIN_ID, rpcUrl: RPC });
  for (let i = 0; ; i++) {
    if (await client.getChainId().catch(() => 0) === CHAIN_ID) break;
    if (i > 150) throw new Error('anvil did not start');
    await new Promise((r) => setTimeout(r, 200));
  }
  const chain = chainFor(CHAIN_ID, RPC);
  const test = createTestClient({ chain, mode: 'anvil', transport: http(RPC) });
  const eoa = privateKeyToAccount(generatePrivateKey());
  const wallet = createWalletClient({ account: eoa, chain, transport: http(RPC) });
  await test.setBalance({ address: eoa.address, value: parseEther('10') });
  const send = async (req) => client.waitForTransactionReceipt({ hash: await wallet.sendTransaction(req), pollingInterval: 100 });
  const nonceOf = (safe) => client.readContract({ address: safe, abi: safeAbi, functionName: 'nonce' });
  for (const p of payloads) {
    if (!p.official && !(await client.getCode({ address: p.address }))) assert.equal((await send({ to: p.to, data: p.data })).status, 'success', p.name);
  }
  assert.ok((await deploymentStatus(client)).deployed);
  log(`Safu ${safuVersion} deployed on the official Safe 1.5.0 contracts`);

  // A 2-of-3 Safu, funded.
  await init();
  const keys = [new LocalSigner(randomSeed()), new LocalSigner(randomSeed()), new LocalSigner(randomSeed())];
  const create = buildCreateSafe({ publicKeys: keys.map((k) => k.publicKey), threshold: 2 });
  assert.equal((await send({ to: create.to, data: create.data })).status, 'success');
  const safe = create.safe;
  await test.setBalance({ address: safe, value: parseEther('1') });
  const before = await getSafe(client, safe);
  assert.ok(before.isPQ && before.threshold === 2 && before.owners.length === 3);
  log(`2-of-3 Safu ${safe}`);

  // The downgrade: one batch, signed by two leanSPHINCS keys, through the signing policy, executed by any EOA.
  const e1 = privateKeyToAccount(generatePrivateKey());
  const e2 = privateKeyToAccount(generatePrivateKey());
  const call = buildDowngradeTx({ chainId: CHAIN_ID, safe, current: before.owners.map((o) => o.address), owners: [e1.address, e2.address], threshold: 2 });
  const tx = toSafeTx(call, await nonceOf(safe));
  await checkSigningPolicy(client, safe, tx);
  const pqSigs = (t) => packPqSignatures(keys.slice(0, 2).map((k) => k.signSafeTx({ chainId: CHAIN_ID, safe, tx: t })));
  const receipt = await send(await prepareExecution(client, { safe, tx, signatures: pqSigs(tx), from: eoa.address }));
  assert.equal(receipt.status, 'success');
  const logs = parseEventLogs({ abi: events, logs: receipt.logs });
  assert.ok(logs.some((l) => l.eventName === 'ExecutionSuccess' && getAddress(l.address) === getAddress(safe)), 'ExecutionSuccess');
  assert.ok(logs.some((l) => l.eventName === 'ChangedMasterCopy' && getAddress(l.args.singleton) === SINGLETON), `ChangedMasterCopy to ${SINGLETON}`);
  log(`downgrade executed (${receipt.gasUsed} gas)`);

  // Now a standard Safe 1.5.0, 2-of-2 ECDSA, with CompatibilityFallbackHandler 1.5.0.
  const after = await getSafe(client, safe);
  assert.equal(after.isPQ, false);
  assert.equal(getAddress(after.singleton), SINGLETON);
  assert.equal(after.version, '1.5.0');
  assert.deepEqual(after.owners.map((o) => o.address), [e1.address, e2.address]);
  assert.equal(after.threshold, 2);
  assert.equal(getAddress(`0x${(await client.getStorageAt({ address: safe, slot: FALLBACK_HANDLER_SLOT })).slice(26)}`), CFH_150);
  log(`standard Safe 1.5.0 (${SINGLETON}), owners [e1, e2], threshold 2, CompatibilityFallbackHandler 1.5.0`);

  // The ECDSA owners move funds; the leanSPHINCS keys no longer can.
  const to = privateKeyToAccount(generatePrivateKey()).address;
  const pay = toSafeTx(ethTransfer(to, parseEther('0.25')), await nonceOf(safe));
  const ecdsaSigs = packEcdsaSignatures(await Promise.all([e1, e2].map(async (a) => ({ owner: a.address, signature: await a.signTypedData(safeTxTypedData({ chainId: CHAIN_ID, safe, tx: pay })) }))));
  assert.equal((await send(await prepareExecution(client, { safe, tx: pay, signatures: ecdsaSigs, from: eoa.address }))).status, 'success');
  assert.equal(await client.getBalance({ address: to }), parseEther('0.25'));
  log(`ECDSA owners sent 0.25 ${chain.nativeCurrency.symbol}`);
  const late = toSafeTx(ethTransfer(to, 1n), await nonceOf(safe));
  await assert.rejects(prepareExecution(client, { safe, tx: late, signatures: pqSigs(late), from: eoa.address }));
  log('leanSPHINCS keys rejected after the downgrade');
} finally {
  anvil.kill();
}
