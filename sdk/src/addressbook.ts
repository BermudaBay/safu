import { getAddress, isAddress, type Address } from 'viem';

/** Names the user gave addresses, per chain id: Safe{Wallet}'s shape (chain id -> checksummed address -> name). */
export type AddressBook = Record<string, Record<Address, string>>;
export type Contact = { chainId: number; address: Address; name: string };

export const MAX_NAME = 50;
export const MAX_CONTACT_ROWS = 5_000;
/** Names in the whole book, every chain. */
export const MAX_CONTACTS = 10_000;

/** Line breaks and tabs become spaces (a name pasted from a spreadsheet keeps its word gaps). */
const BREAKS = /[\t\n\v\f\r\u0085\u2028\u2029]/g;
/**
 * Characters that can disguise a name: controls, bidi and other format marks, private use, unassigned, blank fillers and
 * invisible variation selectors. KEEP wins: ZWNJ/ZWJ and tag characters build emoji, flags and Persian/Indic words.
 */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2800\u3164\uffa0\u{e0100}-\u{e01ef}]/u;
const KEEP = /[\u200c\u200d\u{e0020}-\u{e007f}]/u;
/** Something a reader sees: letters, digits, punctuation, currency or math signs, emoji. */
const VISIBLE = /[\p{L}\p{N}\p{P}\p{Sc}\p{Sm}\p{Extended_Pictographic}]/u;
/** Reads like an address ("0x12ab", "Ox12…", "0х 12ab"), checked on the folded form: it could pass for one next to another address. */
const ADDRESS_LIKE = /(?:^|[^\p{L}\p{N}])[0oοо]\s*[x×х]\s*[0-9a-fасе]{2,}|[0-9a-f]{3,}\s*(?:\.\.\.|…)\s*[0-9a-f]{3,}/u;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Compatibility-folded (fullwidth, ligatures), marks, joiners and selectors dropped, lower case: what the eye compares. */
const fold = (s: string) => s.normalize('NFKD').replace(/[\p{M}\p{Cf}\u034f\u{e0100}-\u{e01ef}]/gu, '').toLowerCase();

/** Two names with the same key look alike (case, width, accents, joiners and spaces ignored). */
export const nameKey = (name: string) => fold(name).replace(/\s+/g, '');

/**
 * A name as stored: disguising characters dropped, whitespace collapsed, at most MAX_NAME characters (graphemes).
 * '' (no name) when nothing visible is left or it reads like an address.
 */
export function cleanName(name: string): string {
  const kept = Array.from(name.normalize('NFC').replace(BREAKS, ' ')).filter((ch) => KEEP.test(ch) || !HIDDEN.test(ch)).join('');
  const s = Array.from(graphemes.segment(kept.replace(/\s+/g, ' ').trim()), (g) => g.segment).slice(0, MAX_NAME).join('').trim();
  return VISIBLE.test(s) && !ADDRESS_LIKE.test(fold(s)) ? s : '';
}

const chainOk = (id: number) => Number.isSafeInteger(id) && id > 0;

/** The contacts of a stored book; anything malformed is dropped. */
export function bookEntries(raw: unknown): Contact[] {
  const out: Contact[] = [];
  if (!raw || typeof raw !== 'object') return out;
  for (const [chain, names] of Object.entries(raw)) {
    const chainId = Number(chain);
    if (!chainOk(chainId) || !names || typeof names !== 'object') continue;
    for (const [a, n] of Object.entries(names)) {
      const name = typeof n === 'string' ? cleanName(n) : '';
      if (name && isAddress(a, { strict: false })) out.push({ chainId, address: getAddress(a), name });
    }
  }
  return out;
}

const size = (book: AddressBook) => Object.values(book).reduce((n, names) => n + Object.keys(names).length, 0);

/** The book with `contacts` set (an empty name removes that address); each touched chain is copied once. */
export function withContacts(book: AddressBook, contacts: readonly Contact[]): AddressBook {
  const next: AddressBook = { ...book };
  const touched = new Set<string>();
  for (const c of contacts) {
    if (!chainOk(c.chainId)) throw new Error(`Bad chain id ${c.chainId}`);
    const key = String(c.chainId);
    if (!touched.has(key)) {
      next[key] = { ...next[key] };
      touched.add(key);
    }
    const address = getAddress(c.address);
    const name = cleanName(c.name);
    if (name) next[key][address] = name;
    else delete next[key][address];
  }
  for (const key of touched) if (!Object.keys(next[key]).length) delete next[key];
  if (size(next) > MAX_CONTACTS) throw new Error(`An address book holds at most ${MAX_CONTACTS} names`);
  return next;
}

/** A clean book from anything stored (at most MAX_CONTACTS names). */
export const loadBook = (raw: unknown): AddressBook => withContacts({}, bookEntries(raw).slice(0, MAX_CONTACTS));

/** One CSV field: a leading formula character is neutralised for spreadsheets, then quoted when needed. */
function field(s: string): string {
  const v = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** Safe{Wallet}'s address book CSV: header `address,name,chainId`, every chain. */
export function addressBookCsv(book: AddressBook): string {
  const rows = bookEntries(book).map((c) => `${c.address},${field(c.name)},${c.chainId}`);
  return `${['address,name,chainId', ...rows].join('\n')}\n`;
}

/** RFC 4180 records: quoted fields, doubled quotes, LF or CRLF. */
function records(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let f = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') f += ch;
      else if (text[i + 1] === '"') {
        f += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"' && f === '') quoted = true;
    else if (ch === ',') {
      row.push(f);
      f = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(f);
      out.push(row);
      row = [];
      f = '';
    } else f += ch;
  }
  if (f !== '' || row.length) {
    row.push(f);
    out.push(row);
  }
  return out;
}

/**
 * Contacts from a Safe{Wallet} address book CSV (columns address, name, chainId in any order). Rows with a bad
 * address, chain id or name are counted in `skipped`, not imported; a missing column throws.
 */
export function parseAddressBookCsv(text: string): { contacts: Contact[]; skipped: number } {
  const rows = records(text.replace(/^\ufeff/, '')).filter((r) => r.some((c) => c.trim()));
  const header = (rows.shift() ?? []).map((h) => h.trim().toLowerCase());
  const [ai, ni, ci] = ['address', 'name', 'chainid'].map((h) => header.indexOf(h));
  if (ai < 0 || ni < 0 || ci < 0) throw new Error('Expected the columns address, name and chainId');
  if (rows.length > MAX_CONTACT_ROWS) throw new Error(`More than ${MAX_CONTACT_ROWS} rows`);
  const contacts: Contact[] = [];
  let skipped = 0;
  for (const r of rows) {
    const a = (r[ai] ?? '').trim();
    const c = (r[ci] ?? '').trim();
    const chainId = /^\d+$/.test(c) ? Number(c) : NaN;
    const name = cleanName((r[ni] ?? '').replace(/^'(?=[=+\-@])/, ''));
    if (!isAddress(a, { strict: false }) || !chainOk(chainId) || !name) skipped++;
    else contacts.push({ chainId, address: getAddress(a), name });
  }
  return { contacts, skipped };
}
