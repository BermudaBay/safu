import { ArrowLeftRight, Blocks, BookUser, Check, ChevronDown, Coins, House, Plus, Settings as SettingsIcon, type LucideIcon } from 'lucide-react';
import { createContext, useContext, useLayoutEffect, useRef } from 'react';
import { getAddress, type Address } from 'viem';
import { Link, useLocation } from 'wouter';
import { CHAINS, SOON, useApp, useSafe, useSafeOptional } from '../lib/state.tsx';
import { amount, cn, sameHex, usd } from '../lib/utils.ts';
import { Hint, type Target } from '../ui/guide.tsx';
import { AddressText, Blockie, Button, Chip, Menu, menuItem, ShellCtx, ThemeToggle, Wordmark } from '../ui/kit.tsx';
import { AddressBook } from '../views/addressbook.tsx';
import { Apps } from '../views/apps.tsx';
import { Assets, useAssets, useSafeValue, valueNote } from '../views/assets.tsx';
import { Create, Safes } from '../views/safes.tsx';
import { Dashboard, SafeError } from '../views/dashboard.tsx';
import { Migrate } from '../views/migrate.tsx';
import { NewTx } from '../views/newtx.tsx';
import { Owners } from '../views/owners.tsx';
import { SafeSettings } from '../views/safesettings.tsx';
import { GlobalSettings } from '../views/settings.tsx';
import { Transactions } from '../views/history.tsx';
import { pendingTxs } from '../views/tx.tsx';
import { version } from '../../package.json';

export type View = 'safes' | 'create' | 'settings' | 'address-book' | 'dashboard' | 'assets' | 'transactions' | 'apps' | 'new' | 'owners' | 'migrate';
/** `kind`: the new tx form or the transactions tab; `token`: the token a new transfer sends. */
export type Route = { view: View; safe?: Address; kind?: string; token?: Address };

export const TITLES: Record<View, string> = {
  safes: 'Home', create: 'Create Safe', settings: 'Settings', 'address-book': 'Address book', dashboard: 'Home', assets: 'Assets', transactions: 'Transactions', apps: 'Apps',
  new: 'New transaction', owners: 'Owners', migrate: 'Upgrade',
};

/** `/safe/<address>[/<view>[/<kind>[/<token>]]]`; `queue` is the old name of `transactions`. */
export function parseRoute(path: string): Route {
  if (path === '/create' || path === '/settings' || path === '/address-book') return { view: path.slice(1) as View };
  // The key lives in Settings; /keys is its old address.
  if (path === '/keys') return { view: 'settings', kind: 'key' };
  const tab = /^\/settings\/(key|app)\/?$/.exec(path);
  if (tab) return { view: 'settings', kind: tab[1] };
  const m = /^\/safe\/(0x[0-9a-fA-F]{40})(?:\/(assets|transactions|queue|apps|settings|new|owners|migrate))?(?:\/(\w+))?(?:\/(0x[0-9a-fA-F]{40}))?\/?$/.exec(path);
  if (!m) return { view: 'safes' };
  const view = m[2] === 'queue' ? 'transactions' : (m[2] as View | undefined) ?? 'dashboard';
  return { view, safe: getAddress(m[1]), kind: m[3], token: m[4] ? getAddress(m[4]) : undefined };
}

/** The page's DOM node, rendered once by app.tsx above the shells; null where a shell is used on its own. */
export const ViewHost = createContext<HTMLElement | null>(null);

/**
 * Where a shell shows the route's page. The page itself is rendered once above both shells and its node moved in here,
 * so crossing the narrow breakpoint swaps the shell without remounting the page: a form, or a new key's words, survive a resize.
 */
export function ViewSlot({ route }: { route: Route }) {
  const host = useContext(ViewHost);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const slot = ref.current;
    if (!host || !slot) return;
    slot.appendChild(host);
    return () => {
      if (host.parentNode === slot) slot.removeChild(host);
    };
  }, [host]);
  return host ? <div ref={ref} className="contents" /> : <ViewContent route={route} />;
}

export function ViewContent({ route }: { route: Route }) {
  if (route.view === 'safes') return <Safes />;
  if (route.view === 'create') return <Create />;
  if (route.view === 'settings' && !route.safe) return <GlobalSettings tab={route.kind} />;
  if (route.view === 'address-book') return <AddressBook />;
  return <SafeView key={route.safe} route={route} />;
}

function SafeView({ route }: { route: Route }) {
  const { error } = useSafe();
  if (error) return <SafeError />;
  if (route.view === 'assets') return <Assets />;
  if (route.view === 'transactions') return <Transactions tab={route.kind === 'history' || route.kind === 'messages' ? route.kind : 'queue'} />;
  if (route.view === 'apps') return <Apps />;
  if (route.view === 'settings') return <SafeSettings tab={route.kind} />;
  if (route.view === 'new') return <NewTx kind={route.kind} token={route.token} />;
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
      {(close) => (
        <>
          {CHAINS.map((c) => (
            <button key={c.id} type="button" className={menuItem} onClick={() => { close(); app.setChainId(c.id); }}>
              {c.name}
              {c.id === app.chainId && <Check className="ml-auto size-4" />}
            </button>
          ))}
          {SOON.map((c) => (
            <button key={c.id} type="button" disabled className={cn(menuItem, 'cursor-not-allowed text-mute hover:bg-transparent')}>
              {c.name}
              <span className="ml-auto text-xs">Soon</span>
            </button>
          ))}
        </>
      )}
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
        ? 'flex min-w-0 max-w-full items-center gap-2 whitespace-nowrap rounded-full border border-border bg-surface py-1 pl-1 pr-2 text-xs font-semibold hover:bg-surface-soft'
        : 'flex size-7 items-center justify-center rounded-full text-mute hover:bg-surface-soft'}
      trigger={compact ? (
        <>
          <Blockie address={current} size={20} />
          {/* Shorter as the header narrows (container `bar`), down to the blockie alone; never wraps. */}
          {current ? (
            <>
              <AddressText address={current} named={false} copy={false} lead={6} tail={4} truncate className="hidden text-xs @min-[18.5rem]/bar:inline" />
              <AddressText address={current} named={false} copy={false} lead={4} tail={4} truncate className="hidden text-xs @min-[17rem]/bar:inline @min-[18.5rem]/bar:hidden" />
            </>
          ) : <span>Safes</span>}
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
                <AddressText address={a} copy={false} truncate className="min-w-0 flex-1" />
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

type Item = { href: string; label: string; icon: LucideIcon; active: boolean; badge?: number; hint?: Target };

export function Nav({ route }: { route: Route }) {
  const app = useApp();
  const safe = useSafeOptional();
  const s = route.safe;
  // Without an open Safe the Safe pages stay listed: they open the latest saved Safe, or Overview to pick one.
  const target = s ?? app.savedSafes[app.savedSafes.length - 1];
  const to = (path: string) => (target ? `/safe/${target}${path}` : '/');
  const pending = pendingTxs(safe?.txs, safe?.info).length;
  const web = useContext(ShellCtx) === 'web';
  const items: Item[] = [
    // One Home, in one place: the open Safe's, else the start page that picks or creates one.
    { href: s ? `/safe/${s}` : '/', label: 'Home', icon: House, active: route.view === 'dashboard' || route.view === 'safes' || route.view === 'create' },
    { href: to('/assets'), label: 'Assets', icon: Coins, active: !!s && route.view === 'assets' },
    { href: to('/transactions'), label: 'Transactions', icon: ArrowLeftRight, active: !!s && route.view === 'transactions', badge: s ? pending : 0, hint: 'nav-queue' },
    ...(app.platform.kind === 'extension' ? [] : [{ href: to('/apps'), label: 'Apps', icon: Blocks, active: !!s && route.view === 'apps' }]),
  ];
  items.push(
    { href: '/address-book', label: 'Address book', icon: BookUser, active: route.view === 'address-book' },
    { href: s ? `/safe/${s}/settings` : '/settings', label: 'Settings', icon: SettingsIcon, active: route.view === 'settings' || route.view === 'owners' },
  );
  return (
    <nav className="flex flex-col gap-0.5 px-3 py-3">
      {items.map((i) => (
        <Hint key={i.label} at={web ? i.hint : undefined} side="right">
        <Link
          href={i.href}
          aria-current={i.active ? 'page' : undefined}
          className={cn('flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors', i.active ? 'bg-surface-pressed font-semibold text-ink' : 'text-body hover:bg-surface-soft hover:text-ink')}
        >
          <i.icon className="size-4 shrink-0" />
          <span className="flex-1">{i.label}</span>
          {!!i.badge && <span className="rounded-full bg-ink px-1.5 py-0.5 text-[11px] font-semibold leading-none text-on-ink">{i.badge}</span>}
        </Link>
        </Hint>
      ))}
    </nav>
  );
}

/**
 * The sidebar's top card, on every page: the open Safe, or an empty card of the same size, so the menu below never moves.
 * Its parts keep their size too: three identity lines, one chips row, one button (disabled where it cannot be used).
 */
export function SidebarSafe({ safe }: { safe?: Address }) {
  return safe ? <SafeCard /> : <NoSafeCard />;
}

const cardIdentity = 'flex h-[3.75rem] min-w-0 flex-1 flex-col justify-center';

function NoSafeCard() {
  return (
    <div className="flex flex-col gap-3 border-b border-border p-4">
      <div className="flex items-center gap-3">
        <span aria-hidden className="size-10 shrink-0 rounded-full border-2 border-dashed border-border" />
        <div className={cardIdentity}>
          <p className="truncate text-sm font-semibold">No Safe open</p>
          <p className="truncate text-sm text-mute">Pick one on Home</p>
        </div>
        <SafeMenu />
      </div>
      <div className="h-6" />
      <Button className="w-full" disabled title="Open a Safe first"><Plus />New transaction</Button>
    </div>
  );
}

/** The open Safe: identity, balance, status and the main action. */
function SafeCard() {
  const app = useApp();
  const { address, info } = useSafe();
  const [location, navigate] = useLocation();
  const { symbol, decimals } = app.chain.nativeCurrency;
  const value = useSafeValue(useAssets());
  const name = app.nameOf(address);
  return (
    <div className="flex flex-col gap-3 border-b border-border p-4">
      <div className="flex items-center gap-3">
        <span className="relative shrink-0">
          <Blockie address={address} size={40} />
          {info && (
            <span className="absolute -left-1.5 -top-1.5 rounded-full bg-ink px-1.5 py-px text-[10px] font-bold leading-4 text-on-ink tabular-nums">
              {info.threshold}/{info.owners.length}
            </span>
          )}
        </span>
        <div className={cardIdentity}>
          {/* Its name when the address book has one; no placeholder above the address. */}
          {name && <bdi className="block truncate text-sm font-semibold">{name}</bdi>}
          <AddressText address={address} named={false} lead={6} tail={4} truncate className="block truncate whitespace-nowrap" />
          {/* The Safe's total at market value, as Safe{Wallet}'s sidebar; its native coin alone when prices cannot be read. */}
          <p className="truncate text-sm font-semibold tabular-nums" title={value.total !== undefined ? valueNote(value) : undefined}>
            {value.total !== undefined ? usd(value.total) : value.failed && info ? `${amount(info.balance, decimals, 4)} ${symbol}` : '…'}
          </p>
        </div>
        <SafeMenu current={address} />
      </div>
      <div className="flex h-6 items-center gap-1.5 overflow-hidden">
        {info && (info.isPQ ? <Chip tone="brand">leanSPHINCS owners</Chip> : <Chip tone="warn">ECDSA owners</Chip>)}
        {info && <Chip>v{info.version}</Chip>}
      </div>
      {/* Always there, so the card keeps its size: a legacy Safe cannot propose until it is upgraded (Home or Settings → Setup). */}
      <Button
        className="w-full"
        variant={location.startsWith(`/safe/${address}/new`) ? 'subtle' : 'primary'}
        disabled={!info?.isPQ}
        title={info && !info.isPQ ? 'Upgrade to PQAI first: Settings → Setup' : undefined}
        onClick={() => navigate(`/safe/${address}/new`)}
      >
        <Plus />New transaction
      </Button>
    </div>
  );
}

/** The wordmark with the research-software tag after "PQAI SAFU", on its baseline. */
export function Brand() {
  return (
    <div className="flex shrink-0 items-end gap-3">
      <Link href="/" aria-label="Home" className="shrink-0"><Wordmark /></Link>
      <span className="mb-px text-[11px] font-bold uppercase leading-none tracking-wider text-yellow-600 dark:text-yellow-400">Experimental</span>
    </div>
  );
}

/** Version and source link at the foot of the menu; the theme switch too where the header has none. */
export function Colophon({ theme }: { theme?: boolean }) {
  const app = useApp();
  return (
    <div className="flex items-center gap-2 px-6 py-4 text-xs text-mute tabular-nums">
      Safu v{version}
      <span aria-hidden>·</span>
      <a href="https://github.com/BermudaBay/safu" target="_blank" rel="noreferrer" className="hover:text-ink hover:underline">GitHub</a>
      {theme && <ThemeToggle className="ml-auto size-8" theme={app.theme.theme} toggle={app.theme.toggle} />}
    </div>
  );
}
