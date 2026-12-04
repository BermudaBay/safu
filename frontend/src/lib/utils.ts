import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { BaseError, formatUnits, getAddress, isAddress, type Hex } from 'viem';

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

export const sameHex = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

export const isKey = (k: string): k is Hex => /^0x[0-9a-fA-F]{64}$/.test(k);

export function amount(v: bigint, decimals = 18, max = 6): string {
  const [i, f = ''] = formatUnits(v, decimals).split('.');
  const frac = f.slice(0, max).replace(/0+$/, '');
  return frac ? `${i}.${frac}` : i;
}

export function errMsg(e: unknown): string {
  if (e instanceof BaseError) return e.shortMessage;
  if (e instanceof Error) return e.message;
  return String(e);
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
