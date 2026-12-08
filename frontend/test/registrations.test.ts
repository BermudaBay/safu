import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deployments, earlierDeployments, keyOwnerOf, ownerAddress, type Registration } from '@safu/sdk';
import type { Address } from 'viem';
import { accountOwners, attestedKeys, changesKeys, keyRegistered, keyRegistrar, upgradeOwners } from '../src/lib/registrations.ts';
import type { PqAccount, SignRegistrationRequest } from '../src/platform.ts';

const k = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as const;
const keys = { publicKey: k(1), legacyPublicKey: k(2) };
const account: PqAccount = { ...keys, owner: ownerAddress(keys.publicKey), proof: '0x01' };
const SAFU_204 = earlierDeployments.find((d) => d.version === '2.0.4')!;
const safe: Address = '0x1111111111111111111111111111111111111111';
const mine = ownerAddress(keys.legacyPublicKey, SAFU_204.factory);
const b = ownerAddress(k(3), SAFU_204.factory);
const c = ownerAddress(k(4), SAFU_204.factory);
const info = {
  address: safe, isPQ: true, rekey: true, singleton: SAFU_204.singleton,
  owners: [{ address: mine, publicKey: keys.legacyPublicKey }, { address: b, publicKey: k(3) }, { address: c, publicKey: k(4) }],
};
const regB: Registration = { safe, publicKey: k(13), signer: b, signature: '0x' };
const regMine: Registration = { safe, publicKey: keys.publicKey, signer: mine, signature: '0x02' };

function backend(fail = () => false) {
  const calls: unknown[][] = [];
  return {
    calls,
    putKey: async (publicKey: `0x${string}`, proof: `0x${string}`) => (calls.push(['putKey', publicKey, proof]), { proven: true }),
    putRegistration: async (chainId: number, reg: Registration) => {
      calls.push(['putRegistration', chainId, reg]);
      if (fail()) throw new Error('backend down');
      return reg;
    },
  };
}

test('accountOwners: the current key under the current factory, the legacy key under every earlier one', () => {
  const owners = accountOwners(keys);
  assert.equal(owners[0], ownerAddress(keys.publicKey, deployments.SafuOwnerFactory));
  assert.ok(owners.includes(mine));
  assert.equal(owners.length, 1 + new Set(earlierDeployments.map((d) => d.factory)).size);
  assert.ok(!owners.includes(ownerAddress(keys.publicKey, SAFU_204.factory)));
  assert.ok(!owners.includes(ownerAddress(keys.legacyPublicKey, deployments.SafuOwnerFactory)));
});

test('changesKeys: ECDSA Safes and rekey Safes, not Safu Safes on the current keys', () => {
  assert.equal(changesKeys({ isPQ: false, rekey: false }), true);
  assert.equal(changesKeys({ isPQ: true, rekey: true }), true);
  assert.equal(changesKeys({ isPQ: true, rekey: false }), false);
});

test('upgradeOwners: you, registered and waiting, in owner order', () => {
  assert.equal(keyOwnerOf(info, keys), mine);
  assert.deepEqual(upgradeOwners(info, [regB], keys), [
    { address: mine, status: 'you', key: keys.publicKey },
    { address: b, status: 'registered', key: k(13) },
    { address: c, status: 'waiting' },
  ]);
  assert.deepEqual(upgradeOwners(info, [], null).map((o) => o.status), ['waiting', 'waiting', 'waiting']);
  assert.deepEqual(upgradeOwners(info, [{ ...regB, signer: c }], keys).map((o) => o.status), ['you', 'waiting', 'registered']);
});

test('attestedKeys: the owners\' new keys on a rekey Safe, verified registrations on an ECDSA Safe, never a legacy key', () => {
  assert.deepEqual([...attestedKeys(info, [regB], keys)], [[keys.publicKey, mine], [k(13), b]]);
  assert.deepEqual([...attestedKeys(info, [regB], null)], [[k(13), b]]);
  assert.deepEqual([...attestedKeys({ ...info, isPQ: false }, [regB], keys)], [[k(13), b]]);
  const attested = attestedKeys(info, [regB], keys);
  for (const o of info.owners) assert.equal(attested.has(o.publicKey), false);
});

test('keyRegistered: only the account\'s current key, registered by the account\'s owner in the Safe', () => {
  assert.equal(keyRegistered(info, [regB], keys), false);
  assert.equal(keyRegistered(info, [regMine], keys), true);
  assert.equal(keyRegistered(info, [{ ...regMine, signer: b }], keys), false);
  assert.equal(keyRegistered(info, [{ ...regMine, publicKey: k(9) }], keys), false);
  assert.equal(keyRegistered({ ...info, owners: info.owners.slice(1) }, [regMine], keys), false);
});

test('keyRegistrar registers and publishes only the account\'s own key, for a rekey Safe it owns, once per chain, Safe and key', async () => {
  const api = backend();
  const signed: SignRegistrationRequest[] = [];
  const register = keyRegistrar(api, async (req) => (signed.push(req), regMine));
  assert.equal(await register(100, { ...info, rekey: false }, [], account), false);
  assert.equal(await register(100, { ...info, owners: info.owners.slice(1) }, [], account), false);
  assert.equal(await register(100, info, [regMine], account), false);
  assert.deepEqual(signed, []);
  assert.equal(await register(100, info, [regB], account), true);
  assert.deepEqual(signed, [{ chainId: 100, safe }]);
  assert.deepEqual(api.calls, [['putKey', keys.publicKey, '0x01'], ['putRegistration', 100, regMine]]);
  assert.equal(await register(100, info, [regB], account), false);
  assert.equal(signed.length, 1);
  assert.equal(await register(1, info, [regB], account), true);
  const other: Address = '0x2222222222222222222222222222222222222222';
  assert.equal(await register(100, { ...info, address: other }, [regB], account), true);
  assert.deepEqual(signed, [{ chainId: 100, safe }, { chainId: 1, safe }, { chainId: 100, safe: other }]);
});

test('keyRegistrar asks again after a refused signature, and never signs twice when publishing fails', async () => {
  let refuse = true;
  let signs = 0;
  const api = backend(() => true);
  const register = keyRegistrar(api, async () => {
    signs++;
    if (refuse) throw new Error('Key locked');
    return regMine;
  });
  assert.equal(await register(100, info, [], account), false);
  assert.equal(await register(100, info, [], account), false);
  assert.equal(signs, 2);
  assert.deepEqual(api.calls, []);
  refuse = false;
  assert.equal(await register(100, info, [], account), false);
  assert.equal(await register(100, info, [], account), false);
  assert.equal(signs, 3);
  assert.equal(api.calls.length, 2);
});

test('keyRegistrar signs one registration at a time', async () => {
  const pending: (() => void)[] = [];
  let signs = 0;
  const register = keyRegistrar(backend(), () => {
    signs++;
    return new Promise<Registration>((resolve) => pending.push(() => resolve(regMine)));
  });
  const both = Promise.all([register(100, info, [], account), register(100, info, [], account)]);
  for (const release of pending) release();
  assert.deepEqual(await both, [true, false]);
  assert.equal(signs, 1);
});
