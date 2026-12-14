import {
  AbiDecodingDataSizeTooSmallError, BaseError, concat, ContractFunctionRevertedError, ContractFunctionZeroDataError, decodeAbiParameters, decodeFunctionData,
  decodeFunctionResult, encodeAbiParameters, encodeFunctionData, encodePacked, getAddress, hashTypedData, hexToBigInt,
  hexToNumber, isAddressEqual, keccak256, pad, parseAbi, size, slice, toHex, zeroAddress, type Address, type Hex, type PublicClient,
} from 'viem';
import { erc20Abi, migrationAbi, multiSendAbi, ownerFactoryAbi, ownerFactoryAbiN16, safeAbi, signMessageLibAbi, safuOwnerAbi, safuOwnerAbiN16 } from './abi.ts';
import { factoryScheme, keyOwners, ownerAddress } from './create.ts';
import { deployments, earlierDeployments, safuScheme } from './deployments.ts';
import { decodeDowngrade, SAFE_MIGRATION } from './downgrade.ts';
import { schemeKey, type AccountKeys } from './keys.ts';
import { SCHEMES, type Scheme } from './lean-sphincs.ts';
import { feeTransfers, hasRelayFees, maxGasRefund, relayBaseGas, type Fee, type RelayInfo } from './relay.ts';
import { checkOwners } from './txs.ts';

export type Operation = 0 | 1;

/** The earlier PQ deployment a singleton belongs to, whose Safes move to Safu with migrate, else undefined. */
export function earlierDeployment(singleton: Address) {
  return earlierDeployments.find((d) => isAddressEqual(singleton, d.singleton));
}

/** The owner factory a PQ singleton checks signers against: an earlier deployment's own, else the current one. */
export function ownerFactory(singleton: Address): Address {
  return earlierDeployment(singleton)?.factory ?? deployments.SafuOwnerFactory;
}

/** The scheme of the keys that sign for a Safe on `singleton`: its owner factory's. */
export function singletonScheme(singleton: Address): Scheme {
  return factoryScheme(ownerFactory(singleton));
}

/** A PQ singleton: Safu, or one of an earlier deployment. */
export function isPQSingleton(singleton: Address): boolean {
  return isAddressEqual(singleton, deployments.Safu) || !!earlierDeployment(singleton);
}

/** A singleton of an earlier deployment whose owners use another scheme than Safu's, so its owners move to Safu with new keys. */
export function isRekeySingleton(singleton: Address): boolean {
  const earlier = earlierDeployment(singleton);
  return !!earlier && factoryScheme(earlier.factory) !== safuScheme;
}
export type Call = { to: Address; value: bigint; data: Hex; operation: Operation };
export type SafeTx = Call & {
  safeTxGas: bigint; baseGas: bigint; gasPrice: bigint; gasToken: Address; refundReceiver: Address; nonce: bigint;
};
export type OwnerSignature = { owner: Address; signature: Hex };

export const MAX_THRESHOLD = 12;
/** Most bytes of a tx the signing policy accepts (execTxBytes). At MAX_THRESHOLD a call without data takes 83,120 of
 *  them with n20 signatures, leaving about 48 KB for its data (about 36 KB with n16). */
export const MAX_TX_BYTES = 128 * 1024;
/** Most distinct call targets with data per tx (one getCode each). */
export const MAX_TARGETS = 64;
/** A relayed tx's gasPrice may be at most this many times the chain's current max fee. */
export const MAX_GAS_PRICE_FACTOR = 4n;
const SENTINEL = '0x0000000000000000000000000000000000000001';
/** The scheme with the shortest signatures (n20), for a size bound that holds before the Safe's scheme is known. */
const SHORTEST_SCHEME = (Object.keys(SCHEMES) as Scheme[]).reduce((a, b) => (SCHEMES[b].signatureLength < SCHEMES[a].signatureLength ? b : a));
const FALLBACK_HANDLER_SLOT = '0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5';
const GUARD_SLOT = '0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8';
const MODULE_GUARD_SLOT = '0xb104e0b93118902c651344349b610029d694cfdec91c589c91ebafbcd0289947';

/** A call as a Safe tx under the signing policy (no refunds). */
export function toSafeTx(call: Call, nonce: bigint): SafeTx {
  return { ...call, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: zeroAddress, refundReceiver: zeroAddress, nonce };
}

export const safeTxTypes = {
  SafeTx: [
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'data', type: 'bytes' },
    { name: 'operation', type: 'uint8' },
    { name: 'safeTxGas', type: 'uint256' },
    { name: 'baseGas', type: 'uint256' },
    { name: 'gasPrice', type: 'uint256' },
    { name: 'gasToken', type: 'address' },
    { name: 'refundReceiver', type: 'address' },
    { name: 'nonce', type: 'uint256' },
  ],
} as const;

/** EIP-712 SafeTx as Safe 1.3.0+ (domain: chainId, verifyingContract). */
export function safeTxTypedData({ chainId, safe, tx }: { chainId: number; safe: Address; tx: SafeTx }) {
  const { to, value, data, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver, nonce } = tx;
  // Odd-length hex would be left-padded when hashed, so the signed bytes would differ from the shown ones.
  if (!/^0x(?:[0-9a-fA-F]{2})*$/.test(data)) throw new TypeError('tx.data must be even-length hex');
  return {
    domain: { chainId, verifyingContract: safe },
    types: safeTxTypes,
    primaryType: 'SafeTx',
    message: { to, value, data, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver, nonce },
  } as const;
}

export function safeTxHash(args: { chainId: number; safe: Address; tx: SafeTx }): Hex {
  return hashTypedData(safeTxTypedData(args));
}

/** What a SafuOwner's key signs: keccak256(abi.encode(owner, hash)) left-padded with zeros to the scheme's message
 *  length, so bytes8(0) ‖ keccak256(…) for an n20 owner (40 bytes), the bare keccak256(…) for a Safu 2.0.5 n16 owner. */
export function ownerDigest(owner: Address, hash: Hex, scheme: Scheme = safuScheme): Hex {
  const digest = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [owner, hash]));
  return pad(digest, { size: SCHEMES[scheme].messageLength });
}

function sortByOwner(sigs: OwnerSignature[]): OwnerSignature[] {
  const sorted = [...sigs].sort((a, b) => (hexToBigInt(a.owner) < hexToBigInt(b.owner) ? -1 : 1));
  for (let i = 1; i < sorted.length; i++) {
    if (isAddressEqual(sorted[i - 1].owner, sorted[i].owner)) throw new Error(`duplicate signer ${sorted[i].owner}`);
  }
  return sorted;
}

/** v=0 contract signatures sorted by owner: {r = owner, s = offset, v = 0} each, then (uint256 length ‖ signature) each. */
export function packPqSignatures(sigs: OwnerSignature[]): Hex {
  const sorted = sortByOwner(sigs);
  let offset = 65 * sorted.length;
  const head: Hex[] = [];
  const tail: Hex[] = [];
  for (const { owner, signature } of sorted) {
    head.push(concat([pad(owner.toLowerCase() as Address), toHex(offset, { size: 32 }), '0x00']));
    tail.push(concat([toHex(size(signature), { size: 32 }), signature]));
    offset += 32 + size(signature);
  }
  return concat([...head, ...tail]);
}

/** 65-byte ECDSA (EIP-712) signatures sorted by owner, for ECDSA Safes (migration). */
export function packEcdsaSignatures(sigs: OwnerSignature[]): Hex {
  const sorted = sortByOwner(sigs);
  for (const s of sorted) if (size(s.signature) !== 65) throw new Error(`bad ECDSA signature for ${s.owner}`);
  return concat(sorted.map((s) => s.signature));
}

export function encodeExecTransaction(tx: SafeTx, signatures: Hex): Hex {
  return encodeFunctionData({
    abi: safeAbi,
    functionName: 'execTransaction',
    args: [tx.to, tx.value, tx.data, tx.operation, tx.safeTxGas, tx.baseGas, tx.gasPrice, tx.gasToken, tx.refundReceiver, signatures],
  });
}

/** Simulates execTransaction from the submitting wallet and returns the request with a 25% gas margin. */
const simulateHandlerAbi = parseAbi(['function simulate(address targetContract, bytes calldataPayload) returns (bytes response)']);
const simulateAccessorAbi = parseAbi(['function simulate(address to, uint256 value, bytes data, uint8 operation) returns (uint256, bool, bytes)']);

/**
 * The inner call as the Safe would run it now (SimulateTxAccessor through the fallback handler's `simulate`): its gas
 * and whether it succeeds. Throws when the Safe cannot simulate (no compatible fallback handler).
 */
export async function simulateCall(client: PublicClient, safe: Address, call: Call): Promise<{ gas: bigint; success: boolean }> {
  const payload = encodeFunctionData({ abi: simulateAccessorAbi, functionName: 'simulate', args: [call.to, call.value, call.data, call.operation] });
  const { data } = await client.call({
    to: safe,
    data: encodeFunctionData({ abi: simulateHandlerAbi, functionName: 'simulate', args: [deployments.SimulateTxAccessor, payload] }),
  });
  const response = decodeFunctionResult({ abi: simulateHandlerAbi, functionName: 'simulate', data: data ?? '0x' });
  const [gas, success] = decodeAbiParameters([{ type: 'uint256' }, { type: 'bool' }, { type: 'bytes' }], response);
  return { gas, success };
}

export async function prepareExecution(
  client: PublicClient,
  { safe, tx, signatures, from }: { safe: Address; tx: SafeTx; signatures: Hex; from: Address },
): Promise<{ to: Address; data: Hex; gas: bigint }> {
  const data = encodeExecTransaction(tx, signatures);
  const gas = await client.estimateGas({ account: from, to: safe, data });
  return { to: safe, data, gas: (gas * 125n) / 100n };
}

export function encodeMultiSend(calls: Call[]): Hex {
  const packed = concat(calls.map((c) =>
    encodePacked(['uint8', 'address', 'uint256', 'uint256', 'bytes'], [c.operation, c.to, c.value, BigInt(size(c.data)), c.data])));
  return encodeFunctionData({ abi: multiSendAbi, functionName: 'multiSend', args: [packed] });
}

/** The sub-calls of MultiSend's packed `transactions` bytes. */
export function decodeMultiSend(transactions: Hex): Call[] {
  const calls: Call[] = [];
  const end = size(transactions);
  for (let p = 0; p < end;) {
    if (p + 85 > end) throw new Error('truncated batch');
    const operation = hexToNumber(slice(transactions, p, p + 1));
    const len = hexToNumber(slice(transactions, p + 53, p + 85));
    if (operation > 1 || p + 85 + len > end) throw new Error('bad batch');
    calls.push({
      operation: operation as Operation,
      to: getAddress(slice(transactions, p + 1, p + 21)),
      value: hexToBigInt(slice(transactions, p + 21, p + 53)),
      data: len ? slice(transactions, p + 85, p + 85 + len) : '0x',
    });
    p += 85 + len;
  }
  return calls;
}

export const isMultiSend = (a: Address) => isAddressEqual(a, deployments.MultiSend) || isAddressEqual(a, deployments.MultiSendCallOnly);
const knownAbi = [...safeAbi, ...erc20Abi, ...migrationAbi, ...multiSendAbi, ...signMessageLibAbi, ...ownerFactoryAbi, ...ownerFactoryAbiN16];

export type DecodedCall = Call & {
  function?: string; args?: readonly unknown[]; calls?: DecodedCall[];
  /** Relayed form only: the most the Safe refunds in native gas, to whom, and the fee transfers at the end of the batch. */
  relay?: { maxRefund: bigint; receiver: Address; fees: Fee[] };
};

/** A human-readable call tree: known selectors decoded, MultiSend batches expanded, relay refund and fees shown. */
export function decodeSafeTx(tx: Call | SafeTx): DecodedCall {
  const call: DecodedCall = { to: tx.to, value: tx.value, data: tx.data, operation: tx.operation };
  if ('gasPrice' in tx && tx.gasPrice > 0n) {
    let fees: Fee[] = [];
    try {
      fees = feeTransfers(tx, tx.refundReceiver);
    } catch {
      // malformed batch: no fees shown
    }
    call.relay = { maxRefund: maxGasRefund(tx), receiver: tx.refundReceiver, fees };
  }
  try {
    const { functionName, args } = decodeFunctionData({ abi: knownAbi, data: tx.data });
    call.function = functionName;
    call.args = args ?? [];
  } catch {
    return call;
  }
  if (call.function === 'multiSend' && tx.operation === 1 && isMultiSend(tx.to)) {
    call.calls = decodeMultiSend(call.args?.[0] as Hex).map((c) => decodeSafeTx(c));
  }
  return call;
}

export class PolicyError extends Error {
  name = 'PolicyError';
}

/** Estimated execTransaction size with `threshold` PQ signatures of `scheme` (calldata plus tx envelope). */
export function execTxBytes(tx: SafeTx, threshold: number, scheme: Scheme = safuScheme): number {
  const sigBytes = threshold * (65 + 32 + SCHEMES[scheme].signatureLength);
  return size(encodeExecTransaction(tx, `0x${'00'.repeat(sigBytes)}`)) + 300;
}

/** Throws PolicyError unless the tx may be signed: no refunds except the relayed form for `relay` (native refund to its
 *  receiver, its exact fee transfers, safeTxGas > 0, gasPrice ≤ 4× the current max fee, baseGas within the relay gas
 *  model), delegatecall only to the safu allowlist (no nested delegatecall in batches), calls with data only to code
 *  (≤ 64 targets), the current threshold and every threshold the tx sets ≤ 12, owners of a PQ Safe added only through
 *  migrate with n20 keys (40 bytes, so never a Safu 2.0.5 key), and the tx ≤ 128 KiB. */
export async function checkSigningPolicy(client: PublicClient, safe: Address, tx: SafeTx, relay?: RelayInfo): Promise<void> {
  const fail = (m: string): never => { throw new PolicyError(m); };
  if (tx.gasPrice === 0n) {
    if (tx.safeTxGas !== 0n || tx.baseGas !== 0n) fail('safeTxGas, baseGas and gasPrice must be 0');
    if (!isAddressEqual(tx.gasToken, zeroAddress) || !isAddressEqual(tx.refundReceiver, zeroAddress)) fail('gasToken and refundReceiver must be 0');
  } else {
    if (!relay) fail('gasPrice must be 0 without a relayer');
    if (!isAddressEqual(tx.gasToken, zeroAddress)) fail('gasToken must be 0');
    if (isAddressEqual(tx.refundReceiver, zeroAddress) || !isAddressEqual(tx.refundReceiver, relay!.receiver)) fail('refundReceiver must be the relayer receiver');
    if (tx.safeTxGas === 0n) fail('safeTxGas must be set with a gas refund');
  }
  // Before any read, a lower bound: one signature of the smallest scheme (the Safe's own threshold and scheme follow).
  if (execTxBytes(tx, 1, SHORTEST_SCHEME) > MAX_TX_BYTES) fail('transaction too large');
  const targets: Address[] = [];
  const calls: Call[] = [];
  const thresholds: bigint[] = [];
  let migrateKeys: readonly Hex[] = [];
  // Back to ECDSA owners (buildDowngradeTx): the one batch that may delegatecall inside and add owners to a Safu.
  const downgrade = tx.operation === 1 ? decodeDowngrade(tx, safe, tx.gasPrice !== 0n ? relay?.receiver : undefined) : null;
  if (tx.operation === 1) {
    const allowed = [deployments.SafuMigration, deployments.MultiSendCallOnly, deployments.MultiSend, deployments.SignMessageLib];
    if (!allowed.some((a) => isAddressEqual(a, tx.to))) fail(`delegatecall to ${tx.to} is not allowed`);
    if (isMultiSend(tx.to)) {
      try {
        calls.push(...decodeMultiSend(decodeFunctionData({ abi: multiSendAbi, data: tx.data }).args[0]));
      } catch {
        fail('malformed batch');
      }
      for (const [i, c] of calls.entries()) {
        if (c.operation !== 0 && !(downgrade && i === 0)) fail('nested delegatecall in batch');
        if (size(c.data)) targets.push(c.to);
      }
    } else if (isAddressEqual(tx.to, deployments.SafuMigration)) {
      try {
        const d = decodeFunctionData({ abi: migrationAbi, data: tx.data });
        if (d.functionName !== 'migrate') throw new Error();
        migrateKeys = d.args[0];
        thresholds.push(d.args[1]);
      } catch {
        fail('malformed owner change');
      }
      if (thresholds[0] > BigInt(MAX_THRESHOLD)) fail(`threshold ${thresholds[0]} > ${MAX_THRESHOLD}`);
      try {
        checkOwners([...migrateKeys], Number(thresholds[0]));
      } catch (e) {
        fail((e as Error).message);
      }
    }
    targets.push(tx.to);
  } else if (tx.operation !== 0) {
    fail('bad operation');
  } else {
    if (isMultiSend(tx.to)) fail('a batch must be a delegatecall');
    calls.push(tx);
    if (size(tx.data)) targets.push(tx.to);
  }
  if (tx.gasPrice !== 0n && !hasRelayFees(safe, tx, relay!)) fail('fee transfers do not match the relayer fee');
  const unique = [...new Set(targets.map((a) => getAddress(a)))];
  if (unique.length > MAX_TARGETS) fail(`more than ${MAX_TARGETS} call targets`);
  const [threshold, singleton, codes, current] = await Promise.all([
    client.readContract({ address: safe, abi: safeAbi, functionName: 'getThreshold' }).then(Number),
    client.getStorageAt({ address: safe, slot: pad('0x') }),
    Promise.all(unique.map((address) => client.getCode({ address }))),
    downgrade ? client.readContract({ address: safe, abi: safeAbi, functionName: 'getOwners' }) : Promise.resolve([] as readonly Address[]),
  ]);
  unique.forEach((t, i) => { if (!codes[i] || codes[i] === '0x') fail(`${t} has no code`); });
  const singletonAddress = singleton ? getAddress(slice(singleton, 12)) : zeroAddress;
  const isPQ = isPQSingleton(singletonAddress);
  const scheme = singletonScheme(singletonAddress);
  // Owner and threshold changes on the Safe itself, direct or in a batch.
  for (const c of calls) {
    if (!isAddressEqual(c.to, safe) || size(c.data) < 4) continue;
    let d: ReturnType<typeof decodeFunctionData<typeof safeAbi>>;
    try {
      d = decodeFunctionData({ abi: safeAbi, data: c.data });
    } catch {
      continue;
    }
    if (d.functionName === 'changeThreshold') thresholds.push(d.args[0]);
    else if (d.functionName === 'addOwnerWithThreshold') thresholds.push(d.args[1]);
    else if (d.functionName === 'removeOwner') thresholds.push(d.args[2]);
    if (isPQ && !downgrade && (d.functionName === 'addOwnerWithThreshold' || d.functionName === 'swapOwner')) fail('owners of a PQ Safe change only through migrate');
  }
  if (downgrade) {
    if (!isPQ) fail('only a PQ Safe goes back to ECDSA owners');
    const word = (slot: Hex) => client.getStorageAt({ address: safe, slot }).then((v) => BigInt(v ?? '0x0'));
    const [nonce, guard, moduleGuard] = await Promise.all([
      client.readContract({ address: safe, abi: safeAbi, functionName: 'nonce' }), word(GUARD_SLOT), word(MODULE_GUARD_SLOT),
    ]);
    // Built from the owners on chain now (prevOwner pointers), so nothing may run before it.
    if (tx.nonce !== nonce) fail('a downgrade must be the next tx: execute or replace the queued txs first');
    // The standard singleton would run a guard set under Safu on the ECDSA owners' txs, and would misread a Safu 2.0.5
    // guard list, whose first slot packs the count: the owners remove the guards first. A slot is zero iff none is set.
    if (guard || moduleGuard) fail('remove the guards before going back to ECDSA owners');
    const code = codes[unique.findIndex((t) => isAddressEqual(t, SAFE_MIGRATION.address))];
    if (!code || keccak256(code) !== SAFE_MIGRATION.codeHash) fail('SafeMigration has unexpected code on this chain');
    if (downgrade.removed.some((r) => !current.some((o) => isAddressEqual(o, r)))) fail('removes an address that is not an owner');
    const after = [...current.filter((o) => !downgrade.removed.some((r) => isAddressEqual(r, o))), ...downgrade.added];
    if (downgrade.threshold < 1n || downgrade.threshold > BigInt(after.length)) fail('bad threshold for the new owners');
    // No leanSPHINCS owner may stay: on the standard singleton safu could no longer sign for it.
    const pq = await Promise.all(after.map((o) => ownerPublicKey(client, o)));
    if (pq.some(Boolean)) fail('going back to ECDSA owners must replace every leanSPHINCS owner');
  }
  for (const t of [BigInt(threshold), ...thresholds]) if (t > BigInt(MAX_THRESHOLD)) fail(`threshold ${t} > ${MAX_THRESHOLD}`);
  if (execTxBytes(tx, threshold, scheme) > MAX_TX_BYTES) fail('transaction too large');
  if (tx.gasPrice !== 0n) {
    let fee: bigint;
    try {
      fee = (await client.estimateFeesPerGas()).maxFeePerGas;
    } catch {
      fee = await client.getGasPrice();
    }
    if (tx.gasPrice > MAX_GAS_PRICE_FACTOR * fee) fail(`gasPrice above ${MAX_GAS_PRICE_FACTOR}x the current max fee`);
    if (tx.baseGas > (relayBaseGas(tx, threshold, isPQ, 0n, scheme) * 6n) / 5n) fail('baseGas above the relay gas model');
  }
}

export type SafeInfo = {
  address: Address;
  version: string;
  singleton: Address;
  isPQ: boolean;
  /** On an earlier PQ deployment: a PQ Safe that moves to Safu with migrate. */
  outdated: boolean;
  /** On an earlier deployment of another scheme: its owners move to Safu with their new keys, each registered for this Safe by its current owner. */
  rekey: boolean;
  /** Messages are signed off chain by the owners (stored approvals count for nothing): every PQ Safe since Safu 2.0.1. */
  offchainMessages: boolean;
  owners: { address: Address; publicKey?: Hex }[];
  threshold: number;
  nonce: bigint;
  modules: Address[];
  guards: Address[];
  moduleGuards: Address[];
  fallbackHandler: Address;
  balance: bigint;
};

/** The address an account owns a Safe by: its key's owner under the Safe's owner factory (the n16 key's on a Safu 2.0.5 Safe), if that is an owner, else undefined. */
export function keyOwnerOf(info: Pick<SafeInfo, 'singleton' | 'owners'>, keys: AccountKeys): Address | undefined {
  const factory = ownerFactory(info.singleton);
  const owner = ownerAddress(schemeKey(keys, factoryScheme(factory)), factory);
  return info.owners.some((o) => isAddressEqual(o.address, owner)) ? owner : undefined;
}

async function storedPublicKey(client: PublicClient, owner: Address, scheme: Scheme): Promise<Hex | undefined> {
  try {
    return scheme === 'n16'
      ? await client.readContract({ address: owner, abi: safuOwnerAbiN16, functionName: 'PUBLIC_KEY' })
      : await client.readContract({ address: owner, abi: safuOwnerAbi, functionName: 'publicKey' });
  } catch (e) {
    const notAnOwner = (x: unknown) =>
      x instanceof ContractFunctionRevertedError || x instanceof ContractFunctionZeroDataError || x instanceof AbiDecodingDataSizeTooSmallError;
    if (e instanceof BaseError && e.walk(notAnOwner)) return undefined;
    throw e;
  }
}

/**
 * The public key of a SafuOwner deployed by `factory`, or by any owner factory if none is given, else undefined. An
 * owner factory registers exactly the owners it deployed, at their CREATE2 address, so the address proves it. An RPC
 * failure throws: it says nothing about the owner.
 */
export async function ownerPublicKey(client: PublicClient, owner: Address, factory?: Address): Promise<Hex | undefined> {
  for (const scheme of factory ? [factoryScheme(factory)] : (Object.keys(SCHEMES) as Scheme[])) {
    const publicKey = await storedPublicKey(client, owner, scheme);
    if (!publicKey || size(publicKey) !== SCHEMES[scheme].publicKeyLength) continue;
    const owners = factory ? [ownerAddress(publicKey, factory)] : keyOwners(publicKey, scheme);
    if (owners.some((o) => isAddressEqual(o, owner))) return publicKey;
  }
  return undefined;
}

export async function getSafe(client: PublicClient, address: Address): Promise<SafeInfo> {
  const slot = async (s: Hex) => getAddress(slice((await client.getStorageAt({ address, slot: s })) ?? pad('0x'), 12));
  const c = { address, abi: safeAbi } as const;
  const [version, singleton, owners, threshold, nonce, [modules], fallbackHandler, balance] = await Promise.all([
    client.readContract({ ...c, functionName: 'VERSION' }),
    slot(pad('0x')),
    client.readContract({ ...c, functionName: 'getOwners' }),
    client.readContract({ ...c, functionName: 'getThreshold' }),
    client.readContract({ ...c, functionName: 'nonce' }),
    client.readContract({ ...c, functionName: 'getModulesPaginated', args: [SENTINEL, 100n] }),
    slot(FALLBACK_HANDLER_SLOT),
    client.getBalance({ address }),
  ]);
  const isPQ = isPQSingleton(singleton);
  const outdated = !!earlierDeployment(singleton);
  const rekey = isRekeySingleton(singleton);
  const nonZero = (a: Address) => !isAddressEqual(a, zeroAddress);
  // Safu 2.0.5 keeps lists of up to 8 guards (the first slot packs the first one with the count); Safu and the standard
  // singletons keep one guard per slot.
  const [guards, moduleGuards, ownerKeys] = await Promise.all([
    outdated ? client.readContract({ ...c, functionName: 'getGuards' }) : slot(GUARD_SLOT).then((g) => [g].filter(nonZero)),
    outdated ? client.readContract({ ...c, functionName: 'getModuleGuards' }) : slot(MODULE_GUARD_SLOT).then((g) => [g].filter(nonZero)),
    Promise.all(owners.map((o) => ownerPublicKey(client, o, ownerFactory(singleton)))),
  ]);
  return {
    address, version, singleton, isPQ, outdated, rekey, offchainMessages: isPQ && (earlierDeployment(singleton)?.offchainMessages ?? true),
    owners: owners.map((o, i) => (ownerKeys[i] ? { address: o, publicKey: ownerKeys[i] } : { address: o })),
    threshold: Number(threshold), nonce, modules: [...modules], guards: [...guards], moduleGuards: [...moduleGuards],
    fallbackHandler, balance,
  };
}
