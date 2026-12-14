import { SCHEMES } from '@safu/sdk';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import {
  BaseError, formatUnits, getAddress, HttpRequestError, InternalRpcError, InvalidInputRpcError, isAddress, isHex, parseUnits, TimeoutError, TransactionRejectedRpcError,
  UnknownRpcError, type Hex,
} from 'viem';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function checksummed(address: string): string {
  return /^0x[0-9a-fA-F]{40}$/.test(address) && isAddress(address) ? getAddress(address) : address;
}

export function shortAddr(address: string, lead = 6, tail = 4): string {
  if (!address || address.length <= lead + tail + 1) return address;
  const shown = checksummed(address);
  return `${shown.slice(0, lead)}…${shown.slice(-tail)}`;
}

/** For one-line labels: the short address first and the saved name after it, so truncation only ever cuts the name. */
export const nameAndAddr = (address: string, name?: string) => (name ? `${shortAddr(address)} (${name})` : shortAddr(address));

export const sameHex = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** A leanSPHINCS n20 public key, as Safu owners hold. */
export const isKey = (k: string): k is Hex => isHex(k) && k.length === 2 + 2 * SCHEMES.n20.publicKeyLength;

/** A USD value (8 decimals, as PRICE_DECIMALS) as Safe{Wallet} shows it: $1,234.56, or < $0.01 for dust. */
export function usd(v: bigint, decimals = 8): string {
  const n = Number(v) / 10 ** decimals;
  if (n > 0 && n < 0.01) return '< $0.01';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n);
}

export function amount(v: bigint, decimals = 18, max = 6): string {
  const [i, f = ''] = formatUnits(v, decimals).split('.');
  const frac = f.slice(0, max).replace(/0+$/, '');
  return frac ? `${i}.${frac}` : i;
}

/** `v` rounded up to two significant digits, for an "at least" amount. */
export function amountUp(v: bigint, decimals = 18): string {
  if (v <= 0n) return '0';
  const digits = v.toString().length;
  const unit = digits > 2 ? 10n ** BigInt(digits - 2) : 1n;
  return amount(((v + unit - 1n) / unit) * unit, decimals, decimals);
}

const plainAmount = new Intl.NumberFormat(undefined, { maximumFractionDigits: 5 });
const compactAmount = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 2 });

/** An amount as Safe{Wallet} lists it, unsigned: up to 5 decimals (10,000 / 0.0123), compact once that gets long (27.09K). */
export function visualAmount(v: bigint, decimals = 18): string {
  const n = Number(formatUnits(v < 0n ? -v : v, decimals));
  if (n === 0) return '0';
  if (n < 0.00001) return '< 0.00001';
  const s = plainAmount.format(n);
  return s.length <= 9 ? s : compactAmount.format(n);
}

const OFFLINE = 'No connection to the network. Try again.';

/** A typed amount in units of `decimals`; a comma or other text gets a short hint instead of viem's message. */
export function parseAmount(value: string, decimals: number): bigint {
  const v = value.trim() || '0';
  if (v.includes(',')) throw new Error(`Use a dot for decimals: ${v.replace(/,/g, '.')}`);
  if (!/^(\d+\.?\d*|\.\d+)$/.test(v)) throw new Error('Enter an amount like 0.001');
  return parseUnits(v, decimals);
}

export function errMsg(e: unknown): string {
  // EIP-1193 4100: the wallet has not allowed this site the account or the chain (MetaMask grants chains per site).
  const code = (x: unknown) => (x as { code?: unknown } | null)?.code;
  if (code(e) === 4100 || (e instanceof BaseError && e.walk((x) => code(x) === 4100))) {
    return 'Your wallet has not allowed this site on this network. Disconnect safu in the wallet\'s connected sites, then connect again.';
  }
  // Requests that never reached a node or the backend (offline, timeout): one short message.
  if (e instanceof BaseError && e.walk((x) => x instanceof TimeoutError || (x instanceof HttpRequestError && x.status === undefined))) return OFFLINE;
  if (e instanceof TypeError && /failed to fetch|networkerror|load failed/i.test(e.message)) return OFFLINE;
  if (e instanceof BaseError) {
    const generic = e.walk((x) => x instanceof InternalRpcError || x instanceof InvalidInputRpcError || x instanceof TransactionRejectedRpcError || x instanceof UnknownRpcError);
    // Only while nothing more specific (a revert, too little for gas) has replaced the generic message.
    const reason = generic instanceof BaseError && generic.shortMessage === e.shortMessage ? rpcReason(generic.cause) : undefined;
    return reason ? `${e.shortMessage} ${reason}` : e.shortMessage;
  }
  if (e instanceof Error) return e.message;
  // Wallets reject with plain { code, message } objects (EIP-1193).
  if (e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string') return (e as { message: string }).message;
  return String(e);
}

/** A wallet's or node's own words under a generic RPC error ("Internal JSON-RPC error"); MetaMask nests them in data. */
function rpcReason(cause: unknown): string | undefined {
  type Nested = { message?: unknown; details?: unknown; data?: { message?: unknown; cause?: { message?: unknown }; originalError?: { message?: unknown } } };
  const c = cause as Nested | undefined;
  for (const m of [c?.data?.message, c?.data?.originalError?.message, c?.data?.cause?.message, cause instanceof BaseError ? c?.details : c?.message]) {
    const s = typeof m === 'string' ? m.trim() : '';
    if (s && !/^internal (json-rpc )?error\.?$/i.test(s)) return s.length > 240 ? `${s.slice(0, 240)}…` : s;
  }
  return undefined;
}

/** The chain id an RPC URL answers with. */
export async function rpcChainId(url: string): Promise<number> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
    signal: AbortSignal.timeout(5_000),
  });
  const { result } = await res.json();
  if (typeof result !== 'string') throw new Error('No chain id');
  return Number(BigInt(result));
}
