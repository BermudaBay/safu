import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { useApp } from '../lib/state.tsx';
import { cn } from '../lib/utils.ts';
import { ThemeToggle } from '../ui/kit.tsx';
import { WalletButton } from '../ui/wallet.tsx';
import { Brand, ChainSelect, Colophon, Nav, SidebarSafe, TITLES, ViewSlot, type Route } from './parts.tsx';

const SIDEBAR = 'safu:sidebar';

/** The sidebar can slide away, as in Safe{Wallet}; the browser remembers the choice. */
function useSidebar() {
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(SIDEBAR) === 'hidden';
    } catch {
      return false;
    }
  });
  const toggle = () => {
    const next = !hidden;
    setHidden(next);
    try {
      localStorage.setItem(SIDEBAR, next ? 'hidden' : 'shown');
    } catch {}
  };
  return [hidden, toggle] as const;
}

export function WebShell({ route }: { route: Route }) {
  const app = useApp();
  const [hidden, toggle] = useSidebar();
  // Clipped only while hidden or sliding: open, its Safe menu and the guide's tips reach over the page.
  const [sliding, setSliding] = useState(false);
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="sticky top-0 z-40 w-full border-b border-border bg-background/85 backdrop-blur">
        <div className="flex h-[4.5rem] w-full items-center gap-3 px-5">
          <Brand />
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <ThemeToggle className="size-8" theme={app.theme.theme} toggle={app.theme.toggle} />
            <ChainSelect />
            <WalletButton />
          </div>
        </div>
      </header>
      <div className="flex flex-1">
        <aside
          inert={hidden}
          onTransitionEnd={(e) => e.target === e.currentTarget && setSliding(false)}
          className={cn(
            'sticky top-[4.5rem] z-30 h-[calc(100dvh-4.5rem)] shrink-0 bg-surface transition-[width] duration-200 ease-out',
            hidden ? 'w-0' : 'w-60 border-r border-border',
            (hidden || sliding) && 'overflow-hidden',
          )}
        >
          {/* A fixed inner width (the sidebar's, less its border), so the content slides instead of reflowing. */}
          <div className="flex h-full w-[calc(15rem-1px)] flex-col">
            <SidebarSafe safe={route.safe} />
            <div className="flex-1"><Nav route={route} /></div>
            <Colophon />
          </div>
        </aside>
        {/* The handle: on the sidebar's edge, or snapped to the window's edge while the sidebar is hidden. */}
        <div className="sticky top-[4.5rem] z-30 h-[calc(100dvh-4.5rem)] w-0 shrink-0">
          <button
            type="button"
            aria-label={hidden ? 'Show sidebar' : 'Hide sidebar'}
            title={hidden ? 'Show sidebar' : 'Hide sidebar'}
            aria-expanded={!hidden}
            onClick={() => { setSliding(true); toggle(); }}
            className="absolute left-0 top-1/2 flex h-12 w-4 -translate-y-1/2 items-center justify-center rounded-r-md border border-l-0 border-border bg-surface text-mute shadow-sm transition-colors hover:bg-surface-soft hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
          >
            {hidden ? <ChevronRight className="size-3.5" /> : <ChevronLeft className="size-3.5" />}
          </button>
        </div>
        <main className="@container/main min-w-0 flex-1 px-10 py-8">
          <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-6">
            <h1 className="text-2xl font-bold tracking-tight">{TITLES[route.view]}</h1>
            <ViewSlot route={route} />
          </div>
        </main>
      </div>
    </div>
  );
}
