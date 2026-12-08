import { deployments, safeAbi, type SealedSeedV2 } from '@safu/sdk';
import { createPublicClient, custom, decodeFunctionData, encodeFunctionResult, isAddressEqual, pad, zeroAddress, type Address, type Hex, type PublicClient } from 'viem';

/** A 1-of-n Safu Safe at `safe`, as the signing policy reads it. */
export function safuClient(safe: Address): PublicClient {
  const request = async ({ method, params }: { method: string; params?: unknown }) => {
    const p = params as [{ to: Address; data: Hex }, Hex];
    if (method === 'eth_getStorageAt') return pad(p[1] === pad('0x') ? deployments.Safu : zeroAddress);
    if (method !== 'eth_call' || !isAddressEqual(p[0].to, safe)) throw new Error(`unexpected ${method}`);
    const { functionName } = decodeFunctionData({ abi: safeAbi, data: p[0].data });
    if (functionName !== 'getThreshold') throw new Error(`unexpected call ${functionName}`);
    return encodeFunctionResult({ abi: safeAbi, functionName, result: 1n });
  };
  return createPublicClient({ transport: custom({ request }) }) as PublicClient;
}

/** The seed and password of the stored records below, sealed with 1,000 iterations. */
export const oldSeed = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
export const oldPassword = 'correct horse';

/** Version 2, as app 0.2.17 sealed it (its KeyProof aside): still the key. */
export const sealedV2: SealedSeedV2 = {
  v: 2, kdf: 'PBKDF2-SHA256', iterations: 1000, salt: '5haa7DL+CAcSh1C+2st1SA==', iv: 'L6P95b8vLUOBJCrE',
  ct: 'yd0rOgI1RBpIe0uSilYEMGcekqK9EKKCzazhGe+7R53iFc+Oz9xIMXrG84EIXvXO', publicKey: '0x1b4018df89fcd1e863a1194597e633f4d78bcbabefb2a33996ece5eed2ffd527',
  legacyPublicKey: '0xc0aa80527590e38b07b72a6c6806558e3e97b8c0c732d98eafb31e7e1bfab698',
};

/** Version 1, as apps before 0.2.17 stored it: no longer a key. */
export const v1Record = {
  v: 1, kdf: 'PBKDF2-SHA256', iterations: 1000, salt: 'jwb1tugXAJU308tCkMsBkQ==', iv: 'RNii7U7nFy8OUWEO',
  ct: 'dwsQfF+5dJCdKx1UShKhInuBf6BI2lPBRRxAwogSJ5KECrBxqzSCbnRZJqw0IZFi', publicKey: '0xc0aa80527590e38b07b72a6c6806558e3e97b8c0c732d98eafb31e7e1bfab698',
  proof: `0x${'11'.repeat(7740)}`,
};
