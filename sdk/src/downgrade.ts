import { decodeFunctionData, encodeFunctionData, getAddress, isAddress, isAddressEqual, parseAbi, size, toFunctionSelector, zeroAddress, type Address, type Hex } from 'viem';
import { multiSendAbi, safeAbi } from './abi.ts';
import { deployments } from './deployments.ts';
import { decodeMultiSend, encodeMultiSend, MAX_THRESHOLD, type Call } from './safe.ts';

/**
 * Safe's own SafeMigration 1.5.0 (safe-deployments v1.5.0 safe_migration.json, canonical): by delegatecall it points a
 * proxy at Safe / SafeL2 1.5.0 and sets CompatibilityFallbackHandler 1.5.0. Its targets are immutables, so they are in
 * its code and the code hash pins them.
 */
export const SAFE_MIGRATION = {
  address: '0x6439e7ABD8Bb915A5263094784C5CF561c4172AC',
  codeHash: '0x52d7472fa02c3a574544f9b5a4ed4c7777e4e3315217e368926b51e1cc6014ea',
} as const satisfies { address: Address; codeHash: Hex };

export const safeMigrationAbi = parseAbi(['function migrateWithFallbackHandler()', 'function migrateL2WithFallbackHandler()']);
const MIGRATE = toFunctionSelector('migrateWithFallbackHandler()');
const MIGRATE_L2 = toFunctionSelector('migrateL2WithFallbackHandler()');
const SENTINEL: Address = '0x0000000000000000000000000000000000000001';

/** The new (ECDSA) owners and threshold of a downgrade; throws on a bad set. */
export function checkEcdsaOwners(safe: Address, owners: Address[], threshold: number): void {
  if (owners.length === 0) throw new Error('no owners');
  for (const o of owners) {
    if (!isAddress(o, { strict: false })) throw new Error(`bad address ${o}`);
    if (isAddressEqual(o, zeroAddress) || isAddressEqual(o, SENTINEL) || isAddressEqual(o, safe)) throw new Error(`${o} cannot own this Safe`);
  }
  if (new Set(owners.map((o) => o.toLowerCase())).size !== owners.length) throw new Error('duplicate owner');
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > owners.length) throw new Error('bad threshold');
  if (threshold > MAX_THRESHOLD) throw new Error(`threshold > ${MAX_THRESHOLD}`);
}

/**
 * Turns a SafePQ back into a standard Safe 1.5.0 owned by `owners`: one MultiSend batch (all or nothing) that first
 * delegatecalls SafeMigration (SafeL2, or Safe on Ethereum, as Safe{Wallet} deploys them), then adds the new owners,
 * removes every current one and sets the threshold. The leanSPHINCS owners sign it like any SafePQ tx; it must stay
 * one batch, since a SafePQ with ECDSA owners could never sign again. It must be the Safe's next tx (the removals
 * point at today's owner list), and the Safe must have no guards (the policy checks both).
 * Limit: the standard singleton honours any owner or module entry written outside the owner and module lists (by a
 * setup initializer or an earlier delegatecall), which SafePQ ignores and no batch can find or clear. For a Safe
 * someone else created, or one that ever ran a delegatecall its owners do not fully trust, move the assets to a new
 * Safe instead.
 * @param current The Safe's owners in getOwners() order.
 */
export function buildDowngradeTx({ chainId, safe, current, owners, threshold }: {
  chainId: number; safe: Address; current: readonly Address[]; owners: Address[]; threshold: number;
}): Call {
  checkEcdsaOwners(safe, owners, threshold);
  const next = owners.map((o) => getAddress(o));
  const has = (list: readonly Address[], a: Address) => list.some((x) => isAddressEqual(x, a));
  const self = (data: Hex): Call => ({ to: safe, value: 0n, data, operation: 0 });
  const calls: Call[] = [{
    to: SAFE_MIGRATION.address, value: 0n, operation: 1,
    data: encodeFunctionData({ abi: safeMigrationAbi, functionName: chainId === 1 ? 'migrateWithFallbackHandler' : 'migrateL2WithFallbackHandler' }),
  }];
  // The owner list as each call finds it: added owners go to its head, so adding in reverse keeps their order.
  const list = [...current].map((o) => getAddress(o));
  for (const o of [...next].reverse()) {
    if (has(list, o)) continue;
    calls.push(self(encodeFunctionData({ abi: safeAbi, functionName: 'addOwnerWithThreshold', args: [o, 1n] })));
    list.unshift(o);
  }
  for (const o of current.map((x) => getAddress(x))) {
    if (has(next, o)) continue;
    const i = list.findIndex((x) => isAddressEqual(x, o));
    calls.push(self(encodeFunctionData({ abi: safeAbi, functionName: 'removeOwner', args: [i === 0 ? SENTINEL : list[i - 1], o, 1n] })));
    list.splice(i, 1);
  }
  calls.push(self(encodeFunctionData({ abi: safeAbi, functionName: 'changeThreshold', args: [BigInt(threshold)] })));
  return { to: deployments.MultiSend, value: 0n, data: encodeMultiSend(calls), operation: 1 };
}

export type Downgrade = { l2: boolean; added: Address[]; removed: Address[]; threshold: bigint; fees: Call[] };

/**
 * `tx` as a downgrade of `safe` (the exact shape buildDowngradeTx makes, plus, with `feeReceiver`, the relayer's
 * trailing native fee transfers), else null.
 */
export function decodeDowngrade(tx: Call, safe: Address, feeReceiver?: Address): Downgrade | null {
  if (tx.operation !== 1 || !isAddressEqual(tx.to, deployments.MultiSend) || tx.value !== 0n) return null;
  let calls: Call[];
  try {
    calls = decodeMultiSend(decodeFunctionData({ abi: multiSendAbi, data: tx.data }).args[0]);
  } catch {
    return null;
  }
  const [first, ...rest] = calls;
  if (!first || first.operation !== 1 || !isAddressEqual(first.to, SAFE_MIGRATION.address) || first.value !== 0n) return null;
  if (first.data !== MIGRATE && first.data !== MIGRATE_L2) return null;
  const fees: Call[] = [];
  while (feeReceiver && rest.length) {
    const c = rest[rest.length - 1];
    if (c.operation !== 0 || c.data !== '0x' || !isAddressEqual(c.to, feeReceiver)) break;
    fees.unshift(rest.pop()!);
  }
  const last = rest.pop();
  if (!last) return null;
  const added: Address[] = [];
  const removed: Address[] = [];
  let threshold = -1n;
  for (const [i, c] of [...rest, last].entries()) {
    if (c.operation !== 0 || !isAddressEqual(c.to, safe) || c.value !== 0n || size(c.data) < 4) return null;
    let d: ReturnType<typeof decodeFunctionData<typeof safeAbi>>;
    try {
      d = decodeFunctionData({ abi: safeAbi, data: c.data });
    } catch {
      return null;
    }
    const final = i === rest.length;
    if (final) {
      if (d.functionName !== 'changeThreshold') return null;
      threshold = d.args[0];
    } else if (d.functionName === 'addOwnerWithThreshold' && d.args[1] === 1n) added.push(getAddress(d.args[0]));
    else if (d.functionName === 'removeOwner' && d.args[2] === 1n) removed.push(getAddress(d.args[1]));
    else return null;
  }
  return { l2: first.data === MIGRATE_L2, added, removed, threshold, fees };
}
