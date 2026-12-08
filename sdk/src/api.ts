import { hashTypedData, type Address, type Hex } from 'viem';
import type { RelayInfo, RelayQuoteJson } from './relay.ts';
import type { Operation, SafeTx } from './safe.ts';

/** SafeTx on the wire: integers as decimal strings. */
export type SafeTxJson = {
  to: Address; value: string; data: Hex; operation: Operation; safeTxGas: string; baseGas: string; gasPrice: string;
  gasToken: Address; refundReceiver: Address; nonce: string;
};
export type TxSignature = { owner: Address; signature: Hex; kind: 'pq' | 'ecdsa' };
export type QueuedTx = {
  chainId: number; safe: Address; safeTxHash: Hex; tx: SafeTxJson; signatures: TxSignature[]; executed: boolean; executionTxHash?: Hex;
  /** Executed with a failed inner call (relayed form: nonce used, refund paid). */
  failed?: boolean;
  /** The owner whose signature came with the proposal: the one owner who may delete it from the queue. */
  proposer?: Address;
};
/** A chain the backend serves; `relay` when its relayer is on there. */
export type ChainEntry = { chainId: number; relay?: RelayInfo };
/** EIP-712 PQOwnerRegistration signed by `signer`, a current owner of `safe`: ECDSA, or ERC-1271 of a contract owner. */
export type Registration = { safe: Address; publicKey: Hex; signer: Address; signature: Hex };

/**
 * EIP-712 DeleteProposal: the proposer's consent to take its proposal out of the queue. A PQ owner signs its hash as a
 * Safe message (the backend checks it on the owner contract), an ECDSA owner signs the typed data.
 */
export function deleteProposalTypedData({ chainId, safe, safeTxHash }: { chainId: number; safe: Address; safeTxHash: Hex }) {
  return {
    domain: { name: 'safu', version: '1', chainId, verifyingContract: safe },
    types: { DeleteProposal: [{ name: 'safeTxHash', type: 'bytes32' }] },
    primaryType: 'DeleteProposal',
    message: { safeTxHash },
  } as const;
}

export const deleteProposalHash = (p: { chainId: number; safe: Address; safeTxHash: Hex }): Hex => hashTypedData(deleteProposalTypedData(p));

export function safeTxToJson(tx: SafeTx): SafeTxJson {
  return {
    to: tx.to, value: String(tx.value), data: tx.data, operation: tx.operation, safeTxGas: String(tx.safeTxGas),
    baseGas: String(tx.baseGas), gasPrice: String(tx.gasPrice), gasToken: tx.gasToken, refundReceiver: tx.refundReceiver, nonce: String(tx.nonce),
  };
}

export function safeTxFromJson(j: SafeTxJson): SafeTx {
  if (typeof j.data !== 'string' || !/^0x(?:[0-9a-fA-F]{2})*$/.test(j.data)) throw new TypeError('tx.data must be even-length hex');
  return {
    to: j.to, value: BigInt(j.value), data: j.data, operation: j.operation, safeTxGas: BigInt(j.safeTxGas), baseGas: BigInt(j.baseGas),
    gasPrice: BigInt(j.gasPrice), gasToken: j.gasToken, refundReceiver: j.refundReceiver, nonce: BigInt(j.nonce),
  };
}

export class ApiError extends Error {
  name = 'ApiError';
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Typed client for a safu backend (`baseUrl` '' = same origin). Errors reply `{ error }`. */
export function apiClient(baseUrl: string) {
  const base = baseUrl.replace(/\/+$/, '');
  async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(base + path, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const json = text ? JSON.parse(text) : undefined;
    if (!res.ok) throw new ApiError(res.status, json?.error ?? res.statusText);
    return json as T;
  }
  const q = encodeURIComponent;
  return {
    chains: () => req<ChainEntry[]>('GET', '/api/chains'),
    /** Proposes with the proposer's own owner signature over safeTxHash, stored as the first confirmation. */
    proposeTx: (chainId: number, safe: Address, tx: SafeTx, signature: TxSignature) =>
      req<QueuedTx>('POST', `/api/${chainId}/txs`, { safe, tx: safeTxToJson(tx), signature }),
    txs: (chainId: number, safe: Address) => req<QueuedTx[]>('GET', `/api/${chainId}/txs?safe=${q(safe)}`),
    tx: (chainId: number, safeTxHash: Hex) => req<QueuedTx>('GET', `/api/${chainId}/txs/${q(safeTxHash)}`),
    addSignature: (chainId: number, safeTxHash: Hex, sig: TxSignature) =>
      req<QueuedTx>('POST', `/api/${chainId}/txs/${q(safeTxHash)}/signatures`, sig),
    /** Deletes a pending proposal; `sig` is the proposer's signature over deleteProposalHash. */
    deleteTx: (chainId: number, safeTxHash: Hex, sig: TxSignature) =>
      req<{ deleted: true }>('POST', `/api/${chainId}/txs/${q(safeTxHash)}/delete`, sig),
    putRegistration: (chainId: number, reg: Registration) => req<Registration>('PUT', `/api/${chainId}/registrations`, reg),
    registrations: (chainId: number, safe: Address) => req<Registration[]>('GET', `/api/${chainId}/registrations?safe=${q(safe)}`),
    safes: (chainId: number, owner: Address) => req<Address[]>('GET', `/api/${chainId}/safes?owner=${q(owner)}`),
    putSafe: (chainId: number, safe: Address) => req<{ safe: Address }>('PUT', `/api/${chainId}/safes`, { safe }),
    putKey: (publicKey: Hex, proof: Hex) => req<{ proven: boolean }>('PUT', '/api/keys', { publicKey, proof }),
    key: (publicKey: Hex) => req<{ proven: boolean; proof?: Hex }>('GET', `/api/keys/${q(publicKey)}`),
    relayQuote: (chainId: number, safe: Address, tx: SafeTx) =>
      req<RelayQuoteJson>('POST', `/api/${chainId}/relay/quote`, { safe, tx: safeTxToJson(tx) }),
    /** Asks the relayer to submit a fully signed relayed tx; returns the chain tx hash. */
    relay: (chainId: number, safeTxHash: Hex) => req<{ txHash: Hex }>('POST', `/api/${chainId}/relay`, { hash: safeTxHash }),
  };
}

export type Api = ReturnType<typeof apiClient>;
