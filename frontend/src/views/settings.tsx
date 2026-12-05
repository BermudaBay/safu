import { useState } from 'react';
import { useLocation } from 'wouter';
import { CHAINS, useApp } from '../lib/state.tsx';
import { errMsg, rpcChainId } from '../lib/utils.ts';
import { Button, Card, Field, Input, Sheet, Tabs } from '../ui/kit.tsx';
import { Keys } from './keys.tsx';

type App = ReturnType<typeof useApp>;

async function permit(app: App, url: string) {
  if (url && app.platform.permit && !(await app.platform.permit(url))) throw new Error('Permission denied');
}

/** Checks the URL's eth_chainId, saves it as the chain's RPC and reloads. */
async function saveRpc(app: App, chainId: number, url: string) {
  url = url.trim();
  if (!/^https?:\/\//.test(url)) throw new Error('Enter an http(s) URL');
  await permit(app, url);
  const id = await rpcChainId(url).catch((e) => { throw new Error(`No answer from ${url}: ${errMsg(e)}`); });
  if (id !== chainId) throw new Error(`That RPC serves chain ${id}, not ${chainId}`);
  await app.saveSettings({ rpc: { ...app.settings.rpc, [chainId]: url } });
  app.refresh();
}

function useAction() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<void>) => {
    setError(null);
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return { error, busy, act };
}

export function RpcPrompt({ chainId }: { chainId: number }) {
  const app = useApp();
  const [url, setUrl] = useState('');
  const { error, busy, act } = useAction();
  const name = CHAINS.find((c) => c.id === chainId)?.name ?? `Chain ${chainId}`;
  return (
    <Sheet title="RPC unavailable" onClose={app.closeRpcPrompt}>
      <div className="flex flex-col gap-4">
        <p className="text-sm text-body">Free {name} RPCs are down. Enter one.</p>
        <Field label="RPC URL" htmlFor="rpc-prompt" error={error}>
          <Input id="rpc-prompt" placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} />
        </Field>
        <Button busy={busy} disabled={!url} onClick={() => act(async () => { await saveRpc(app, chainId, url); app.closeRpcPrompt(); })}>Save and retry</Button>
      </div>
    </Sheet>
  );
}

function Rpc({ chainId, name }: { chainId: number; name: string }) {
  const app = useApp();
  const [url, setUrl] = useState(app.settings.rpc[chainId] ?? '');
  const { error, busy, act } = useAction();
  const saved = app.settings.rpc[chainId];
  const fallback = app.platform.defaults.rpcUrls[chainId];
  const reset = () => act(async () => {
    const rpc = { ...app.settings.rpc };
    delete rpc[chainId];
    await app.saveSettings({ rpc });
    setUrl('');
    app.refresh();
  });
  return (
    <Field
      label={name}
      htmlFor={`rpc-${chainId}`}
      error={error}
      hint={saved ? 'Custom RPC' : fallback ? `Default ${fallback}` : 'Free public RPCs'}
      aside={saved && url === saved
        ? <Button variant="secondary" busy={busy} onClick={reset}>Reset</Button>
        : <Button variant="secondary" busy={busy} disabled={!url} onClick={() => act(() => saveRpc(app, chainId, url))}>Save</Button>}
    >
      <Input id={`rpc-${chainId}`} placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} />
    </Field>
  );
}

/** Settings with no Safe open: the leanSPHINCS key (backup, lock, erase, extension) and the app's own. */
export function GlobalSettings({ tab }: { tab?: string }) {
  const [, navigate] = useLocation();
  const t = tab === 'app' ? 'app' : 'key';
  return (
    <div className="flex flex-col gap-6">
      <Tabs value={t} onChange={(v) => navigate(`/settings/${v}`)} items={[{ value: 'key', label: 'leanSPHINCS key' }, { value: 'app', label: 'App' }]} />
      {t === 'key' ? <Keys /> : <Settings />}
    </div>
  );
}

export function Settings() {
  const app = useApp();
  const [backend, setBackend] = useState(app.settings.backendUrl ?? '');
  const b = useAction();
  const chains = app.backendChains;
  const saveBackend = () => b.act(async () => {
    const url = backend.trim().replace(/\/+$/, '');
    if (url && !/^https?:\/\//.test(url)) throw new Error('Enter an http(s) URL');
    await permit(app, url);
    await app.saveSettings({ backendUrl: url || undefined });
    app.refresh();
  });
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <Card title="RPC">
        {CHAINS.map((c) => <Rpc key={c.id} chainId={c.id} name={c.name} />)}
      </Card>
      <Card title="Backend">
        <Field label="Backend URL" htmlFor="backend" error={b.error} aside={<Button variant="secondary" busy={b.busy} onClick={saveBackend}>Save</Button>} hint={
          chains === undefined ? 'Checking…' : chains === null ? 'Unreachable' : app.served ? `Serves ${app.chain.name}` : `Does not serve ${app.chain.name}`
        }>
          <Input id="backend" placeholder={app.platform.defaults.backendUrl || 'Same origin'} value={backend} onChange={(e) => setBackend(e.target.value)} />
        </Field>
      </Card>
    </div>
  );
}
