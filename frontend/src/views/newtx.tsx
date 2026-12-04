import { batch, contractCall, erc20Abi, erc20Transfer, ethTransfer, type Call } from '@safu/sdk';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { getAddress, isHex, parseUnits, type Address, type Hex } from 'viem';
import { Link, useLocation } from 'wouter';
import { useApp, useSafe } from '../lib/state.tsx';
import { errMsg } from '../lib/utils.ts';
import { Button, Card, Field, Input, Loading, Notice, Segmented, Textarea } from '../ui/kit.tsx';
import { Review, validAddress } from './tx.tsx';

type Kind = 'eth' | 'erc20' | 'call' | 'batch';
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

function CallFields({ row, set, id }: { row: Row; set: (r: Row) => void; id: string }) {
  const { chain } = useApp();
  return (
    <div className="flex flex-col gap-3">
      <div className={pair}>
        <Field label="To" htmlFor={`${id}-to`}>
          <Input id={`${id}-to`} mono placeholder="0x…" value={row.to} onChange={(e) => set({ ...row, to: e.target.value })} />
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

export function NewTx({ kind: initial }: { kind?: string }) {
  const app = useApp();
  const { info, address } = useSafe();
  const [, navigate] = useLocation();
  const [kind, setKind] = useState<Kind>((['eth', 'erc20', 'call', 'batch'] as const).find((k) => k === initial) ?? 'eth');
  const [call, setCall] = useState<Call | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [to, setTo] = useState('');
  const [token, setToken] = useState('');
  const [value, setValue] = useState('');
  const [row, setRow] = useState<Row>(emptyRow);
  const [rows, setRows] = useState<Row[]>([emptyRow, emptyRow]);
  if (!info) return <Loading />;
  if (!info.isPQ) {
    return (
      <Notice tone="warn" title="ECDSA owners">
        Upgrade this Safe first. <Link href={`/safe/${address}/migrate`} className="font-semibold underline underline-offset-4">Migrate</Link>
      </Notice>
    );
  }
  if (call) return <Card><Review call={call} onBack={() => setCall(null)} onDone={() => navigate(`/safe/${address}/queue`)} /></Card>;

  const decimals = app.chain.nativeCurrency.decimals;
  const next = async () => {
    setError(null);
    setBusy(true);
    try {
      if (kind === 'eth') {
        if (!validAddress(to)) throw new Error('Bad recipient');
        setCall(ethTransfer(getAddress(to.trim()), parseUnits(value.trim() || '0', decimals)));
      } else if (kind === 'erc20') {
        if (!validAddress(token) || !validAddress(to)) throw new Error('Bad address');
        const t = getAddress(token.trim()) as Address;
        const dec = await app.client.readContract({ address: t, abi: erc20Abi, functionName: 'decimals' });
        setCall(erc20Transfer(t, getAddress(to.trim()), parseUnits(value.trim() || '0', dec)));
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
      <Segmented
        className="self-start"
        value={kind}
        onChange={(k) => { setKind(k); setError(null); }}
        items={[{ value: 'eth', label: app.chain.nativeCurrency.symbol }, { value: 'erc20', label: 'ERC-20' }, { value: 'call', label: 'Call' }, { value: 'batch', label: 'Batch' }]}
      />
      {(kind === 'eth' || kind === 'erc20') && (
        <div className="flex flex-col gap-3">
          {kind === 'erc20' && (
            <Field label="Token" htmlFor="tx-token">
              <Input id="tx-token" mono placeholder="0x…" value={token} onChange={(e) => setToken(e.target.value)} />
            </Field>
          )}
          <div className={pair}>
            <Field label="Recipient" htmlFor="tx-to">
              <Input id="tx-to" mono placeholder="0x…" value={to} onChange={(e) => setTo(e.target.value)} />
            </Field>
            <Field label={kind === 'eth' ? `Amount (${app.chain.nativeCurrency.symbol})` : 'Amount'} htmlFor="tx-amount">
              <Input id="tx-amount" inputMode="decimal" placeholder="0" value={value} onChange={(e) => setValue(e.target.value)} />
            </Field>
          </div>
        </div>
      )}
      {kind === 'call' && <CallFields id="call" row={row} set={setRow} />}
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
      <Button className="self-end" busy={busy} onClick={next}>Review</Button>
    </Card>
  );
}
