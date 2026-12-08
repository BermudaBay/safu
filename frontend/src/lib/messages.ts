import type { SafeMessage } from '@safu/sdk';
import type { Address, Hex } from 'viem';

/** Messages proposed from this device, by hash: the chain only records the hash, this keeps what was signed. */
type Store = { get: (k: string) => Promise<unknown>; set: (k: string, v: unknown) => Promise<void> };

/** Messages signed off chain on this device, signature included: PQ Safes keep no record of them, on chain or off. */
export type OffchainMessage = { chainId: number; safe: Address; hash: Hex; message: SafeMessage; origin?: string; signature: Hex; at: number };

const OFFCHAIN_KEY = 'offchain-messages';
/** A leanSPHINCS signature is ~15 KB of hex: the newest 50 stay well inside browser storage. */
const OFFCHAIN_MAX = 50;

export async function offchainMessages(storage: Store): Promise<OffchainMessage[]> {
  const v = await storage.get(OFFCHAIN_KEY);
  return Array.isArray(v) ? (v as OffchainMessage[]) : [];
}

/** Logs an off-chain signature, newest first (typed data's bigints as strings). */
export async function logOffchain(storage: Store, m: Omit<OffchainMessage, 'at'>): Promise<void> {
  const entry: OffchainMessage = JSON.parse(JSON.stringify({ ...m, at: Date.now() }, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
  await storage.set(OFFCHAIN_KEY, [entry, ...(await offchainMessages(storage))].slice(0, OFFCHAIN_MAX));
}

/** The message as text: the text itself, or the typed data as indented JSON (bigints as strings). */
export const messageText = (m: SafeMessage) =>
  m.kind === 'text' ? m.text : JSON.stringify(m.typedData, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2);
