// Converts leanVM's leanSPHINCS test vectors to the JSON fixtures in contracts/test/fixtures/leansphincs.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const LEANVM_COMMIT = '23fc2efadd510794a15b5d6eea13a881c7cc6bb8';
const KNOWN_ANSWER_SHA256 = 'cbf8c5a6d22b3ce2581076ff1ea7abc6545e5e0e2da4409ccfd472a66a1ac7b2';
const REJECTS_SHA256 = '8531446af8da831ab3af09e8f9582ad0f3ba171c15a578c434ef3d35d62756d8';
const LENGTHS = { publicKey: 36, message: 36, signature: 9930 };
const REJECT_CASES = 21;

if (process.argv.length !== 3) {
  throw new Error(`usage: node scripts/leansphincs-fixtures.mjs <leanVM checkout at ${LEANVM_COMMIT}>`);
}
const tests = join(process.argv[2], 'crates/lean_sphincs/tests/lean_sphincs');
const fixtures = new URL('../contracts/test/fixtures/leansphincs/', import.meta.url);

const read = (path, sha256) => {
  const bytes = readFileSync(path);
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== sha256) throw new Error(`${path}: sha256 ${actual}, pinned ${sha256}`);
  return bytes.toString('utf8');
};

const hex = (name, text, length) => {
  if (!/^(?:[0-9a-f]{2})*$/.test(text) || text.length !== 2 * length) {
    throw new Error(`${name}: not ${length} bytes of lowercase hex`);
  }
  return `0x${text}`;
};

const bytes = (length, step, offset) =>
  `0x${Buffer.from(Array.from({ length }, (_, i) => (step * i + offset) & 0xff)).toString('hex')}`;

const [publicKey, signature, ...rest] = read(join(tests, 'known_answer.hex'), KNOWN_ANSWER_SHA256).split('\n');
if (rest.join('') !== '') throw new Error('known_answer.hex: not two lines');

const cases = read(join(tests, 'known_answer_rejects.hex'), REJECTS_SHA256)
  .trimEnd()
  .split('\n')
  .map((line) => {
    const [name, pk, message, sig, ...extra] = line.split(' ');
    if (!/^[a-z0-9_]+$/.test(name) || extra.length !== 0) throw new Error(`known_answer_rejects.hex: ${line.slice(0, 40)}`);
    return {
      name,
      publicKey: hex(name, pk, LENGTHS.publicKey),
      message: hex(name, message, LENGTHS.message),
      signature: hex(name, sig, LENGTHS.signature),
    };
  });
if (cases.length !== REJECT_CASES) throw new Error(`known_answer_rejects.hex: ${cases.length} cases`);

const files = [
  [
    'known_answer.json',
    {
      seed: bytes(32, 37, 11),
      message: bytes(LENGTHS.message, 7, 3),
      publicKey: hex('publicKey', publicKey, LENGTHS.publicKey),
      signature: hex('signature', signature, LENGTHS.signature),
    },
  ],
  ['rejects.json', { cases }],
];

for (const [file, fixture] of files) {
  writeFileSync(new URL(file, fixtures), `${JSON.stringify(fixture, null, 2)}\n`);
  console.log(`wrote ${file}`);
}
