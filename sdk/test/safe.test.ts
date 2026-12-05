import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  concat, createPublicClient, custom, decodeFunctionData, encodeAbiParameters, encodeFunctionData, getAddress, hashTypedData, keccak256,
  pad, size, slice, stringToHex, toHex, type Address, type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  applyRelayQuote, batch, checkSigningPolicy, contractCall, decodeMultiSend, decodeSafeTx, deployments, editOwners, encodeMultiSend, erc20Abi,
  erc20Transfer, ethTransfer, hasRelayFees, migrationAbi, multiSendAbi, packEcdsaSignatures, packPqSignatures, PolicyError, registrationTypedData, relayBaseGas,
  relayFees, safeAbi, safeTxHash, safeTxTypedData, toSafeTx, verifyRegistration, withoutRelay, type Call, type RelayInfo,
  type SafeTx,
} from '../src/index.ts';

const A = getAddress('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
const B = getAddress('0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
const SAFE = getAddress('0x5afe5afe5afe5afe5afe5afe5afe5afe5afe5afe');
const TOKEN = getAddress('0x7070707070707070707070707070707070707070');
const EOA = getAddress('0xe0a0e0a0e0a0e0a0e0a0e0a0e0a0e0a0e0a0e0a0');
const sig = (b: number) => toHex(new Uint8Array(7740).fill(b));

test('PQ signature packing layout', () => {
  const packed = packPqSignatures([{ owner: B, signature: sig(2) }, { owner: A, signature: sig(1) }]);
  assert.equal(size(packed), 130 + 2 * (32 + 7740));
  assert.equal(slice(packed, 0, 32), pad(A).toLowerCase());
  assert.equal(slice(packed, 32, 64), toHex(130, { size: 32 }));
  assert.equal(slice(packed, 64, 65), '0x00');
  assert.equal(slice(packed, 65, 97), pad(B).toLowerCase());
  assert.equal(slice(packed, 97, 129), toHex(130 + 32 + 7740, { size: 32 }));
  assert.equal(slice(packed, 129, 130), '0x00');
  assert.equal(slice(packed, 130, 162), toHex(7740, { size: 32 }));
  assert.equal(slice(packed, 162, 162 + 7740), sig(1));
  assert.equal(slice(packed, 162 + 7740 + 32), sig(2));
  assert.throws(() => packPqSignatures([{ owner: A, signature: sig(1) }, { owner: A.toLowerCase() as Address, signature: sig(2) }]));
  const e = (b: number) => toHex(new Uint8Array(65).fill(b));
  assert.equal(packEcdsaSignatures([{ owner: B, signature: e(2) }, { owner: A, signature: e(1) }]), concat([e(1), e(2)]));
});

test('safeTxHash equals viem hashTypedData and the Safe contract formula', () => {
  const tx: SafeTx = { ...toSafeTx({ to: A, value: 5n, data: '0x1234', operation: 1 }, 42n), safeTxGas: 1n, baseGas: 2n, gasPrice: 3n, gasToken: B, refundReceiver: EOA };
  const hash = safeTxHash({ chainId: 1, safe: SAFE, tx });
  assert.equal(hash, hashTypedData(safeTxTypedData({ chainId: 1, safe: SAFE, tx })));
  const DOMAIN_TYPEHASH = '0x47e79534a245952e8b16893a336b85a3d9ea9fa8c573f3d803afb92a79469218';
  const SAFE_TX_TYPEHASH = '0xbb8310d486368db6bd6f849402fdd73ad53d316b5a4b2644ad6efe0f941286d8';
  const domain = keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }, { type: 'address' }], [DOMAIN_TYPEHASH, 1n, SAFE]));
  const struct = keccak256(encodeAbiParameters(
    ['bytes32', 'address', 'uint256', 'bytes32', 'uint8', 'uint256', 'uint256', 'uint256', 'address', 'address', 'uint256'].map((type) => ({ type })),
    [SAFE_TX_TYPEHASH, tx.to, tx.value, keccak256(tx.data), tx.operation, tx.safeTxGas, tx.baseGas, tx.gasPrice, tx.gasToken, tx.refundReceiver, tx.nonce],
  ));
  assert.equal(hash, keccak256(concat(['0x1901', domain, struct])));
  assert.notEqual(hash, safeTxHash({ chainId: 10, safe: SAFE, tx }));
});

test('MultiSend encode / decode', () => {
  const calls: Call[] = [
    { operation: 0, to: A, value: 1n, data: '0x' },
    { operation: 1, to: B, value: 0n, data: '0xdeadbeef' },
    erc20Transfer(TOKEN, EOA, 10n),
  ];
  const data = encodeMultiSend(calls);
  const { args } = decodeFunctionData({ abi: multiSendAbi, data });
  assert.deepEqual(decodeMultiSend(args[0]), calls);
  const tree = decodeSafeTx({ to: deployments.MultiSend, value: 0n, data, operation: 1 });
  assert.equal(tree.function, 'multiSend');
  assert.equal(tree.calls?.length, 3);
  assert.equal(tree.calls?.[2].function, 'transfer');
  assert.deepEqual(tree.calls?.[2].args, [EOA, 10n]);
  assert.throws(() => decodeMultiSend(slice(args[0], 0, size(args[0]) - 1)));
  assert.equal(batch([calls[0]]), calls[0]);
});

function fakeClient(threshold: number, pq = false) {
  const code = new Set([TOKEN, SAFE, deployments.MultiSend, deployments.MultiSendCallOnly, deployments.SafePQMigration, deployments.SignMessageLib, B]
    .map((a) => a.toLowerCase()));
  const getThreshold = encodeFunctionData({ abi: safeAbi, functionName: 'getThreshold' });
  return createPublicClient({
    transport: custom({
      async request({ method, params }) {
        if (method === 'eth_getCode') return code.has(params[0].toLowerCase()) ? '0x6001' : '0x';
        if (method === 'eth_getStorageAt') return pad(pq ? deployments.SafePQ : '0x');
        if (method === 'eth_getBlockByNumber') return { number: '0x1', baseFeePerGas: '0x1', transactions: [] };
        if (method === 'eth_maxPriorityFeePerGas') return '0x1';
        if (method === 'eth_call' && params[0].data === getThreshold) return toHex(threshold, { size: 32 });
        throw new Error(`unexpected ${method}`);
      },
    }),
  });
}

test('signing policy', async () => {
  const client = fakeClient(3);
  const ok = (c: Call) => checkSigningPolicy(client, SAFE, toSafeTx(c, 0n));
  const no = (tx: SafeTx, re: RegExp, c = client) => assert.rejects(checkSigningPolicy(c, SAFE, tx), (e) => e instanceof PolicyError && re.test(e.message));
  await ok(ethTransfer(EOA, 1n));
  await ok(erc20Transfer(TOKEN, EOA, 1n));
  await ok(batch([erc20Transfer(TOKEN, EOA, 1n), ethTransfer(EOA, 1n)]));
  const send = toSafeTx(ethTransfer(EOA, 1n), 0n);
  await no({ ...send, safeTxGas: 1n }, /safeTxGas/);
  await no({ ...send, gasPrice: 1n }, /gasPrice/);
  await no({ ...send, refundReceiver: EOA }, /refundReceiver/);
  await no(toSafeTx({ ...contractCall(B, '0x12345678'), operation: 1 }, 0n), /delegatecall to/);
  await no(toSafeTx({ to: deployments.MultiSend, value: 0n, data: encodeMultiSend([{ ...contractCall(B, '0x12'), operation: 1 }]), operation: 1 }, 0n), /nested delegatecall/);
  await no(toSafeTx(contractCall(EOA, '0x12345678'), 0n), /no code/);
  await no(toSafeTx(batch([ethTransfer(EOA, 1n), contractCall(EOA, '0x12345678')]), 0n), /no code/);
  await no(send, /threshold/, fakeClient(13));
  await no(toSafeTx(contractCall(TOKEN, `0x${'ab'.repeat(120_000)}`), 0n), /too large/);
  await ok(contractCall(TOKEN, stringToHex('ok')));

  // Thresholds the tx sets, direct, batched or through migrate.
  const self = (fn: 'changeThreshold' | 'addOwnerWithThreshold', args: readonly unknown[]) =>
    contractCall(SAFE, encodeFunctionData({ abi: safeAbi, functionName: fn, args } as never));
  await ok(self('changeThreshold', [12n]));
  await no(toSafeTx(self('changeThreshold', [13n]), 0n), /threshold 13 > 12/);
  await no(toSafeTx(batch([ethTransfer(EOA, 1n), self('addOwnerWithThreshold', [EOA, 13n])]), 0n), /threshold 13 > 12/);
  const keys = Array.from({ length: 20 }, (_, i) => pad(toHex(i + 1)));
  const migrate = (t: bigint) => ({ to: deployments.SafePQMigration, value: 0n, operation: 1 as const,
    data: encodeFunctionData({ abi: migrationAbi, functionName: 'migrate', args: [keys, t] }) });
  await no(toSafeTx(migrate(13n), 0n), /threshold 13 > 12/);
  await no(toSafeTx({ ...migrate(2n), data: encodeFunctionData({ abi: migrationAbi, functionName: 'migrate', args: [[keys[0]], 2n] }) }, 0n), /bad threshold/);
  await ok(self('addOwnerWithThreshold', [EOA, 2n]));
  await no(toSafeTx(self('addOwnerWithThreshold', [EOA, 2n]), 0n), /through migrate/, fakeClient(3, true));
  const many = batch(Array.from({ length: 65 }, (_, i) => contractCall(getAddress(pad(toHex(i + 1), { size: 20 })), '0x12')));
  await no(toSafeTx(many, 0n), /call targets/);
});

test('relay fees, relayed form and its policy', async () => {
  const client = fakeClient(2, true);
  const terms: RelayInfo = { feeBps: 5, minFee: '6300000000000', receiver: A };
  const zero = '0x0000000000000000000000000000000000000000';
  const from = encodeFunctionData({ abi: erc20Abi, functionName: 'transferFrom', args: [SAFE, EOA, 30_000n] });
  const foreign = encodeFunctionData({ abi: erc20Abi, functionName: 'transferFrom', args: [EOA, B, 10n ** 18n] });
  const approve = contractCall(TOKEN, encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [EOA, 10n ** 30n] }));
  assert.deepEqual(relayFees(SAFE, ethTransfer(EOA, 10_001n), terms), [{ asset: zero, amount: 6n }]);
  assert.deepEqual(relayFees(SAFE, batch([erc20Transfer(TOKEN, EOA, 20_000n), contractCall(TOKEN, from), ethTransfer(B, 1n), contractCall(TOKEN, foreign)]), terms),
    [{ asset: TOKEN, amount: 25n }, { asset: zero, amount: 1n }]);
  assert.deepEqual(relayFees(SAFE, approve, terms), [{ asset: zero, amount: 6_300_000_000_000n }]);
  assert.deepEqual(relayFees(SAFE, editOwners([pad('0x01'), pad('0x02')], 1), terms), []);
  assert.deepEqual(relayFees(SAFE, approve, { feeBps: 5, minFee: '0' }), []);

  const quote = (c: Call) => ({ safeTxGas: 50_000n, baseGas: 700_000n, gasPrice: 3n, refundReceiver: A, fees: relayFees(SAFE, c, terms) });
  const send = ethTransfer(EOA, 10n ** 18n);
  const relayed = applyRelayQuote(toSafeTx(send, 4n), quote(send));
  assert.equal(relayed.to, deployments.MultiSendCallOnly);
  assert.deepEqual(decodeSafeTx(relayed).relay, { maxRefund: 790_000n * 3n, receiver: A, fees: [{ asset: zero, amount: 5n * 10n ** 14n }] });
  await checkSigningPolicy(client, SAFE, relayed, terms);
  const edit = editOwners([pad('0x01'), pad('0x02')], 1);
  const relayedEdit = applyRelayQuote(toSafeTx(edit, 4n), quote(edit));
  assert.equal(relayedEdit.data, edit.data);
  await checkSigningPolicy(client, SAFE, relayedEdit, terms);
  const twoCalls = batch([erc20Transfer(TOKEN, EOA, 20_000n), approve]);
  const relayedBatch = applyRelayQuote(toSafeTx(twoCalls, 4n), quote(twoCalls));
  assert.equal(decodeSafeTx(relayedBatch).calls?.length, 3);
  assert.ok(hasRelayFees(SAFE, relayedBatch, terms));
  assert.throws(() => applyRelayQuote(toSafeTx(edit, 4n), quote(send)), /delegatecall/);

  const no = (tx: SafeTx, re: RegExp, relay: RelayInfo | null = terms) =>
    assert.rejects(checkSigningPolicy(client, SAFE, tx, relay ?? undefined), (e) => e instanceof PolicyError && re.test(e.message));
  await no(relayed, /without a relayer/, null);
  await no({ ...relayed, refundReceiver: zero }, /refundReceiver/);
  await no({ ...relayed, refundReceiver: B }, /refundReceiver/);
  await no({ ...relayed, gasToken: TOKEN }, /gasToken/);
  await no(applyRelayQuote(toSafeTx(send, 4n), { ...quote(send), fees: [{ asset: zero, amount: 5n * 10n ** 14n + 1n }] }), /fee transfers/);
  await no(applyRelayQuote(toSafeTx(send, 4n), { ...quote(send), fees: [] }), /fee transfers/);
  await no(relayed, /fee transfers/, { ...terms, feeBps: 6 });
  assert.ok(hasRelayFees(SAFE, applyRelayQuote(toSafeTx(send, 4n), { ...quote(send), fees: [{ asset: zero, amount: 10n ** 15n }] }), terms, true));
  await no({ ...relayed, safeTxGas: 0n }, /safeTxGas/);
  await no({ ...relayed, gasPrice: 100n }, /gasPrice above/);
  await no({ ...relayed, baseGas: 10n ** 8n }, /baseGas above/);
  assert.ok(relayBaseGas(relayed, 2, true) * 6n / 5n >= 700_000n);

  // Back to the gas-free form, same nonce: a wrapped single call unwrapped, a batch without its fee tail, a delegatecall as is.
  assert.deepEqual(withoutRelay(relayed, SAFE, terms), toSafeTx(send, 4n));
  assert.deepEqual(withoutRelay(relayedBatch, SAFE, terms), toSafeTx(twoCalls, 4n));
  assert.deepEqual(withoutRelay(relayedEdit, SAFE, terms), toSafeTx(edit, 4n));
  assert.equal(withoutRelay(toSafeTx(send, 4n), SAFE, terms).to, EOA);
  await checkSigningPolicy(client, SAFE, withoutRelay(relayed, SAFE, terms));
  // The owners' own last transfer to the receiver stays; without terms every fee transfer stays (only the gas terms go).
  const payRelayer = batch([erc20Transfer(TOKEN, EOA, 20_000n), ethTransfer(A, 10n ** 18n)]);
  assert.deepEqual(withoutRelay(applyRelayQuote(toSafeTx(payRelayer, 4n), quote(payRelayer)), SAFE, terms), toSafeTx(payRelayer, 4n));
  const kept = withoutRelay(relayedBatch, SAFE);
  assert.equal(kept.data, relayedBatch.data);
  assert.equal(kept.gasPrice + kept.safeTxGas + kept.baseGas, 0n);
});

test('verifyRegistration', async () => {
  const account = privateKeyToAccount(keccak256(stringToHex('owner')));
  const publicKey = pad('0x1234');
  const signature = await account.signTypedData(registrationTypedData({ chainId: 1, safe: SAFE, publicKey }));
  const reg = { safe: SAFE, publicKey, signer: account.address, signature };
  const v = (args: Partial<Parameters<typeof verifyRegistration>[0]>) => verifyRegistration({ chainId: 1, safe: SAFE, owners: [A, account.address], reg, ...args });
  assert.equal(await v({}), true);
  assert.equal(await v({ chainId: 10 }), false);
  assert.equal(await v({ owners: [A] }), false);
  assert.equal(await v({ safe: B }), false);
  assert.equal(await v({ reg: { ...reg, publicKey: pad('0x1235') } }), false);
  assert.equal(await v({ reg: { ...reg, signer: A } }), false);
});
