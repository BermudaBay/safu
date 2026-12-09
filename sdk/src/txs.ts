import { encodeFunctionData, isHex, size, type Address, type Hex } from 'viem';
import { erc20Abi, migrationAbi } from './abi.ts';
import { deployments } from './deployments.ts';
import { SCHEMES } from './lean-sphincs.ts';
import { encodeMultiSend, MAX_THRESHOLD, type Call } from './safe.ts';

export function ethTransfer(to: Address, value: bigint): Call {
  return { to, value, data: '0x', operation: 0 };
}

export function erc20Transfer(token: Address, to: Address, amount: bigint): Call {
  return { to: token, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [to, amount] }), operation: 0 };
}

export function contractCall(to: Address, data: Hex, value = 0n): Call {
  return { to, value, data, operation: 0 };
}

/** One call goes direct; several go through MultiSendCallOnly (all-or-nothing). */
export function batch(calls: Call[]): Call {
  if (calls.length === 0) throw new Error('empty batch');
  if (calls.some((c) => c.operation !== 0)) throw new Error('batch calls must be plain calls');
  if (calls.length === 1) return calls[0];
  return { to: deployments.MultiSendCallOnly, value: 0n, data: encodeMultiSend(calls), operation: 1 };
}

export function checkOwners(publicKeys: Hex[], threshold: number): void {
  if (publicKeys.length === 0) throw new Error('no owners');
  for (const k of publicKeys) if (!isHex(k) || size(k) !== SCHEMES.n18.publicKeyLength) throw new Error(`bad public key ${k}`);
  if (new Set(publicKeys.map((k) => k.toLowerCase())).size !== publicKeys.length) throw new Error('duplicate public key');
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > publicKeys.length) throw new Error('bad threshold');
  if (threshold > MAX_THRESHOLD) throw new Error(`threshold > ${MAX_THRESHOLD}`);
}

/** Sets the PQ owners and threshold (SafuMigration.migrate by delegatecall); also migrates an ECDSA Safe. */
export function editOwners(publicKeys: Hex[], threshold: number): Call {
  checkOwners(publicKeys, threshold);
  return {
    to: deployments.SafuMigration,
    value: 0n,
    data: encodeFunctionData({ abi: migrationAbi, functionName: 'migrate', args: [publicKeys, BigInt(threshold)] }),
    operation: 1,
  };
}
