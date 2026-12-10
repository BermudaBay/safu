import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Address, Hex } from 'viem';
import { deployments, earlierDeployments } from '@safu/sdk';
import { openDb } from '../src/db.ts';

/** Safu 2.0.5's verifier, under which its backend stored n16 KeyProofs. */
const OLD_VERIFIER: Address = earlierDeployments.find((d) => d.version === '2.0.5')!.verifier;
const SAFE: Address = '0x5afe5afe5afe5afe5afe5afe5afe5afe5afe5afe';
const SIGNER_A: Address = '0xa0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0';
const SIGNER_B: Address = '0xb0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0';
const oldKey: Hex = `0x${'aa'.repeat(32)}`;
const oldProof: Hex = `0x${'a1'.repeat(7740)}`;
const newKey: Hex = `0x${'bb'.repeat(36)}`;
const newProof: Hex = `0x${'b1'.repeat(5646)}`;

const dbPath = () => join(mkdtempSync(join(tmpdir(), 'safu-db-')), 'safu.sqlite');

function query(path: string, sql: string) {
  const raw = new DatabaseSync(path, { readOnly: true });
  try {
    return raw.prepare(sql).all().map((r) => ({ ...r }));
  } finally {
    raw.close();
  }
}

const keyRows = (path: string) => query(path, 'select public_key, proof, verifier from keys order by public_key');
const keyColumns = (path: string) => query(path, "select name, \"notnull\" from pragma_table_info('keys') order by cid").map((r) => [r.name, r.notnull]);

function dbWithOldKey(path: string) {
  openDb(path).close();
  const raw = new DatabaseSync(path);
  raw.prepare('insert into keys (public_key, proof, verifier) values (?, ?, ?)').run(oldKey, oldProof, OLD_VERIFIER);
  const reg = raw.prepare('insert into registrations (chain_id, safe, signer, public_key, signature) values (?, ?, ?, ?, ?)');
  reg.run(1, SAFE, SIGNER_A, oldKey, '0x11');
  reg.run(1, SAFE, SIGNER_B, newKey, '0x22');
  raw.close();
}

test('a KeyProof stored under another verifier proves nothing; keys proven under the current verifier count', () => {
  const path = dbPath();
  dbWithOldKey(path);
  const db = openDb(path);
  assert.equal(db.hasKey(oldKey), false);
  assert.equal(db.keyProof(oldKey), undefined);
  assert.deepEqual(db.registrations(1, SAFE), []);
  db.putKey(newKey, newProof);
  assert.equal(db.hasKey(newKey), true);
  assert.equal(db.keyProof(newKey), newProof);
  assert.deepEqual(db.registrations(1, SAFE).map((r) => ({ ...r })), [{ safe: SAFE, publicKey: newKey, signer: SIGNER_B, signature: '0x22' }]);
  assert.deepEqual(db.registrations(10, SAFE), []);
  db.close();
  assert.deepEqual(keyRows(path), [
    { public_key: oldKey, proof: oldProof, verifier: OLD_VERIFIER },
    { public_key: newKey, proof: newProof, verifier: deployments.LeanSphincsVerifier },
  ]);
});

test('a KeyProof under the current verifier replaces one under another verifier, and the first current one stays', () => {
  const path = dbPath();
  dbWithOldKey(path);
  const db = openDb(path);
  db.putKey(oldKey, newProof);
  db.putKey(oldKey, oldProof);
  assert.equal(db.hasKey(oldKey), true);
  assert.equal(db.keyProof(oldKey), newProof);
  assert.deepEqual(db.registrations(1, SAFE).map((r) => r.signer), [SIGNER_A]);
  db.close();
  assert.deepEqual(keyRows(path), [{ public_key: oldKey, proof: newProof, verifier: deployments.LeanSphincsVerifier }]);
});

test('a new database records the current verifier with each KeyProof', () => {
  const path = dbPath();
  const db = openDb(path);
  assert.equal(db.hasKey(newKey), false);
  db.putKey(newKey, newProof);
  db.putKey(newKey, oldProof);
  assert.equal(db.keyProof(newKey), newProof);
  db.close();
  assert.deepEqual(keyColumns(path), [['public_key', 0], ['proof', 1], ['verifier', 1]]);
  assert.deepEqual(keyRows(path), [{ public_key: newKey, proof: newProof, verifier: deployments.LeanSphincsVerifier }]);
});

test('a replaced registration cannot be replayed', () => {
  const db = openDb(':memory:');
  const reg = { safe: SAFE, signer: SIGNER_A, publicKey: `0x${'01'.repeat(32)}` as Hex, signature: '0x11' as Hex };
  const next = { ...reg, publicKey: `0x${'02'.repeat(32)}` as Hex };
  db.putRegistration(1, reg);
  db.putRegistration(1, reg);
  assert.equal(db.superseded(1, reg), false);
  db.putRegistration(1, next);
  assert.equal(db.superseded(1, reg), true);
  assert.equal(db.superseded(1, next), false);
  assert.equal(db.superseded(10, reg), false);
  db.close();
});
