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
create table if not exists keys (public_key text primary key, proof text not null);
create table if not exists relay_denied (chain_id integer not null, address text not null, primary key (chain_id, address));
create table if not exists superseded (
  chain_id integer not null, safe text not null, signer text not null, public_key text not null,
  primary key (chain_id, safe, signer, public_key));
