import {
  createPublicClient, decodeAbiParameters, decodeFunctionData, getAddress, hexToBigInt, http, isAddressEqual, pad, slice, toEventSelector, toHex,
  type Address, type Hex, type PublicClient,
} from 'viem';
import { safeAbi } from './abi.ts';
import { chains, pool } from './rpc.ts';
import { safeTxHash, type Operation, type SafeTx } from './safe.ts';

export const TOPICS = {
  success: toEventSelector('ExecutionSuccess(bytes32,uint256)'),
  failure: toEventSelector('ExecutionFailure(bytes32,uint256)'),
  received: toEventSelector('SafeReceived(address,uint256)'),
  setup: toEventSelector('SafeSetup(address,address[],uint256,address,address)'),
  moduleSuccess: toEventSelector('ExecutionFromModuleSuccess(address)'),
  moduleFailure: toEventSelector('ExecutionFromModuleFailure(address)'),
  transfer: toEventSelector('Transfer(address,address,uint256)'),
  upgraded: toEventSelector('ChangedMasterCopy(address)'),
} as const;

/** Blocks per eth_getLogs call to start with, per chain (free RPCs: 10k on Ethereum, more on Gnosis). */
export const LOG_WINDOW: Record<number, bigint> = { 1: 10_000n, 100: 100_000n };
/** The window halves on every refused call down to this; a refused call at this size ends the scan. */
export const MIN_LOG_WINDOW = 500n;
/** Blocks rescanned below the last head on refresh (reorgs). */
const REORG = 64n;
/** Free RPCs answer a log window in well under a second but now and then hang: a short timeout and one retry. */
const LOG_TIMEOUT = 4_000;
/** Successful windows in a row after which a shrunk window doubles again (a refusal may have been a timeout). */
const REGROW = 4;

/** A native (no token) or ERC-20 transfer to or from the Safe. */
export type Transfer = { token?: Address; from: Address; to: Address; amount: bigint };
/** A Safe tx as executed: the nonce is missing when it could not be recovered. */
export type ExecutedSafeTx = Omit<SafeTx, 'nonce'> & { nonce?: bigint };

/** One chain tx that touched the Safe: an execution (Safe tx or module), transfers in or out, its creation. */
export type HistoryEntry = {
  txHash: Hex;
  block: bigint;
  /** The highest index of its logs: orders entries within a block. */
  logIndex: number;
  /** Unix seconds, when known. */
  time?: number;
  safeTxHash?: Hex;
  /** ExecutionFailure (nonce used, refund paid, inner call reverted) or a failed module execution. */
  failed?: boolean;
  /** The gas refund the Safe paid. */
  payment?: bigint;
  module?: Address;
  created?: { owners: Address[]; threshold: bigint };
  transfers: Transfer[];
  safeTx?: ExecutedSafeTx;
  /** Who sent the chain tx. */
  executor?: Address;
  /** The singleton a migration moved the Safe to (ChangedMasterCopy). */
  upgradedTo?: Address;
};

type LogLike = {
  address: string; topics: readonly Hex[]; data: Hex; blockNumber: bigint | Hex | null; logIndex: number | Hex | null;
  transactionHash: Hex | null; blockTimestamp?: bigint | Hex | null;
};

const topicAddress = (t: Hex) => getAddress(slice(t, 12));
const word = (data: Hex, i: number) => hexToBigInt(slice(data, 32 * i, 32 * i + 32));

/** Newest first: by block, then log index. */
export function sortEntries(entries: HistoryEntry[]): HistoryEntry[] {
  return entries.sort((a, b) => (a.block === b.block ? b.logIndex - a.logIndex : a.block < b.block ? 1 : -1));
}

/** Entries from logs, one per chain tx: the Safe's execution, module, receive and setup events, and Transfer logs of
 *  `tokens` from or to the Safe. Other and malformed logs are skipped. txHash is indexed in ExecutionSuccess/Failure
 *  from Safe 1.4.0 on and in the data on 1.3.0. */
export function parseLogs(safe: Address, tokens: readonly Address[], logs: readonly LogLike[]): HistoryEntry[] {
  const listed = new Set(tokens.map((t) => t.toLowerCase()));
  const by = new Map<string, HistoryEntry>();
  for (const l of logs) {
    if (!l.transactionHash || l.blockNumber == null || l.logIndex == null) continue;
    const [t0, t1, t2] = l.topics;
    const patch: Partial<HistoryEntry> = {};
    let transfer: Transfer | undefined;
    try {
      if (isAddressEqual(l.address as Address, safe)) {
        if (t0 === TOPICS.success || t0 === TOPICS.failure) {
          patch.safeTxHash = t1 ?? slice(l.data, 0, 32);
          patch.payment = word(l.data, t1 ? 0 : 1);
          patch.failed = t0 === TOPICS.failure;
        } else if (t0 === TOPICS.moduleSuccess || t0 === TOPICS.moduleFailure) {
          patch.module = topicAddress(t1);
          patch.failed = t0 === TOPICS.moduleFailure;
        } else if (t0 === TOPICS.received) {
          transfer = { from: topicAddress(t1), to: safe, amount: word(l.data, 0) };
        } else if (t0 === TOPICS.setup) {
          const [owners, threshold] = decodeAbiParameters([{ type: 'address[]' }, { type: 'uint256' }, { type: 'address' }, { type: 'address' }], l.data);
          patch.created = { owners: [...owners], threshold };
        } else if (t0 === TOPICS.upgraded) {
          patch.upgradedTo = getAddress(slice(l.data, 12, 32));
        } else continue;
      } else if (t0 === TOPICS.transfer && l.topics.length === 3 && listed.has(l.address.toLowerCase())) {
        const from = topicAddress(t1);
        const to = topicAddress(t2);
        if (!isAddressEqual(from, safe) && !isAddressEqual(to, safe)) continue;
        const amount = word(l.data, 0);
        // Zero-amount transfers are free for anyone to emit (address poisoning): never list them.
        if (amount === 0n) continue;
        transfer = { token: getAddress(l.address), from, to, amount };
      } else continue;
    } catch {
      continue;
    }
    const key = l.transactionHash.toLowerCase();
    const e = by.get(key) ?? { txHash: l.transactionHash, block: BigInt(l.blockNumber), logIndex: 0, transfers: [] };
    Object.assign(e, patch);
    if (transfer) e.transfers.push(transfer);
    e.logIndex = Math.max(e.logIndex, Number(l.logIndex));
    if (l.blockTimestamp != null) e.time = Number(BigInt(l.blockTimestamp));
    by.set(key, e);
  }
  return sortEntries([...by.values()]);
}

/** `old` with `add` merged in by txHash (`add` wins, keeping fields it lacks from `old`), newest first. */
export function mergeEntries(old: readonly HistoryEntry[], add: readonly HistoryEntry[]): HistoryEntry[] {
  const by = new Map(old.map((e) => [e.txHash.toLowerCase(), e]));
  for (const e of add) {
    const prev = by.get(e.txHash.toLowerCase());
    by.set(e.txHash.toLowerCase(), prev ? { ...e, time: e.time ?? prev.time, safeTx: e.safeTx ?? prev.safeTx, executor: e.executor ?? prev.executor } : e);
  }
  return sortEntries([...by.values()]);
}

/** The Safe's history entries in blocks [from, to]: three eth_getLogs (Safe events, token transfers out, in). */
export async function scanLogs(client: PublicClient, safe: Address, tokens: readonly Address[], from: bigint, to: bigint): Promise<HistoryEntry[]> {
  const range = { fromBlock: toHex(from), toBlock: toHex(to) };
  const self = pad(safe.toLowerCase() as Hex);
  const get = (address: Address | Address[], topics: (Hex | Hex[] | null)[]) =>
    client.request({ method: 'eth_getLogs', params: [{ address, topics, ...range }] });
  const { success, failure, received, setup, moduleSuccess, moduleFailure, transfer, upgraded } = TOPICS;
  const logs = await Promise.all([
    get(safe, [[success, failure, received, setup, moduleSuccess, moduleFailure, upgraded]]),
    ...(tokens.length ? [get([...tokens], [transfer, self]), get([...tokens], [transfer, null, self])] : []),
  ]);
  return parseLogs(safe, tokens, logs.flat());
}

/** The nonce in [0, below) whose safeTxHash is `hash`, searching down from `below` (at most `max` tries). */
export function findNonce(chainId: number, safe: Address, tx: Omit<SafeTx, 'nonce'>, hash: Hex, below: bigint, max = 5_000): bigint | undefined {
  for (let n = below - 1n, i = 0; n >= 0n && i < max; n--, i++) {
    if (safeTxHash({ chainId, safe, tx: { ...tx, nonce: n } }) === hash.toLowerCase()) return n;
  }
}

export class LogsUnavailableError extends Error {
  name = 'LogsUnavailableError';
}

/** Where a scan reads logs: the user's RPC, else each live URL of the chain's free pool on its own. Free RPCs differ
 *  widely in the ranges and depth they serve; a fallback transport would try every URL on every refused range, while a
 *  scan stays on the URL that served its last window. */
export async function logClients(chainId: number, rpcUrl?: string): Promise<PublicClient[]> {
  const urls = rpcUrl ? [rpcUrl] : await pool(chainId, chains.find((c) => c.id === chainId)?.rpcUrls ?? []);
  return urls.map((url) => createPublicClient({ transport: http(url, { timeout: LOG_TIMEOUT, retryCount: 1 }) }));
}

async function each<T>(items: T[], n: number, fn: (t: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]).catch(() => {});
  }));
}

/** A Safe's history without an indexer: log windows scanned back from the head (see `step` for how the window and the
 *  log source adapt to what the RPCs serve), plus chain txs added by hash (the backend's executions). Entries get block
 *  times and, for direct execTransaction calls, the decoded Safe tx. Listeners hear every change; calls run one at a
 *  time. */
export class HistoryScan {
  entries: HistoryEntry[] = [];
  /** Lowest and highest scanned block; undefined before the first scan. */
  floor?: bigint;
  top?: bigint;
  /** Unix seconds of the floor block, when known. */
  floorTime?: number;
  /** The scan reached the Safe's creation or block 0. */
  done = false;
  busy = false;
  error?: unknown;
  window: bigint;
  version = 0;
  private times = new Map<bigint, number>();
  private added = new Set<string>();
  private nonce?: bigint;
  private logs: () => Promise<PublicClient[]>;
  private sources?: Promise<PublicClient[]>;
  private source = 0;
  private start: bigint;
  private streak = 0;
  private lock: Promise<unknown> = Promise.resolve();
  private listeners = new Set<() => void>();

  readonly client: PublicClient;
  readonly chainId: number;
  readonly safe: Address;
  readonly tokens: readonly Address[];

  /** `logs`: the eth_getLogs sources (default: `client`), e.g. `() => logClients(chainId, rpcUrl)`. */
  constructor(
    client: PublicClient, chainId: number, safe: Address, tokens: readonly Address[],
    { logs, window }: { logs?: () => Promise<PublicClient[]>; window?: bigint } = {},
  ) {
    this.client = client;
    this.chainId = chainId;
    this.safe = safe;
    this.tokens = tokens;
    this.logs = logs ?? (async () => [client]);
    this.window = this.start = window ?? LOG_WINDOW[chainId] ?? 10_000n;
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  private emit() {
    this.version++;
    for (const fn of this.listeners) fn();
  }

  private run(fn: () => Promise<void>, track = true): Promise<void> {
    const p = this.lock.then(async () => {
      if (track) {
        this.busy = true;
        this.error = undefined;
        this.emit();
      }
      try {
        await fn();
      } catch (e) {
        if (track) this.error = e;
        throw e;
      } finally {
        if (track) this.busy = false;
        this.emit();
      }
    });
    this.lock = p.catch(() => {});
    return p;
  }

  /** Scans older windows until `want` new entries, `windows` windows, or the creation. */
  older(want = 20, windows = 10): Promise<void> {
    return this.run(() => this.scanOlder(want, windows));
  }

  /** Scans from the last head (minus a reorg margin) to the new head; the first call scans back instead. */
  newer(): Promise<void> {
    return this.run(async () => {
      if (this.top === undefined) return this.scanOlder(20, 10);
      const head = await this.client.getBlockNumber({ cacheTime: 0 });
      let from = this.top > this.floor! + REORG ? this.top - REORG : this.floor!;
      while (from <= head) {
        const { to, got } = await this.step(from, head, false);
        await this.merge(got);
        from = to + 1n;
      }
      this.top = head;
    });
  }

  /** Adds chain txs by hash from their receipts (each once), with the Safe tx when known. */
  add(txs: { hash: Hex; safeTx?: SafeTx }[]): Promise<void> {
    const fresh = txs.filter((t) => !this.added.has(t.hash.toLowerCase()));
    if (!fresh.length) return Promise.resolve();
    for (const t of fresh) this.added.add(t.hash.toLowerCase());
    return this.run(async () => {
      const got: HistoryEntry[] = [];
      await each(fresh, 4, async ({ hash, safeTx }) => {
        const r = await this.client.getTransactionReceipt({ hash });
        const e = parseLogs(this.safe, this.tokens, r.logs).find((x) => x.txHash.toLowerCase() === hash.toLowerCase())
          ?? { txHash: r.transactionHash, block: r.blockNumber, logIndex: 0, transfers: [] };
        got.push({ ...e, safeTx: safeTx ?? e.safeTx, executor: r.from });
      });
      await this.merge(got);
    }, false);
  }

  private async scanOlder(want: number, windows: number) {
    if (this.floor === undefined) {
      const head = await this.client.getBlockNumber({ cacheTime: 0 });
      this.top = head;
      this.floor = head + 1n;
    }
    for (let n = 0, found = 0; n < windows && found < want && !this.done; n++) {
      const { from, got } = await this.step(0n, this.floor - 1n, true);
      this.floor = from;
      found += await this.merge(got);
      if (from === 0n || got.some((e) => e.created)) this.done = true;
    }
    const floor = this.floor;
    this.floorTime = this.times.get(floor) ?? await this.client.getBlock({ blockNumber: floor }).then((b) => Number(b.timestamp), () => undefined);
  }

  /** One window ending at `hi` (down) or starting at `lo`: the last good source first, then all others at once (the
   *  fastest to serve it is kept); the window halves when every source refuses it, and doubles back (up to its start)
   *  after REGROW good windows in a row. */
  private async step(lo: bigint, hi: bigint, down: boolean): Promise<{ from: bigint; to: bigint; got: HistoryEntry[] }> {
    const sources = await (this.sources ??= this.logs().catch((e) => {
      this.sources = undefined;
      throw e;
    }));
    for (;;) {
      const from = down ? (hi + 1n > this.window ? hi + 1n - this.window : 0n) : lo;
      const to = down ? hi : lo + this.window - 1n < hi ? lo + this.window - 1n : hi;
      const at = async (k: number) => [k, await scanLogs(sources[k], this.safe, this.tokens, from, to)] as const;
      const others = sources.map((_, k) => k).filter((k) => k !== this.source);
      try {
        const [k, got] = await at(this.source).catch(() => Promise.any(others.map(at)));
        this.source = k;
        if (++this.streak >= REGROW && this.window < this.start) {
          this.window = this.window * 2n < this.start ? this.window * 2n : this.start;
          this.streak = 0;
        }
        return { from, to, got };
      } catch (e) {
        if (this.window <= MIN_LOG_WINDOW) throw new LogsUnavailableError('No RPC serves these logs', { cause: e });
        this.window = this.window / 2n > MIN_LOG_WINDOW ? this.window / 2n : MIN_LOG_WINDOW;
        this.streak = 0;
      }
    }
  }

  /** Adds block times and decoded Safe txs, merges; returns how many txs are new. */
  private async merge(got: HistoryEntry[]): Promise<number> {
    const have = new Map(this.entries.map((e) => [e.txHash.toLowerCase(), e]));
    for (const e of got) {
      const prev = have.get(e.txHash.toLowerCase());
      e.time ??= prev?.time;
      e.safeTx ??= prev?.safeTx;
      e.executor ??= prev?.executor;
    }
    const blocks = [...new Set(got.filter((e) => e.time === undefined && !this.times.has(e.block)).map((e) => e.block))];
    await each(blocks, 4, async (b) => void this.times.set(b, Number((await this.client.getBlock({ blockNumber: b })).timestamp)));
    for (const e of got) e.time ??= this.times.get(e.block);
    await each(got.filter((e) => e.safeTxHash && !e.safeTx), 4, (e) => this.decode(e));
    const fresh = got.filter((e) => !have.has(e.txHash.toLowerCase())).length;
    this.entries = mergeEntries(this.entries, got);
    this.emit();
    return fresh;
  }

  /** The Safe tx of a direct execTransaction call (the nonce found by its safeTxHash). */
  private async decode(e: HistoryEntry) {
    const t = await this.client.getTransaction({ hash: e.txHash });
    e.executor = t.from;
    if (!t.to || !isAddressEqual(t.to, this.safe)) return;
    const d = decodeFunctionData({ abi: safeAbi, data: t.input });
    if (d.functionName !== 'execTransaction') return;
    const [to, value, data, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver] = d.args;
    const tx = { to, value, data, operation: operation as Operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver };
    const read = () => this.client.readContract({ address: this.safe, abi: safeAbi, functionName: 'nonce' });
    this.nonce ??= await read();
    let nonce = findNonce(this.chainId, this.safe, tx, e.safeTxHash!, this.nonce);
    if (nonce === undefined) {
      // Executed after the cached read: the nonce moved on.
      const now = await read();
      if (now !== this.nonce) nonce = findNonce(this.chainId, this.safe, tx, e.safeTxHash!, (this.nonce = now));
    }
    e.safeTx = { ...tx, nonce };
  }
}
