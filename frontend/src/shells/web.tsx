import { useApp } from '../lib/state.tsx';
import { ThemeToggle } from '../ui/kit.tsx';
import { WalletButton } from '../ui/wallet.tsx';
import { Brand, ChainSelect, Colophon, Nav, SafeCard, TITLES, ViewContent, type Route } from './parts.tsx';

export function WebShell({ route }: { route: Route }) {
  const app = useApp();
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
        <aside className="sticky top-[4.5rem] flex h-[calc(100dvh-4.5rem)] w-60 shrink-0 flex-col border-r border-border bg-surface">
          {route.safe && <SafeCard />}
          <div className="flex-1"><Nav route={route} /></div>
          <Colophon />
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
