import {
  bytesToBigInt, concat, encodeAbiParameters, encodeFunctionData, encodePacked, getContractAddress, isAddressEqual, isHex, keccak256, pad, size, slice,
  zeroAddress, zeroHash, type Address, type Hex,
} from 'viem';
import { migrationAbi, proxyFactoryAbi, safeAbi } from './abi.ts';
import { creationCode, deployments, earlierDeployments, safuScheme } from './deployments.ts';
import { schemeKey, type AccountKeys } from './keys.ts';
import { SCHEMES, type Scheme } from './lean-sphincs.ts';
import { checkOwners } from './txs.ts';

type OwnerFactory = { factory: Address; verifier: Address; scheme: Scheme; ownerCreationCode: Hex };

/** Each owner factory with its owners' verifier, scheme and creation code: the current one, then the ones Safes on earlier deployments keep until they migrate. */
const factories: readonly OwnerFactory[] = ([
  { factory: deployments.SafuOwnerFactory, verifier: deployments.LeanSphincsVerifier, scheme: safuScheme, ownerCreationCode: creationCode.SafuOwner },
  ...earlierDeployments.map((d) => ({ factory: d.factory, verifier: d.verifier, scheme: d.scheme, ownerCreationCode: creationCode.SafuOwnerN16 })),
] satisfies OwnerFactory[]).filter((f, i, all) => all.findIndex((g) => isAddressEqual(g.factory, f.factory)) === i);

function factoryOf(factory: Address) {
  const f = factories.find((g) => isAddressEqual(g.factory, factory));
  if (!f) throw new Error(`Unknown owner factory ${factory}`);
  return f;
}

/** The owner factories, the current one first. */
export const ownerFactories: readonly Address[] = factories.map((f) => f.factory);

/** The scheme of the keys that own through `factory`'s owners. */
export function factoryScheme(factory: Address): Scheme {
  return factoryOf(factory).scheme;
}

/** The SafuOwner constructor arguments after the verifier: (bytes18 PK.seed, bytes18 PK.root) for n18, (bytes32 publicKey) for n16. */
function ownerArgs(verifier: Address, publicKey: Hex, scheme: Scheme): Hex {
  if (!isHex(publicKey) || size(publicKey) !== SCHEMES[scheme].publicKeyLength) throw new Error(`not an ${scheme} public key: ${publicKey}`);
  return scheme === 'n16'
    ? encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [verifier, publicKey])
    : encodeAbiParameters([{ type: 'address' }, { type: 'bytes18' }, { type: 'bytes18' }], [verifier, slice(publicKey, 0, 18), slice(publicKey, 18)]);
}

/** The SafuOwner address of a public key under `factory` (CREATE2, salt 0, with that factory's SafuOwner and verifier), deployed or not. */
export function ownerAddress(publicKey: Hex, factory: Address = deployments.SafuOwnerFactory): Address {
  const { verifier, scheme, ownerCreationCode } = factoryOf(factory);
  return getContractAddress({
    opcode: 'CREATE2',
    from: factory,
    salt: zeroHash,
    bytecode: concat([ownerCreationCode, ownerArgs(verifier, publicKey, scheme)]),
  });
}

/** The key's owner address under every owner factory of `scheme`, the current factory first. */
export function keyOwners(publicKey: Hex, scheme: Scheme): Address[] {
  return factories.filter((f) => f.scheme === scheme).map((f) => ownerAddress(publicKey, f.factory));
}

/** The account key that signs as `owner` and its scheme: the n18 key for its current owner, the n16 key for its Safu 2.0.5 owner, else undefined. */
export function ownerKey(owner: Address, keys: AccountKeys): { scheme: Scheme; publicKey: Hex } | undefined {
  for (const { factory, scheme } of factories) {
    const publicKey = schemeKey(keys, scheme);
    if (isAddressEqual(ownerAddress(publicKey, factory), owner)) return { scheme, publicKey };
  }
  return undefined;
}

/** A new Safu (official Safe v1.5.0 proxy factory call, sent and paid by the user's wallet). Owners are deployed during setup. */
export function buildCreateSafe({ publicKeys, threshold, saltNonce = randomSaltNonce() }: { publicKeys: Hex[]; threshold: number; saltNonce?: bigint }) {
  checkOwners(publicKeys, threshold);
  const owners = publicKeys.map((k) => ownerAddress(k));
  const initializer = encodeFunctionData({
    abi: safeAbi,
    functionName: 'setup',
    args: [
      owners, BigInt(threshold), deployments.SafuMigration,
      encodeFunctionData({ abi: migrationAbi, functionName: 'deployOwners', args: [publicKeys] }),
      deployments.CompatibilityFallbackHandler, zeroAddress, 0n, zeroAddress,
    ],
  });
  const safe = getContractAddress({
    opcode: 'CREATE2',
    from: deployments.SafeProxyFactory,
    salt: keccak256(encodePacked(['bytes32', 'uint256'], [keccak256(initializer), saltNonce])),
    bytecode: concat([creationCode.SafeProxy, pad(deployments.Safu)]),
  });
  const data = encodeFunctionData({ abi: proxyFactoryAbi, functionName: 'createProxyWithNonce', args: [deployments.Safu, initializer, saltNonce] });
  return { to: deployments.SafeProxyFactory, data, safe, owners, saltNonce };
}

function randomSaltNonce(): bigint {
  return bytesToBigInt(crypto.getRandomValues(new Uint8Array(32)));
}
