import { hashTypedData, type Hex, type PublicClient } from 'viem';
import { verifierAbi } from './abi.ts';
import { ownerAddress } from './create.ts';
import { deployments } from './deployments.ts';
import { verifierArgs } from './lean-sphincs.ts';
import { ownerDigest } from './safe.ts';

/** Proof of key possession: EIP-712 KeyProof(bytes publicKey) of a 36-byte n18 key, not bound to a chain. */
export function keyProofTypedData(publicKey: Hex) {
  return {
    domain: { name: 'safu', version: '1' },
    types: { KeyProof: [{ name: 'publicKey', type: 'bytes' }] },
    primaryType: 'KeyProof',
    message: { publicKey },
  } as const;
}

/** The 36-byte message the key signs: ownerDigest(its SafuOwner, hash(KeyProof)). */
export function keyProofDigest(publicKey: Hex): Hex {
  return ownerDigest(ownerAddress(publicKey), hashTypedData(keyProofTypedData(publicKey)));
}

/** eth_call to the (pure) LeanSphincsVerifier, so the owner need not be deployed: whether `signature` is the key's KeyProof. False on any failure. */
export async function verifyKeyProof(client: PublicClient, publicKey: Hex, signature: Hex): Promise<boolean> {
  try {
    return await client.readContract({
      address: deployments.LeanSphincsVerifier, abi: verifierAbi, functionName: 'verify', args: verifierArgs(publicKey, keyProofDigest(publicKey), signature),
    });
  } catch {
    return false;
  }
}
