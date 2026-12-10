// Converts leanVM's leanSPHINCS test vectors to the JSON fixtures in contracts/test/fixtures/leansphincs.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const LEANVM_COMMIT = 'd0eafcdc75e3f71390c8ed137381cb855474ddb1';
const KNOWN_ANSWER_SHA256 = '0a74b0ba492a2f158146ff23e907eccb3a83d1f8a46331f355f1d541c5fe2ad9';
const REJECTS_SHA256 = '0ab03addfab46c24b4f25390f05145c27e5961a92375d0675882b3e4c138762c';
const LENGTHS = { publicKey: 36, message: 36, signature: 5646 };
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
