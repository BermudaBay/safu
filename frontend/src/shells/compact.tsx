import { Lock, Menu as MenuIcon, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useLocation } from 'wouter';
import { useApp } from '../lib/state.tsx';
import { cn } from '../lib/utils.ts';
import { Button, Sheet, Wordmark } from '../ui/kit.tsx';
import { WalletButton } from '../ui/wallet.tsx';
import { Brand, ChainSelect, Colophon, Nav, SidebarSafe, SafeMenu, TITLES, ViewContent, ViewSlot, type Route } from './parts.tsx';

/** The web sidebar as a drawer between header and footer: the same Safe card, the same items, the same order. */
function Drawer({ route, onClose }: { route: Route; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="absolute inset-0 z-40 flex">
      <div id="menu" className="flex w-80 max-w-[85%] flex-col overflow-y-auto border-r border-border bg-surface">
        <div className="border-b border-border px-5 py-4"><Brand /></div>
        <SidebarSafe safe={route.safe} />
        <div className="flex-1"><Nav route={route} /></div>
        <Colophon theme />
      </div>
      <button type="button" tabIndex={-1} aria-label="Close menu" className="flex-1 bg-black/30" onClick={onClose} />
    </div>
  );
}

export function CompactShell({ route }: { route: Route }) {
  const app = useApp();
  const [location, navigate] = useLocation();
  const [menu, setMenu] = useState(false);
  // Any navigation, from the menu or elsewhere, closes it.
  useEffect(() => setMenu(false), [location]);
  // These open as a bottom sheet over the page they came from.
  const sheet = route.view === 'new' || route.view === 'owners' || route.view === 'migrate' || route.view === 'create';
  const home = route.safe ? `/safe/${route.safe}` : '/';
  const page: Route = sheet ? (route.safe ? { view: 'dashboard', safe: route.safe } : { view: 'safes' }) : route;
  const ext = app.platform.kind === 'extension';
  return (
    <div className={cn('mx-auto flex flex-col overflow-hidden bg-background', ext ? 'h-[600px] w-[360px]' : 'h-dvh w-full max-w-[30rem]')}>
      <header className="@container/bar flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        <Button variant="ghost" size="icon-sm" aria-label={menu ? 'Close menu' : 'Menu'} aria-expanded={menu} aria-controls="menu" onClick={() => setMenu(!menu)}>
          {menu ? <X /> : <MenuIcon />}
        </Button>
        {/* With a Safe open, the switcher names it; without one, Home lists them. */}
        {route.safe ? <SafeMenu compact current={route.safe} /> : <Wordmark iconOnly />}
        <ChainSelect className="ml-auto shrink-0" />
        {ext && app.account && (
          <Button variant="ghost" size="icon-sm" aria-label="Lock" title="Lock" onClick={async () => { await app.platform.keys!.lock(); await app.refreshAccount(); }}>
            <Lock />
          </Button>
        )}
      </header>
      <div className="relative min-h-0 flex-1">
        <main className="h-full overflow-y-auto">
          <div className="flex flex-col gap-4 p-4">
            <h1 className="text-xl font-bold tracking-tight">{TITLES[page.view]}</h1>
            {sheet ? <ViewContent route={page} /> : <ViewSlot route={route} />}
          </div>
        </main>
        {menu && <Drawer route={route} onClose={() => setMenu(false)} />}
      </div>
      <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-3 py-2 text-xs text-mute">
        <span>Wallet</span>
        <WalletButton />
      </footer>
      {sheet && (
        <Sheet title={TITLES[route.view]} onClose={() => navigate(home)}>
          <div className="flex flex-col gap-4"><ViewSlot route={route} /></div>
        </Sheet>
      )}
    </div>
  );
}
