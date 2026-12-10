import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  concat, createPublicClient, custom, decodeFunctionData, encodeAbiParameters, encodeFunctionData, encodeFunctionResult, getAddress, hashTypedData,
  isAddressEqual, keccak256, pad, size, slice, stringToHex, toHex, zeroAddress, type Address, type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  applyRelayQuote, batch, checkSigningPolicy, contractCall, decodeMultiSend, decodeSafeTx, deployments, earlierDeployments, editOwners, encodeMultiSend, erc20Abi,
  erc20Transfer, ethTransfer, execTxBytes, getSafe, hasRelayFees, isPQSingleton, isRekeySingleton, keyOwnerOf, migrationAbi, multiSendAbi, ownerAddress,
  ownerFactory, ownerPublicKey, packEcdsaSignatures, packPqSignatures, PolicyError, registrationHash, registrationTypedData, relayBaseGas, relayFees, safeAbi,
  safeTxHash, safeTxTypedData, safuOwnerAbi, safuOwnerAbiN16, singletonScheme, toSafeTx, verifyRegistration, withoutRelay, type Call, type RelayInfo, type SafeTx,
} from '../src/index.ts';

const A = getAddress('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
const B = getAddress('0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
const SAFE = getAddress('0x5afe5afe5afe5afe5afe5afe5afe5afe5afe5afe');
const TOKEN = getAddress('0x7070707070707070707070707070707070707070');
const EOA = getAddress('0xe0a0e0a0e0a0e0a0e0a0e0a0e0a0e0a0e0a0e0a0');
const sig = (b: number) => toHex(new Uint8Array(5646).fill(b));

test('PQ signature packing layout', () => {
  const packed = packPqSignatures([{ owner: B, signature: sig(2) }, { owner: A, signature: sig(1) }]);
  assert.equal(size(packed), 130 + 2 * (32 + 5646));
  assert.equal(slice(packed, 0, 32), pad(A).toLowerCase());
  assert.equal(slice(packed, 32, 64), toHex(130, { size: 32 }));
  assert.equal(slice(packed, 64, 65), '0x00');
  assert.equal(slice(packed, 65, 97), pad(B).toLowerCase());
  assert.equal(slice(packed, 97, 129), toHex(130 + 32 + 5646, { size: 32 }));
  assert.equal(slice(packed, 129, 130), '0x00');
  assert.equal(slice(packed, 130, 162), toHex(5646, { size: 32 }));
  assert.equal(slice(packed, 162, 162 + 5646), sig(1));
  assert.equal(slice(packed, 162 + 5646 + 32), sig(2));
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
  const code = new Set([TOKEN, SAFE, deployments.MultiSend, deployments.MultiSendCallOnly, deployments.SafuMigration, deployments.SignMessageLib, B]
    .map((a) => a.toLowerCase()));
  const getThreshold = encodeFunctionData({ abi: safeAbi, functionName: 'getThreshold' });
  return createPublicClient({
    transport: custom({
      async request({ method, params }) {
        if (method === 'eth_getCode') return code.has(params[0].toLowerCase()) ? '0x6001' : '0x';
        if (method === 'eth_getStorageAt') return pad(pq ? deployments.Safu : '0x');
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
  const keys = Array.from({ length: 20 }, (_, i) => pad(toHex(i + 1), { size: 36 }));
  const migrate = (t: bigint) => ({ to: deployments.SafuMigration, value: 0n, operation: 1 as const,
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
  assert.deepEqual(relayFees(SAFE, editOwners([pad('0x01', { size: 36 }), pad('0x02', { size: 36 })], 1), terms), []);
  assert.deepEqual(relayFees(SAFE, approve, { feeBps: 5, minFee: '0' }), []);

  const quote = (c: Call) => ({ safeTxGas: 50_000n, baseGas: 600_000n, gasPrice: 3n, refundReceiver: A, fees: relayFees(SAFE, c, terms) });
  const send = ethTransfer(EOA, 10n ** 18n);
  const relayed = applyRelayQuote(toSafeTx(send, 4n), quote(send));
  assert.equal(relayed.to, deployments.MultiSendCallOnly);
  assert.deepEqual(decodeSafeTx(relayed).relay, { maxRefund: 690_000n * 3n, receiver: A, fees: [{ asset: zero, amount: 5n * 10n ** 14n }] });
  await checkSigningPolicy(client, SAFE, relayed, terms);
  const edit = editOwners([pad('0x01', { size: 36 }), pad('0x02', { size: 36 })], 1);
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
  assert.ok(relayBaseGas(relayed, 2, true) * 6n / 5n >= 600_000n);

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

test('verifyRegistration: an owner of the Safe registers an n18 key', async () => {
  const account = privateKeyToAccount(keccak256(stringToHex('owner')));
  const publicKey = pad('0x1234', { size: 36 });
  const signature = await account.signTypedData(registrationTypedData({ chainId: 1, safe: SAFE, publicKey }));
  const reg = { safe: SAFE, publicKey, signer: account.address, signature };
  assert.equal(registrationHash({ chainId: 1, safe: SAFE, publicKey }), hashTypedData(registrationTypedData({ chainId: 1, safe: SAFE, publicKey })));
  const v = (args: Partial<Parameters<typeof verifyRegistration>[0]>) => verifyRegistration({ chainId: 1, safe: SAFE, owners: [A, account.address], reg, ...args });
  assert.equal(await v({}), true);
  assert.equal(await v({ chainId: 10 }), false);
  assert.equal(await v({ owners: [A] }), false);
  assert.equal(await v({ safe: B }), false);
  assert.equal(await v({ reg: { ...reg, publicKey: pad('0x1235', { size: 36 }) } }), false);
  assert.equal(await v({ reg: { ...reg, signer: A } }), false);
  // An n16 key cannot own Safu 2.0.6, even signed for.
  const n16 = pad('0x1234');
  const n16Reg = { ...reg, publicKey: n16, signature: await account.signTypedData(registrationTypedData({ chainId: 1, safe: SAFE, publicKey: n16 })) };
  assert.equal(await v({ reg: n16Reg }), false);
});

/** An n18 key (36 bytes) and an n16 key (32 bytes). */
const key = (b: number) => pad(toHex(b), { size: 36 });
const keyN16 = (b: number) => pad(toHex(b), { size: 32 });
const SAFU_205 = earlierDeployments[0];
const SAFE_141 = getAddress('0x41675C099F32341bf84BFc5382aF534df5C7461a');
const IMPOSTOR = getAddress('0x1111111111111111111111111111111111111111');

/** Each address in `layouts` is a SafuOwner: an n18 one answers publicKey(), a Safu 2.0.5 (n16) one PUBLIC_KEY(). */
type Layouts = Map<Address, { publicKey: Hex; n16: boolean }>;

const GUARD_SLOT = '0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8';
const MODULE_GUARD_SLOT = '0xb104e0b93118902c651344349b610029d694cfdec91c589c91ebafbcd0289947';
/** A guard slot: one guard is its address, as in Safe; Safu 2.0.5 packs a list's first guard with the count of the others. */
const guardSlot = (guards: Address[]) => toHex(guards.length ? (BigInt(guards.length - 1) << 160n) | BigInt(guards[0]) : 0n, { size: 32 });

/** A Safe with `owners` and guards on `singleton`; only Safu 2.0.5 answers getGuards and getModuleGuards. */
function safeClient({ singleton, owners, layouts = new Map(), down = false, guards = [], moduleGuards = [] }: {
  singleton: Address; owners: Address[]; layouts?: Layouts; down?: boolean; guards?: Address[]; moduleGuards?: Address[];
}) {
  const result = (functionName: string, value: unknown) => encodeFunctionResult({ abi: safeAbi, functionName, result: value } as never);
  return createPublicClient({
    transport: custom({
      async request({ method, params }) {
        if (method === 'eth_getCode') return params[0].toLowerCase() === SAFE.toLowerCase() || params[0].toLowerCase() === deployments.SafuMigration.toLowerCase() ? '0x6001' : '0x';
        if (method === 'eth_getStorageAt') {
          const slot = (params[1] as Hex).toLowerCase();
          if (slot === GUARD_SLOT) return guardSlot(guards);
          if (slot === MODULE_GUARD_SLOT) return guardSlot(moduleGuards);
          return pad(slot === pad('0x') ? singleton : zeroAddress);
        }
        if (method === 'eth_getBalance') return '0x0';
        if (method !== 'eth_call') throw new Error(`unexpected ${method}`);
        const { to, data } = params[0] as { to: Address; data: Hex };
        const layout = layouts.get(getAddress(to));
        if (layout) {
          if (down) throw new Error('rpc timeout');
          const { functionName } = decodeFunctionData({ abi: [...safuOwnerAbi, ...safuOwnerAbiN16], data });
          if (layout.n16 && functionName === 'PUBLIC_KEY') return layout.publicKey;
          if (!layout.n16 && functionName === 'publicKey') return encodeFunctionResult({ abi: safuOwnerAbi, functionName, result: layout.publicKey });
          return '0x';
        }
        if (to.toLowerCase() !== SAFE.toLowerCase()) return '0x';
        const { functionName } = decodeFunctionData({ abi: safeAbi, data });
        if (functionName === 'VERSION') return result('VERSION', isAddressEqual(singleton, SAFU_205.singleton) ? '2.0.5' : '2.0.6');
        if (functionName === 'getOwners') return result('getOwners', owners);
        if (functionName === 'getThreshold') return result('getThreshold', 1n);
        if (functionName === 'nonce') return result('nonce', 0n);
        if (functionName === 'getModulesPaginated') return result('getModulesPaginated', [[], '0x0000000000000000000000000000000000000001']);
        if (isAddressEqual(singleton, SAFU_205.singleton) && functionName === 'getGuards') return result(functionName, guards);
        if (isAddressEqual(singleton, SAFU_205.singleton) && functionName === 'getModuleGuards') return result(functionName, moduleGuards);
        throw new Error(`unexpected call ${functionName}`);
      },
    }),
  });
}

/** SafuOwners of `publicKeys` by `factory`, each storing its key as that factory's owners do. */
function owned(publicKeys: Hex[], factory: Address = deployments.SafuOwnerFactory) {
  const n16 = isAddressEqual(factory, SAFU_205.factory);
  const owners = publicKeys.map((k) => ownerAddress(k, factory));
  return { owners, layouts: new Map(owners.map((o, i) => [o, { publicKey: publicKeys[i], n16 }])) as Layouts };
}

test('isPQSingleton: Safu and Safu 2.0.5; isRekeySingleton: Safu 2.0.5 only, whose owners sign n16', () => {
  assert.equal(isPQSingleton(deployments.Safu), true);
  assert.equal(isPQSingleton(SAFU_205.singleton), true);
  assert.equal(isPQSingleton(SAFE_141), false);
  assert.equal(isPQSingleton(zeroAddress), false);
  assert.equal(isRekeySingleton(SAFU_205.singleton), true);
  assert.equal(isRekeySingleton(deployments.Safu), false);
  assert.equal(isRekeySingleton(SAFE_141), false);
  assert.deepEqual([singletonScheme(deployments.Safu), singletonScheme(SAFU_205.singleton)], ['n18', 'n16']);
  assert.deepEqual([ownerFactory(deployments.Safu), ownerFactory(SAFU_205.singleton)], [deployments.SafuOwnerFactory, SAFU_205.factory]);
});

test("getSafe reads a Safu's owners' keys from their SafuOwners, and none from an impostor or an EOA", async () => {
  const { owners, layouts } = owned([key(1), key(2)]);
  layouts.set(IMPOSTOR, { publicKey: key(3), n16: false });
  const safu = await getSafe(safeClient({ singleton: deployments.Safu, owners: [...owners, IMPOSTOR], layouts }), SAFE);
  assert.deepEqual([safu.version, safu.isPQ, safu.outdated, safu.rekey, safu.offchainMessages], ['2.0.6', true, false, false, true]);
  assert.deepEqual(safu.owners, [{ address: owners[0], publicKey: key(1) }, { address: owners[1], publicKey: key(2) }, { address: IMPOSTOR }]);
  const ecdsa = await getSafe(safeClient({ singleton: SAFE_141, owners: [EOA] }), SAFE);
  assert.deepEqual([ecdsa.isPQ, ecdsa.outdated, ecdsa.rekey, ecdsa.offchainMessages], [false, false, false, false]);
  assert.deepEqual(ecdsa.owners, [{ address: EOA }]);
});

test("getSafe marks a Safu 2.0.5 Safe as rekey and reads its owners' n16 keys by its own factory only", async () => {
  const old = owned([keyN16(1), keyN16(2)], SAFU_205.factory);
  const info = await getSafe(safeClient({ singleton: SAFU_205.singleton, ...old }), SAFE);
  assert.deepEqual([info.version, info.isPQ, info.outdated, info.rekey, info.offchainMessages], ['2.0.5', true, true, true, true]);
  assert.deepEqual(info.owners, [{ address: old.owners[0], publicKey: keyN16(1) }, { address: old.owners[1], publicKey: keyN16(2) }]);
  // An owner of the other factory has no key on a Safe of this one, either way.
  const current = owned([key(1)]);
  const mixed = await getSafe(safeClient({ singleton: SAFU_205.singleton, ...current }), SAFE);
  assert.deepEqual(mixed.owners, [{ address: current.owners[0] }]);
  const back = await getSafe(safeClient({ singleton: deployments.Safu, ...old }), SAFE);
  assert.deepEqual(back.owners, old.owners.map((address) => ({ address })));
});

test('getSafe reads one guard per slot on Safu and ECDSA Safes, and the guard lists of Safu 2.0.5 by getGuards', async () => {
  const [G1, G2, G3] = (['61', '62', '63'] as const).map((b) => getAddress(`0x${b.repeat(20)}`));
  for (const singleton of [deployments.Safu, SAFE_141]) {
    const guarded = await getSafe(safeClient({ singleton, owners: [EOA], guards: [G1], moduleGuards: [G2] }), SAFE);
    assert.deepEqual([guarded.guards, guarded.moduleGuards], [[G1], [G2]]);
    const none = await getSafe(safeClient({ singleton, owners: [EOA] }), SAFE);
    assert.deepEqual([none.guards, none.moduleGuards], [[], []]);
  }
  // Read as an address, Safu 2.0.5's packed first slot would show only the first guard.
  const old = await getSafe(safeClient({ singleton: SAFU_205.singleton, owners: [EOA], guards: [G1, G2, G3], moduleGuards: [G3] }), SAFE);
  assert.deepEqual([old.guards, old.moduleGuards], [[G1, G2, G3], [G3]]);
});

test("keyOwnerOf finds an account's owner by the Safe's factory: the n16 key's on Safu 2.0.5, the n18 key's on Safu", () => {
  const keys = { publicKey: key(1), legacyPublicKey: keyN16(2) };
  const oldOwner = ownerAddress(keys.legacyPublicKey, SAFU_205.factory);
  const info = (singleton: Address, owners: Address[]) => ({ singleton, owners: owners.map((address) => ({ address })) });
  assert.equal(keyOwnerOf(info(SAFU_205.singleton, [EOA, oldOwner]), keys), oldOwner);
  assert.equal(keyOwnerOf(info(SAFU_205.singleton, [ownerAddress(keys.publicKey)]), keys), undefined);
  assert.equal(keyOwnerOf(info(deployments.Safu, [EOA, ownerAddress(keys.publicKey)]), keys), ownerAddress(keys.publicKey));
  assert.equal(keyOwnerOf(info(deployments.Safu, [oldOwner]), keys), undefined);
  assert.equal(keyOwnerOf(info(deployments.Safu, []), keys), undefined);
  assert.throws(() => keyOwnerOf(info(deployments.Safu, []), { ...keys, publicKey: keyN16(1) }));
});

test('ownerPublicKey reads a SafuOwner of either scheme, only at its CREATE2 address; a failed read throws', async () => {
  const current = owned([key(1)]);
  const old = owned([keyN16(2)], SAFU_205.factory);
  const layouts: Layouts = new Map([...current.layouts, ...old.layouts, [IMPOSTOR, { publicKey: key(1), n16: false }]]);
  const client = safeClient({ singleton: deployments.Safu, owners: [], layouts });
  assert.equal(await ownerPublicKey(client, current.owners[0]), key(1));
  assert.equal(await ownerPublicKey(client, current.owners[0], deployments.SafuOwnerFactory), key(1));
  assert.equal(await ownerPublicKey(client, current.owners[0], SAFU_205.factory), undefined);
  assert.equal(await ownerPublicKey(client, old.owners[0]), keyN16(2));
  assert.equal(await ownerPublicKey(client, old.owners[0], SAFU_205.factory), keyN16(2));
  assert.equal(await ownerPublicKey(client, old.owners[0], deployments.SafuOwnerFactory), undefined);
  assert.equal(await ownerPublicKey(client, IMPOSTOR), undefined);
  assert.equal(await ownerPublicKey(client, EOA), undefined);
  // A stored key of the wrong length is no key.
  const short = owned([key(3)]);
  short.layouts.set(short.owners[0], { publicKey: keyN16(3), n16: false });
  assert.equal(await ownerPublicKey(safeClient({ singleton: deployments.Safu, owners: [], layouts: short.layouts }), short.owners[0]), undefined);
  await assert.rejects(ownerPublicKey(safeClient({ singleton: deployments.Safu, owners: [], layouts, down: true }), old.owners[0]), /rpc timeout/);
});

test('the signing policy installs n18 keys only: a Safu keeps or changes its keys, a Safu 2.0.5 or ECDSA Safe moves to new ones', async () => {
  const migrate = (keys: Hex[]) => toSafeTx(editOwners(keys, 2), 0n);
  await checkSigningPolicy(safeClient({ singleton: deployments.Safu, ...owned([key(1), key(2)]) }), SAFE, migrate([key(1), key(2)]));
  await checkSigningPolicy(safeClient({ singleton: deployments.Safu, ...owned([key(1), key(2)]) }), SAFE, migrate([key(1), key(3)]));
  await checkSigningPolicy(safeClient({ singleton: SAFU_205.singleton, ...owned([keyN16(1), keyN16(2)], SAFU_205.factory) }), SAFE, migrate([key(1), key(2)]));
  await checkSigningPolicy(safeClient({ singleton: SAFE_141, owners: [EOA] }), SAFE, migrate([key(1), key(2)]));
  // An n16 key cannot own Safu 2.0.6: editOwners refuses it, and so does the policy for a hand-made migrate.
  assert.throws(() => editOwners([keyN16(1), key(2)], 2), /bad public key/);
  const data = encodeFunctionData({ abi: migrationAbi, functionName: 'migrate', args: [[keyN16(1), key(2)], 2n] });
  await assert.rejects(checkSigningPolicy(safeClient({ singleton: SAFU_205.singleton, ...owned([keyN16(1)], SAFU_205.factory) }), SAFE,
    toSafeTx({ to: deployments.SafuMigration, value: 0n, operation: 1, data }, 0n)), (e) => e instanceof PolicyError && /bad public key/.test(e.message));
});

test("the signing policy sizes a Safe's tx and relay gas by its owners' scheme", async () => {
  const tx = toSafeTx(ethTransfer(EOA, 1n), 0n);
  // The signatures' bytes, padded to a whole ABI word.
  const words = (n: number) => Math.ceil(n / 32) * 32;
  assert.equal(execTxBytes(tx, 3, 'n16') - execTxBytes(tx, 3), words(3 * (65 + 32 + 7740)) - words(3 * (65 + 32 + 5646)));
  assert.ok(relayBaseGas(tx, 3, true) < relayBaseGas(tx, 3, true, 0n, 'n16'));
  // Just above 128 KiB with an n16 signature: a Safu 2.0.5 refuses it, a Safu signs it.
  const filler = (n: number) => toSafeTx(contractCall(SAFE, `0x${'ab'.repeat(n)}`), 0n);
  let n = 100_000;
  while (execTxBytes(filler(n), 1, 'n16') <= 128 * 1024) n += 64;
  assert.ok(execTxBytes(filler(n), 1) <= 128 * 1024);
  await assert.rejects(checkSigningPolicy(safeClient({ singleton: SAFU_205.singleton, ...owned([keyN16(1)], SAFU_205.factory) }), SAFE, filler(n)), /too large/);
  await checkSigningPolicy(safeClient({ singleton: deployments.Safu, ...owned([key(1)]) }), SAFE, filler(n));
});
