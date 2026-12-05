import { earlierDeployment, editOwners, safuVersion, type Call } from '@safu/sdk';
import { useState } from 'react';
import { zeroAddress, type Hex } from 'viem';
import { ShieldCheck } from 'lucide-react';
import { useLocation } from 'wouter';
import { useSafe } from '../lib/state.tsx';
import { AddressText, Button, Card, Chip, Loading, Notice, Rows, Tabs } from '../ui/kit.tsx';
import { Downgrade, DowngradeCard } from './downgrade.tsx';
import { Keys } from './keys.tsx';
import { Owners } from './owners.tsx';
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
        ['Version', <span className="flex flex-wrap items-center gap-1.5">v{info.version}{info.isPQ ? <Chip tone="brand">leanSPHINCS owners</Chip> : <Chip tone="warn">ECDSA owners</Chip>}</span>],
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

/**
 * A Safe on an earlier PQ deployment moves to Safu with one transaction its owners sign: SafuMigration with its own keys
 * and threshold. Like every move to a new singleton, it clears modules and guards.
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
      <p className="text-sm text-body">This Safe runs {from.name} {from.version}, an earlier deployment. One transaction moves it to Safu {safuVersion}, with the same owners and threshold.</p>
      {extras && <Notice tone="warn" title="Modules and guards">The upgrade removes them; set them again afterwards if you still need them.</Notice>}
      <Button className="self-start" disabled={!keys.every(Boolean)} onClick={() => setCall(editOwners(keys as Hex[], info.threshold))}><ShieldCheck />Upgrade to {safuVersion}</Button>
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
