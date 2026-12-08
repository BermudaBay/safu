import { earlierDeployments, legacySafuOwnerAbi, safeAbi, safuVersion, type SealedSeedV1 } from '@safu/sdk';
import {
  createPublicClient, custom, decodeFunctionData, encodeFunctionResult, getAddress, isAddressEqual, pad, slice, zeroAddress, type Address, type Hex, type PublicClient,
} from 'viem';

export function safeClient({ safe, singleton, owners, legacyKeys = new Map() }: {
  safe: Address; singleton: Address; owners: Address[]; legacyKeys?: Map<Address, Hex>;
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
    const key = legacyKeys.get(getAddress(to));
    if (key) {
      const { functionName } = decodeFunctionData({ abi: legacySafuOwnerAbi, data });
      if (functionName === 'PK_ROOT') return pad(slice(key, 0, 16), { dir: 'right' });
      if (functionName === 'PK_SEED') return pad(slice(key, 16, 32), { dir: 'right' });
      return '0x';
    }
    if (!isAddressEqual(to, safe)) return '0x';
    const { functionName } = decodeFunctionData({ abi: safeAbi, data });
    if (!(functionName in results)) throw new Error(`unexpected call ${functionName}`);
    return encodeFunctionResult({ abi: safeAbi, functionName, result: results[functionName] } as never);
  };
  return createPublicClient({ transport: custom({ request }) }) as PublicClient;
}

export const v1Seed = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
export const v1Password = 'correct horse';
export const v1Record: SealedSeedV1 & { proof: Hex } = {
  v: 1, kdf: 'PBKDF2-SHA256', iterations: 1000, salt: 'jwb1tugXAJU308tCkMsBkQ==', iv: 'RNii7U7nFy8OUWEO',
  ct: 'dwsQfF+5dJCdKx1UShKhInuBf6BI2lPBRRxAwogSJ5KECrBxqzSCbnRZJqw0IZFi', publicKey: '0xc0aa80527590e38b07b72a6c6806558e3e97b8c0c732d98eafb31e7e1bfab698',
  proof: `0x${'11'.repeat(7740)}`,
};

export async function sealV1(seed: Uint8Array<ArrayBuffer>, publicKey: Hex, password: string): Promise<SealedSeedV1 & { proof: Hex }> {
  const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 1000 }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const additionalData = new TextEncoder().encode(`safu/leansphincs-seed/v1:${publicKey}`);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, seed));
  return { v: 1, kdf: 'PBKDF2-SHA256', iterations: 1000, salt: b64(salt), iv: b64(iv), ct: b64(ct), publicKey, proof: `0x${'11'.repeat(7740)}` };
}
