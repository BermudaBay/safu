import { DatabaseSync } from 'node:sqlite';
import type { Address, Hex } from 'viem';
import { deployments, type QueuedTx, type Registration, type SafeTxJson, type TxSignature } from '@safu/sdk';

const PENDING = 0;
const EXECUTED = 1;
const REPLACED = 2;
const FAILED = 3;
const VERIFIER = deployments.LeanSphincsVerifier;
const LEGACY_VERIFIER = '0x97440A65BAb301038c26c5A94a4762693145091a';

type TxRow = {
  chain_id: number; safe_tx_hash: Hex; safe: Address; nonce: number; tx: string; status: number; execution_tx_hash: Hex | null; scan_from: number;
};

export type Db = ReturnType<typeof openDb>;

/** Opens the database, creating its tables or bringing an existing one to the current schema. */
export function openDb(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`
    pragma journal_mode = wal;
    create table if not exists txs (
      chain_id integer not null, safe_tx_hash text not null, safe text not null, nonce integer not null, tx text not null,
      status integer not null default 0, execution_tx_hash text, scan_from integer not null,
      primary key (chain_id, safe_tx_hash));
    create index if not exists txs_by_safe on txs (chain_id, safe, nonce);
    create table if not exists signatures (
      chain_id integer not null, safe_tx_hash text not null, owner text not null, kind text not null, signature text not null,
      primary key (chain_id, safe_tx_hash, owner));
    create table if not exists registrations (
      chain_id integer not null, safe text not null, signer text not null, public_key text not null, signature text not null,
      primary key (chain_id, safe, signer));
    create table if not exists safe_owners (
      chain_id integer not null, safe text not null, owner text not null, primary key (chain_id, safe, owner));
    create index if not exists safes_by_owner on safe_owners (chain_id, owner);
    create table if not exists keys (public_key text primary key, proof text not null, verifier text not null);
    create table if not exists relay_denied (chain_id integer not null, address text not null, primary key (chain_id, address));
    create table if not exists superseded (
      chain_id integer not null, safe text not null, signer text not null, public_key text not null,
      primary key (chain_id, safe, signer, public_key));
  `);
  if (!db.prepare("select 1 from pragma_table_info('keys') where name = 'verifier'").get()) {
    db.exec(`alter table keys add column verifier text not null default '${LEGACY_VERIFIER}'`);
  }
  const q = (sql: string) => db.prepare(sql);
  const s = {
    insertTx: q('insert or ignore into txs (chain_id, safe_tx_hash, safe, nonce, tx, scan_from) values (?, ?, ?, ?, ?, ?)'),
    tx: q('select * from txs where chain_id = ? and safe_tx_hash = ?'),
    txs: q('select * from txs where chain_id = ? and safe = ? order by nonce, rowid'),
    due: q('select * from txs where chain_id = ? and safe = ? and status = 0 and nonce < ?'),
    pending: q('select 1 from txs where chain_id = ? and safe = ? and status = 0 limit 1'),
    advance: q('update txs set scan_from = max(scan_from, ?) where chain_id = ? and safe = ? and status = 0 and nonce >= ?'),
    executed: q('update txs set status = ?, execution_tx_hash = ? where chain_id = ? and safe = ? and safe_tx_hash = ? and status = 0'),
    settle: q('update txs set status = ?, scan_from = ? where chain_id = ? and safe_tx_hash = ? and status = 0'),
    sigs: q('select owner, signature, kind from signatures where chain_id = ? and safe_tx_hash = ? order by owner'),
    // The proposal's own signature is stored first, in the same transaction as the tx.
    proposer: q('select owner from signatures where chain_id = ? and safe_tx_hash = ? order by rowid limit 1'),
    dropSigs: q('delete from signatures where chain_id = ? and safe_tx_hash = ?'),
    dropTx: q('delete from txs where chain_id = ? and safe_tx_hash = ? and status = 0'),
    putSig: q('insert or ignore into signatures (chain_id, safe_tx_hash, owner, kind, signature) values (?, ?, ?, ?, ?)'),
    putReg: q('insert or replace into registrations (chain_id, safe, signer, public_key, signature) values (?, ?, ?, ?, ?)'),
    reg: q('select public_key from registrations where chain_id = ? and safe = ? and signer = ?'),
    supersede: q('insert or ignore into superseded (chain_id, safe, signer, public_key) values (?, ?, ?, ?)'),
    isSuperseded: q('select 1 from superseded where chain_id = ? and safe = ? and signer = ? and public_key = ?'),
    regs: q(`select r.safe, r.public_key as publicKey, r.signer, r.signature from registrations r
      join keys k on k.public_key = r.public_key and k.verifier = ? where r.chain_id = ? and r.safe = ? order by r.signer`),
    clearOwners: q('delete from safe_owners where chain_id = ? and safe = ?'),
    addOwner: q('insert or ignore into safe_owners (chain_id, safe, owner) values (?, ?, ?)'),
    safes: q('select safe from safe_owners where chain_id = ? and owner = ? order by safe'),
    putKey: q(`insert into keys (public_key, proof, verifier) values (?, ?, ?)
      on conflict (public_key) do update set proof = excluded.proof, verifier = excluded.verifier where keys.verifier <> excluded.verifier`),
    key: q('select proof from keys where public_key = ? and verifier = ?'),
    deny: q('insert or ignore into relay_denied (chain_id, address) values (?, ?)'),
    denied: q('select 1 from relay_denied where chain_id = ? and address = ?'),
  };
  const queued = (r: TxRow): QueuedTx => ({
    chainId: r.chain_id,
    safe: r.safe,
    safeTxHash: r.safe_tx_hash,
    tx: JSON.parse(r.tx) as SafeTxJson,
    signatures: s.sigs.all(r.chain_id, r.safe_tx_hash) as TxSignature[],
    proposer: (s.proposer.get(r.chain_id, r.safe_tx_hash) as { owner: Address } | undefined)?.owner,
    executed: r.status === EXECUTED || r.status === FAILED,
    ...(r.execution_tx_hash ? { executionTxHash: r.execution_tx_hash } : {}),
    ...(r.status === FAILED ? { failed: true } : {}),
  });
  return {
    close: () => db.close(),
    /** Stores the tx (if new) and the proposer's signature in one transaction. */
    propose(chainId: number, hash: Hex, safe: Address, tx: SafeTxJson, scanFrom: number, sig: TxSignature) {
      db.exec('begin');
      try {
        s.insertTx.run(chainId, hash, safe, Number(tx.nonce), JSON.stringify(tx), scanFrom);
        s.putSig.run(chainId, hash, sig.owner, sig.kind, sig.signature);
        db.exec('commit');
      } catch (e) {
        db.exec('rollback');
        throw e;
      }
    },
    tx(chainId: number, hash: Hex): QueuedTx | undefined {
      const r = s.tx.get(chainId, hash) as TxRow | undefined;
      return r && queued(r);
    },
    txs: (chainId: number, safe: Address) => (s.txs.all(chainId, safe) as TxRow[]).map(queued),
    /** Pending txs whose nonce the Safe has used: executed or replaced since `scan_from`. */
    due: (chainId: number, safe: Address, nonce: bigint) =>
      (s.due.all(chainId, safe, nonce) as TxRow[]).map((r) => ({ hash: r.safe_tx_hash, nonce: r.nonce, scanFrom: r.scan_from })),
    hasPending: (chainId: number, safe: Address) => s.pending.get(chainId, safe) !== undefined,
    /** Moves scan_from of txs with a nonce the Safe has not used yet up to `block`. */
    advance: (chainId: number, safe: Address, nonce: bigint, block: number) => s.advance.run(block, chainId, safe, nonce),
    executed: (chainId: number, safe: Address, hash: Hex, txHash: Hex, failed = false) =>
      s.executed.run(failed ? FAILED : EXECUTED, txHash, chainId, safe, hash).changes > 0,
    /** A due tx not found executed: replaced once the scan reached the head, else continue from `next`. */
    settle: (chainId: number, hash: Hex, next: number | null) =>
      s.settle.run(next === null ? REPLACED : PENDING, next ?? 0, chainId, hash),
    /** Deletes a pending proposal and its signatures; false when it is gone or no longer pending. */
    remove(chainId: number, hash: Hex): boolean {
      db.exec('begin');
      try {
        const removed = s.dropTx.run(chainId, hash).changes > 0;
        if (removed) s.dropSigs.run(chainId, hash);
        db.exec('commit');
        return removed;
      } catch (e) {
        db.exec('rollback');
        throw e;
      }
    },
    putSignature: (chainId: number, hash: Hex, sig: TxSignature) => s.putSig.run(chainId, hash, sig.owner, sig.kind, sig.signature),
    /** Stores the registration; a replaced key of the signer is kept as superseded, so its attestation cannot be replayed. */
    putRegistration(chainId: number, r: Registration) {
      db.exec('begin');
      try {
        const old = s.reg.get(chainId, r.safe, r.signer) as { public_key: Hex } | undefined;
        if (old && old.public_key !== r.publicKey) s.supersede.run(chainId, r.safe, r.signer, old.public_key);
        s.putReg.run(chainId, r.safe, r.signer, r.publicKey, r.signature);
        db.exec('commit');
      } catch (e) {
        db.exec('rollback');
        throw e;
      }
    },
    superseded: (chainId: number, r: Registration) => s.isSuperseded.get(chainId, r.safe, r.signer, r.publicKey) !== undefined,
    /** The Safe's registrations of keys proven under the current verifier. */
    registrations: (chainId: number, safe: Address) => s.regs.all(VERIFIER, chainId, safe) as Registration[],
    setOwners(chainId: number, safe: Address, owners: readonly Address[]) {
      db.exec('begin');
      try {
        s.clearOwners.run(chainId, safe);
        for (const o of owners) s.addOwner.run(chainId, safe, o);
        db.exec('commit');
      } catch (e) {
        db.exec('rollback');
        throw e;
      }
    },
    safes: (chainId: number, owner: Address) => (s.safes.all(chainId, owner) as { safe: Address }[]).map((r) => r.safe),
    /** Stores a KeyProof checked under the current verifier; it replaces one stored under another verifier. */
    putKey: (publicKey: Hex, proof: Hex) => s.putKey.run(publicKey, proof, VERIFIER),
    /** Whether the key is proven under the current verifier. */
    hasKey: (publicKey: Hex) => s.key.get(publicKey, VERIFIER) !== undefined,
    keyProof: (publicKey: Hex) => (s.key.get(publicKey, VERIFIER) as { proof: Hex } | undefined)?.proof,
    /** Bars a Safe and its signers from the relayer after a relayed tx reverted. */
    deny: (chainId: number, addresses: readonly Address[]) => { for (const a of addresses) s.deny.run(chainId, a.toLowerCase()); },
    denied: (chainId: number, addresses: readonly Address[]) => addresses.some((a) => s.denied.get(chainId, a.toLowerCase()) !== undefined),
  };
}
