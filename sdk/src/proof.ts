import { hashTypedData, type Hex, type PublicClient } from 'viem';
import { verifierAbi } from './abi.ts';
import { ownerAddress } from './create.ts';
import { deployments } from './deployments.ts';
import { ownerDigest } from './safe.ts';

/** Proof of key possession: EIP-712 KeyProof(bytes32 publicKey), not bound to a chain. */
export function keyProofTypedData(publicKey: Hex) {
  return {
    domain: { name: 'safu', version: '1' },
    types: { KeyProof: [{ name: 'publicKey', type: 'bytes32' }] },
    primaryType: 'KeyProof',
    message: { publicKey },
  } as const;
}

/** The message the key signs: ownerDigest(its current owner, hash(KeyProof)). */
export function keyProofDigest(publicKey: Hex): Hex {
  return ownerDigest(ownerAddress(publicKey), hashTypedData(keyProofTypedData(publicKey)));
}

/** eth_call to the current (pure) verifier, so the owner need not be deployed: whether `signature` is the key's KeyProof. False on any failure. */
export async function verifyKeyProof(client: PublicClient, publicKey: Hex, signature: Hex): Promise<boolean> {
  try {
    return await client.readContract({
      address: deployments.LeanSphincsVerifier, abi: verifierAbi, functionName: 'verify', args: [publicKey, keyProofDigest(publicKey), signature],
    });
  } catch {
    return false;
  }
}
