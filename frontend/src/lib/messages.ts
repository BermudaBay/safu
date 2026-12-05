import type { SafeMessage } from '@safu/sdk';
import type { Hex } from 'viem';

/** Messages proposed from this device, by hash: the chain only records the hash, this keeps what was signed. */
export type SavedMessage = { message: SafeMessage; origin?: string; at: number };
type Store = { get: (k: string) => Promise<unknown>; set: (k: string, v: unknown) => Promise<void> };

const KEY = 'messages';
const MAX = 500;

export async function savedMessages(storage: Store): Promise<Record<string, SavedMessage>> {
  const v = await storage.get(KEY);
  return v && typeof v === 'object' ? (v as Record<string, SavedMessage>) : {};
}

/** Remembers `message` under its hash (the newest MAX kept). */
export async function saveMessage(storage: Store, hash: Hex, message: SafeMessage, origin?: string): Promise<void> {
  const all = { ...(await savedMessages(storage)), [hash.toLowerCase()]: { message, origin, at: Date.now() } };
  const kept = Object.entries(all).sort(([, a], [, b]) => b.at - a.at).slice(0, MAX);
  await storage.set(KEY, Object.fromEntries(kept));
}

/** The message as text: the text itself, or the typed data as indented JSON (bigints as strings). */
export const messageText = (m: SafeMessage) =>
  m.kind === 'text' ? m.text : JSON.stringify(m.typedData, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2);
