import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addressBookCsv, bookEntries, cleanName, loadBook, MAX_CONTACTS, MAX_NAME, nameKey, parseAddressBookCsv, withContacts, type Contact } from '../src/index.ts';

const A = '0x1111111111111111111111111111111111111111';
const B = '0x52908400098527886E0F7030069857D2E4169EE7'; // EIP-55 test vector
const b = B.toLowerCase();

test('cleanName: hidden and bidi characters dropped, trimmed, capped', () => {
  assert.equal(cleanName('  Alice\u202e ecilA \u200b'), 'Alice ecilA');
  assert.equal(cleanName('\u0000\t\n'), '');
  assert.equal(cleanName('x'.repeat(80)).length, MAX_NAME);
  assert.equal(Array.from(cleanName('😀'.repeat(60))).length, MAX_NAME); // by code point, no split surrogates
});

test('cleanName: emoji sequences, flags and joiner-built scripts survive; tabs become spaces', () => {
  for (const ok of ['👩\u200d💻 Dev', '👨\u200d👩\u200d👧', '🏳\ufe0f\u200d🌈', '❤\ufe0f', '1\ufe0f\u20e3 first', '🏴\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}', 'می\u200cخواهم', 'ශ\u0dca\u200dර\u0dd3', 'Zoë', '東京オフィス']) assert.equal(cleanName(ok), ok.normalize('NFC'));
  assert.equal(cleanName('Cold\twallet\nmain'), 'Cold wallet main');
});

test('cleanName: invisible symbols and selectors between letters are dropped', () => {
  assert.equal(cleanName('\u{1D159}'), ''); // musical null notehead: a symbol nobody sees
  assert.equal(cleanName('A\u{E0100}B'), 'AB');
  assert.equal(cleanName('A\u17b4B\u180bC'), 'ABC');
});

test('cleanName: look-alike addresses are no name', () => {
  for (const bad of ['Ox12ab…cdef', '0х12ab', '０ｘ１２ａｂ', '0x12…cdef', '0x 12ab', '0x1\u03012ab', 'Pay 0x12ab', '12abcd...ef01']) assert.equal(cleanName(bad), '', bad);
  for (const ok of ['Box12', 'Fox Labs', '0x Labs', 'Oxford team']) assert.equal(cleanName(ok), ok, ok);
});

test('nameKey: alike names share a key', () => {
  assert.equal(nameKey('Bob'), nameKey('B\u200dob'));
  assert.equal(nameKey('Bob'), nameKey('ＢＯＢ'));
  assert.equal(nameKey('Treasury Main'), nameKey('treasury  main'));
  assert.notEqual(nameKey('Bob'), nameKey('Rob'));
});

test('cleanName: invisible-only, filler and address-looking names are no name', () => {
  assert.equal(cleanName('Bob\u061c'), 'Bob'); // Arabic letter mark
  assert.equal(cleanName('\u200e\u3164\u2800\u115f\ufe0f'), ''); // marks and blank fillers only
  assert.equal(cleanName('a \u3000\u2028 b'), 'a b'); // exotic spaces collapse
  assert.equal(cleanName('0x1234…abcd'), '');
  assert.equal(cleanName('Treasury 0xAbC'), '');
  assert.equal(cleanName('0x Labs'), '0x Labs');
  assert.equal(cleanName('🏦'), '🏦');
});

test('withContacts: linear on a large book, total capped', () => {
  const many: Contact[] = Array.from({ length: 5_000 }, (_, i) => ({ chainId: 1, address: `0x${(i + 1).toString(16).padStart(40, '0')}` as `0x${string}`, name: `n${i}` }));
  const t = performance.now();
  const book = withContacts({}, many);
  assert.ok(performance.now() - t < 1_000, 'withContacts on 5,000 names stays well under a second');
  assert.equal(Object.keys(book[1]).length, 5_000);
  assert.equal(Object.keys(loadBook(book)[1]).length, 5_000);
  const full = withContacts(book, many.map((c) => ({ ...c, chainId: 100 })));
  assert.throws(() => withContacts(full, [{ chainId: 10, address: A, name: 'one too many' }]), new RegExp(String(MAX_CONTACTS)));
});

test('withContacts: sets, renames, removes on empty name, checksums; drops empty chains', () => {
  let book = withContacts({}, [{ chainId: 1, address: b as `0x${string}`, name: 'Bob' }]);
  assert.deepEqual(book, { 1: { [B]: 'Bob' } });
  book = withContacts(book, [{ chainId: 1, address: B, name: ' Robert ' }, { chainId: 100, address: A, name: 'Al' }]);
  assert.deepEqual(book, { 1: { [B]: 'Robert' }, 100: { [A]: 'Al' } });
  book = withContacts(book, [{ chainId: 1, address: B, name: '' }]);
  assert.deepEqual(book, { 100: { [A]: 'Al' } });
  assert.throws(() => withContacts({}, [{ chainId: 0, address: A, name: 'x' }]), /chain id/);
});

test('loadBook / bookEntries: malformed stored data is dropped', () => {
  const raw = { 1: { [b]: 'Bob', '0xnope': 'x', [A]: 7, ['0x2222222222222222222222222222222222222222']: '  ' }, foo: { [A]: 'A' }, 100: 'str', '-1': { [A]: 'A' } };
  assert.deepEqual(loadBook(raw), { 1: { [B]: 'Bob' } });
  assert.deepEqual(bookEntries(null), []);
  assert.deepEqual(bookEntries('x'), []);
});

test('CSV: round trip with commas, quotes, newlines and formula-looking names', () => {
  const book = withContacts({}, [
    { chainId: 1, address: A, name: 'Smith, "Jr"' },
    { chainId: 1, address: B, name: '=HYPERLINK("x")' },
    { chainId: 100, address: A, name: '+1 desk' },
  ]);
  const csv = addressBookCsv(book);
  assert.match(csv, /^address,name,chainId\n/);
  assert.ok(csv.includes(`${B},"'=HYPERLINK(""x"")",1`), 'formula neutralised and quoted');
  assert.ok(csv.includes(`${A},'+1 desk,100`));
  const back = parseAddressBookCsv(csv);
  assert.equal(back.skipped, 0);
  assert.deepEqual(withContacts({}, back.contacts), book);
});

test('CSV import: BOM, CRLF, any column order, case-insensitive header; bad rows skipped', () => {
  const csv = `\ufeffChainId,Name,Address\r\n1,Bob,${b}\r\n100,"Multi\nline",${A}\r\n1,No address,0x123\r\nx,Bad chain,${A}\r\n0,Zero chain,${A}\r\n1,,${A}\r\n\r\n`;
  const { contacts, skipped } = parseAddressBookCsv(csv);
  assert.deepEqual(contacts, [{ chainId: 1, address: B, name: 'Bob' }, { chainId: 100, address: A, name: 'Multi line' }]);
  assert.equal(skipped, 4);
});

test('CSV import: missing column or empty file throws', () => {
  assert.throws(() => parseAddressBookCsv('address,name\n'), /columns/);
  assert.throws(() => parseAddressBookCsv(''), /columns/);
});
