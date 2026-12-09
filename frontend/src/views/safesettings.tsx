import { earlierDeployment, editOwners, safuVersion, type Call } from '@safu/sdk';
import { useState } from 'react';
import { zeroAddress, type Hex } from 'viem';
import { Check, ShieldCheck } from 'lucide-react';
import { useLocation } from 'wouter';
import { upgradeOwners, type UpgradeOwner } from '../lib/registrations.ts';
import { useApp, useSafe } from '../lib/state.tsx';
import { cn, errMsg } from '../lib/utils.ts';
import { Hint } from '../ui/guide.tsx';
import { AddressText, Blockie, Button, Card, Chip, Loading, Notice, Rows, Tabs } from '../ui/kit.tsx';
import { Downgrade, DowngradeCard } from './downgrade.tsx';
import { Keys } from './keys.tsx';
import { checkKeys, Owners, SpareWarning, ThresholdField } from './owners.tsx';
import { Settings } from './settings.tsx';
import { known, Review } from './tx.tsx';

type Tab = 'setup' | 'key' | 'app';

/** Addresses as a column, or `none`. */
function List({ items }: { items: string[] }) {
  if (!items.length) return <span className="text-mute">none</span>;
  return <span className="flex flex-col">{items.map((a) => <AddressText key={a} address={a} className="break-all" />)}</span>;
}

/** Version, nonce and the contracts around the Safe, as in Safe{Wallet}'s Setup. */
function SafeDetails() {
  const { info } = useSafe();
  if (!info) return null;
  const name = known(info.singleton);
  return (
    <Card title="Safe details">
      <Rows rows={[
        ['Version', <Chip tone={info.isPQ ? 'brand' : 'warn'}>{info.isPQ ? 'Safu' : 'Safe'} v{info.version}</Chip>],
        ['Nonce', String(info.nonce)],
        ['Threshold', `${info.threshold} of ${info.owners.length}`],
        ['Singleton', <span className="flex flex-wrap items-center gap-1.5"><AddressText address={info.singleton} className="break-all" />{name && <Chip>{name}</Chip>}</span>],
        ['Fallback handler', info.fallbackHandler === zeroAddress ? <span className="text-mute">none</span> : <AddressText address={info.fallbackHandler} className="break-all" />],
        ['Guard', <List items={info.guards} />],
        ['Module guard', <List items={info.moduleGuards} />],
        ['Modules', <List items={info.modules} />],
      ]} />
      {info.modules.length > 0 && (
        <Notice tone="warn" title="Modules">Each module can move funds and change owners without any owner signature.</Notice>
      )}
    </Card>
  );
}

const STATUS: Record<UpgradeOwner['status'], string> = { you: 'You: ready', registered: 'Registered', waiting: 'Waiting: open this Safe once with its key' };

function RekeyOwners({ onNext }: { onNext: (call: Call) => void }) {
  const app = useApp();
  const { info, registrations } = useSafe();
  const [dropped, setDropped] = useState<Record<string, boolean>>({});
  const [threshold, setThreshold] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!info) return null;
  if (registrations.loading && !registrations.data) return <Loading />;
  const owners = upgradeOwners(info, registrations.data ?? [], app.account);
  const kept = owners.filter((o) => o.status !== 'waiting' || !dropped[o.address]);
  const keys = kept.flatMap((o) => (o.status === 'waiting' ? [] : [o.key]));
  const t = Math.min(threshold || info.threshold, Math.max(kept.length, 1));
  const next = async () => {
    setError(null);
    setBusy(true);
    try {
      onNext(editOwners(await checkKeys(keys, app.unproven), t));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="flex flex-col gap-2">
        {owners.map((o) => {
          const out = o.status === 'waiting' && !!dropped[o.address];
          return (
            <div key={o.address} className={cn('flex items-center gap-3 rounded-md border border-border px-3 py-2.5', out && 'opacity-60')}>
              <input
                type="checkbox"
                aria-label="Include owner"
                checked={!out}
                disabled={o.status !== 'waiting'}
                onChange={(e) => setDropped({ ...dropped, [o.address]: !e.target.checked })}
              />
              <Blockie address={o.address} size={24} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <AddressText address={o.address} className="break-all" />
                <span className={cn('flex items-center gap-1 text-xs', o.status === 'waiting' ? 'text-mute' : 'font-medium text-confirm-done-ink')}>
                  {o.status !== 'waiting' && <Check className="size-3" />}{STATUS[o.status]}
                </span>
              </span>
            </div>
          );
        })}
      </div>
      <ThresholdField n={kept.length} value={t} set={setThreshold} />
      <SpareWarning n={kept.length} t={t} />
      {error && <p role="alert" className="text-sm text-danger-ink">{error}</p>}
      <Hint at="propose" className="self-start">
        <Button className="self-start" busy={busy} disabled={!keys.length || keys.length !== kept.length} onClick={next}><ShieldCheck />Upgrade to {safuVersion}</Button>
      </Hint>
    </>
  );
}

/**
 * A Safe on an earlier PQ deployment moves to Safu with one transaction its owners sign: SafuMigration with its owners'
 * keys (on a rekey Safe their new keys) and a threshold. Like every move to a new singleton, it clears modules and guards.
 */
function UpgradeCard() {
  const { info, address } = useSafe();
  const [, navigate] = useLocation();
  const [call, setCall] = useState<Call | null>(null);
  const from = info && earlierDeployment(info.singleton);
  if (!info || !from) return null;
  if (call) return <Card><Review call={call} onBack={() => setCall(null)} onDone={() => navigate(`/safe/${address}/transactions`)} /></Card>;
  const keys = info.owners.map((o) => o.publicKey);
  const extras = info.modules.length + info.guards.length + info.moduleGuards.length > 0;
  return (
    <Card title={`Upgrade to Safu ${safuVersion}`}>
      <p className="text-sm text-body">
        This Safe runs {from.name} {from.version}, an earlier deployment. One transaction moves it to Safu {safuVersion}, {info.rekey ? 'each owner to its new key' : 'with the same owners and threshold'}.
      </p>
      {extras && <Notice tone="warn" title="Modules and guards">The upgrade removes them; set them again afterwards if you still need them.</Notice>}
      {info.rekey ? <RekeyOwners onNext={setCall} /> : (
        <Button className="self-start" disabled={!keys.every(Boolean)} onClick={() => setCall(editOwners(keys as Hex[], info.threshold))}><ShieldCheck />Upgrade to {safuVersion}</Button>
      )}
    </Card>
  );
}

/**
 * Owners and required confirmations (each change a flow, alone on the page while open) and, last, the way back to ECDSA
 * owners (alone on the page once opened); or the current ECDSA owners and the way to upgrade.
 */
function Setup() {
  const { info, address } = useSafe();
  const [, navigate] = useLocation();
  const [down, setDown] = useState(false);
  const [focus, setFocus] = useState(false);
  if (!info) return <Loading />;
  if (info.isPQ && down) return <Downgrade onCancel={() => setDown(false)} />;
  return (
    <div className="flex flex-col gap-6">
      {!focus && <UpgradeCard />}
      {info.isPQ ? <Owners onFocus={setFocus} /> : (
        <Card title="Owners" aside={<Chip>{info.threshold} of {info.owners.length}</Chip>}>
          <span className="flex flex-col gap-1">{info.owners.map((o) => <AddressText key={o.address} address={o.address} className="break-all" />)}</span>
          <Notice tone="warn" title="ECDSA owners">Owners and threshold change here once the Safe has leanSPHINCS owners.</Notice>
          <Button className="self-start" onClick={() => navigate(`/safe/${address}/migrate`)}><ShieldCheck />Upgrade to PQAI</Button>
        </Card>
      )}
      {!focus && <SafeDetails />}
      {!focus && info.isPQ && <DowngradeCard onOpen={() => setDown(true)} />}
    </div>
  );
}

/** The open Safe's settings (Setup: owners, threshold, details), the leanSPHINCS key, and the app's own (RPC, backend). */
export function SafeSettings({ tab }: { tab?: string }) {
  const { address } = useSafe();
  const [, navigate] = useLocation();
  const t: Tab = tab === 'app' || tab === 'key' ? tab : 'setup';
  return (
    <div className="flex flex-col gap-6">
      <Tabs
        value={t}
        onChange={(v) => navigate(`/safe/${address}/settings${v === 'setup' ? '' : `/${v}`}`)}
        items={[{ value: 'setup', label: 'Setup' }, { value: 'key', label: 'leanSPHINCS key' }, { value: 'app', label: 'App' }]}
      />
      {t === 'setup' ? <Setup /> : t === 'key' ? <Keys /> : <Settings />}
    </div>
  );
}
