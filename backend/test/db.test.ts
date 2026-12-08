import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Address, Hex } from 'viem';
import { deployments, earlierDeployments } from '@safu/sdk';
import { openDb } from '../src/db.ts';

const previousSchema = readFileSync(new URL('./fixtures/schema-before-key-verifier.sql', import.meta.url), 'utf8');
const LEGACY_VERIFIER = earlierDeployments.find((d) => d.version === '2.0.4')!.verifier;
const SAFE: Address = '0x5afe5afe5afe5afe5afe5afe5afe5afe5afe5afe';
const SIGNER_A: Address = '0xa0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0';
const SIGNER_B: Address = '0xb0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0';
const legacyKey: Hex = `0x${'aa'.repeat(32)}`;
const legacyProof: Hex = `0x${'a1'.repeat(7740)}`;
const newKey: Hex = `0x${'bb'.repeat(32)}`;
const newProof: Hex = `0x${'b1'.repeat(7740)}`;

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

function previousDb(path: string) {
  const raw = new DatabaseSync(path);
  raw.exec(previousSchema);
  raw.prepare('insert into keys (public_key, proof) values (?, ?)').run(legacyKey, legacyProof);
  const reg = raw.prepare('insert into registrations (chain_id, safe, signer, public_key, signature) values (?, ?, ?, ?, ?)');
  reg.run(1, SAFE, SIGNER_A, legacyKey, '0x11');
  reg.run(1, SAFE, SIGNER_B, newKey, '0x22');
  raw.close();
}

test("a keys table from before the verifier column gets one; its KeyProofs are the legacy verifier's and prove nothing", () => {
  const path = dbPath();
  previousDb(path);
  const db = openDb(path);
  assert.equal(db.hasKey(legacyKey), false);
  assert.equal(db.keyProof(legacyKey), undefined);
  assert.deepEqual(db.registrations(1, SAFE), []);
  db.close();
  assert.deepEqual(keyColumns(path), [['public_key', 0], ['proof', 1], ['verifier', 1]]);
  assert.deepEqual(keyRows(path), [{ public_key: legacyKey, proof: legacyProof, verifier: LEGACY_VERIFIER }]);
});

test('the migration is idempotent, keeps every row, and keys proven under the current verifier count from then on', () => {
  const path = dbPath();
  previousDb(path);
  openDb(path).close();
  const db = openDb(path);
  db.putKey(newKey, newProof);
  assert.equal(db.hasKey(newKey), true);
  assert.equal(db.keyProof(newKey), newProof);
  assert.equal(db.hasKey(legacyKey), false);
  assert.deepEqual(db.registrations(1, SAFE).map((r) => ({ ...r })), [{ safe: SAFE, publicKey: newKey, signer: SIGNER_B, signature: '0x22' }]);
  assert.deepEqual(db.registrations(10, SAFE), []);
  db.close();
  assert.deepEqual(keyRows(path), [
    { public_key: legacyKey, proof: legacyProof, verifier: LEGACY_VERIFIER },
    { public_key: newKey, proof: newProof, verifier: deployments.LeanSphincsVerifier },
  ]);
});

test('a KeyProof under the current verifier replaces a legacy one of the same key, and the first current one stays', () => {
  const path = dbPath();
  previousDb(path);
  const db = openDb(path);
  db.putKey(legacyKey, newProof);
  db.putKey(legacyKey, legacyProof);
  assert.equal(db.hasKey(legacyKey), true);
  assert.equal(db.keyProof(legacyKey), newProof);
  assert.deepEqual(db.registrations(1, SAFE).map((r) => r.signer), [SIGNER_A]);
  db.close();
  assert.deepEqual(keyRows(path), [{ public_key: legacyKey, proof: newProof, verifier: deployments.LeanSphincsVerifier }]);
});

test('a new database has the same keys columns and records the current verifier', () => {
  const path = dbPath();
  const db = openDb(path);
  assert.equal(db.hasKey(newKey), false);
  db.putKey(newKey, newProof);
  db.putKey(newKey, legacyProof);
  assert.equal(db.keyProof(newKey), newProof);
  db.close();
  assert.deepEqual(keyColumns(path), [['public_key', 0], ['proof', 1], ['verifier', 1]]);
  assert.deepEqual(keyRows(path), [{ public_key: newKey, proof: newProof, verifier: deployments.LeanSphincsVerifier }]);
  openDb(path).close();
  assert.deepEqual(keyColumns(path), [['public_key', 0], ['proof', 1], ['verifier', 1]]);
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
