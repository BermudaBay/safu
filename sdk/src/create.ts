import {
  bytesToBigInt, concat, encodeAbiParameters, encodeFunctionData, encodePacked, getContractAddress, keccak256, pad, zeroAddress, zeroHash,
  type Address, type Hex,
} from 'viem';
import { migrationAbi, proxyFactoryAbi, safeAbi } from './abi.ts';
import { creationCode, deployments, earlierDeployments } from './deployments.ts';
import { checkOwners } from './txs.ts';

/** Each owner factory with the verifier its owners call: the current one, then the ones Safes on earlier deployments keep until they migrate. */
const factoryVerifiers: readonly { factory: Address; verifier: Address }[] = [
  { factory: deployments.SafuOwnerFactory, verifier: deployments.LeanSphincsLayeredAsm },
  ...earlierDeployments.map((d) => ({ factory: d.factory, verifier: d.verifier })),
].filter((f, i, all) => all.findIndex((g) => g.factory.toLowerCase() === f.factory.toLowerCase()) === i);

/** The owner factories, the current one first. */
export const ownerFactories: readonly Address[] = factoryVerifiers.map((f) => f.factory);

/** The SafuOwner address of a public key under `factory` (CREATE2, salt 0, with that factory's verifier), deployed or not. */
export function ownerAddress(publicKey: Hex, factory: Address = deployments.SafuOwnerFactory): Address {
  const verifier = factoryVerifiers.find((f) => f.factory.toLowerCase() === factory.toLowerCase())?.verifier;
  if (!verifier) throw new Error(`Unknown owner factory ${factory}`);
  return getContractAddress({
    opcode: 'CREATE2',
    from: factory,
    salt: zeroHash,
    bytecode: concat([creationCode.SafuOwner, encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [verifier, publicKey])]),
  });
}

/** The key's owner address under every owner factory, the current one first. */
export function keyOwners(publicKey: Hex): Address[] {
  return ownerFactories.map((f) => ownerAddress(publicKey, f));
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
