import { decodeFunctionData, getAddress, isAddressEqual, size, zeroAddress, type Address, type Hex } from 'viem';
import { erc20Abi, multiSendAbi } from './abi.ts';
import type { Api } from './api.ts';
import { deployments, safuScheme } from './deployments.ts';
import { SCHEMES, type Scheme } from './lean-sphincs.ts';
import { decodeMultiSend, encodeExecTransaction, encodeMultiSend, isMultiSend, type Call, type SafeTx } from './safe.ts';
import { erc20Transfer, ethTransfer } from './txs.ts';

/** A backend relayer's terms on a chain (GET /api/chains): markup in bps of volume, flat native fee in wei, fee and refund receiver. */
export type RelayInfo = { feeBps: number; minFee: string; receiver: Address };
/** `amount` of `asset`; the zero address is the native coin. */
export type Fee = { asset: Address; amount: bigint };
export type RelayQuote = { safeTxGas: bigint; baseGas: bigint; gasPrice: bigint; refundReceiver: Address; fees: Fee[] };
export type RelayQuoteJson = { safeTxGas: string; baseGas: string; gasPrice: string; refundReceiver: Address; fees: { asset: Address; amount: string }[] };
type FeeTerms = { feeBps: number; minFee: string | bigint };

/** The sub-calls of a MultiSend batch, or null for any other call. */
export function batchCalls(tx: Call): Call[] | null {
  if (tx.operation !== 1 || !isMultiSend(tx.to)) return null;
  return decodeMultiSend(decodeFunctionData({ abi: multiSendAbi, data: tx.data }).args[0]);
}

/** Volume per asset: native value plus ERC-20 transfer and transferFrom-from-the-Safe amounts. */
function volume(safe: Address, calls: Call[]): Map<Address, bigint> {
  const v = new Map<Address, bigint>();
  const add = (asset: Address, amount: bigint) => amount > 0n && v.set(asset, (v.get(asset) ?? 0n) + amount);
  for (const c of calls) {
    add(zeroAddress, c.value);
    if (size(c.data) < 4) continue;
    try {
      const d = decodeFunctionData({ abi: erc20Abi, data: c.data });
      if (d.functionName === 'transfer') add(getAddress(c.to), d.args[1]);
      else if (d.functionName === 'transferFrom' && isAddressEqual(d.args[0], safe)) add(getAddress(c.to), d.args[2]);
    } catch {
      // not an ERC-20 transfer
    }
  }
  return v;
}

function feesFor(safe: Address, calls: Call[], terms: FeeTerms): Fee[] {
  const v = volume(safe, calls);
  if (!v.size) return BigInt(terms.minFee) > 0n ? [{ asset: zeroAddress, amount: BigInt(terms.minFee) }] : [];
  const bps = BigInt(terms.feeBps);
  return [...v].map(([asset, amount]) => ({ asset, amount: (amount * bps + 9999n) / 10000n })).filter((f) => f.amount > 0n);
}

/** The relayer markup for a call or batch: ceil(amount × feeBps / 10000) per asset moved, else minFee in native;
 *  none for a delegatecall that is not a batch. */
export function relayFees(safe: Address, tx: Call, terms: FeeTerms): Fee[] {
  const calls = batchCalls(tx);
  if (!calls && tx.operation !== 0) return [];
  return feesFor(safe, calls ?? [tx], terms);
}

export function feeTransfer(f: Fee, receiver: Address): Call {
  return isAddressEqual(f.asset, zeroAddress) ? ethTransfer(receiver, f.amount) : erc20Transfer(f.asset, receiver, f.amount);
}

/** The fee a call pays to `receiver`, if it is a plain native or ERC-20 transfer there. */
function asFee(c: Call, receiver: Address): Fee | undefined {
  if (c.operation !== 0) return undefined;
  if (c.data === '0x') return isAddressEqual(c.to, receiver) ? { asset: zeroAddress, amount: c.value } : undefined;
  try {
    const d = decodeFunctionData({ abi: erc20Abi, data: c.data });
    if (d.functionName === 'transfer' && c.value === 0n && isAddressEqual(d.args[0], receiver)) return { asset: getAddress(c.to), amount: d.args[1] };
  } catch {
    // not a fee
  }
  return undefined;
}

/** The trailing transfers to `receiver` of a relayed batch (what the review shows as fees). */
export function feeTransfers(tx: Call, receiver: Address): Fee[] {
  const fees: Fee[] = [];
  const calls = batchCalls(tx) ?? [];
  for (let i = calls.length - 1; i > 0; i--) {
    const f = asFee(calls[i], receiver);
    if (!f) break;
    fees.unshift(f);
  }
  return fees;
}

/** Whether `tx` ends in exactly the fee transfers `relayFees` requires for the rest of it (at least those, with `atLeast`). */
export function hasRelayFees(safe: Address, tx: Call, relay: RelayInfo, atLeast = false): boolean {
  const calls = batchCalls(tx);
  if (!calls) return relayFees(safe, tx, relay).length === 0;
  for (let k = 0; k < calls.length; k++) {
    const need = feesFor(safe, calls.slice(0, calls.length - k), relay);
    const tail = calls.slice(calls.length - k);
    if (need.length !== k) continue;
    if (need.every((f, i) => {
      const got = asFee(tail[i], relay.receiver);
      return !!got && isAddressEqual(got.asset, f.asset) && (atLeast ? got.amount >= f.amount : got.amount === f.amount);
    })) return true;
  }
  return false;
}

/** Relayer gas model: verification per signer by scheme (an n16 signer adds 96.6K-97.5K up to threshold 3 on the mainnet
 *  fork; an n20 signer adds 127.4K-136.1K up to threshold 12, measured with forge's measureTransfer), execTransaction overhead, the refund
 *  transfer, and what the Safe's own call adds on top of safeTxGas (cold access, value, new account, memory). */
export const RELAY_GAS = {
  pqVerify: { n20: 140_000n, n16: 110_000n }, ecdsaVerify: 10_000n, execOverhead: 60_000n, refund: 15_000n, callOverhead: 40_000n, cushion: 10_000n,
} as const satisfies { pqVerify: Record<Scheme, bigint> } & Record<string, unknown>;

/** EIP-7623 calldata gas: standard (4 per zero byte, 16 per other) and floor (10 per token). */
function calldataGas(data: Hex) {
  let zeros = 0n;
  for (let i = 2; i < data.length; i += 2) if (data[i] === '0' && data[i + 1] === '0') zeros++;
  const other = BigInt((data.length - 2) / 2) - zeros;
  return { std: 4n * zeros + 16n * other, floor: 10n * (zeros + 4n * other) };
}

/** The relayer's baseGas for `tx` with `threshold` signatures and `inner` gas of the call (refunded on its own):
 *  21000 + max(calldata + verification + overhead, EIP-7623 floor - inner) + cushion. With inner 0 it is the most a
 *  relay can cost; the signing policy caps baseGas with that. */
export function relayBaseGas(tx: SafeTx, threshold: number, isPQ: boolean, inner = 0n, scheme: Scheme = safuScheme): bigint {
  const sigBytes = threshold * (isPQ ? 65 + 32 + SCHEMES[scheme].signatureLength : 65);
  const { std, floor } = calldataGas(encodeExecTransaction({ ...tx, baseGas: 1n << 24n }, `0x${'ff'.repeat(sigBytes)}`));
  const exec = BigInt(threshold) * (isPQ ? RELAY_GAS.pqVerify[scheme] : RELAY_GAS.ecdsaVerify) + RELAY_GAS.execOverhead + RELAY_GAS.refund;
  return 21_000n + (std + exec > floor - inner ? std + exec : floor - inner) + RELAY_GAS.cushion;
}

/** The most the Safe refunds the submitter: (safeTxGas + call overhead + baseGas) × gasPrice, in the native coin. */
export const maxGasRefund = (tx: SafeTx): bigint => (tx.safeTxGas + RELAY_GAS.callOverhead + tx.baseGas) * tx.gasPrice;

/** The relayed form of `tx`: fee transfers appended (a direct call becomes a MultiSendCallOnly batch only when there are
 *  fees), gas fields from the quote, native refund to the quote's receiver. */
export function applyRelayQuote(tx: SafeTx, q: RelayQuote): SafeTx {
  let call: Call = tx;
  if (q.fees.length) {
    const fees = q.fees.map((f) => feeTransfer(f, q.refundReceiver));
    const calls = batchCalls(tx);
    if (calls) call = { ...tx, data: encodeMultiSend([...calls, ...fees]) };
    else if (tx.operation === 0) call = { to: deployments.MultiSendCallOnly, value: 0n, data: encodeMultiSend([tx, ...fees]), operation: 1 };
    else throw new Error('fee transfers cannot join a delegatecall');
  }
  return {
    to: call.to, value: call.value, data: call.data, operation: call.operation, safeTxGas: q.safeTxGas, baseGas: q.baseGas,
    gasPrice: q.gasPrice, gasToken: zeroAddress, refundReceiver: q.refundReceiver, nonce: tx.nonce,
  };
}

/** How many trailing calls are exactly the fees `terms` charge the calls before them (the k hasRelayFees finds), else 0. */
function feeTail(safe: Address, calls: Call[], terms: FeeTerms, receiver: Address): number {
  for (let k = 0; k < calls.length; k++) {
    const need = feesFor(safe, calls.slice(0, calls.length - k), terms);
    if (need.length !== k) continue;
    const tail = calls.slice(calls.length - k);
    if (need.every((f, i) => {
      const got = asFee(tail[i], receiver);
      return !!got && isAddressEqual(got.asset, f.asset) && got.amount === f.amount;
    })) return k;
  }
  return 0;
}

/**
 * A relayed tx with what applyRelayQuote added taken off: no gas terms or refund, and, given the relayer's `terms`,
 * exactly the fee transfers they charge (a single call wrapped for them is unwrapped). The owners' own calls are never
 * dropped: without terms, or if the tail does not match them, the fee transfers stay. Same nonce, so it replaces the
 * relayed one once its owners sign it; any wallet then executes it and pays its own gas. A tx without gas terms is
 * returned as is.
 */
export function withoutRelay(tx: SafeTx, safe: Address, terms?: FeeTerms): SafeTx {
  if (tx.gasPrice === 0n && tx.safeTxGas === 0n && tx.baseGas === 0n) return tx;
  let call: Call = tx;
  const calls = batchCalls(tx);
  const n = calls && terms && tx.gasPrice !== 0n ? feeTail(safe, calls, terms, tx.refundReceiver) : 0;
  if (calls && n) {
    const rest = calls.slice(0, calls.length - n);
    const single = rest.length === 1 && rest[0].operation === 0 && isAddressEqual(tx.to, deployments.MultiSendCallOnly);
    call = single ? rest[0] : { ...tx, data: encodeMultiSend(rest) };
  }
  return {
    to: call.to, value: call.value, data: call.data, operation: call.operation, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n,
    gasToken: zeroAddress, refundReceiver: zeroAddress, nonce: tx.nonce,
  };
}

export function quoteToJson(q: RelayQuote): RelayQuoteJson {
  return {
    safeTxGas: String(q.safeTxGas), baseGas: String(q.baseGas), gasPrice: String(q.gasPrice), refundReceiver: q.refundReceiver,
    fees: q.fees.map((f) => ({ asset: f.asset, amount: String(f.amount) })),
  };
}

export function quoteFromJson(j: RelayQuoteJson): RelayQuote {
  return {
    safeTxGas: BigInt(j.safeTxGas), baseGas: BigInt(j.baseGas), gasPrice: BigInt(j.gasPrice), refundReceiver: getAddress(j.refundReceiver),
    fees: j.fees.map((f) => ({ asset: getAddress(f.asset), amount: BigInt(f.amount) })),
  };
}

/** Asks the backend's relayer for gas fields and fees for `tx` (POST /api/:chainId/relay/quote). */
export async function relayQuote(api: Api, chainId: number, safe: Address, tx: SafeTx): Promise<RelayQuote> {
  return quoteFromJson(await api.relayQuote(chainId, safe, tx));
}
