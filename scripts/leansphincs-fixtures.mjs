// Converts leanVM's leanSPHINCS test vectors to the JSON fixtures in contracts/test/fixtures/leansphincs.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const LEANVM_COMMIT = 'b813e6792f81be77b6b6bef8baae539a0426fe48';
const ETHLIB_COMMIT = 'c4474ed422d83b6b735ef802ee43960abe1b788f';
const ETHLIB_SHA256SUMS_SHA256 = '3c19fed9db3c69960817550ad3efac63f67953d1264763258e388b37ad3c5a3e';
const KNOWN_ANSWER_SHA256 = '23b5637e7f8753607b50d673c80de4561eea54c75aea92d2674d2f011a136b81';

const KINDS = {
  key_gen: {
    inputs: ['seed'],
    output: 'string',
    fixture: ({ seed }, output) => ({ seed, rejected: output === null, publicKey: output ?? '0x' }),
  },
  sign: {
    inputs: ['seed', 'message'],
    output: 'string',
    fixture: ({ seed, message }, output) => ({ seed, message, rejected: output === null, signature: output ?? '0x' }),
  },
  verify: {
    inputs: ['public_key', 'message', 'signature'],
    output: 'boolean',
    fixture: ({ public_key, message, signature }, output) => ({
      publicKey: public_key,
      message,
      signature,
      rejected: output === null,
      verifies: output === true,
    }),
  },
};

if (process.argv.length !== 3) {
  throw new Error(`usage: node scripts/leansphincs-fixtures.mjs <leanVM checkout at ${LEANVM_COMMIT}>`);
}
const tests = join(process.argv[2], 'crates/lean_sphincs/tests/lean_sphincs');
const ethlib = join(tests, 'ethlib');
const fixtures = new URL('../contracts/test/fixtures/leansphincs/', import.meta.url);

const read = (path, sha256) => {
  const bytes = readFileSync(path);
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== sha256) throw new Error(`${path}: sha256 ${actual}, pinned ${sha256}`);
  return bytes.toString('utf8');
};

const value = (raw) => {
  if (raw === 'null') return null;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  const hex = raw.match(/^'(0x(?:[0-9a-f]{2})*)'$/);
  if (!hex) throw new Error(`unknown value ${raw}`);
  return hex[1];
};

const parseCase = (path, text) => {
  const [header, ...lines] = text.split('\n');
  const end = lines.pop();
  const output = lines.pop()?.match(/^output: (.+)$/);
  const fields = lines.map((line) => line.match(/^ {2}(\w+): (.+)$/));
  if (header !== 'input:' || end !== '' || !output || fields.some((field) => !field)) {
    throw new Error(`${path}: not a case`);
  }
  return { fields: fields.map(([, key, raw]) => [key, value(raw)]), output: value(output[1]) };
};

const convert = (kind, name, path, text) => {
  const { inputs, output: outputType, fixture } = KINDS[kind];
  const { fields, output } = parseCase(path, text);
  const input = Object.fromEntries(fields);
  if (fields.length !== inputs.length || inputs.some((key) => typeof input[key] !== 'string')) {
    throw new Error(`${path}: inputs ${fields.map(([key]) => key)}, expected ${inputs}`);
  }
  if (output !== null && typeof output !== outputType) {
    throw new Error(`${path}: output ${output}, expected ${outputType} or null`);
  }
  return { name, ...fixture(input, output) };
};

const bytes32 = (step, offset) =>
  `0x${Buffer.from(Array.from({ length: 32 }, (_, i) => (step * i + offset) & 0xff)).toString('hex')}`;

if (readFileSync(join(ethlib, 'COMMIT'), 'utf8') !== `${ETHLIB_COMMIT}\n`) {
  throw new Error(`${ethlib}: not EthLib ${ETHLIB_COMMIT}`);
}
const sums = read(join(ethlib, 'SHA256SUMS'), ETHLIB_SHA256SUMS_SHA256)
  .split('\n')
  .filter((line) => line !== '' && !line.startsWith('#'))
  .map((line) => line.split('  '));

const files = Object.keys(KINDS).map((kind) => [
  `${kind}.json`,
  {
    cases: sums
      .filter(([, path]) => path.startsWith(`${kind}/`))
      .map(([sha256, path]) => convert(kind, path.split('/')[1], path, read(join(ethlib, path), sha256)))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
  },
]);

const [publicKey, signature] = read(join(tests, 'known_answer.hex'), KNOWN_ANSWER_SHA256).trimEnd().split('\n');
files.push([
  'known_answer.json',
  { seed: bytes32(37, 11), message: bytes32(7, 3), publicKey: `0x${publicKey}`, signature: `0x${signature}` },
]);

for (const [file, fixture] of files) {
  writeFileSync(new URL(file, fixtures), `${JSON.stringify(fixture, null, 2)}\n`);
  console.log(`wrote ${file}`);
}
