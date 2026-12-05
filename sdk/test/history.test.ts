import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPublicClient, custom, encodeAbiParameters, getAddress, pad, toHex, type Address, type Hex } from 'viem';
import {
  findNonce, HistoryScan, knownTokens, LogsUnavailableError, mergeEntries, parseLogs, parseTokens, safeTxHash, TOPICS, toSafeTx,
} from '../src/index.ts';
import list from '../src/tokens.json' with { type: 'json' };

const SAFE = getAddress('0x5afe5afe5afe5afe5afe5afe5afe5afe5afe5afe');
const TOKEN = getAddress('0x7070707070707070707070707070707070707070');
const OTHER = getAddress('0x6060606060606060606060606060606060606060');
const A = getAddress('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
const B = getAddress('0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
const word = (n: bigint) => toHex(n, { size: 32 });
const tx = (n: number) => toHex(n, { size: 32 });
const H1 = `0x${'11'.repeat(32)}` as Hex;

function log(address: Address, topics: Hex[], data: Hex, txN: number, block: number, index: number) {
  return { address, topics, data, transactionHash: tx(txN), blockNumber: toHex(block), logIndex: toHex(index) };
}

test('token list: shipped list parses, bad entries throw', () => {
  const tokens = parseTokens(list);
  assert.ok(tokens[1].some((t) => t.symbol === 'USDC' && t.decimals === 6));
  assert.ok(knownTokens(100).length > 0);
  assert.deepEqual(knownTokens(5), []);
  // EURe v1 on Gnosis is the same ledger as v2: listing both would count the balance twice.
  assert.ok(!knownTokens(100).some((t) => t.address === getAddress('0xcB444e90D8198415266c6a2724b7900fb12FC56E')));
  const ok = { address: TOKEN, symbol: 'T', name: 'Token', decimals: 18 };
  assert.deepEqual(parseTokens({ 1: [ok] }), { 1: [ok] });
  assert.throws(() => parseTokens({ 1: [{ ...ok, address: A.toLowerCase() }] }));
  assert.throws(() => parseTokens({ 1: [ok, ok] }));
  assert.throws(() => parseTokens({ 1: [{ ...ok, decimals: 37 }] }));
  assert.throws(() => parseTokens({ 1: [{ ...ok, symbol: '' }] }));
  assert.throws(() => parseTokens({ x: [ok] }));
});

test('parseLogs: Safe events (1.3 and 1.4 layouts), listed token transfers, grouped per tx, newest first', () => {
  const entries = parseLogs(SAFE, [TOKEN], [
    // tx 1, block 10: 1.3 ExecutionSuccess (txHash and payment in data) after a token transfer out
    log(TOKEN, [TOPICS.transfer, pad(SAFE), pad(A)], word(5n), 1, 10, 0),
    log(SAFE, [TOPICS.success], `${H1}${word(7n).slice(2)}`, 1, 10, 1),
    // tx 2, block 12: 1.4 ExecutionFailure (txHash indexed)
    log(SAFE, [TOPICS.failure, H1], word(0n), 2, 12, 3),
    // tx 3, block 12, earlier in the block: native and token in
    log(SAFE, [TOPICS.received, pad(A)], word(9n), 3, 12, 1),
    log(TOKEN, [TOPICS.transfer, pad(A), pad(SAFE)], word(2n), 3, 12, 2),
    // skipped: unlisted token, a transfer not touching the Safe, an ERC-721 Transfer, a malformed log, a zero-amount (poisoning) transfer
    log(OTHER, [TOPICS.transfer, pad(A), pad(SAFE)], word(1n), 4, 13, 0),
    log(TOKEN, [TOPICS.transfer, pad(SAFE), pad(OTHER)], word(0n), 7, 13, 3),
    log(TOKEN, [TOPICS.transfer, pad(A), pad(OTHER)], word(1n), 5, 13, 1),
    log(TOKEN, [TOPICS.transfer, pad(A), pad(SAFE), word(1n)], '0x', 6, 13, 2),
    log(SAFE, [TOPICS.received], '0x', 7, 13, 3),
    // tx 8, block 1: creation and a module execution
    log(SAFE, [TOPICS.setup, pad(A)], encodeAbiParameters([{ type: 'address[]' }, { type: 'uint256' }, { type: 'address' }, { type: 'address' }], [[A], 1n, OTHER, OTHER]), 8, 1, 0),
    log(SAFE, [TOPICS.moduleSuccess, pad(OTHER)], '0x', 8, 1, 1),
    log(SAFE, [TOPICS.upgraded], pad(B), 1, 10, 2),
    log(OTHER, [TOPICS.upgraded], pad(OTHER), 2, 12, 4),
  ]);
  assert.deepEqual(entries.map((e) => e.txHash), [tx(2), tx(3), tx(1), tx(8)]);
  const [failed, incoming, executed, created] = entries;
  assert.deepEqual({ ...executed }, {
    txHash: tx(1), block: 10n, logIndex: 2, safeTxHash: H1, payment: 7n, failed: false, upgradedTo: B,
    transfers: [{ token: TOKEN, from: SAFE, to: A, amount: 5n }],
  });
  assert.equal(failed.upgradedTo, undefined);
  assert.equal(failed.safeTxHash, H1);
  assert.equal(failed.failed, true);
  assert.equal(failed.payment, 0n);
  assert.deepEqual(incoming.transfers, [{ from: A, to: SAFE, amount: 9n }, { token: TOKEN, from: A, to: SAFE, amount: 2n }]);
  assert.equal(incoming.safeTxHash, undefined);
  assert.deepEqual(created.created, { owners: [A], threshold: 1n });
  assert.equal(created.module, OTHER);
});

test('mergeEntries: newer data wins, enrichment is kept', () => {
  const base = { txHash: tx(1), block: 5n, logIndex: 0, transfers: [] };
  const safeTx = toSafeTx({ to: A, value: 1n, data: '0x', operation: 0 }, 3n);
  const merged = mergeEntries([{ ...base, time: 100, safeTx }], [{ ...base, failed: true }, { ...base, txHash: tx(2), block: 6n }]);
  assert.deepEqual(merged.map((e) => [e.txHash, e.time, e.failed, e.safeTx]), [[tx(2), undefined, undefined, undefined], [tx(1), 100, true, safeTx]]);
});

test('findNonce recovers the nonce from the safeTxHash', () => {
  const t = toSafeTx({ to: A, value: 1n, data: '0x', operation: 0 }, 41n);
  const hash = safeTxHash({ chainId: 1, safe: SAFE, tx: t });
  assert.equal(findNonce(1, SAFE, t, hash, 50n), 41n);
  assert.equal(findNonce(1, SAFE, t, hash, 41n), undefined);
});

function fakeChain(head: number, maxSpan: number, logs: ReturnType<typeof log>[]) {
  const spans: number[] = [];
  const client = createPublicClient({
    transport: custom({
      async request({ method, params }) {
        if (method === 'eth_blockNumber') return toHex(head);
        if (method === 'eth_getBlockByNumber') return { number: params[0], timestamp: toHex(Number(BigInt(params[0])) * 12), transactions: [] };
        if (method === 'eth_getLogs') {
          const [{ fromBlock, toBlock, address }] = params;
          const [from, to] = [Number(BigInt(fromBlock)), Number(BigInt(toBlock))];
          spans.push(to - from + 1);
          if (to - from + 1 > maxSpan) throw new Error('block range too large');
          const addrs = [address].flat().map((a: string) => a.toLowerCase());
          return logs.filter((l) => addrs.includes(l.address.toLowerCase()) && Number(BigInt(l.blockNumber)) >= from && Number(BigInt(l.blockNumber)) <= to);
        }
        throw new Error(`unexpected ${method}`);
      },
    }, { retryCount: 0 }),
  });
  return { client, spans };
}

test('HistoryScan: halves the window while refused, scans back to the creation, refreshes from the head', async () => {
  const setup = encodeAbiParameters([{ type: 'address[]' }, { type: 'uint256' }, { type: 'address' }, { type: 'address' }], [[A], 1n, OTHER, OTHER]);
  const logs = [
    log(SAFE, [TOPICS.setup, pad(A)], setup, 1, 20_000, 0),
    log(TOKEN, [TOPICS.transfer, pad(A), pad(SAFE)], word(2n), 2, 95_000, 0),
  ];
  const { client, spans } = fakeChain(100_000, 3_000, logs);
  const scan = new HistoryScan(client, 1, SAFE, [TOKEN]);
  await scan.older(1, 100);
  assert.equal(scan.window, 2_500n);
  assert.deepEqual(scan.entries.map((e) => [e.txHash, e.time]), [[tx(2), 95_000 * 12]]);
  assert.equal(scan.floor, 92_501n);
  assert.ok(!scan.done);
  await scan.older(20, 100);
  assert.ok(scan.done);
  assert.deepEqual(scan.entries.map((e) => e.txHash), [tx(2), tx(1)]);
  assert.ok(spans.every((s) => s === 10_000 || s === 5_000 || s <= 2_500));
  logs.push(log(SAFE, [TOPICS.received, pad(A)], word(1n), 3, 100_000, 0));
  await scan.newer();
  assert.deepEqual(scan.entries.map((e) => e.txHash), [tx(3), tx(2), tx(1)]);
});

test('HistoryScan: a refused window goes to the next log source, which then stays first', async () => {
  const logs = [log(TOKEN, [TOPICS.transfer, pad(A), pad(SAFE)], word(2n), 2, 95_000, 0)];
  const narrow = fakeChain(100_000, 100, logs);
  const wide = fakeChain(100_000, 10_000, logs);
  const scan = new HistoryScan(narrow.client, 1, SAFE, [TOKEN], { logs: async () => [narrow.client, wide.client] });
  await scan.older(20, 3);
  assert.equal(scan.window, 10_000n);
  assert.equal(scan.floor, 70_001n);
  assert.deepEqual(scan.entries.map((e) => e.txHash), [tx(2)]);
  assert.equal(narrow.spans.length, 3); // the first window's three queries only
});

test('HistoryScan: LogsUnavailableError once the smallest window is refused', async () => {
  const { client } = fakeChain(100_000, 100, []);
  const scan = new HistoryScan(client, 1, SAFE, [TOKEN]);
  await assert.rejects(scan.older(), LogsUnavailableError);
  assert.equal(scan.window, 500n);
  assert.ok(scan.error instanceof LogsUnavailableError);
  assert.equal(scan.floor, 100_001n);
});

test('HistoryScan: a window shrunk by a one-off refusal grows back', async () => {
  const flaky = fakeChain(1_000_000, 10_000, []);
  let refuse = true;
  const once = createPublicClient({
    transport: custom({
      async request(args) {
        if (args.method === 'eth_getLogs' && refuse) {
          refuse = false;
          throw new Error('timeout');
        }
        return flaky.client.request(args as never);
      },
    }, { retryCount: 0 }),
  });
  const scan = new HistoryScan(once, 1, SAFE, [TOKEN]);
  await scan.older(20, 5);
  assert.equal(scan.window, 10_000n);
  // The refused window's other two queries, four windows at 5,000, then 10,000 again.
  assert.deepEqual(flaky.spans.slice(0, 15), [10_000, 10_000, ...Array(12).fill(5_000), 10_000]);
});
