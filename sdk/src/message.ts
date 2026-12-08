import { encodeAbiParameters, hashMessage, hashTypedData, parseAbi, type Address, type Hex, type PublicClient, type TypedDataDefinition } from 'viem';

/** What a dapp asks the Safe to sign: personal_sign text (EIP-191) or EIP-712 typed data. */
export type SafeMessage = { kind: 'text'; text: string } | { kind: 'typed'; typedData: TypedDataDefinition };

const erc1271Abi = parseAbi(['function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)']);
const MAGIC = '0x1626ba7e';

/** The hash a verifier passes to the Safe's isValidSignature: EIP-191 of the text, or EIP-712 of the typed data. */
export function messageHash(m: SafeMessage): Hex {
  return m.kind === 'text' ? hashMessage(m.text) : hashTypedData(m.typedData);
}

/**
 * The hash the Safe's owners sign for an off-chain message signature: SafeMessage(abi.encode(hash)) under the Safe's
 * domain, as the CompatibilityFallbackHandler checks it in isValidSignature(hash, signatures).
 */
export function safeMessageHash({ chainId, safe, hash }: { chainId: number; safe: Address; hash: Hex }): Hex {
  return hashTypedData({
    domain: { chainId, verifyingContract: safe },
    types: { SafeMessage: [{ name: 'message', type: 'bytes' }] },
    primaryType: 'SafeMessage',
    message: { message: encodeAbiParameters([{ type: 'bytes32' }], [hash]) },
  });
}

/**
 * EIP-712 typed data from JSON (eth_signTypedData_v4 shape: domain, types, primaryType, message), else undefined.
 * Throws when it looks like typed data but does not hash.
 */
export function parseTypedData(json: string): TypedDataDefinition | undefined {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!v || typeof v !== 'object' || !('types' in v) || !('primaryType' in v) || !('message' in v)) return undefined;
  const td = v as TypedDataDefinition;
  hashTypedData(td);
  return td;
}

/** Whether `safe` has signed `hash` on chain (false too when it has no fallback handler to ask). */
export async function isMessageSigned(client: PublicClient, safe: Address, hash: Hex): Promise<boolean> {
  try {
    return (await client.readContract({ address: safe, abi: erc1271Abi, functionName: 'isValidSignature', args: [hash, '0x'] })) === MAGIC;
  } catch {
    return false;
  }
}
