import { editOwners, keyOwnerOf, MAX_THRESHOLD, safuVersion, type Call } from '@safu/sdk';
import { Plus, Repeat, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { Hex } from 'viem';
import { Link, useLocation } from 'wouter';
import { useApp, useSafe } from '../lib/state.tsx';
import { errMsg, isKey, sameHex, shortAddr } from '../lib/utils.ts';
import { AddressText, Button, Card, Field, Input, Loading, Notice, Select } from '../ui/kit.tsx';
import { Review } from './tx.tsx';

/** Editable list of 36-byte PQ (n18) public keys. */
export function KeyList({ keys, setKeys }: { keys: string[]; setKeys: (k: string[]) => void }) {
  const { account } = useApp();
  return (
    <div className="flex flex-col gap-3">
      {keys.map((k, i) => (
        <Field
          key={i}
          label={account && sameHex(k, account.publicKey) ? `Owner ${i + 1} (you)` : `Owner ${i + 1}`}
          htmlFor={`key-${i}`}
          error={k && !isKey(k.trim()) ? '36-byte public key, 0x…' : null}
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

type Flow = { kind: 'add' } | { kind: 'remove' | 'replace'; i: number } | { kind: 'threshold' };

const FLOW_TITLE = { add: 'Add owner', remove: 'Remove owner', replace: 'Replace owner', threshold: 'Change threshold' } as const;

/** One owner change, as a Safe{Wallet} flow: the form, then Next to the reviewed transaction. */
function OwnerFlow({ flow, keys, threshold, hidden, onCancel, onNext }: {
  flow: Flow; keys: string[]; threshold: number; hidden?: boolean; onCancel: () => void; onNext: (call: Call) => void;
}) {
  const app = useApp();
  const [key, setKey] = useState('');
  const n = flow.kind === 'add' ? keys.length + 1 : flow.kind === 'remove' ? keys.length - 1 : keys.length;
  const [t, setT] = useState(Math.min(threshold, Math.max(n, 1)));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const old = flow.kind === 'remove' || flow.kind === 'replace' ? keys[flow.i] : undefined;
  const asks = flow.kind === 'add' || flow.kind === 'replace';
  const mine = app.account && !keys.some((k) => sameHex(k, app.account!.publicKey)) ? app.account.publicKey : undefined;

  const next = async () => {
    setError(null);
    setBusy(true);
    try {
      const list = flow.kind === 'add' ? [...keys, key]
        : flow.kind === 'remove' ? keys.filter((_, j) => j !== flow.i)
        : flow.kind === 'replace' ? keys.map((k, j) => (j === flow.i ? key : k))
        : keys;
      if (asks && !key.trim()) throw new Error('Enter the new owner\'s public key');
      const pk = await checkKeys(list, app.unproven);
      onNext(editOwners(pk, Math.min(t, pk.length)));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title={FLOW_TITLE[flow.kind]} className={hidden ? 'hidden' : undefined}>
      {old && (
        <Field label={flow.kind === 'remove' ? 'Owner to remove' : 'Current owner'}>
          <AddressText address={old} className="break-all" />
        </Field>
      )}
      {asks && (
        <Field
          label="New owner"
          htmlFor="new-owner"
          error={key && !isKey(key.trim()) ? '36-byte public key, 0x…' : null}
          hint={mine && <Button variant="link" size="sm" onClick={() => setKey(mine)}>Use my key</Button>}
        >
          <Input id="new-owner" mono autoFocus placeholder="0x… public key" value={key} onChange={(e) => setKey(e.target.value)} />
        </Field>
      )}
      {flow.kind !== 'replace' && (
        <>
          <ThresholdField n={n} value={t} set={setT} />
          <SpareWarning n={n} t={t} />
        </>
      )}
      {error && <p role="alert" className="text-sm text-danger-ink">{error}</p>}
      <div className="flex items-center justify-between gap-3 border-t border-border pt-4">
        <Button variant="secondary" onClick={onCancel}>Back</Button>
        <Button busy={busy} onClick={next}>Next</Button>
      </div>
    </Card>
  );
}

/**
 * Owners and required confirmations as in Safe{Wallet}'s Setup: read as lists, changed one step at a time (add,
 * replace, remove, change threshold), each a flow that ends in the reviewed transaction; read-only on a rekey Safe.
 * `onFocus` says when a flow is open, so the page can show it alone.
 */
export function Owners({ onFocus }: { onFocus?: (open: boolean) => void }) {
  const app = useApp();
  const { info, address } = useSafe();
  const [, navigate] = useLocation();
  const [flow, setFlowState] = useState<Flow | null>(null);
  const [call, setCallState] = useState<Call | null>(null);
  const setFlow = (f: Flow | null) => { setFlowState(f); setCallState(null); onFocus?.(!!f); };
  const setCall = (c: Call | null) => setCallState(c);
  if (!info) return <Loading />;
  if (!info.isPQ) {
    return (
      <Notice tone="warn" title="ECDSA owners">
        <Link href={`/safe/${address}/migrate`} className="font-semibold underline underline-offset-4">Migrate</Link> to leanSPHINCS owners first.
      </Notice>
    );
  }
  const keys = info.owners.map((o) => o.publicKey ?? o.address);
  if (flow) {
    // The form stays mounted under the review, so Back returns to it as it was.
    return (
      <>
        {call && <Card><Review call={call} onBack={() => setCall(null)} onDone={() => navigate(`/safe/${address}/transactions`)} /></Card>}
        <OwnerFlow flow={flow} keys={keys} threshold={info.threshold} hidden={!!call} onCancel={() => setFlow(null)} onNext={setCall} />
      </>
    );
  }
  const n = keys.length;
  const me = app.account ? keyOwnerOf(info, app.account) : undefined;
  const editable = !info.rekey;
  return (
    <>
      <Card title="Owners">
        <p className="text-sm text-body">Owners have full control over this Safe: they propose, sign and execute transactions.</p>
        {!editable && <Notice tone="warn" title={`Upgrade to Safu ${safuVersion} first`} />}
        <ul className="flex flex-col divide-y divide-border">
          {info.owners.map((o, i) => {
            const name = app.nameOf(o.address);
            const you = sameHex(o.address, me);
            return (
              <li key={o.address} className="flex items-center gap-2 py-2.5">
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  {(name || you) && <span className="truncate text-sm font-semibold text-ink">{name ?? 'You'}{name && you && <span className="font-normal text-mute"> (you)</span>}</span>}
                  <AddressText address={editable ? keys[i] : o.address} lead={10} tail={8} truncate named={false} />
                </span>
                {editable && (
                  <>
                    <Button variant="ghost" size="icon-sm" aria-label="Replace owner" title="Replace owner" onClick={() => setFlow({ kind: 'replace', i })}><Repeat /></Button>
                    <Button variant="ghost" size="icon-sm" aria-label="Remove owner" title={n === 1 ? 'A Safe needs at least one owner' : 'Remove owner'} disabled={n === 1} onClick={() => setFlow({ kind: 'remove', i })}><Trash2 /></Button>
                  </>
                )}
              </li>
            );
          })}
        </ul>
        {editable && <Button variant="secondary" size="sm" className="self-start" onClick={() => setFlow({ kind: 'add' })}><Plus />Add owner</Button>}
      </Card>
      <Card title="Required confirmations">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-body">
            Any transaction requires the confirmation of <b className="text-ink">{info.threshold}</b> out of <b className="text-ink">{n}</b> owner{n === 1 ? '' : 's'}.
          </p>
          {editable && <Button variant="secondary" size="sm" disabled={n === 1} title={n === 1 ? 'Add an owner first' : undefined} onClick={() => setFlow({ kind: 'threshold' })}>Change</Button>}
        </div>
      </Card>
    </>
  );
}
