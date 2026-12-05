import { Component, useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Toaster } from 'sonner';
import { Router, useLocation } from 'wouter';
import { useHashLocation } from 'wouter/use-hash-location';
import { AppProvider, SafeProvider, useApp, type Shell } from './lib/state.tsx';
import { errMsg } from './lib/utils.ts';
import type { Platform } from './platform.ts';
import { CompactShell } from './shells/compact.tsx';
import { parseRoute, ViewContent, ViewHost } from './shells/parts.tsx';
import { WebShell } from './shells/web.tsx';
import { GuideProvider } from './ui/guide.tsx';
import { ShellCtx } from './ui/kit.tsx';
import { UnlockPrompt } from './views/keys.tsx';
import { RpcPrompt } from './views/settings.tsx';

export type { Platform } from './platform.ts';

const NARROW = '(max-width: 55.99rem)';

function useNarrow() {
  const [narrow, setNarrow] = useState(() => matchMedia(NARROW).matches);
  useEffect(() => {
    const list = matchMedia(NARROW);
    const on = () => setNarrow(list.matches);
    list.addEventListener('change', on);
    return () => list.removeEventListener('change', on);
  }, []);
  return narrow;
}

function Main() {
  const app = useApp();
  const [location] = useLocation();
  const route = parseRoute(location);
  // The page lives here, not in a shell (see ViewSlot): the two shells are different trees, so a resize across the
  // breakpoint would otherwise remount it and drop its state, such as a new key's words.
  const [host] = useState(() => Object.assign(document.createElement('div'), { className: 'contents' }));
  const shell = app.shell === 'compact' ? <CompactShell route={route} /> : <WebShell route={route} />;
  return (
    <>
      <SafeProvider address={route.safe}>
        <GuideProvider route={route}>
          <ViewHost.Provider value={host}>{shell}</ViewHost.Provider>
          {createPortal(<ViewContent route={route} />, host)}
        </GuideProvider>
      </SafeProvider>
      {app.rpcPrompt !== null && <RpcPrompt chainId={app.rpcPrompt} />}
      {app.unlockPrompt && <UnlockPrompt />}
      <Toaster
        theme={app.theme.theme}
        position={app.shell === 'compact' ? 'top-center' : 'bottom-right'}
        style={{ '--normal-bg': 'var(--canvas)', '--normal-text': 'var(--ink)', '--normal-border': 'var(--surface-pressed)' } as CSSProperties}
      />
    </>
  );
}

/** Bad backend data must not leave the app (and its Settings) blank for good. */
class Boundary extends Component<{ platform: Platform; children: ReactNode }, { error?: unknown }> {
  state: { error?: unknown } = {};
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  render() {
    if (this.state.error === undefined) return this.props.children;
    const reset = async () => {
      const { storage } = this.props.platform;
      await storage.set('settings', { ...((await storage.get('settings')) as object), backendUrl: undefined });
      location.reload();
    };
    return (
      <div className="flex flex-col items-start gap-3 p-6 text-sm">
        <p className="font-semibold">Something went wrong: {errMsg(this.state.error)}</p>
        <button type="button" className="rounded-md bg-surface-soft px-3 py-2 font-semibold" onClick={reset}>Reset the backend URL and reload</button>
      </div>
    );
  }
}

/** The web app (also the extension's UI). `shell` defaults to compact on narrow screens; `routing` path needs a server fallback to index.html. */
export function App({ platform, shell, routing = 'hash' }: { platform: Platform; shell?: Shell; routing?: 'hash' | 'path' }) {
  const narrow = useNarrow();
  const s = shell ?? (narrow ? 'compact' : 'web');
  return (
    <Router {...(routing === 'hash' ? { hook: useHashLocation } : {})}>
      <Boundary platform={platform}>
        <AppProvider platform={platform} shell={s}>
          <ShellCtx.Provider value={s}>
            <Main />
          </ShellCtx.Provider>
        </AppProvider>
      </Boundary>
    </Router>
  );
}
