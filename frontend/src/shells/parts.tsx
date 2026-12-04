import { Check, ChevronDown } from 'lucide-react';
import { getAddress, type Address } from 'viem';
import { useLocation } from 'wouter';
import { CHAINS, useApp, useSafe } from '../lib/state.tsx';
import { sameHex } from '../lib/utils.ts';
import { AddressText, Blockie, Menu, menuItem } from '../ui/kit.tsx';
import { Create, Safes } from '../views/safes.tsx';
import { Dashboard, SafeError } from '../views/dashboard.tsx';
import { Keys } from '../views/keys.tsx';
import { Migrate } from '../views/migrate.tsx';
import { NewTx } from '../views/newtx.tsx';
import { Owners } from '../views/owners.tsx';
import { Settings } from '../views/settings.tsx';
import { QueueList } from '../views/tx.tsx';

export type View = 'safes' | 'create' | 'keys' | 'settings' | 'dashboard' | 'queue' | 'new' | 'owners' | 'migrate';
export type Route = { view: View; safe?: Address; kind?: string };

export const TITLES: Record<View, string> = {
  safes: 'Safes', create: 'Create Safe', keys: 'Keys', settings: 'Settings', dashboard: 'Home', queue: 'Transactions',
  new: 'New transaction', owners: 'Owners', migrate: 'Migrate',
};

export function parseRoute(path: string): Route {
  if (path === '/create' || path === '/keys' || path === '/settings') return { view: path.slice(1) as View };
  const m = /^\/safe\/(0x[0-9a-fA-F]{40})(?:\/(queue|new|owners|migrate))?(?:\/(\w+))?\/?$/.exec(path);
  if (m) return { view: (m[2] as View | undefined) ?? 'dashboard', safe: getAddress(m[1]), kind: m[3] };
  return { view: 'safes' };
}

export function ViewContent({ route }: { route: Route }) {
  if (route.view === 'safes') return <Safes />;
  if (route.view === 'create') return <Create />;
  if (route.view === 'keys') return <Keys />;
  if (route.view === 'settings') return <Settings />;
  return <SafeView key={route.safe} route={route} />;
}

function SafeView({ route }: { route: Route }) {
  const { error } = useSafe();
  if (error) return <SafeError />;
  if (route.view === 'queue') return <QueueList />;
  if (route.view === 'new') return <NewTx kind={route.kind} />;
  if (route.view === 'owners') return <Owners />;
  if (route.view === 'migrate') return <Migrate />;
  return <Dashboard />;
}

export function ChainSelect({ className }: { className?: string }) {
  const app = useApp();
  return (
    <Menu
      label={`Network: ${app.chain.name}`}
      align="end"
      className={className}
      buttonClassName="flex h-8 w-full min-w-0 items-center gap-1.5 rounded-full bg-surface-soft pl-3 pr-2.5 text-xs font-semibold text-ink outline-none transition-colors hover:bg-surface-pressed focus-visible:ring-2 focus-visible:ring-ink"
      trigger={<><span className="truncate">{app.chain.name}</span><ChevronDown aria-hidden className="ml-auto size-3.5 shrink-0 text-mute" /></>}
    >
      {(close) => CHAINS.map((c) => (
        <button key={c.id} type="button" className={menuItem} onClick={() => { close(); app.setChainId(c.id); }}>
          {c.name}
          {c.id === app.chainId && <Check className="ml-auto size-4" />}
        </button>
      ))}
    </Menu>
  );
}

/** Saved Safes on the current chain, plus open / create. */
export function SafeMenu({ current, compact }: { current?: Address; compact?: boolean }) {
  const app = useApp();
  const [, navigate] = useLocation();
  return (
    <Menu
      label="Switch Safe"
      buttonClassName={compact
        ? 'flex min-w-0 max-w-full items-center gap-2 rounded-full border border-border bg-surface py-1 pl-1 pr-2 text-xs font-semibold hover:bg-surface-soft'
        : 'flex size-7 items-center justify-center rounded-full text-mute hover:bg-surface-soft'}
      trigger={compact ? (
        <>
          <Blockie address={current} size={20} />
          {current ? <AddressText address={current} lead={6} tail={4} truncate className="text-xs" /> : <span>Safes</span>}
          <ChevronDown className="size-3.5 shrink-0 text-mute" />
        </>
      ) : <ChevronDown className="size-4" />}
    >
      {(close) => {
        const go = (path: string) => { close(); navigate(path); };
        return (
          <div className="w-64">
            <p className="section-label px-2.5 pb-1 pt-1.5">Safes on {app.chain.name}</p>
            {app.savedSafes.map((a) => (
              <button key={a} type="button" className={menuItem} onClick={() => go(`/safe/${a}`)}>
                <Blockie address={a} size={22} />
                <AddressText address={a} truncate className="min-w-0 flex-1" />
                {sameHex(a, current) && <Check className="size-4 text-ink" />}
              </button>
            ))}
            <div className="mt-1 border-t border-border pt-1">
              <button type="button" className={menuItem} onClick={() => go('/')}>Open another Safe</button>
              <button type="button" className={menuItem} onClick={() => go('/create')}>Create Safe</button>
            </div>
          </div>
        );
      }}
    </Menu>
  );
}
