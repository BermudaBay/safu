import { earlierDeployments, safeAbi, safuOwnerAbiN16, safuVersion, type SealedSeedV2, type SealedSeedV3 } from '@safu/sdk';
import { createPublicClient, custom, decodeFunctionData, encodeFunctionResult, getAddress, isAddressEqual, pad, zeroAddress, type Address, type Hex, type PublicClient } from 'viem';

/**
 * A 1-of-n Safe at `safe` on `singleton`, as the signing policy and getSafe read it; `n16Keys` are the n16 keys of its
 * Safu 2.0.5 owners, read from their SafuOwner.
 */
export function safeClient({ safe, singleton, owners, n16Keys = new Map() }: {
  safe: Address; singleton: Address; owners: Address[]; n16Keys?: Map<Address, Hex>;
}): PublicClient {
  const version = earlierDeployments.find((d) => isAddressEqual(d.singleton, singleton))?.version ?? safuVersion;
  const results: Record<string, unknown> = {
    VERSION: version, getOwners: owners, getThreshold: 1n, nonce: 0n,
    getModulesPaginated: [[], '0x0000000000000000000000000000000000000001'], getGuards: [], getModuleGuards: [],
  };
  const request = async ({ method, params }: { method: string; params?: unknown }) => {
    const p = params as [{ to: Address; data: Hex }, Hex];
    if (method === 'eth_getStorageAt') return pad(p[1] === pad('0x') ? singleton : zeroAddress);
    if (method === 'eth_getBalance') return '0x0';
    if (method !== 'eth_call') throw new Error(`unexpected ${method}`);
    const { to, data } = p[0];
    const key = n16Keys.get(getAddress(to));
    if (key) {
      const { functionName } = decodeFunctionData({ abi: safuOwnerAbiN16, data });
      return functionName === 'PUBLIC_KEY' ? key : '0x';
    }
    if (!isAddressEqual(to, safe)) return '0x';
    const { functionName } = decodeFunctionData({ abi: safeAbi, data });
    if (!(functionName in results)) throw new Error(`unexpected call ${functionName}`);
    return encodeFunctionResult({ abi: safeAbi, functionName, result: results[functionName] } as never);
  };
  return createPublicClient({ transport: custom({ request }) }) as PublicClient;
}

/** The seed and password of the stored records below, sealed with 1,000 iterations. */
export const oldSeed = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
export const oldPassword = 'correct horse';

/** Version 3, as the app for Safu 2.0.5 sealed it (its KeyProof aside): the n16 key only. */
export const sealedV3: SealedSeedV3 = {
  v: 3, kdf: 'PBKDF2-SHA256', iterations: 1000, salt: 'Klk0ah9nP5OLy6ym5JbHng==', iv: 'eoTD5Tjj8S5XCR+d',
  ct: 'dAUdCYDn/SGBMaamYzKYBiDcT0l/T76ZcDd7jqwW+ic5uzKyaUkDGXhIvTC2WfYj', publicKey: '0x1b4018df89fcd1e863a1194597e633f4d78bcbabefb2a33996ece5eed2ffd527',
};

/** Version 2, as app 0.2.17 sealed it (its KeyProof aside): the n16 key and an EthLib key. */
export const sealedV2: SealedSeedV2 = {
  v: 2, kdf: 'PBKDF2-SHA256', iterations: 1000, salt: '5haa7DL+CAcSh1C+2st1SA==', iv: 'L6P95b8vLUOBJCrE',
  ct: 'yd0rOgI1RBpIe0uSilYEMGcekqK9EKKCzazhGe+7R53iFc+Oz9xIMXrG84EIXvXO', publicKey: '0x1b4018df89fcd1e863a1194597e633f4d78bcbabefb2a33996ece5eed2ffd527',
  legacyPublicKey: '0xc0aa80527590e38b07b72a6c6806558e3e97b8c0c732d98eafb31e7e1bfab698',
};

/** An n16 KeyProof's length: what a record sealed by an earlier app carries. */
export const n16Proof: Hex = `0x${'11'.repeat(7740)}`;

/** Version 1, as apps before 0.2.17 stored it: no longer a key. */
export const v1Record = {
  v: 1, kdf: 'PBKDF2-SHA256', iterations: 1000, salt: 'jwb1tugXAJU308tCkMsBkQ==', iv: 'RNii7U7nFy8OUWEO',
  ct: 'dwsQfF+5dJCdKx1UShKhInuBf6BI2lPBRRxAwogSJ5KECrBxqzSCbnRZJqw0IZFi', publicKey: '0xc0aa80527590e38b07b72a6c6806558e3e97b8c0c732d98eafb31e7e1bfab698',
  proof: n16Proof,
};

/** A version 3 record as the app for Safu 2.0.5 sealed it, binding `publicKey` whether or not it is the seed's n16 key. */
export async function sealV3(seed: Uint8Array<ArrayBuffer>, publicKey: Hex, password: string): Promise<SealedSeedV3 & { proof: Hex }> {
  const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 1000 }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const additionalData = new TextEncoder().encode(`safu/leansphincs-seed/v3:${publicKey}`);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, seed));
  return { v: 3, kdf: 'PBKDF2-SHA256', iterations: 1000, salt: b64(salt), iv: b64(iv), ct: b64(ct), publicKey, proof: n16Proof };
}
