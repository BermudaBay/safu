import { addressBookCsv, cleanName, MAX_NAME, nameKey, parseAddressBookCsv } from '@safu/sdk';
import { Download, Pencil, Plus, Trash2, Upload, X } from 'lucide-react';
import { useContext, useRef, useState } from 'react';
import { toast } from 'sonner';
import { getAddress, type Address } from 'viem';
import { useApp } from '../lib/state.tsx';
import { errMsg, sameHex } from '../lib/utils.ts';
import { AddressText, Blockie, Button, Card, CopyButton, Field, Input, ShellCtx } from '../ui/kit.tsx';
import { validAddress } from './tx.tsx';

const MAX_FILE = 1_000_000;

/** Address book suggestions for an address input with `list="address-book"`. */
export function AddressBookList() {
  const { addressBook } = useApp();
  return (
    <datalist id="address-book">
      {Object.entries(addressBook).map(([a, name]) => <option key={a} value={a} label={name} />)}
    </datalist>
  );
}

/** Add an address, or rename `initial`. */
function ContactForm({ initial, onDone }: { initial?: { address: Address; name: string }; onDone: () => void }) {
  const app = useApp();
  const [address, setAddress] = useState<string>(initial?.address ?? '');
  const [name, setName] = useState(initial?.name ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const saved = !initial && validAddress(address) ? app.nameOf(address.trim()) : undefined;
  const clean = cleanName(name);
  // The same name on two addresses is how a lookalike gets past a glance.
  const twin = clean && Object.entries(app.addressBook).find(([a, n]) => nameKey(n) === nameKey(clean) && !sameHex(a, address.trim()))?.[0];
  const save = async () => {
    setError(null);
    if (!validAddress(address)) return setError('Bad address');
    if (!clean) return setError(name.trim() ? 'Use letters or digits, and nothing that reads like an address' : 'Enter a name');
    setBusy(true);
    try {
      await app.saveContacts([{ chainId: app.chainId, address: getAddress(address.trim()), name }]);
      onDone();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-3 rounded-md border border-border p-3">
      <Field label="Address" htmlFor="ab-address" hint={saved && `Saved as ${saved}: saving renames it.`}>
        <Input id="ab-address" mono autoFocus={!initial} disabled={!!initial} placeholder="0x…" value={address} onChange={(e) => setAddress(e.target.value)} />
      </Field>
      <Field label="Name" htmlFor="ab-name" hint={twin && `${clean} already names ${twin.slice(0, 6)}…${twin.slice(-4)}: use a distinct name.`}>
        <Input
          id="ab-name"
          autoFocus={!!initial}
          maxLength={MAX_NAME}
          placeholder="e.g. Treasury"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void save()}
        />
      </Field>
      {error && <p role="alert" className="text-sm text-danger-ink">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" size="sm" onClick={onDone}>Cancel</Button>
        <Button size="sm" busy={busy} onClick={save}>Save</Button>
      </div>
    </div>
  );
}

/** Names for addresses on this chain: shown next to those addresses everywhere; CSV import / export as in Safe{Wallet}. */
export function AddressBook() {
  const app = useApp();
  const compact = useContext(ShellCtx) === 'compact';
  const [form, setForm] = useState<'new' | Address | null>(null);
  const [query, setQuery] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const entries = Object.entries(app.addressBook)
    .map(([address, name]) => ({ address: address as Address, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const q = query.trim().toLowerCase();
  const shown = q ? entries.filter((e) => e.name.toLowerCase().includes(q) || e.address.toLowerCase().includes(q)) : entries;
  const total = Object.values(app.addressBooks).reduce((n, b) => n + Object.keys(b).length, 0);

  const exportCsv = () => {
    const url = URL.createObjectURL(new Blob([addressBookCsv(app.addressBooks)], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'safu-address-book.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  const importCsv = async (f?: File) => {
    if (!f) return;
    try {
      if (f.size > MAX_FILE) throw new Error('That file is too large for an address book');
      const { contacts, skipped } = parseAddressBookCsv(await f.text());
      await app.saveContacts(contacts);
      const here = contacts.filter((c) => c.chainId === app.chainId).length;
      toast.success(`Imported ${contacts.length} (${here} on ${app.chain.name})${skipped ? `; skipped ${skipped} invalid` : ''}`);
    } catch (e) {
      app.fail(e);
    } finally {
      if (file.current) file.current.value = '';
    }
  };
  const remove = async (e: { address: Address; name: string }) => {
    await app.saveContacts([{ chainId: app.chainId, address: e.address, name: '' }]);
    toast(`Removed ${e.name}`, { action: { label: 'Undo', onClick: () => void app.saveContacts([{ chainId: app.chainId, address: e.address, name: e.name }]) } });
  };

  return (
    <Card
      title={`On ${app.chain.name}`}
      aside={(
        <div className="ml-auto flex flex-wrap items-center gap-1">
          <Button variant="secondary" size="sm" onClick={() => file.current?.click()}><Upload />Import</Button>
          <Button variant="secondary" size="sm" disabled={!total} onClick={exportCsv}><Download />Export</Button>
          <Button size="sm" onClick={() => setForm(form === 'new' ? null : 'new')}>{form === 'new' ? <X /> : <Plus />}{form === 'new' ? 'Cancel' : 'Add'}</Button>
          <input ref={file} type="file" accept=".csv,text/csv" hidden onChange={(e) => void importCsv(e.target.files?.[0])} />
        </div>
      )}
    >
      {form === 'new' && <ContactForm onDone={() => setForm(null)} />}
      {(entries.length > 5 || query) && (
        <Field label="Search" htmlFor="ab-search">
          <Input id="ab-search" placeholder="Name or address" value={query} onChange={(e) => setQuery(e.target.value)} />
        </Field>
      )}
      {!entries.length ? (
        <p className="py-8 text-center text-sm text-mute">No names on {app.chain.name} yet. Add one, or import a CSV exported from Safe&#123;Wallet&#125;.</p>
      ) : (
        <div className="flex flex-col">
          {shown.map((e) => (form === e.address ? <ContactForm key={e.address} initial={e} onDone={() => setForm(null)} /> : (
            <div key={e.address} className="flex min-h-14 items-center gap-3 border-b border-border py-2.5 last:border-0">
              <Blockie address={e.address} size={compact ? 28 : 32} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{e.name}</span>
                <AddressText address={e.address} named={false} truncate={compact} lead={compact ? 8 : 6} className={compact ? 'block text-xs' : 'block break-all text-xs'} />
              </span>
              <CopyButton value={e.address} label={`Copy the address of ${e.name}`} />
              <Button variant="ghost" size="icon-sm" aria-label={`Rename ${e.name}`} title="Rename" onClick={() => setForm(e.address)}><Pencil /></Button>
              <Button variant="ghost" size="icon-sm" aria-label={`Remove ${e.name}`} title="Remove" onClick={() => void remove(e)}><Trash2 /></Button>
            </div>
          )))}
          {q && !shown.length && <p className="py-4 text-center text-sm text-mute">No match</p>}
        </div>
      )}
      <p className="text-xs text-mute">Names stay on this device and show next to their addresses across the app. Export a CSV to back them up or move them.</p>
    </Card>
  );
}
