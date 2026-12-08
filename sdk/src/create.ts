import {
  bytesToBigInt, concat, encodeAbiParameters, encodeFunctionData, encodePacked, getContractAddress, keccak256, pad, zeroAddress, zeroHash,
  type Address, type Hex,
} from 'viem';
import { migrationAbi, proxyFactoryAbi, safeAbi } from './abi.ts';
import { creationCode, deployments } from './deployments.ts';
import { checkOwners } from './txs.ts';

/** The SafuOwner address of a public key (CREATE2 by SafuOwnerFactory, salt 0, with LeanSphincsVerifier), deployed or not. */
export function ownerAddress(publicKey: Hex): Address {
  return getContractAddress({
    opcode: 'CREATE2',
    from: deployments.SafuOwnerFactory,
    salt: zeroHash,
    bytecode: concat([creationCode.SafuOwner, encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [deployments.LeanSphincsVerifier, publicKey])]),
  });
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
