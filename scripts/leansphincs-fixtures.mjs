// Converts the leanSPHINCS test vectors of Safu's n20 signer (sdk/wasm/vendor/leanvm, written by its
// write_known_answers test) to the JSON fixtures in contracts/test/fixtures/leansphincs.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const KNOWN_ANSWER_SHA256 = '36de3fc35da014653adf9b31152243c7a0dabe196dcc70dacf3cbe67e3893b3a';
const REJECTS_SHA256 = 'f8a787435bfbe20b252699babeb5f7d7b42491e3306552e96cc5e0b08161b1e6';
const LENGTHS = { publicKey: 40, message: 40, signature: 6772 };
const REJECT_CASES = 21;

const tests = new URL('../sdk/wasm/vendor/leanvm/lean_sphincs/tests/lean_sphincs/', import.meta.url);
const fixtures = new URL('../contracts/test/fixtures/leansphincs/', import.meta.url);

const read = (file, sha256) => {
  const path = fileURLToPath(new URL(file, tests));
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

const [publicKey, signature, ...rest] = read('known_answer.hex', KNOWN_ANSWER_SHA256).split('\n');
if (rest.join('') !== '') throw new Error('known_answer.hex: not two lines');

const cases = read('known_answer_rejects.hex', REJECTS_SHA256)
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
