import { hashTypedData, pad, slice, type Address, type Hex, type PublicClient } from 'viem';
import { verifierAbi } from './abi.ts';
import { keyOwners, ownerAddress } from './create.ts';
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

/** The message the key signs: ownerDigest(owner, hash(KeyProof)), owner by default the key's current owner address. */
export function keyProofDigest(publicKey: Hex, owner: Address = ownerAddress(publicKey)): Hex {
  return ownerDigest(owner, hashTypedData(keyProofTypedData(publicKey)));
}

/** The verifier's key words: pkSeed = P ‖ 0^16, pkRoot = root ‖ 0^16. */
export function keyWords(publicKey: Hex): { pkSeed: Hex; pkRoot: Hex } {
  return { pkSeed: pad(slice(publicKey, 16, 32), { dir: 'right' }), pkRoot: pad(slice(publicKey, 0, 16), { dir: 'right' }) };
}

/**
 * eth_call to the (pure) verifier, so the owner need not be deployed. A proof bound to any of the key's owner addresses
 * counts (one made before the current owner factory binds the earlier owner). False on any failure.
 */
export async function verifyKeyProof(client: PublicClient, publicKey: Hex, signature: Hex): Promise<boolean> {
  const { pkSeed, pkRoot } = keyWords(publicKey);
  for (const owner of keyOwners(publicKey)) {
    try {
      const ok = await client.readContract({
        address: deployments.LeanSphincsLayeredAsm, abi: verifierAbi, functionName: 'verify', args: [pkSeed, pkRoot, keyProofDigest(publicKey, owner), signature],
      });
      if (ok) return true;
    } catch {
      // try the next owner address
    }
  }
  return false;
}

