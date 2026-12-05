import { editOwners, MAX_THRESHOLD, type Call } from '@safu/sdk';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { Hex } from 'viem';
import { Link, useLocation } from 'wouter';
import { useApp, useSafe } from '../lib/state.tsx';
import { errMsg, isKey, sameHex, shortAddr } from '../lib/utils.ts';
import { Button, Card, Chip, Field, Grid, Input, Loading, Notice, Select } from '../ui/kit.tsx';
import { Review } from './tx.tsx';

/** Editable list of 32-byte PQ public keys. */
export function KeyList({ keys, setKeys }: { keys: string[]; setKeys: (k: string[]) => void }) {
  const { account } = useApp();
  return (
    <div className="flex flex-col gap-3">
      {keys.map((k, i) => (
        <Field
          key={i}
          label={account && sameHex(k, account.publicKey) ? `Owner ${i + 1} (you)` : `Owner ${i + 1}`}
          htmlFor={`key-${i}`}
          error={k && !isKey(k.trim()) ? '32-byte public key, 0x…' : null}
          aside={<Button variant="ghost" size="icon-sm" aria-label="Remove owner" onClick={() => setKeys(keys.filter((_, j) => j !== i))}><Trash2 /></Button>}
        >
          <Input id={`key-${i}`} mono placeholder="0x… public key" value={k} onChange={(e) => setKeys(keys.map((x, j) => (j === i ? e.target.value : x)))} />
        </Field>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" onClick={() => setKeys([...keys, ''])}><Plus />Add owner</Button>
        {account && !keys.some((k) => sameHex(k, account.publicKey)) && (
          <Button variant="subtle" size="sm" onClick={() => setKeys([account.publicKey, ...keys.filter(Boolean)])}><Plus />My key</Button>
        )}
      </div>
    </div>
  );
}

export function ThresholdField({ n, value, set }: { n: number; value: number; set: (t: number) => void }) {
  const max = Math.min(Math.max(n, 1), MAX_THRESHOLD);
  return (
    <Field label="Signatures required" htmlFor="threshold" hint={`out of ${n} owner${n === 1 ? '' : 's'}`}>
      <Select id="threshold" className="h-auto border-0 p-0 pr-6" value={Math.min(value, max)} onChange={(e) => set(Number(e.target.value))}>
        {Array.from({ length: max }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
      </Select>
    </Field>
  );
}

/** For a multisig without a spare key. One key is a single-owner Safe by choice, as the ECDSA Safe it may come from. */
export function SpareWarning({ n, t }: { n: number; t: number }) {
  if (n <= 1 || n - t >= 1) return null;
  return <Notice tone="warn" title="No spare key">Losing any one key locks this Safe.</Notice>;
}

/** Cleans and checks keys; throws on bad, duplicate or unproven keys. */
export async function checkKeys(raw: string[], unproven: (k: Hex[]) => Promise<Hex[]>): Promise<Hex[]> {
  const keys = raw.map((k) => k.trim()).filter(Boolean);
  if (!keys.length) throw new Error('Add at least one owner');
  for (const k of keys) if (!isKey(k)) throw new Error(`Bad public key ${shortAddr(k, 10, 6)}`);
  if (new Set(keys.map((k) => k.toLowerCase())).size !== keys.length) throw new Error('Duplicate key');
  const bad = await unproven(keys as Hex[]);
  if (bad.length) throw new Error(`Unproven key ${shortAddr(bad[0], 10, 6)}: its owner must connect Safu once`);
  return keys as Hex[];
}

export function Owners() {
  const app = useApp();
  const { info, address } = useSafe();
  const [, navigate] = useLocation();
  const [keys, setKeys] = useState<string[] | null>(null);
  const [threshold, setThreshold] = useState(0);
  const [call, setCall] = useState<Call | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!info) return <Loading />;
  if (!info.isPQ) {
    return (
      <Notice tone="warn" title="ECDSA owners">
        <Link href={`/safe/${address}/migrate`} className="font-semibold underline underline-offset-4">Migrate</Link> to leanSPHINCS owners first.
      </Notice>
    );
  }
  const list = keys ?? info.owners.map((o) => o.publicKey ?? o.address);
  // Owners as checkKeys keeps them; the threshold follows the list down (2-of-2 minus one owner is 1-of-1), as shown.
  const n = list.filter((k) => k.trim()).length;
  const t = Math.min(threshold || info.threshold, Math.max(n, 1), MAX_THRESHOLD);
  if (call) return <Card><Review call={call} onBack={() => setCall(null)} onDone={() => navigate(`/safe/${address}/transactions`)} /></Card>;

  const next = async () => {
    setError(null);
    setBusy(true);
    try {
      const pk = await checkKeys(list, app.unproven);
      setCall(editOwners(pk, Math.min(t, pk.length)));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Grid className="@4xl/main:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <Card title="Owners" aside={<Chip>{info.threshold} of {info.owners.length} now</Chip>}><KeyList keys={list} setKeys={setKeys} /></Card>
      <Card title="Threshold">
        <ThresholdField n={n} value={t} set={setThreshold} />
        <SpareWarning n={n} t={t} />
        {error && <p role="alert" className="text-sm text-danger-ink">{error}</p>}
        <Button className="self-end" busy={busy} onClick={next}>Next</Button>
      </Card>
    </Grid>
  );
}
