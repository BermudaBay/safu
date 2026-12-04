import { hashTypedData, pad, slice, type Hex, type PublicClient } from 'viem';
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

/** The message the key signs: ownerDigest(ownerAddress(publicKey), hash(KeyProof)). */
export function keyProofDigest(publicKey: Hex): Hex {
  return ownerDigest(ownerAddress(publicKey), hashTypedData(keyProofTypedData(publicKey)));
}

/** The verifier's key words: pkSeed = P ‖ 0^16, pkRoot = root ‖ 0^16. */
export function keyWords(publicKey: Hex): { pkSeed: Hex; pkRoot: Hex } {
  return { pkSeed: pad(slice(publicKey, 16, 32), { dir: 'right' }), pkRoot: pad(slice(publicKey, 0, 16), { dir: 'right' }) };
}

/** eth_call to the (pure) verifier, so the owner need not be deployed. False on any failure. */
export async function verifyKeyProof(client: PublicClient, publicKey: Hex, signature: Hex): Promise<boolean> {
  const { pkSeed, pkRoot } = keyWords(publicKey);
  try {
    return await client.readContract({
      address: deployments.LeanSphincsLayeredAsm, abi: verifierAbi, functionName: 'verify', args: [pkSeed, pkRoot, keyProofDigest(publicKey), signature],
    });
  } catch {
    return false;
  }
}

