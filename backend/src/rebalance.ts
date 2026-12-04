import {
  BaseError, concat, encodeFunctionData, erc20Abi, getAddress, hashTypedData, isAddress, isAddressEqual, keccak256, maxUint256, numberToHex,
  parseAbi, stringToHex, type Address, type Hex, type LocalAccount, type PublicClient,
} from 'viem';

/** CoW Protocol (GPv2) on Ethereum and Gnosis: settlement, the spender of sold tokens, the buy-token marker for the native coin. */
export const SETTLEMENT: Address = '0x9008D19f58AAbD9eD0D60971565AA8510560ab41';
export const VAULT_RELAYER: Address = '0xC92E8bdf79f0507f65a392b0ab4667716BFE0110';
export const NATIVE: Address = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE';
export const APP_DATA = '{}';
export const APP_DATA_HASH = keccak256(stringToHex(APP_DATA));
/** Quotes whose network costs exceed this share of the amount sold are refused. */
export const MAX_COST_BPS = 300n;
/** Orders must buy at least the sold tokens' value at 1 USD per token (native/USD from Chainlink, xDAI = 1 USD) less this,
 *  costs and slippage included. */
export const MAX_LOSS_BPS = 500n;
const VALIDITY = 1800;
const INTERVAL = 600_000;
const DEV_NODE = /^(anvil|hardhat|ganache)/i;

/** Per chain: order book, wrapped native coin (unwrapped, not sold), Chainlink native/USD feed (none: 1 USD), default low-water
 *  mark (rebalancing tops up to twice it), default allowlist with the least balance worth converting (~10 USD, wrapped native lower). */
export const COW: Record<number, { api: string; wrapped: Address; usd?: Address; mark: bigint; tokens: Record<Address, bigint> }> = {
  1: {
    api: 'https://api.cow.fi/mainnet', wrapped: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', usd: '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419',
    mark: 2n * 10n ** 16n,
    tokens: {
      '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2': 5n * 10n ** 15n, // WETH
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48': 10n * 10n ** 6n, // USDC
      '0xdAC17F958D2ee523a2206206994597C13D831ec7': 10n * 10n ** 6n, // USDT
      '0x6B175474E89094C44Da98b954EedeAC495271d0F': 10n * 10n ** 18n, // DAI
    },
  },
  100: {
    api: 'https://api.cow.fi/xdai', wrapped: '0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d', mark: 5n * 10n ** 18n,
    tokens: {
      '0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d': 10n ** 18n, // WXDAI
      '0xDDAfbb505ad214D7b80b1f830fcCc89B60fb7A83': 10n * 10n ** 6n, // USDC
      '0x2a22f9c3b484c3629090FeED35F17Ff8F88f76F0': 10n * 10n ** 6n, // USDC.e
      '0x4ECaBa5870353805a9F068101A40E0f32ed605C6': 10n * 10n ** 6n, // USDT
      '0x420CA0f9B9b604cE0fd9C18EF134C705e5Fa3430': 10n * 10n ** 18n, // EURe
    },
  },
};

export type Rebalance = { slippageBps: number; chains: Map<number, { mark: bigint; tokens: Map<Address, bigint> }> };

/** REBALANCE=on|off (default on), REBALANCE_MIN_<chainId> (native wei, 0 = off for that chain), REBALANCE_TOKENS_<chainId>
 *  (address:least,… with least in the token's smallest unit; replaces the defaults), REBALANCE_SLIPPAGE_BPS (default 100). */
export function loadRebalance(env: Record<string, string | undefined>): Rebalance | undefined {
  const on = env.REBALANCE || 'on';
  if (on === 'off') return undefined;
  if (on !== 'on') throw new Error('REBALANCE must be on or off');
  const slippageBps = Number(env.REBALANCE_SLIPPAGE_BPS || 100);
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 5_000) throw new Error('bad REBALANCE_SLIPPAGE_BPS');
  for (const [k, v] of Object.entries(env)) {
    const m = /^REBALANCE_(?:MIN|TOKENS)_(\d+)$/.exec(k);
    if (m && v && !COW[Number(m[1])]) throw new Error(`${k}: no rebalancing on chain ${m[1]}`);
  }
  const chains = new Map(Object.entries(COW).map(([id, c]) => {
    const mark = env[`REBALANCE_MIN_${id}`] || String(c.mark);
    if (!/^\d{1,40}$/.test(mark)) throw new Error(`bad REBALANCE_MIN_${id}`);
    const custom = env[`REBALANCE_TOKENS_${id}`];
    const tokens = custom
      ? custom.split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
        const f = s.split(':');
        if (f.length !== 2 || !isAddress(f[0], { strict: false }) || !/^\d{1,40}$/.test(f[1])) throw new Error(`bad REBALANCE_TOKENS_${id}`);
        return [getAddress(f[0]), BigInt(f[1])] as [Address, bigint];
      })
      : (Object.entries(c.tokens) as [Address, bigint][]);
    if (!tokens.length) throw new Error(`bad REBALANCE_TOKENS_${id}`);
    // Wrapped native first: unwrapping costs less than any sale.
    tokens.sort(([a], [b]) => Number(isAddressEqual(b, c.wrapped)) - Number(isAddressEqual(a, c.wrapped)));
    return [Number(id), { mark: BigInt(mark), tokens: new Map(tokens) }];
  }));
  return { slippageBps, chains };
}

export type Order = {
  sellToken: Address; buyToken: Address; receiver: Address; sellAmount: bigint; buyAmount: bigint; validTo: number; appData: Hex;
  feeAmount: bigint; kind: 'sell' | 'buy'; partiallyFillable: boolean; sellTokenBalance: 'erc20'; buyTokenBalance: 'erc20';
};
const orderTypes = {
  Order: [
    { name: 'sellToken', type: 'address' }, { name: 'buyToken', type: 'address' }, { name: 'receiver', type: 'address' },
    { name: 'sellAmount', type: 'uint256' }, { name: 'buyAmount', type: 'uint256' }, { name: 'validTo', type: 'uint32' },
    { name: 'appData', type: 'bytes32' }, { name: 'feeAmount', type: 'uint256' }, { name: 'kind', type: 'string' },
    { name: 'partiallyFillable', type: 'bool' }, { name: 'sellTokenBalance', type: 'string' }, { name: 'buyTokenBalance', type: 'string' },
  ],
} as const;

export const orderTypedData = (chainId: number, message: Order) => ({
  domain: { name: 'Gnosis Protocol', version: 'v2', chainId, verifyingContract: SETTLEMENT }, types: orderTypes, primaryType: 'Order' as const, message,
});

/** digest ‖ owner ‖ validTo (uint32), as the order book returns it. */
export const orderUid = (chainId: number, order: Order, owner: Address): Hex =>
  concat([hashTypedData(orderTypedData(chainId, order)), owner, numberToHex(order.validTo, { size: 4 })]).toLowerCase() as Hex;

export type Quote = { sellAmount: string; buyAmount: string; feeAmount: string };

/** The order for a quote, fee 0 (network costs go into the limit price): a sell order buys at least the quote less slippage, a
 *  buy order sells at most sell + fee plus slippage. Throws when network costs exceed MAX_COST_BPS of the amount sold. */
export function orderFromQuote(
  q: Quote, o: { kind: 'sell' | 'buy'; sellToken: Address; receiver: Address; validTo: number }, slippageBps: number,
): Order {
  const fee = BigInt(q.feeAmount);
  const sell = BigInt(q.sellAmount) + fee;
  if (fee * 10_000n > sell * MAX_COST_BPS) throw new Error(`network costs ${fee} above ${MAX_COST_BPS} bps`);
  const bps = BigInt(slippageBps);
  const [sellAmount, buyAmount] = o.kind === 'sell'
    ? [sell, (BigInt(q.buyAmount) * (10_000n - bps)) / 10_000n]
    : [(sell * (10_000n + bps) + 9_999n) / 10_000n, BigInt(q.buyAmount)];
  return {
    sellToken: o.sellToken, buyToken: NATIVE, receiver: o.receiver, sellAmount, buyAmount, validTo: o.validTo, appData: APP_DATA_HASH,
    feeAmount: 0n, kind: o.kind, partiallyFillable: false, sellTokenBalance: 'erc20', buyTokenBalance: 'erc20',
  };
}

/** Least native wei for `amount` of a token with `decimals` at 1 USD per token, the native coin at `usd` (8 decimals). */
export const floor = (amount: bigint, decimals: number, usd: bigint) =>
  (amount * 10n ** 26n * (10_000n - MAX_LOSS_BPS)) / (10n ** BigInt(decimals) * usd * 10_000n);

type Client = Pick<PublicClient, 'getBalance' | 'getChainId' | 'getTransactionCount' | 'readContract' | 'request'>;
export type RebalanceDeps = {
  account: LocalAccount;
  client: (chainId: number) => Client;
  /** Sends a relayer tx through the chain's relay queue. */
  send: (chainId: number, tx: { to: Address; data: Hex }) => Promise<Hex>;
  fetch?: typeof fetch;
  log?: Pick<Console, 'log' | 'error'>;
};

const wrappedAbi = parseAbi(['function withdraw(uint256 wad)']);
const feedAbi = parseAbi(['function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)']);
const why = (e: unknown) =>
  e instanceof BaseError ? [e.shortMessage, e.details].filter(Boolean).join(': ') : e instanceof Error ? e.message : String(e);

/** Below the low-water mark, tops the relayer's native balance up toward twice the mark, one step per run: unwraps wrapped
 *  native, else approves the vault relayer for, or places one CoW order with, the first allowlisted token that can pay. */
export function rebalancer(config: Rebalance, { account, client, send, fetch: fetchFn = fetch, log = console }: RebalanceDeps) {
  const owner = account.address;
  const running = new Set<number>();
  const real = new Map<number, boolean>();
  const placed = new Map<number, Hex>();

  async function cow<T>(chainId: number, path: string, body?: object): Promise<T> {
    const res = await fetchFn(`${COW[chainId].api}/api/v1/${path}`, {
      method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const out = await res.json().catch(() => undefined);
    if (!res.ok) throw new Error(`CoW ${path.split('?')[0]} ${res.status} ${out?.errorType ?? ''} ${String(out?.description ?? '').slice(0, 200)}`);
    return out as T;
  }

  /** An open order of the relayer: the last one placed here, else (after a restart) any EIP-712 one on the account. */
  async function ordered(chainId: number) {
    const uid = placed.get(chainId);
    if (uid) return (await cow<{ status: string }>(chainId, `orders/${uid}`)).status === 'open';
    const orders = await cow<{ status: string; signingScheme: string }[]>(chainId, `account/${owner}/orders?limit=1000`);
    return orders.some((o) => o.status === 'open' && o.signingScheme === 'eip712');
  }

  async function nativeUsd(chainId: number, c: Client) {
    const feed = COW[chainId].usd;
    if (!feed) return 10n ** 8n;
    const [, usd, , updatedAt] = await c.readContract({ address: feed, abi: feedAbi, functionName: 'latestRoundData' });
    if (usd <= 0n || Date.now() / 1000 - Number(updatedAt) > 3 * 3600) throw new Error('no fresh native/USD price');
    return usd;
  }

  /** Buys `deficit` native coin with `token` if `balance` covers it, else sells all of it; refused below the floor. */
  async function trade(chainId: number, c: Client, token: Address, balance: bigint, deficit: bigint) {
    const validTo = Math.floor(Date.now() / 1000) + VALIDITY;
    async function quote(kind: 'sell' | 'buy', amount: bigint) {
      const res = await cow<{ quote: Quote; id?: number; verified?: boolean }>(chainId, 'quote', {
        sellToken: token, buyToken: NATIVE, receiver: owner, from: owner, kind, [kind === 'sell' ? 'sellAmountBeforeFee' : 'buyAmountAfterFee']: String(amount),
        validTo, appData: APP_DATA, appDataHash: APP_DATA_HASH, priceQuality: 'verified', signingScheme: 'eip712',
      });
      if (res.verified !== true) throw new Error(`${kind} quote not verified`);
      const order = orderFromQuote(res.quote, { kind, sellToken: token, receiver: owner, validTo }, config.slippageBps);
      if ((kind === 'sell' ? order.sellAmount : order.buyAmount) !== amount) throw new Error('quote for another amount');
      return { order, id: res.id };
    }
    let q = await quote('buy', deficit);
    if (q.order.sellAmount > balance) q = await quote('sell', balance);
    const { order, id } = q;
    const [decimals, usd] = await Promise.all([c.readContract({ address: token, abi: erc20Abi, functionName: 'decimals' }), nativeUsd(chainId, c)]);
    const least = floor(order.sellAmount, decimals, usd);
    if (order.buyAmount < least) throw new Error(`buys ${order.buyAmount} for ${order.sellAmount}, below ${least}`);
    const signature = await account.signTypedData(orderTypedData(chainId, order));
    const uid = await cow<string>(chainId, 'orders', {
      ...order, sellAmount: String(order.sellAmount), buyAmount: String(order.buyAmount), feeAmount: '0', appData: APP_DATA,
      appDataHash: APP_DATA_HASH, signingScheme: 'eip712', signature, from: owner, quoteId: id,
    });
    const want = orderUid(chainId, order, owner);
    if (String(uid).toLowerCase() !== want) throw new Error(`order uid ${uid} is not ${want}`);
    return { uid: want, order };
  }

  async function run(chainId: number) {
    const chain = config.chains.get(chainId);
    if (!chain || !COW[chainId] || running.has(chainId) || real.get(chainId) === false) return;
    running.add(chainId);
    const c = client(chainId);
    try {
      // On a dev node or an RPC of another chain, signed orders would still be valid on the real chain.
      if (!real.has(chainId)) {
        const [id, node] = await Promise.all([c.getChainId(), c.request({ method: 'web3_clientVersion' }).catch(() => '')]);
        real.set(chainId, id === chainId && !DEV_NODE.test(String(node)));
        if (!real.get(chainId)) log.error(`rebalance ${chainId}: off, the RPC is ${node || 'unknown'} on chain ${id}`);
      }
      if (!real.get(chainId)) return;
      // One step at a time: nothing while a relayer tx is pending (also one sent before a restart) or an order is open.
      const [balance, latest, pending] = await Promise.all([
        c.getBalance({ address: owner }), c.getTransactionCount({ address: owner }), c.getTransactionCount({ address: owner, blockTag: 'pending' }),
      ]);
      if (balance >= chain.mark || pending > latest || (await ordered(chainId))) return;
      const deficit = 2n * chain.mark - balance;
      for (const [token, least] of chain.tokens) {
        try {
          const amount = await c.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [owner] });
          if (!amount || amount < least) continue;
          if (isAddressEqual(token, COW[chainId].wrapped)) {
            const wad = amount < deficit ? amount : deficit;
            await send(chainId, { to: token, data: encodeFunctionData({ abi: wrappedAbi, functionName: 'withdraw', args: [wad] }) });
            log.log(`rebalance ${chainId}: unwrap ${wad} ${token}`);
            return;
          }
          if ((await c.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [owner, VAULT_RELAYER] })) < amount) {
            await send(chainId, { to: token, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [VAULT_RELAYER, maxUint256] }) });
            log.log(`rebalance ${chainId}: approve ${token}`);
            return;
          }
          const { uid, order } = await trade(chainId, c, token, amount, deficit);
          placed.set(chainId, uid);
          log.log(`rebalance ${chainId}: ${order.kind} order ${uid}: ${order.sellAmount} ${token} for ${order.buyAmount}`);
          return;
        } catch (e) {
          log.error(`rebalance ${chainId} ${token}: ${why(e)}`);
        }
      }
    } catch (e) {
      log.error(`rebalance ${chainId}: ${why(e)}`);
    } finally {
      running.delete(chainId);
    }
  }

  /** Runs each chain about every 10 minutes (jittered), the first within a minute; returns a stop function. */
  function start(chainIds: number[]) {
    let stopped = false;
    const timers = new Map<number, NodeJS.Timeout>();
    const jitter = (ms: number) => ms * (0.75 + Math.random() / 2);
    const next = (id: number, ms: number) => {
      if (!stopped) timers.set(id, setTimeout(() => void run(id).finally(() => next(id, jitter(INTERVAL))), ms).unref());
    };
    for (const id of chainIds) if (config.chains.has(id)) next(id, jitter(30_000));
    return () => {
      stopped = true;
      for (const t of timers.values()) clearTimeout(t);
    };
  }

  return { run, start };
}
