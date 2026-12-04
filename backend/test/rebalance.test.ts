import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeFunctionData, erc20Abi, getAddress, maxUint256, parseAbi, recoverTypedDataAddress, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { loadConfig } from '../src/app.ts';
import {
  APP_DATA, APP_DATA_HASH, floor, loadRebalance, NATIVE, orderFromQuote, orderTypedData, orderUid, rebalancer, VAULT_RELAYER,
  type Order, type Quote, type Rebalance, type RebalanceDeps,
} from '../src/rebalance.ts';

const WETH: Address = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2';
const USDC: Address = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const USDT: Address = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
const DAI: Address = '0x6B175474E89094C44Da98b954EedeAC495271d0F';
const FEED: Address = '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419';
const WXDAI: Address = '0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d';
const EURE: Address = '0x420CA0f9B9b604cE0fd9C18EF134C705e5Fa3430';
const OTHER: Address = '0x7070707070707070707070707070707070707070';
const MARK = 2n * 10n ** 16n;
/** 0.015 ETH: the run tops up toward 0.04 ETH. */
const BALANCE = 15n * 10n ** 15n;
const DEFICIT = 2n * MARK - BALANCE;
const ETH_USD = 155_171_737_566n;
const account = privateKeyToAccount(generatePrivateKey());
const TX: Hex = `0x${'ab'.repeat(32)}`;
const BASE: Record<number, string> = { 1: '/mainnet/api/v1', 100: '/xdai/api/v1' };
const LISTING = `/account/${account.address}/orders?limit=1000`;

const quoted = (sell: bigint, fee: bigint, buy: bigint, verified = true) => ({
  quote: { sellAmount: String(sell), feeAmount: String(fee), buyAmount: String(buy) }, id: 7, verified,
});
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type Body = Record<string, unknown>;
type Setup = {
  chainId?: number; native?: bigint; nonces?: [number, number]; node?: string; rpcChain?: number; balances?: Record<Address, bigint>;
  allowances?: Record<Address, bigint>; failing?: Address[]; updatedAt?: number; orders?: unknown[];
  quote?: (body: Body) => ReturnType<typeof quoted> | undefined; uid?: string; config?: Rebalance;
};
function setup(o: Setup = {}) {
  const { chainId = 1, nonces = [5, 5], node = 'Geth/v1.17.9-stable', balances = {}, allowances = {}, failing = [], orders = [], quote } = o;
  const config = o.config ?? loadRebalance({})!;
  let native = o.native ?? BALANCE;
  let status = 'open';
  const reads: string[] = [];
  const rpc: string[] = [];
  const sends: { chainId: number; to: Address; data: Hex }[] = [];
  const calls: { path: string; method: string; body?: Body }[] = [];
  const logs: string[] = [];
  const errors: string[] = [];
  const client = {
    getChainId: async () => o.rpcChain ?? chainId,
    request: async ({ method }: { method: string }) => (rpc.push(method), node),
    getBalance: async () => native,
    getTransactionCount: async ({ blockTag }: { blockTag?: string }) => (blockTag === 'pending' ? nonces[1] : nonces[0]),
    readContract: async ({ address, functionName }: { address: Address; functionName: string }) => {
      reads.push(`${functionName} ${address}`);
      if (failing.includes(address)) throw new Error('rpc down');
      if (functionName === 'latestRoundData') return [1n, ETH_USD, 0n, BigInt(o.updatedAt ?? Math.floor(Date.now() / 1000)), 1n];
      if (functionName === 'decimals') return [USDC, USDT].includes(address) ? 6 : 18;
      return (functionName === 'balanceOf' ? balances : allowances)[getAddress(address)] ?? 0n;
    },
  } as unknown as ReturnType<RebalanceDeps['client']>;
  const fetch = async (url: string, init: RequestInit) => {
    const { pathname, search } = new URL(url);
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const path = pathname.slice(BASE[chainId].length) + search;
    calls.push({ path, method: init.method!, body });
    if (!pathname.startsWith(BASE[chainId])) return reply({}, 404);
    if (path === LISTING) return reply(orders);
    if (path.startsWith('/orders/')) return reply({ status });
    if (path === '/quote') {
      const q = quote?.(body);
      return q ? reply(q) : reply({ errorType: 'NoLiquidity', description: 'no route' }, 404);
    }
    const order = { ...body, appData: body.appDataHash, sellAmount: BigInt(body.sellAmount), buyAmount: BigInt(body.buyAmount), feeAmount: 0n };
    return reply(o.uid ?? orderUid(chainId, order, account.address), 201);
  };
  const r = rebalancer(config, {
    account, client: () => client, fetch: fetch as unknown as typeof globalThis.fetch, log: { log: (s: string) => logs.push(s), error: (s: string) => errors.push(s) },
    send: async (id, tx) => (sends.push({ chainId: id, ...tx }), TX),
  });
  const posted = () => calls.filter((c) => c.method === 'POST' && c.path === '/orders').map((c) => c.body!);
  return {
    run: () => r.run(chainId), reads, rpc, sends, calls, logs, errors, posted,
    setStatus: (s: string) => (status = s), setNative: (n: bigint) => (native = n),
  };
}
const usdcReady = { balances: { [USDC]: 100_000_000n }, allowances: { [USDC]: maxUint256 } };
/** 38.7 USDC (with 0.2 network costs) buys the 0.025 ETH deficit. */
const buyQuote = (b: Body) => (b.kind === 'buy' ? quoted(38_500_000n, 200_000n, BigInt(String(b.buyAmountAfterFee))) : undefined);

test('config: defaults per chain with wrapped native first, overrides, off, refusals', () => {
  const d = loadRebalance({})!;
  assert.equal(d.slippageBps, 100);
  assert.deepEqual([...d.chains.keys()], [1, 100]);
  assert.deepEqual([d.chains.get(1)!.mark, d.chains.get(100)!.mark], [MARK, 5n * 10n ** 18n]);
  assert.deepEqual([...d.chains.get(1)!.tokens], [[WETH, 5n * 10n ** 15n], [USDC, 10_000_000n], [USDT, 10_000_000n], [DAI, 10n ** 19n]]);
  assert.deepEqual([[...d.chains.get(100)!.tokens.keys()][0], d.chains.get(100)!.tokens.size], [WXDAI, 5]);
  const o = loadRebalance({
    REBALANCE_SLIPPAGE_BPS: '50', REBALANCE_MIN_1: '7', REBALANCE_TOKENS_1: ` ${USDC.toLowerCase()}:5 , ${OTHER}:1,${WETH}:2`,
    REBALANCE_TOKENS_100: '', REBALANCE_MIN_137: '',
  })!;
  assert.deepEqual([o.slippageBps, o.chains.get(1)!.mark, [...o.chains.get(1)!.tokens]], [50, 7n, [[WETH, 2n], [USDC, 5n], [OTHER, 1n]]]);
  assert.equal(o.chains.get(100)!.tokens.size, 5);
  assert.equal(loadRebalance({ REBALANCE: 'off' }), undefined);
  for (const [k, v, re] of [
    ['REBALANCE', 'yes', /on or off/], ['REBALANCE_SLIPPAGE_BPS', '5001', /SLIPPAGE/], ['REBALANCE_MIN_100', '0.5', /MIN_100/],
    ['REBALANCE_TOKENS_1', USDC, /TOKENS_1/], ['REBALANCE_TOKENS_1', '0x1234:1', /TOKENS_1/], ['REBALANCE_TOKENS_1', `${USDC}:10:000000`, /TOKENS_1/],
    ['REBALANCE_TOKENS_100', ',', /TOKENS_100/], ['REBALANCE_TOKENS_100', ' ', /TOKENS_100/],
    ['REBALANCE_TOKENS_137', `${USDC}:1`, /TOKENS_137: no rebalancing on chain 137/], ['REBALANCE_MIN_10', '1', /chain 10$/],
  ] as const) assert.throws(() => loadRebalance({ [k]: v }), re);
  const relay = { RELAYER: 'on', RELAYER_KEY: generatePrivateKey() };
  assert.ok(loadConfig(relay).relay!.rebalance);
  assert.equal(loadConfig({ ...relay, REBALANCE: 'off' }).relay!.rebalance, undefined);
});

test('dev node or an RPC of another chain: off for good, nothing read, sent or ordered', async () => {
  for (const [node, rpcChain] of [['anvil/v1.5.0', 1], ['HardhatNetwork/2.22.19/@nomicfoundation/edr/0.6.5', 1], ['Nethermind/v2.2.2', 100]] as const) {
    const s = setup({ node, rpcChain, balances: { [WETH]: 10n ** 18n } });
    await s.run();
    await s.run();
    assert.deepEqual([s.reads, s.calls, s.sends, s.rpc], [[], [], [], ['web3_clientVersion']]);
    assert.equal(s.errors.length, 1);
    assert.match(s.errors[0], new RegExp(`^rebalance 1: off, the RPC is ${node.replace(/[./]/g, '\\$&')} on chain ${rpcChain}$`));
  }
  const live = setup();
  await live.run();
  await live.run();
  assert.deepEqual([live.rpc, live.errors], [['web3_clientVersion'], []]);
});

test('trigger: nothing at or above the mark, while a relayer tx is pending or one of its orders is open', async () => {
  for (const s of [setup({ native: MARK, balances: { [WETH]: 10n ** 18n } }), setup({ nonces: [5, 6], balances: { [WETH]: 10n ** 18n } })]) {
    await s.run();
    assert.deepEqual([s.reads, s.calls, s.sends], [[], [], []]);
  }
  const open = setup({ orders: [{ status: 'open', signingScheme: 'eip712' }], balances: { [WETH]: 10n ** 18n } });
  await open.run();
  assert.deepEqual([open.reads, open.calls.map((c) => c.path), open.sends], [[], [LISTING], []]);
  // Presign orders anyone can add for the account do not count.
  const spam = [{ status: 'presignaturePending', signingScheme: 'presign' }, { status: 'open', signingScheme: 'presign' }, { status: 'expired', signingScheme: 'eip712' }];
  const below = setup({ orders: spam });
  await below.run();
  assert.deepEqual(below.reads, [WETH, USDC, USDT, DAI].map((t) => `balanceOf ${t}`));
  assert.deepEqual([below.calls.length, below.sends, below.errors], [1, [], []]);
});

test('allowlist only and dust skipped', async () => {
  const config = loadRebalance({ REBALANCE_TOKENS_1: `${USDC}:1` })!;
  const only = setup({ config, balances: { [OTHER]: 10n ** 24n, [DAI]: 10n ** 24n } });
  await only.run();
  assert.deepEqual([only.reads, only.sends, only.posted()], [[`balanceOf ${USDC}`], [], []]);
  const dust = setup({ balances: { [USDC]: 9_999_999n, [DAI]: 10n ** 19n - 1n, [WETH]: 5n * 10n ** 15n - 1n }, allowances: { [USDC]: maxUint256 } });
  await dust.run();
  assert.deepEqual([dust.calls.length, dust.sends, dust.errors], [1, [], []]);
});

test('wrapped native first, unwrapped up to the deficit, and nothing else that run', async () => {
  const withdraw = parseAbi(['function withdraw(uint256)']);
  const s = setup({ ...usdcReady, balances: { [WETH]: 10n ** 18n, [USDC]: 10n ** 9n }, quote: buyQuote });
  await s.run();
  assert.deepEqual([s.sends.length, s.sends[0].to, s.reads, s.calls.length], [1, WETH, [`balanceOf ${WETH}`], 1]);
  assert.deepEqual(decodeFunctionData({ abi: withdraw, data: s.sends[0].data }).args, [DEFICIT]);
  assert.deepEqual(s.logs, [`rebalance 1: unwrap ${DEFICIT} ${WETH}`]);
  const small = setup({ balances: { [WETH]: 6n * 10n ** 15n } });
  await small.run();
  assert.deepEqual(decodeFunctionData({ abi: withdraw, data: small.sends[0].data }).args, [6n * 10n ** 15n]);
});

test('short allowance: one approval of the vault relayer and nothing else that run', async () => {
  const s = setup({ balances: { [USDC]: 50_000_000n, [DAI]: 10n ** 20n }, allowances: { [USDC]: 49_999_999n, [DAI]: maxUint256 }, quote: buyQuote });
  await s.run();
  assert.deepEqual([s.calls.map((c) => c.path), s.sends.length, s.sends[0].to], [[LISTING], 1, USDC]);
  const d = decodeFunctionData({ abi: erc20Abi, data: s.sends[0].data });
  assert.deepEqual([d.functionName, d.args], ['approve', [VAULT_RELAYER, maxUint256]]);
});

test('buy order for the deficit when the token covers it: verified quote, slippage, floor, EIP-712 signature, uid; then it waits', async () => {
  const s = setup({ ...usdcReady, quote: buyQuote });
  const now = Math.floor(Date.now() / 1000);
  await s.run();
  assert.deepEqual(s.errors, []);
  assert.deepEqual(s.calls.map((c) => `${c.method} ${c.path}`), [`GET ${LISTING}`, 'POST /quote', 'POST /orders']);
  const q = s.calls[1].body!;
  assert.deepEqual(
    [q.sellToken, q.buyToken, q.receiver, q.from, q.kind, q.buyAmountAfterFee, q.sellAmountBeforeFee, q.priceQuality, q.appData, q.appDataHash, q.signingScheme],
    [USDC, NATIVE, account.address, account.address, 'buy', String(DEFICIT), undefined, 'verified', '{}', APP_DATA_HASH, 'eip712'],
  );
  const o = s.posted()[0] as Record<string, string> & { validTo: number; partiallyFillable: boolean; quoteId: number };
  // (38.5 + 0.2) USDC plus 1 % slippage, rounded up.
  assert.deepEqual(
    [o.sellToken, o.buyToken, o.receiver, o.sellAmount, o.buyAmount, o.feeAmount, o.kind, o.partiallyFillable, o.sellTokenBalance, o.buyTokenBalance],
    [USDC, NATIVE, account.address, '39087000', String(DEFICIT), '0', 'buy', false, 'erc20', 'erc20'],
  );
  assert.deepEqual([o.appData, o.appDataHash, o.signingScheme, o.from, o.quoteId, q.validTo], [APP_DATA, APP_DATA_HASH, 'eip712', account.address, 7, o.validTo]);
  assert.ok(o.validTo >= now + 1800 && o.validTo <= now + 1801);
  assert.ok(s.reads.includes(`decimals ${USDC}`) && s.reads.includes(`latestRoundData ${FEED}`));
  const order: Order = {
    sellToken: USDC, buyToken: NATIVE, receiver: account.address, sellAmount: 39_087_000n, buyAmount: DEFICIT, validTo: o.validTo,
    appData: APP_DATA_HASH, feeAmount: 0n, kind: 'buy', partiallyFillable: false, sellTokenBalance: 'erc20', buyTokenBalance: 'erc20',
  };
  assert.equal(await recoverTypedDataAddress({ ...orderTypedData(1, order), signature: o.signature as Hex }), account.address);
  const uid = orderUid(1, order, account.address);
  assert.deepEqual(s.logs, [`rebalance 1: buy order ${uid}: 39087000 ${USDC} for ${DEFICIT}`]);
  // While it is open, later runs only look it up; once filled and still below the mark, the next order follows.
  await s.run();
  assert.deepEqual([s.calls.at(-1)!.path, s.posted().length], [`/orders/${uid}`, 1]);
  s.setStatus('fulfilled');
  await s.run();
  assert.equal(s.posted().length, 2);
  s.setNative(2n * MARK);
  await s.run();
  assert.equal(s.posted().length, 2);
});

test('sell order for the whole balance when it cannot cover the deficit', async () => {
  const s = setup({
    balances: { [USDC]: 20_000_000n }, allowances: { [USDC]: maxUint256 },
    quote: (b) => buyQuote(b) ?? quoted(19_800_000n, 200_000n, 12_700_000_000_000_000n),
  });
  await s.run();
  assert.deepEqual(s.errors, []);
  const quotes = s.calls.filter((c) => c.path === '/quote').map((c) => [c.body!.kind, c.body!.buyAmountAfterFee ?? c.body!.sellAmountBeforeFee]);
  assert.deepEqual(quotes, [['buy', String(DEFICIT)], ['sell', '20000000']]);
  const o = s.posted()[0];
  assert.deepEqual([o.kind, o.sellAmount, o.buyAmount], ['sell', '20000000', String((12_700_000_000_000_000n * 9_900n) / 10_000n)]);
});

test('refusals: unverified quote, network costs, below the floor, another amount, stale price, no route; the next token is tried', async () => {
  for (const [q, re] of [
    [quoted(38_500_000n, 200_000n, DEFICIT, false), /^rebalance 1 0x\w{40}: buy quote not verified$/],
    [quoted(37_500_000n, 1_200_000n, DEFICIT), /network costs 1200000 above 300 bps/],
    [quoted(45_000_000n, 200_000n, DEFICIT), /buys 25000000000000000 for 45652000, below 279/],
    [quoted(38_500_000n, 200_000n, DEFICIT - 1n), /quote for another amount/],
    [undefined, /^rebalance 1 0x\w{40}: CoW quote 404 NoLiquidity no route$/],
  ] as const) {
    const s = setup({ ...usdcReady, quote: () => q });
    await s.run();
    assert.deepEqual([s.posted(), s.errors.length], [[], 1]);
    assert.match(s.errors[0], re);
  }
  const stale = setup({ ...usdcReady, quote: buyQuote, updatedAt: Math.floor(Date.now() / 1000) - 3 * 3600 - 60 });
  await stale.run();
  assert.deepEqual([stale.posted(), stale.errors], [[], [`rebalance 1 ${USDC}: no fresh native/USD price`]]);
  const next = setup({
    balances: { [USDC]: 10n ** 8n, [DAI]: 10n ** 20n }, allowances: { [USDC]: maxUint256, [DAI]: maxUint256 },
    quote: (b) => (b.sellToken === USDC ? quoted(38_500_000n, 200_000n, DEFICIT, false) : quoted(38_500_000n * 10n ** 12n, 2n * 10n ** 17n, DEFICIT)),
  });
  await next.run();
  assert.equal(next.errors.length, 1);
  assert.deepEqual(next.posted().map((o) => o.sellToken), [DAI]);
});

test('a uid other than the signed order is an error', async () => {
  const s = setup({ ...usdcReady, quote: buyQuote, uid: `0x${'00'.repeat(56)}` });
  await s.run();
  assert.equal(s.errors.length, 1);
  assert.match(s.errors[0], /order uid 0x0{112} is not 0x/);
  assert.equal(s.logs.length, 0);
});

test('Gnosis: the xDAI order book, xDAI at 1 USD without a price feed', async () => {
  const deficit = 8n * 10n ** 18n;
  const s = setup({
    chainId: 100, native: 2n * 10n ** 18n, balances: { [EURE]: 50n * 10n ** 18n }, allowances: { [EURE]: maxUint256 },
    quote: (b) => quoted(6_850_000_000_000_000_000n, 10n ** 16n, BigInt(String(b.buyAmountAfterFee))),
  });
  await s.run();
  assert.deepEqual(s.errors, []);
  assert.deepEqual(s.calls.map((c) => c.path), [LISTING, '/quote', '/orders']);
  assert.deepEqual([s.posted()[0].buyAmount, s.posted()[0].sellAmount], [String(deficit), '6928600000000000000']);
  assert.ok(!s.reads.some((r) => r.startsWith('latestRoundData')));
  const dear = setup({
    chainId: 100, native: 2n * 10n ** 18n, balances: { [EURE]: 50n * 10n ** 18n }, allowances: { [EURE]: maxUint256 },
    quote: () => quoted(89n * 10n ** 17n, 10n ** 17n, deficit),
  });
  await dear.run();
  assert.match(dear.errors[0], /below 8635500000000000000$/);
});

test('order math: sell less slippage, buy plus costs and slippage (rounded up), cost cap, floor', () => {
  const o = { sellToken: USDC, receiver: account.address, validTo: 1 };
  const q = (sell: bigint, fee: bigint, buy: bigint): Quote => ({ sellAmount: String(sell), feeAmount: String(fee), buyAmount: String(buy) });
  const sell = (x: Quote, bps = 100) => orderFromQuote(x, { ...o, kind: 'sell' }, bps);
  const buy = (x: Quote, bps = 100) => orderFromQuote(x, { ...o, kind: 'buy' }, bps);
  assert.deepEqual([sell(q(990_000n, 10_000n, 10_000n)).sellAmount, sell(q(990_000n, 10_000n, 10_000n)).buyAmount], [1_000_000n, 9_900n]);
  assert.equal(sell(q(990_000n, 10_000n, 10_001n)).buyAmount, 9_900n);
  assert.equal(sell(q(990_000n, 10_000n, 10_000n), 0).buyAmount, 10_000n);
  assert.deepEqual([buy(q(990_000n, 10_000n, 10_000n)).sellAmount, buy(q(990_000n, 10_000n, 10_000n)).buyAmount], [1_010_000n, 10_000n]);
  assert.equal(buy(q(990_001n, 10_000n, 10_000n)).sellAmount, 1_010_002n);
  assert.equal(buy(q(990_000n, 10_000n, 10_000n), 0).sellAmount, 1_000_000n);
  assert.equal(sell(q(970_000n, 30_000n, 1n)).sellAmount, 1_000_000n);
  assert.throws(() => sell(q(969_999n, 30_001n, 1n)), /network costs 30001 above 300 bps/);
  assert.throws(() => buy(q(969_999n, 30_001n, 1n)), /network costs/);
  assert.equal(floor(10n ** 6n, 6, 10n ** 8n), 95n * 10n ** 16n);
  assert.equal(floor(3_000_000_000n, 6, 2_000n * 10n ** 8n), 1_425n * 10n ** 15n);
  assert.equal(floor(10n ** 18n, 18, ETH_USD), 612224890241969n);
});

test('EIP-712 digest and uid match CoW order book orders', async () => {
  // GET https://api.cow.fi/mainnet/api/v1/orders/<uid> (the example order in cow-sdk's quoteAmountsAndCosts README), eip712.
  const owner: Address = '0xd8da6bf26964af9d7eed9e03e53415d37aa96045';
  const mainnet: Order = {
    sellToken: DAI, buyToken: NATIVE, receiver: '0x1810c87a85b1d3aff71f3bd7fe45e4dc03eff10e', sellAmount: 317204932440674356221452n,
    buyAmount: 119440480192189173003n, validTo: 1749029495, appData: '0x05fb36aed7ba01f92544e72888fb354cdeab68b6bbb0b9ea5e64edc364093b42',
    feeAmount: 0n, kind: 'sell', partiallyFillable: false, sellTokenBalance: 'erc20', buyTokenBalance: 'erc20',
  };
  assert.equal(orderUid(1, mainnet, owner),
    '0xeaed649f015a7d39c47cc9edf9e0d503cac55c9420cbf1951e3017c50a8d5c36d8da6bf26964af9d7eed9e03e53415d37aa9604568401277');
  const signature = '0x7cc801df32cdf586d5301edebdd789835228fa7c664902ff8549150cf4c7941b62400570dfa68a39a7ce0be91e45bf27a111a8f3fe27a211ee357c0b539f51e21c';
  assert.equal(await recoverTypedDataAddress({ ...orderTypedData(1, mainnet), signature }), getAddress(owner));
  // GET https://api.cow.fi/xdai/api/v1/orders/<uid>, a filled Gnosis Chain order.
  const gnosis: Order = {
    sellToken: '0x6c76971f98945ae98dd7d4dfca8711ebea946ea6', buyToken: '0x9c58bacc331c9aa871afd802db6379a98e80cedb',
    receiver: '0x5c95d67fed6d3183b6ffaef4edb8a86ee0bc11d5', sellAmount: 192562500000000000n, buyAmount: 4383503948704005515n, validTo: 1796402604,
    appData: '0x15682599e71571afca93ba7c23a4512c3876f03c329ec312c75507d5bc413232', feeAmount: 0n, kind: 'sell', partiallyFillable: false,
    sellTokenBalance: 'erc20', buyTokenBalance: 'erc20',
  };
  assert.equal(orderUid(100, gnosis, '0x5c95d67fed6d3183b6ffaef4edb8a86ee0bc11d5'),
    '0x8ff013ba691d3817f9d1f560ad33a220b4e4c9f0da3faf8e0570fee5e79605455c95d67fed6d3183b6ffaef4edb8a86ee0bc11d56b12edac');
});

test('failures are logged and the run goes on to the next token', async () => {
  const all = setup({ failing: [WETH, USDC, USDT, DAI] });
  await all.run();
  assert.deepEqual(all.errors, [WETH, USDC, USDT, DAI].map((t) => `rebalance 1 ${t}: rpc down`));
  const s = setup({ ...usdcReady, failing: [WETH], quote: buyQuote });
  await s.run();
  assert.deepEqual([s.errors, s.posted().map((o) => o.sellToken)], [[`rebalance 1 ${WETH}: rpc down`], [USDC]]);
});
