import { hashTypedData, isAddressEqual, isHex, recoverTypedDataAddress, size, type Address, type Hex, type PublicClient } from 'viem';
import type { Registration } from './api.ts';
import type { Call } from './safe.ts';
import { editOwners } from './txs.ts';

/** Legacy Safe 1.3.0 / 1.4.1 / 1.5.0 -> Safu, signed by the current ECDSA owners. Only use proven keys. */
export function buildMigrationTx({ publicKeys, threshold }: { safe?: Address; publicKeys: Hex[]; threshold: number }): Call {
  return editOwners(publicKeys, threshold);
}

/** EIP-712 attestation by a current owner of `safe` that `publicKey` is theirs: an ECDSA owner signs it, a PQ owner's key signs ownerDigest(owner, its hash). */
export function registrationTypedData({ chainId, safe, publicKey }: { chainId: number; safe: Address; publicKey: Hex }) {
  return {
    domain: { name: 'safu', version: '1', chainId },
    types: { PQOwnerRegistration: [{ name: 'safe', type: 'address' }, { name: 'publicKey', type: 'bytes32' }] },
    primaryType: 'PQOwnerRegistration',
    message: { safe, publicKey },
  } as const;
}

/** The EIP-712 hash of a registration. */
export function registrationHash(args: { chainId: number; safe: Address; publicKey: Hex }): Hex {
  return hashTypedData(registrationTypedData(args));
}

/** Whether `reg` is a PQOwnerRegistration of its key for `safe` on `chainId`, signed by `reg.signer`, one of `owners`.
 *  Recovers EOA signatures locally; with `client`, contract owners (SafuOwners of either scheme) are checked through ERC-1271 / ERC-6492. */
export async function verifyRegistration({ chainId, safe, owners, reg, client }: {
  chainId: number; safe: Address; owners: readonly Address[]; reg: Registration; client?: PublicClient;
}): Promise<boolean> {
  if (!isAddressEqual(reg.safe, safe) || !owners.some((o) => isAddressEqual(o, reg.signer))) return false;
  if (!isHex(reg.publicKey) || size(reg.publicKey) !== 32 || !isHex(reg.signature)) return false;
  const typed = registrationTypedData({ chainId, safe, publicKey: reg.publicKey });
  try {
    if (size(reg.signature) === 65 && isAddressEqual(await recoverTypedDataAddress({ ...typed, signature: reg.signature }), reg.signer)) return true;
  } catch {
    // not a recoverable ECDSA signature
  }
  return client ? client.verifyTypedData({ address: reg.signer, ...typed, signature: reg.signature }).catch(() => false) : false;
}
