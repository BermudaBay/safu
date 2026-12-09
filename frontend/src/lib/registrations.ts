import { keyOwnerOf, keyOwners, type AccountKeys, type Api, type Registration, type SafeInfo } from '@safu/sdk';
import type { Address, Hex } from 'viem';
import type { PqAccount, SignRegistrationRequest } from '../platform.ts';
import { sameHex } from './utils.ts';

export type UpgradeOwner = { address: Address; status: 'you' | 'registered'; key: Hex } | { address: Address; status: 'waiting' };

/** Every owner address of the account: its n18 key's under Safu 2.0.6's factory, its n16 key's under Safu 2.0.5's. */
export function accountOwners(keys: AccountKeys): Address[] {
  return [...keyOwners(keys.publicKey, 'n18'), ...keyOwners(keys.legacyPublicKey, 'n16')];
}

/** A Safe whose owners move to other keys with migrate: ECDSA owners to leanSPHINCS keys, or a Safu 2.0.5 Safe's owners to their n18 keys. */
export function changesKeys(info: Pick<SafeInfo, 'isPQ' | 'rekey'>): boolean {
  return !info.isPQ || info.rekey;
}

/** Each current owner of a rekey (Safu 2.0.5) Safe and the n18 key it moves to: the account's own for its owner, else that of the owner's verified registration. */
export function upgradeOwners(info: Pick<SafeInfo, 'singleton' | 'owners'>, registrations: readonly Registration[], keys?: AccountKeys | null): UpgradeOwner[] {
  const mine = keys ? keyOwnerOf(info, keys) : undefined;
  return info.owners.map(({ address }): UpgradeOwner => {
    if (keys && sameHex(address, mine)) return { address, status: 'you', key: keys.publicKey };
    const r = registrations.find((x) => sameHex(x.signer, address));
    return r ? { address, status: 'registered', key: r.publicKey } : { address, status: 'waiting' };
  });
}

/** The keys a migrate of a Safe that changes keys may install (lowercase key to its owner): verified registrations on an ECDSA Safe, the owners' new keys on a rekey Safe. */
export function attestedKeys(info: Pick<SafeInfo, 'isPQ' | 'singleton' | 'owners'>, registrations: readonly Registration[], keys?: AccountKeys | null): Map<string, Address> {
  const pairs = info.isPQ
    ? upgradeOwners(info, registrations, keys).flatMap((o) => (o.status === 'waiting' ? [] : [[o.key, o.address] as const]))
    : registrations.map((r) => [r.publicKey, r.signer] as const);
  return new Map(pairs.map(([key, owner]) => [key.toLowerCase(), owner]));
}

/** Whether a verified registration of the Safe links the account's n18 key to the account's owner in it. */
export function keyRegistered(info: Pick<SafeInfo, 'singleton' | 'owners'>, registrations: readonly Registration[], keys: AccountKeys): boolean {
  const mine = keyOwnerOf(info, keys);
  return !!mine && registrations.some((r) => sameHex(r.signer, mine) && sameHex(r.publicKey, keys.publicKey));
}

/** Registers the account's n18 key with a rekey Safe it owns and publishes it, true once published; signs at most once per chain, Safe and key, and asks again only after a refused signature. */
export function keyRegistrar(api: Pick<Api, 'putKey' | 'putRegistration'>, sign: (req: SignRegistrationRequest) => Promise<Registration>) {
  let busy = false;
  const signed = new Set<string>();
  return async (chainId: number, info: Pick<SafeInfo, 'address' | 'rekey' | 'singleton' | 'owners'>, registrations: readonly Registration[], account: PqAccount): Promise<boolean> => {
    const id = `${chainId}:${info.address}:${account.publicKey}`.toLowerCase();
    if (busy || signed.has(id) || !info.rekey || !keyOwnerOf(info, account) || keyRegistered(info, registrations, account)) return false;
    busy = true;
    try {
      const reg = await sign({ chainId, safe: info.address });
      signed.add(id);
      await api.putKey(account.publicKey, account.proof);
      await api.putRegistration(chainId, reg);
      return true;
    } catch {
      return false;
    } finally {
      busy = false;
    }
  };
}
