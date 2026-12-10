import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createPublicClient, custom, decodeFunctionData, encodeFunctionData, encodeFunctionResult, getAddress, pad, toHex, type Address, type Hex } from 'viem';
import {
  applyRelayQuote, buildDowngradeTx, checkSigningPolicy, decodeDowngrade, decodeMultiSend, deployments, earlierDeployments, encodeMultiSend, ethTransfer,
  multiSendAbi, ownerAddress, PolicyError, relayFees, SAFE_MIGRATION, safeAbi, safuOwnerAbi, safuOwnerAbiN16, toSafeTx, type Call, type RelayInfo, type SafeTx,
} from '../src/index.ts';

const SAFE = getAddress('0x5afe5afe5afe5afe5afe5afe5afe5afe5afe5afe');
const SAFU_205 = earlierDeployments[0];
// PQ1, PQ2: SafuOwners of n18 keys; PQ3, PQ4: Safu 2.0.5 SafuOwners of n16 keys.
const KEYS = (['11', '22'] as const).map((b) => `0x${b.repeat(36)}` as Hex);
const KEYS_N16 = (['33', '44'] as const).map((b) => `0x${b.repeat(32)}` as Hex);
const [PQ1, PQ2] = KEYS.map((k) => ownerAddress(k));
const [PQ3, PQ4] = KEYS_N16.map((k) => ownerAddress(k, SAFU_205.factory));
const E1 = getAddress('0xe1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1');
const E2 = getAddress('0xe2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2');
const RELAYER = getAddress('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
const SENTINEL = getAddress('0x0000000000000000000000000000000000000001');
const GUARD_SLOT = '0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8';
const MODULE_GUARD_SLOT = '0xb104e0b93118902c651344349b610029d694cfdec91c589c91ebafbcd0289947';
/** A guard slot: one guard is its address, as in Safe; Safu 2.0.5 packs a list's first guard with the count of the others. */
const guardSlot = (guards: Address[]) => toHex(guards.length ? (BigInt(guards.length - 1) << 160n) | BigInt(guards[0]) : 0n, { size: 32 });
const migrationCode = readFileSync(new URL('./fixtures/safe-migration-1.5.0.hex', import.meta.url), 'utf8').trim() as Hex;

/** Safe's OwnerManager list, to replay a batch's owner calls and catch a wrong prevOwner. */
function replay(start: readonly Address[], calls: Call[]): { owners: Address[]; threshold: bigint } {
  const list = [...start];
  let threshold = 0n;
  for (const c of calls) {
    if (c.operation !== 0 || c.to !== SAFE) continue;
    const d = decodeFunctionData({ abi: safeAbi, data: c.data });
    if (d.functionName === 'addOwnerWithThreshold') {
      assert.ok(!list.includes(d.args[0]), 'GS204: already an owner');
      list.unshift(d.args[0]);
    } else if (d.functionName === 'removeOwner') {
      const i = list.indexOf(d.args[1]);
      assert.ok(i >= 0, 'GS205: not an owner');
      assert.equal(d.args[0], i === 0 ? SENTINEL : list[i - 1], 'GS205: wrong prevOwner');
      list.splice(i, 1);
    } else if (d.functionName === 'changeThreshold') threshold = d.args[0];
  }
  return { owners: list, threshold };
}

const batchOf = (tx: Call) => decodeMultiSend(decodeFunctionData({ abi: multiSendAbi, data: tx.data }).args[0]);

/** A Safu (a Safu 2.0.5 with `singleton`, or an ECDSA Safe without `pq`) with `owners`; PQ1..PQ4 are SafuOwners. */
function fakeClient(owners: Address[], { pq = true, singleton = deployments.Safu, code = migrationCode, nonce = 0n, guards = [] as Address[], moduleGuards = [] as Address[], down = false }: {
  pq?: boolean; singleton?: Address; code?: Hex; nonce?: bigint; guards?: Address[]; moduleGuards?: Address[]; down?: boolean;
} = {}) {
  const withCode = new Set([SAFE, deployments.MultiSend].map((a) => a.toLowerCase()));
  const keyOf = new Map([PQ1, PQ2, PQ3, PQ4].map((a, i) => [a.toLowerCase(), [...KEYS, ...KEYS_N16][i]]));
  const getThreshold = encodeFunctionData({ abi: safeAbi, functionName: 'getThreshold' });
  const getOwners = encodeFunctionData({ abi: safeAbi, functionName: 'getOwners' });
  const getNonce = encodeFunctionData({ abi: safeAbi, functionName: 'nonce' });
  return createPublicClient({
    transport: custom({
      async request({ method, params }) {
        if (method === 'eth_getCode') {
          if (params[0].toLowerCase() === SAFE_MIGRATION.address.toLowerCase()) return code;
          return withCode.has(params[0].toLowerCase()) ? '0x6001' : '0x';
        }
        if (method === 'eth_getStorageAt') {
          const slot = (params[1] as Hex).toLowerCase();
          if (slot === GUARD_SLOT) return guardSlot(guards);
          if (slot === MODULE_GUARD_SLOT) return guardSlot(moduleGuards);
          return pad(pq && slot === pad('0x') ? singleton : '0x');
        }
        if (method === 'eth_getBlockByNumber') return { number: '0x1', baseFeePerGas: '0x1', transactions: [] };
        if (method === 'eth_maxPriorityFeePerGas') return '0x1';
        if (method === 'eth_call') {
          const { to, data } = params[0] as { to: Address; data: Hex };
          if (data === getThreshold) return toHex(1, { size: 32 });
          if (data === getOwners) return encodeOwners(owners);
          if (data === getNonce) return toHex(nonce, { size: 32 });
          const key = keyOf.get(to.toLowerCase());
          if (key) {
            if (down) throw new Error('rpc timeout');
            const { functionName } = decodeFunctionData({ abi: [...safuOwnerAbi, ...safuOwnerAbiN16], data });
            if (KEYS_N16.includes(key)) return functionName === 'PUBLIC_KEY' ? key : '0x';
            return functionName === 'publicKey' ? encodeFunctionResult({ abi: safuOwnerAbi, functionName, result: key }) : '0x';
          }
          // No code: an EOA owner.
          if (!withCode.has(to.toLowerCase())) return '0x';
        }
        throw new Error(`unexpected ${method}`);
      },
    }),
  });
}

function encodeOwners(owners: Address[]): Hex {
  // ABI: offset, length, then one word per address.
  return `0x${[32n, BigInt(owners.length)].map((n) => toHex(n, { size: 32 }).slice(2)).join('')}${owners.map((o) => pad(o).slice(2)).join('')}`;
}

test('downgrade: one batch, SafeMigration first, owners swapped in order, threshold last', () => {
  const tx = buildDowngradeTx({ chainId: 100, safe: SAFE, current: [PQ1, PQ2, PQ3], owners: [E1, E2], threshold: 2 });
  assert.equal(tx.to, deployments.MultiSend);
  assert.equal(tx.operation, 1);
  const calls = batchOf(tx);
  assert.equal(calls[0].to, SAFE_MIGRATION.address);
  assert.equal(calls[0].operation, 1);
  assert.equal(calls[0].data, encodeFunctionData({ abi: [{ type: 'function', name: 'migrateL2WithFallbackHandler', inputs: [], outputs: [], stateMutability: 'nonpayable' }] }));
  assert.ok(calls.slice(1).every((c) => c.operation === 0 && c.to === SAFE && c.value === 0n));
  assert.deepEqual(replay([PQ1, PQ2, PQ3], calls), { owners: [E1, E2], threshold: 2n });
  assert.deepEqual(decodeDowngrade(tx, SAFE), { l2: true, added: [E2, E1], removed: [PQ1, PQ2, PQ3], threshold: 2n, fees: [] });
  // Ethereum gets the L1 singleton, as Safe{Wallet} deploys it there.
  assert.equal(decodeDowngrade(buildDowngradeTx({ chainId: 1, safe: SAFE, current: [PQ1], owners: [E1], threshold: 1 }), SAFE)?.l2, false);
  // Any order of current owners replays cleanly.
  for (const current of [[PQ3, PQ1], [PQ2], [PQ1, PQ2, PQ3]]) {
    assert.deepEqual(replay(current, batchOf(buildDowngradeTx({ chainId: 100, safe: SAFE, current, owners: [E1], threshold: 1 }))).owners, [E1]);
  }
});

test('downgrade: bad owner sets are refused', () => {
  const build = (owners: Address[], threshold: number) => () => buildDowngradeTx({ chainId: 100, safe: SAFE, current: [PQ1], owners, threshold });
  assert.throws(build([], 1), /no owners/);
  assert.throws(build([E1, E1], 1), /duplicate/);
  assert.throws(build([E1], 2), /bad threshold/);
  assert.throws(build([E1], 0), /bad threshold/);
  assert.throws(build([SAFE], 1), /cannot own/);
  assert.throws(build([SENTINEL], 1), /cannot own/);
});

test('downgrade: only the exact shape decodes', () => {
  const tx = buildDowngradeTx({ chainId: 100, safe: SAFE, current: [PQ1], owners: [E1], threshold: 1 });
  const calls = batchOf(tx);
  const re = (cs: Call[], to: Address = deployments.MultiSend) => ({ ...tx, to, data: encodeMultiSend(cs) });
  assert.equal(decodeDowngrade(re([...calls, ethTransfer(E2, 1n)]), SAFE), null);
  assert.deepEqual(decodeDowngrade(re([...calls, ethTransfer(RELAYER, 5n)]), SAFE, RELAYER)?.fees, [ethTransfer(RELAYER, 5n)]);
  assert.equal(decodeDowngrade(re([calls[1], calls[0], ...calls.slice(2)]), SAFE), null);
  assert.equal(decodeDowngrade(re([{ ...calls[0], to: E2 }, ...calls.slice(1)]), SAFE), null);
  assert.equal(decodeDowngrade(re(calls.slice(0, -1)), SAFE), null, 'needs changeThreshold last');
  assert.equal(decodeDowngrade(re(calls, deployments.MultiSendCallOnly), SAFE), null);
  assert.equal(decodeDowngrade({ ...tx, operation: 0 }, SAFE), null);
});

test('downgrade: signing policy', async () => {
  const current = [PQ1, PQ2];
  const client = fakeClient(current);
  const tx = (c: Call) => toSafeTx(c, 0n);
  const no = (t: SafeTx, re: RegExp, c = client, relay?: RelayInfo) =>
    assert.rejects(checkSigningPolicy(c, SAFE, t, relay), (e) => e instanceof PolicyError && re.test(e.message));
  const down = buildDowngradeTx({ chainId: 100, safe: SAFE, current, owners: [E1], threshold: 1 });
  await checkSigningPolicy(client, SAFE, tx(down));

  // Relayed: the relayer's min fee joins the batch and still passes.
  const terms: RelayInfo = { feeBps: 5, minFee: '6300000000000', receiver: RELAYER };
  const relayed = applyRelayQuote(tx(down), { safeTxGas: 300_000n, baseGas: 200_000n, gasPrice: 1n, refundReceiver: RELAYER, fees: relayFees(SAFE, down, terms) });
  assert.equal(batchOf(relayed).length, batchOf(down).length + 1);
  await checkSigningPolicy(client, SAFE, relayed, terms);

  const calls = batchOf(down);
  const with_ = (cs: Call[]) => tx({ ...down, data: encodeMultiSend(cs) });
  await no(tx(down), /only a PQ Safe/, fakeClient(current, { pq: false }));
  await no(tx(down), /unexpected code/, fakeClient(current, { code: '0x6001' }));
  // Only as the next tx (its prevOwner pointers are today's), and with no guard left for the standard singleton to run or misread.
  await no(tx(down), /next tx/, fakeClient(current, { nonce: 1n }));
  await no(toSafeTx(down, 1n), /next tx/);
  await no(tx(down), /remove the guards/, fakeClient(current, { guards: [E2] }));
  await no(tx(down), /remove the guards/, fakeClient(current, { moduleGuards: [E2] }));
  // Keeping a leanSPHINCS owner, or only switching the singleton, would leave a Safe safu cannot sign for.
  const removeFirstOnly = calls.filter((c, i) => i !== 3);
  await no(with_(removeFirstOnly), /replace every leanSPHINCS owner/);
  await no(with_([calls[0], calls[calls.length - 1]]), /replace every leanSPHINCS owner/);
  // So would keeping a Safu 2.0.5 owner, on a Safu 2.0.5 Safe or on one where it was left behind.
  const old = { singleton: SAFU_205.singleton };
  const down205 = buildDowngradeTx({ chainId: 100, safe: SAFE, current: [PQ3, PQ4], owners: [E1], threshold: 1 });
  await checkSigningPolicy(fakeClient([PQ3, PQ4], old), SAFE, tx(down205));
  await no(tx(down205), /remove the guards/, fakeClient([PQ3, PQ4], { ...old, guards: [E1, E2] }));
  const removes = (c: Call, o: Address) => {
    if (c.to !== SAFE) return false;
    const d = decodeFunctionData({ abi: safeAbi, data: c.data });
    return d.functionName === 'removeOwner' && d.args[1] === o;
  };
  const keep = (d: Call, o: Address) => tx({ ...d, data: encodeMultiSend(batchOf(d).filter((c) => !removes(c, o))) });
  await no(keep(down205, PQ4), /replace every leanSPHINCS owner/, fakeClient([PQ3, PQ4], old));
  const down13 = buildDowngradeTx({ chainId: 100, safe: SAFE, current: [PQ1, PQ3], owners: [E1], threshold: 1 });
  await checkSigningPolicy(fakeClient([PQ1, PQ3]), SAFE, tx(down13));
  await no(keep(down13, PQ3), /replace every leanSPHINCS owner/, fakeClient([PQ1, PQ3]));
  // An owner read that fails is no answer: the policy refuses rather than pass.
  await assert.rejects(checkSigningPolicy(fakeClient([PQ3, PQ4], { ...old, down: true }), SAFE, keep(down205, PQ4)), (e) => !(e instanceof PolicyError));
  await assert.rejects(checkSigningPolicy(fakeClient(current, { down: true }), SAFE, with_(removeFirstOnly)), (e) => !(e instanceof PolicyError));
  await no(with_([...calls.slice(0, -1), { ...calls[calls.length - 1], data: encodeFunctionData({ abi: safeAbi, functionName: 'changeThreshold', args: [2n] }) }]), /bad threshold/);
  // Anything else stays out: an extra transfer, another nested delegatecall, owner adds outside a downgrade.
  await no(with_([...calls, ethTransfer(E2, 1n)]), /nested delegatecall/);
  await no(with_([{ ...calls[0], to: E2 }, ...calls.slice(1)]), /nested delegatecall/);
  await no(tx({ to: SAFE, value: 0n, operation: 0, data: encodeFunctionData({ abi: safeAbi, functionName: 'addOwnerWithThreshold', args: [E1, 1n] }) }), /through migrate/);
});
