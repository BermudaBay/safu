import { ArrowLeftRight, House, KeyRound, LayoutGrid, Plus, Settings, ShieldCheck, Users, type LucideIcon } from 'lucide-react';
import { Link, useLocation } from 'wouter';
import { useApp, useSafe, useSafeOptional } from '../lib/state.tsx';
import { amount, cn } from '../lib/utils.ts';
import { AddressText, Blockie, Button, Chip, CopyButton, ThemeToggle, Wordmark } from '../ui/kit.tsx';
import { Hint, type Target } from '../ui/guide.tsx';
import { WalletButton } from '../ui/wallet.tsx';
import { ChainSelect, SafeMenu, TITLES, ViewContent, type Route } from './parts.tsx';

type Item = { href: string; label: string; icon: LucideIcon; active: boolean; badge?: number; hint?: Target };

function Nav({ route }: { route: Route }) {
  const safe = useSafeOptional();
  const s = route.safe;
  const pending = safe?.txs?.filter((t) => !t.executed && safe.info && BigInt(t.tx.nonce) >= safe.info.nonce).length ?? 0;
  const items: Item[] = s
    ? [
        { href: `/safe/${s}`, label: 'Home', icon: House, active: route.view === 'dashboard' },
        { href: `/safe/${s}/queue`, label: 'Transactions', icon: ArrowLeftRight, active: route.view === 'queue', badge: pending, hint: 'nav-queue' },
        safe?.info?.isPQ === false
          ? { href: `/safe/${s}/migrate`, label: 'Migrate', icon: ShieldCheck, active: route.view === 'migrate' }
          : { href: `/safe/${s}/owners`, label: 'Owners', icon: Users, active: route.view === 'owners' },
      ]
    : [{ href: '/', label: 'Safes', icon: LayoutGrid, active: route.view === 'safes' || route.view === 'create' }];
  items.push(
    { href: '/keys', label: 'Keys', icon: KeyRound, active: route.view === 'keys', hint: 'keys' },
    { href: '/settings', label: 'Settings', icon: Settings, active: route.view === 'settings' },
  );
  return (
    <nav className="flex flex-col gap-0.5 px-3 py-3">
      {items.map((i) => (
        <Hint key={i.href} at={i.hint} side="right">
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

/** The open Safe: identity, balance, status and the main action. */
function SafeCard() {
  const app = useApp();
  const { address, info } = useSafe();
  const [location, navigate] = useLocation();
  const { symbol, decimals } = app.chain.nativeCurrency;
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
        <div className="min-w-0 flex-1">
          <AddressText address={address} lead={6} tail={4} truncate className="block truncate whitespace-nowrap" />
          <p className="truncate text-sm font-semibold tabular-nums">{info ? `${amount(info.balance, decimals, 4)} ${symbol}` : '…'}</p>
        </div>
        <SafeMenu current={address} />
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {info && (info.isPQ ? <Chip tone="brand">PQ owners</Chip> : <Chip tone="warn">ECDSA owners</Chip>)}
        {info && <Chip>v{info.version}</Chip>}
        <CopyButton value={address} label="Copy Safe address" className="ml-auto" />
      </div>
      {info && (info.isPQ ? (
        <Button className="w-full" variant={location.startsWith(`/safe/${address}/new`) ? 'subtle' : 'primary'} onClick={() => navigate(`/safe/${address}/new`)}>
          <Plus />New transaction
        </Button>
      ) : (
        <Hint at="nav-migrate" side="right">
          <Button className="w-full" variant={location === `/safe/${address}/migrate` ? 'subtle' : 'primary'} onClick={() => navigate(`/safe/${address}/migrate`)}>
            <ShieldCheck />Upgrade to PQ
          </Button>
        </Hint>
      ))}
    </div>
  );
}

export function WebShell({ route }: { route: Route }) {
  const app = useApp();
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="sticky top-0 z-40 w-full border-b border-border bg-background/85 backdrop-blur">
        <div className="flex h-[4.5rem] w-full items-center gap-3 px-5">
          <Link href="/" aria-label="Home" className="shrink-0"><Wordmark /></Link>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <ChainSelect />
            <ThemeToggle className="size-8" theme={app.theme.theme} toggle={app.theme.toggle} />
            <WalletButton />
          </div>
        </div>
      </header>
      <div className="flex flex-1">
        <aside className="sticky top-[4.5rem] flex h-[calc(100dvh-4.5rem)] w-60 shrink-0 flex-col border-r border-border bg-surface">
          {route.safe && <SafeCard />}
          <div className="flex-1"><Nav route={route} /></div>
          <p className="flex items-center gap-2 px-6 py-4 text-xs text-mute tabular-nums">
            PQAI Safe v0.1.0
            <span aria-hidden>·</span>
            <a href="https://github.com/BermudaBay/safu" target="_blank" rel="noreferrer" className="hover:text-ink hover:underline">GitHub</a>
          </p>
        </aside>
        <main className="@container/main min-w-0 flex-1 px-10 py-8">
          <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-6">
            <h1 className="text-2xl font-bold tracking-tight">{TITLES[route.view]}</h1>
            <ViewContent route={route} />
          </div>
        </main>
      </div>
    </div>
  );
}
