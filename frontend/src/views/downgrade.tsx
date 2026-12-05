import { buildDowngradeTx, MAX_THRESHOLD, type Call } from '@safu/sdk';
import { Plus, Trash2, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { getAddress, isAddress } from 'viem';
import { useLocation } from 'wouter';
import { useApp, useSafe } from '../lib/state.tsx';
import { errMsg, sameHex } from '../lib/utils.ts';
import { Button, Card, Field, Input, Notice } from '../ui/kit.tsx';
import { SpareWarning, ThresholdField } from './owners.tsx';
import { pendingTxs, Review } from './tx.tsx';

const TITLE = 'Back to ECDSA owners';
/** Lowercase, or mixed case with a valid checksum: a mistyped checksummed address is refused. */
const valid = (a: string) => isAddress(a.trim());

/** Settings → Setup of a PQ Safe: the way back, closed (a secondary button below the page's own action). */
export function DowngradeCard({ onOpen }: { onOpen: () => void }) {
  return (
    <Card title={TITLE}>
      <p className="text-sm text-body">
        Makes this a standard Safe again, owned by wallet addresses. It keeps its address and assets, and loses PQAI protection.
        You can upgrade again later.
      </p>
      <Button variant="secondary" className="self-start" onClick={onOpen}><Undo2 />Downgrade</Button>
    </Card>
  );
}

/**
 * The new ECDSA owners and threshold, then the usual Review: one batch (SafeMigration to Safe 1.5.0, owners swapped,
 * threshold set) that the leanSPHINCS owners sign. The connected wallet must be one of the new owners: someone surely
 * holds one key. Every other address is only checked for form, so with more owners the form says to check them.
 * It must be the Safe's next tx and the Safe must have no guards (the signing policy refuses otherwise).
 */
export function Downgrade({ onCancel }: { onCancel: () => void }) {
  const app = useApp();
  const { info, address, txs } = useSafe();
  const [, navigate] = useLocation();
  const wallet = app.wallet.address;
  const [owners, setOwners] = useState<string[]>(() => [wallet ?? '']);
  const [threshold, setThreshold] = useState(1);
  const [call, setCall] = useState<Call | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!info?.isPQ) return null;
  if (call) {
    return <Card title={TITLE}><Review call={call} onBack={() => setCall(null)} onDone={() => navigate(`/safe/${address}/transactions`)} /></Card>;
  }
  const n = owners.filter((s) => s.trim()).length;
  const t = Math.min(threshold, Math.max(n, 1), MAX_THRESHOLD);
  const queued = pendingTxs(txs, info).length > 0;
  const guarded = info.guards.length + info.moduleGuards.length > 0;

  const next = () => {
    setError(null);
    try {
      const list = owners.map((s) => s.trim()).filter(Boolean);
      for (const a of list) if (!valid(a)) throw new Error(`Bad address ${a}`);
      if (!wallet) throw new Error('Connect your wallet first: it must be one of the new owners');
      if (!list.some((a) => sameHex(a, wallet))) throw new Error('Your connected wallet must be one of the new owners');
      setCall(buildDowngradeTx({
        chainId: app.chainId, safe: info.address, current: info.owners.map((o) => o.address), owners: list.map((a) => getAddress(a)), threshold: t,
      }));
    } catch (e) {
      setError(errMsg(e));
    }
  };

  return (
    <Card title={TITLE}>
      <div className="flex flex-col gap-3">
        {owners.map((a, i) => (
          <Field
            key={i}
            label={wallet && sameHex(a.trim(), wallet) ? `Owner ${i + 1} (your wallet)` : `Owner ${i + 1}`}
            htmlFor={`ecdsa-${i}`}
            error={a.trim() && !valid(a) ? 'Address, 0x… (check its checksum)' : null}
            aside={owners.length > 1 && <Button variant="ghost" size="icon-sm" aria-label="Remove owner" onClick={() => setOwners(owners.filter((_, j) => j !== i))}><Trash2 /></Button>}
          >
            <Input id={`ecdsa-${i}`} mono placeholder="0x… address" value={a} onChange={(e) => setOwners(owners.map((x, j) => (j === i ? e.target.value : x)))} />
          </Field>
        ))}
        <Button variant="secondary" size="sm" className="self-start" onClick={() => setOwners([...owners, ''])}><Plus />Add owner</Button>
      </div>
      <ThresholdField n={n} value={t} set={setThreshold} />
      <SpareWarning n={n} t={t} />
      {n > 1 && <Notice tone="warn" title="Check every address">Only your wallet is proven. A wrong address whose signature is needed locks the Safe for good.</Notice>}
      <Notice tone="warn" title="Ends PQAI protection">
        These addresses replace every leanSPHINCS owner. From then on only their wallets sign, with ECDSA keys that are not quantum-safe.
        A standard Safe also obeys owner or module entries written outside its lists, which SafePQ ignores: if you did not create
        this Safe, or it ever ran a delegatecall you do not fully trust, move the assets to a new Safe instead.
      </Notice>
      {queued && <Notice title="Queued transactions">A downgrade must be the next transaction: execute the queued ones first.</Notice>}
      {guarded && <Notice title="Guards">Remove this Safe's guards first.</Notice>}
      {error && <p role="alert" className="text-sm text-danger-ink">{error}</p>}
      <div className="flex justify-between gap-2">
        <Button variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button disabled={queued || guarded} onClick={next}>Next</Button>
      </div>
    </Card>
  );
}
