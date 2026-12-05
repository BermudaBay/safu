import { batch, contractCall, erc20Abi, erc20Transfer, ethTransfer, messageHash, parseTypedData, signMessageCall, type Call, type SafeMessage } from '@safu/sdk';
import { Check, Copy, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { formatUnits, getAddress, isHex, parseUnits, zeroAddress, type Address, type Hex } from 'viem';
import { Link, useLocation } from 'wouter';
import { saveMessage } from '../lib/messages.ts';
import { useApp, useSafe } from '../lib/state.tsx';
import { amount, errMsg, sameHex } from '../lib/utils.ts';
import { Button, Card, Field, Input, Loading, Notice, Segmented, Select, Textarea } from '../ui/kit.tsx';
import { AddressBookList } from './addressbook.tsx';
import { useAssets, type Asset } from './assets.tsx';
import { OffchainSign } from './messages.tsx';
import { Review, validAddress } from './tx.tsx';

type Kind = 'eth' | 'erc20' | 'call' | 'batch' | 'message';
type Row = { to: string; value: string; data: string };
const emptyRow: Row = { to: '', value: '', data: '' };
/** An address and an amount side by side on wide pages. */
const pair = 'grid gap-3 @3xl/main:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]';

function toCall(r: Row, decimals: number): Call {
  if (!validAddress(r.to)) throw new Error(`Bad address ${r.to || '(empty)'}`);
  const data = (r.data.trim() || '0x') as Hex;
  if (!isHex(data) || data.length % 2) throw new Error('Data must be hex');
  return contractCall(getAddress(r.to.trim()), data, r.value.trim() ? parseUnits(r.value.trim(), decimals) : 0n);
}

/** The address book name of a typed address, as a field hint. */
function useSavedName(value: string) {
  const { nameOf } = useApp();
  const name = validAddress(value) ? nameOf(value.trim()) : undefined;
  return name && `Address book: ${name}`;
}

function CallFields({ row, set, id }: { row: Row; set: (r: Row) => void; id: string }) {
  const { chain } = useApp();
  const saved = useSavedName(row.to);
  return (
    <div className="flex flex-col gap-3">
      <div className={pair}>
        <Field label="To" htmlFor={`${id}-to`} hint={saved}>
          <Input id={`${id}-to`} mono list="address-book" placeholder="0x…" value={row.to} onChange={(e) => set({ ...row, to: e.target.value })} />
        </Field>
        <Field label={`Value (${chain.nativeCurrency.symbol})`} htmlFor={`${id}-value`}>
          <Input id={`${id}-value`} inputMode="decimal" placeholder="0" value={row.value} onChange={(e) => set({ ...row, value: e.target.value })} />
        </Field>
      </div>
      <Field label="Data" htmlFor={`${id}-data`}>
        <Textarea id={`${id}-data`} mono rows={2} placeholder="0x" value={row.data} onChange={(e) => set({ ...row, data: e.target.value })} />
      </Field>
    </div>
  );
}

function CopySignature({ value }: { value: Hex }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button onClick={() => navigator.clipboard.writeText(value).then(() => setCopied(true), () => {})}>
      {copied ? <Check /> : <Copy />}{copied ? 'Copied' : 'Copy signature'}
    </Button>
  );
}

/** `token` preselects the token of an ERC-20 transfer. */
export function NewTx({ kind: initial, token: initialToken }: { kind?: string; token?: Address }) {
  const app = useApp();
  const { info, address } = useSafe();
  const [, navigate] = useLocation();
  const assets = useAssets();
  const [kind, setKind] = useState<Kind>((['eth', 'erc20', 'call', 'batch', 'message'] as const).find((k) => k === initial) ?? 'eth');
  const [msg, setMsg] = useState('');
  const [call, setCall] = useState<Call | null>(null);
  const [offchain, setOffchain] = useState<SafeMessage | null>(null);
  const [signature, setSignature] = useState<Hex | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [to, setTo] = useState('');
  const [token, setToken] = useState<string>(initialToken ?? '');
  const [other, setOther] = useState(false);
  const [value, setValue] = useState('');
  const [row, setRow] = useState<Row>(emptyRow);
  const [rows, setRows] = useState<Row[]>([emptyRow, emptyRow]);
  const savedTo = useSavedName(to);
  if (!info) return <Loading />;
  if (!info.isPQ) {
    return (
      <Notice tone="warn" title="ECDSA owners">
        Upgrade this Safe first. <Link href={`/safe/${address}/migrate`} className="font-semibold underline underline-offset-4">Migrate</Link>
      </Notice>
    );
  }
  if (signature) {
    return (
      <Card title="Message signed">
        <p className="text-sm text-body">Give the app this signature: it checks it with the Safe (EIP-1271 isValidSignature).</p>
        <p className="truncate rounded-md bg-surface-soft p-3 font-mono text-xs text-ink">{signature}</p>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => navigate(`/safe/${address}/transactions/messages`)}>Done</Button>
          <CopySignature value={signature} />
        </div>
      </Card>
    );
  }
  if (offchain) return <Card><OffchainSign message={offchain} onSigned={setSignature} onCancel={() => setOffchain(null)} /></Card>;
  if (call) return <Card><Review call={call} onBack={() => setCall(null)} onDone={() => navigate(`/safe/${address}/transactions${kind === 'message' ? '/messages' : ''}`)} /></Card>;

  // A message is EIP-712 typed data when it parses as such, else text (personal_sign).
  const typed = (() => {
    try {
      return { data: kind === 'message' ? parseTypedData(msg) : undefined };
    } catch (e) {
      return { error: errMsg(e) };
    }
  })();
  const message: SafeMessage | undefined = !msg.trim() ? undefined : typed.data ? { kind: 'typed', typedData: typed.data } : typed.error ? undefined : { kind: 'text', text: msg };

  const decimals = app.chain.nativeCurrency.decimals;
  // Tokens with a balance (and the preselected one) to pick from; "Other" takes any address.
  const listed = (assets.data ?? []).filter((a): a is Asset & { address: Address } => !!a.address && (a.balance > 0n || sameHex(a.address, token)));
  const picked = other ? undefined : listed.find((a) => sameHex(a.address, token)) ?? (token ? undefined : listed[0]);
  const max = kind === 'eth' ? { balance: info.balance, decimals } : picked;
  const next = async () => {
    setError(null);
    setBusy(true);
    try {
      if (kind === 'eth') {
        if (!validAddress(to)) throw new Error('Bad recipient');
        setCall(ethTransfer(getAddress(to.trim()), parseUnits(value.trim() || '0', decimals)));
      } else if (kind === 'erc20') {
        const t = picked?.address ?? (validAddress(token) ? getAddress(token.trim()) : undefined);
        if (!t || !validAddress(to)) throw new Error('Bad address');
        const dec = picked?.decimals ?? (await app.client.readContract({ address: t, abi: erc20Abi, functionName: 'decimals' }));
        setCall(erc20Transfer(t, getAddress(to.trim()), parseUnits(value.trim() || '0', dec)));
      } else if (kind === 'message') {
        if (!message) throw new Error(typed.error ? `Typed data: ${typed.error}` : 'Enter a message');
        if (info.offchainMessages) return setOffchain(message);
        const hash = messageHash(message);
        await saveMessage(app.platform.storage, hash, message);
        setCall(signMessageCall(hash));
      } else if (kind === 'call') {
        setCall(toCall(row, decimals));
      } else {
        setCall(batch(rows.map((r) => toCall(r, decimals))));
      }
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <AddressBookList />
      <Segmented
        className="self-start"
        value={kind}
        onChange={(k) => { setKind(k); setError(null); }}
        items={[{ value: 'eth', label: app.chain.nativeCurrency.symbol }, { value: 'erc20', label: 'ERC-20' }, { value: 'call', label: 'Call' }, { value: 'batch', label: 'Batch' }, { value: 'message', label: 'Message' }]}
      />
      {(kind === 'eth' || kind === 'erc20') && (
        <div className="flex flex-col gap-3">
          {kind === 'erc20' && listed.length > 0 && (
            <Field label="Token" htmlFor="tx-token-pick">
              <Select
                id="tx-token-pick"
                className="h-auto border-0 p-0 pr-6"
                value={picked?.address ?? 'other'}
                onChange={(e) => { setOther(e.target.value === 'other'); setToken(e.target.value === 'other' ? '' : e.target.value); }}
              >
                {listed.map((a) => <option key={a.address} value={a.address}>{a.symbol} · {amount(a.balance, a.decimals)}</option>)}
                <option value="other">Other…</option>
              </Select>
            </Field>
          )}
          {kind === 'erc20' && !picked && (
            <Field label="Token address" htmlFor="tx-token">
              <Input id="tx-token" mono placeholder="0x…" value={token} onChange={(e) => setToken(e.target.value)} />
            </Field>
          )}
          <div className={pair}>
            <Field label="Recipient" htmlFor="tx-to" hint={savedTo}>
              <Input id="tx-to" mono list="address-book" placeholder="0x…" value={to} onChange={(e) => setTo(e.target.value)} />
            </Field>
            <Field
              label={kind === 'eth' ? `Amount (${app.chain.nativeCurrency.symbol})` : picked ? `Amount (${picked.symbol})` : 'Amount'}
              htmlFor="tx-amount"
              aside={max && <Button variant="secondary" size="sm" disabled={!max.balance} onClick={() => setValue(formatUnits(max.balance, max.decimals))}>Max</Button>}
            >
              <Input id="tx-amount" inputMode="decimal" placeholder="0" value={value} onChange={(e) => setValue(e.target.value)} />
            </Field>
          </div>
        </div>
      )}
      {kind === 'call' && <CallFields id="call" row={row} set={setRow} />}
      {kind === 'message' && (
        <div className="flex flex-col gap-3">
          <Field
            label="Message"
            htmlFor="message"
            hint={typed.error ? `Looks like typed data but does not hash: ${typed.error}` : typed.data ? 'EIP-712 typed data' : 'Text, signed as personal_sign (EIP-191). Paste JSON for EIP-712 typed data.'}
          >
            <Textarea id="message" rows={6} mono={!!typed.data} value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="Text, or EIP-712 typed data as JSON" />
          </Field>
          {message && <p className="text-xs text-mute">Hash <span className="text-address break-all">{messageHash(message)}</span></p>}
          <Notice title="Signed on chain">
            The Safe signs once this transaction is executed with enough owner signatures. Apps then verify it with isValidSignature(hash, 0x).
            {info.fallbackHandler === zeroAddress && ' This Safe has no fallback handler, so apps cannot verify its messages yet.'}
          </Notice>
        </div>
      )}
      {kind === 'batch' && (
        <div className="flex flex-col gap-4">
          {rows.map((r, i) => (
            <div key={i} className="flex flex-col gap-2">
              <div className="flex h-8 items-center justify-between">
                <p className="section-label">Call {i + 1}</p>
                {rows.length > 1 && (
                  <Button variant="ghost" size="icon-sm" aria-label="Remove call" onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 /></Button>
                )}
              </div>
              <CallFields id={`b${i}`} row={r} set={(n) => setRows(rows.map((x, j) => (j === i ? n : x)))} />
            </div>
          ))}
          <Button variant="secondary" size="sm" className="self-start" onClick={() => setRows([...rows, emptyRow])}><Plus />Add call</Button>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-danger-ink">{error}</p>}
      <Button className="self-end" busy={busy} onClick={next}>Next</Button>
    </Card>
  );
}
