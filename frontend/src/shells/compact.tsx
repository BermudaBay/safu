import { ArrowUpRight, Layers, Lock, ShieldCheck, UserCog } from 'lucide-react';
import { useRef, type ReactNode } from 'react';
import { useLocation } from 'wouter';
import { useApp, useSafe } from '../lib/state.tsx';
import { amount, cn } from '../lib/utils.ts';
import { AddressText, Blockie, Button, Chip, CopyButton, Loading, Sheet, Tabs, Wordmark } from '../ui/kit.tsx';
import { SafeError, SafeNotices } from '../views/dashboard.tsx';
import { Safes } from '../views/safes.tsx';
import { QueueList } from '../views/tx.tsx';
import { Hint } from '../ui/guide.tsx';
import { WalletButton } from '../ui/wallet.tsx';
import { ChainSelect, SafeMenu, TITLES, ViewContent, type Route } from './parts.tsx';

function Action({ icon, label, onClick, disabled }: { icon: ReactNode; label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex flex-col items-center gap-1 rounded-lg bg-surface-soft py-2.5 text-xs font-semibold text-ink transition-colors hover:bg-surface-pressed disabled:text-mute disabled:hover:bg-surface-soft [&_svg]:size-4"
    >
      {icon}
      {label}
    </button>
  );
}

function SafeHome() {
  const app = useApp();
  const { address, info, error } = useSafe();
  const [, navigate] = useLocation();
  if (error) return <div className="p-4"><SafeError /></div>;
  const pq = info?.isPQ;
  return (
    <div className="flex flex-col gap-3 px-4 py-3">
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <Blockie address={address} size={28} />
          <AddressText address={address} lead={8} tail={6} truncate className="min-w-0 flex-1" />
          <CopyButton value={address} label="Copy Safe address" />
          {info && <Chip className="font-semibold">{info.threshold}-of-{info.owners.length}</Chip>}
        </div>
        {info ? (
          <p className="flex items-center gap-2 text-xs text-mute">
            <span>v{info.version}</span>·
            {pq ? <span className="font-semibold text-ink">PQ owners</span> : <span className="font-medium text-warning-ink">ECDSA owners</span>}
            <span className="ml-auto text-sm font-semibold text-ink tabular-nums">{amount(info.balance, app.chain.nativeCurrency.decimals, 4)} {app.chain.nativeCurrency.symbol}</span>
          </p>
        ) : <Loading className="py-2" />}
      </div>
      <div className="grid grid-cols-3 gap-2">
        <Action icon={<ArrowUpRight />} label="Send" disabled={!pq} onClick={() => navigate(`/safe/${address}/new/eth`)} />
        <Action icon={<Layers />} label="Batch" disabled={!pq} onClick={() => navigate(`/safe/${address}/new/batch`)} />
        {info && !pq
          ? <Hint at="nav-migrate"><Action icon={<ShieldCheck />} label="Upgrade" onClick={() => navigate(`/safe/${address}/migrate`)} /></Hint>
          : <Action icon={<UserCog />} label="Owners" disabled={!pq} onClick={() => navigate(`/safe/${address}/owners`)} />}
      </div>
      <SafeNotices />
      <div>
        <p className="section-label mb-1">Queue</p>
        <QueueList />
      </div>
    </div>
  );
}

export function CompactShell({ route }: { route: Route }) {
  const app = useApp();
  const [, navigate] = useLocation();
  const tab = route.view === 'keys' ? 'keys' : route.view === 'settings' ? 'settings' : 'safe';
  const sheet = route.view === 'new' || route.view === 'owners' || route.view === 'migrate' || route.view === 'create';
  const home = route.safe ? `/safe/${route.safe}` : '/';
  const last = useRef<{ chainId: number; safe?: string }>({ chainId: app.chainId });
  if (route.safe || last.current.chainId !== app.chainId) last.current = { chainId: app.chainId, safe: route.safe };
  const ext = app.platform.kind === 'extension';
  return (
    <div className={cn('mx-auto flex flex-col overflow-hidden bg-background', ext ? 'h-[600px] w-[360px]' : 'h-dvh w-full max-w-[30rem]')}>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        <Wordmark iconOnly />
        <SafeMenu compact current={route.safe} />
        <ChainSelect className="ml-auto shrink-0" />
        {app.platform.kind === 'extension' && app.account && (
          <Button variant="ghost" size="icon-sm" aria-label="Lock" title="Lock" onClick={async () => { await app.platform.keys!.lock(); await app.refreshAccount(); }}>
            <Lock />
          </Button>
        )}
      </header>
      <Tabs
        className="shrink-0 px-2"
        value={tab}
        onChange={(t) => navigate(t === 'safe' ? (last.current.safe ? `/safe/${last.current.safe}` : '/') : `/${t}`)}
        items={[{ value: 'safe', label: 'Safe' }, { value: 'keys', label: 'Keys' }, { value: 'settings', label: 'Settings' }]}
      />
      <main className="min-h-0 flex-1 overflow-y-auto">
        {tab !== 'safe' ? <div className="p-4"><ViewContent route={route} /></div>
          : route.safe ? <SafeHome />
          : <div className="p-4"><Safes /></div>}
      </main>
      <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-3 py-2 text-xs text-mute">
        <span>Wallet</span>
        <WalletButton />
      </footer>
      {sheet && (
        <Sheet title={TITLES[route.view]} onClose={() => navigate(home)}>
          <div className="flex flex-col gap-4"><ViewContent route={route} /></div>
        </Sheet>
      )}
    </div>
  );
}
