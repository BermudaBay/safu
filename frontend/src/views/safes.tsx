import { buildCreateSafe, deploymentStatus, getSafe, isPQSingleton, keyOwners, safeAbi } from '@safu/sdk';
import { Plus, Rocket, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { getAddress, isAddress, slice, type Address, type Hex } from 'viem';
import { Link, useLocation } from 'wouter';
import { useApp, useLoad } from '../lib/state.tsx';
import { amount, amountUp, cn, errMsg, sameHex } from '../lib/utils.ts';
import { GuidePanel, Hint, type StepId } from '../ui/guide.tsx';
import { AddressText, Blockie, Button, Card, Chip, Field, Grid, Input, Notice } from '../ui/kit.tsx';
import { Keys } from './keys.tsx';
import { checkKeys, KeyList, SpareWarning, ThresholdField } from './owners.tsx';
import { validAddress } from './tx.tsx';

function useDeployment() {
  const app = useApp();
  return useLoad(() => deploymentStatus(app.client), [app.chainId, app.rpcUrl]);
}

export function DeployNotice() {
  const app = useApp();
  const st = useDeployment();
  const [busy, setBusy] = useState(false);
  if (!st.data || st.data.deployed) return null;
  const mismatch = st.data.contracts.filter((c) => c.status === 'mismatch');
  if (mismatch.length) return <Notice tone="warn" title="Unexpected code">{mismatch.map((c) => c.name).join(', ')} on {app.chain.name}.</Notice>;
  if (!st.data.safe) {
    const absent = st.data.contracts.filter((c) => c.official && c.status !== 'ok').map((c) => c.name);
    return (
      <Notice tone="warn" title={`Safe v1.5.0 contracts missing on ${app.chain.name}`}>
        Safu builds on the official Safe v1.5.0 deployments, which this chain lacks: {absent.join(', ')}.
      </Notice>
    );
  }
  if (!st.data.arachnid) return <Notice tone="warn" title={`Safu is not on ${app.chain.name}`}>This chain has no Arachnid deployer.</Notice>;
  const missing = new Set(st.data.contracts.filter((c) => !c.official && c.status === 'missing').map((c) => c.name));
  const deploy = async () => {
    setBusy(true);
    try {
      const { payloads } = await import('@safu/sdk/payloads');
      for (const p of payloads) {
        if (p.official || !missing.has(p.name)) continue;
        const hash = await walletSend(app, p.to, p.data);
        await app.confirm(hash);
        toast(`${p.name} deployed`);
      }
      toast.success('Safu deployed');
      st.reload();
    } catch (e) {
      app.fail(e);
      st.reload();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Notice tone="warn" title={`Safu is not on ${app.chain.name}`}>
      <p>{missing.size} contracts to deploy, at the same addresses as on every chain, on top of the official Safe v1.5.0 contracts. Your wallet pays.</p>
      <Button className="mt-3" size="sm" busy={busy} onClick={deploy}><Rocket />Deploy Safu here</Button>
    </Notice>
  );
}

/** `pad` keeps the remove button's room so chips line up with removable rows. */
function SafeRow({ address, local, pad }: { address: Address; local: boolean; pad?: boolean }) {
  const app = useApp();
  const [, navigate] = useLocation();
  const s = useLoad(async () => {
    const c = { address, abi: safeAbi } as const;
    const [t, owners, slot0] = await Promise.all([
      app.client.readContract({ ...c, functionName: 'getThreshold' }),
      app.client.readContract({ ...c, functionName: 'getOwners' }),
      app.client.getStorageAt({ address, slot: '0x0' }),
    ]);
    return { t: Number(t), n: owners.length, pq: !!slot0 && isPQSingleton(getAddress(slice(slot0, 12))) };
  }, [address, app.chainId, app.rpcUrl]);
  return (
    <div className="flex items-center gap-3 rounded-lg px-3 py-2.5 transition-colors hover:bg-surface-soft">
      <button type="button" className="flex min-w-0 flex-1 items-center gap-3 text-left" onClick={() => navigate(`/safe/${address}`)}>
        <Blockie address={address} size={30} />
        <AddressText address={address} copy={false} truncate className="min-w-0" />
      </button>
      {s.data && <Chip>{s.data.t}/{s.data.n}</Chip>}
      {s.data && (s.data.pq ? <Chip tone="brand">leanSPHINCS</Chip> : <Chip tone="warn">ECDSA</Chip>)}
      {local ? (
        <button type="button" aria-label="Remove from list" onClick={() => app.forgetSafe(address)} className="rounded p-1.5 text-mute hover:bg-surface-pressed hover:text-ink">
          <X className="size-4" />
        </button>
      ) : pad && <span aria-hidden className="w-7 shrink-0" />}
    </div>
  );
}

function OpenSafe() {
  const app = useApp();
  const [, navigate] = useLocation();
  const [addr, setAddr] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setError(null);
    if (!validAddress(addr)) return setError('Bad address');
    setBusy(true);
    try {
      const a = getAddress(addr.trim());
      await getSafe(app.client, a);
      await app.saveSafe(a);
      navigate(`/safe/${a}`);
    } catch (e) {
      setError(`Not a Safe on ${app.chain.name}: ${errMsg(e)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="flex items-start gap-2" onSubmit={(e) => { e.preventDefault(); void open(); }}>
      <Field label="Safe address" htmlFor="open-safe" error={error} className="min-w-0 flex-1">
        <Input id="open-safe" mono placeholder="0x…" value={addr} onChange={(e) => setAddr(e.target.value)} />
      </Field>
      <Button type="submit" busy={busy}>Open</Button>
    </form>
  );
}

/** The key step: one Create key button, then the key setup in place. */
function KeyStart() {
  const [started, setStarted] = useState(false);
  return started ? <Keys start /> : <Button className="self-start" onClick={() => setStarted(true)}>Create key</Button>;
}

/**
 * The guide card with its key step in place; `more` adds the steps of this page. The wallet step needs nothing here:
 * the guide rings the one Connect wallet button (header; footer in the compact shell) with its tip.
 */
export function Guide({ chooser, more }: { chooser?: boolean; more?: Partial<Record<StepId, ReactNode>> }) {
  return <GuidePanel chooser={chooser} actions={{ key: <KeyStart />, ...more }} />;
}

export function Safes() {
  const app = useApp();
  const [, navigate] = useLocation();
  // A Safe on an earlier deployment is owned by the key's owner under that deployment's factory.
  const owners = [...(app.account ? keyOwners(app.account.publicKey) : []), app.wallet.address].filter(Boolean) as Address[];
  const indexed = useLoad(
    async () => (app.served ? (await Promise.all(owners.map((o) => app.api.safes(app.chainId, o)))).flat() : []),
    [app.chainId, app.served, app.backendUrl, ...owners],
  );
  const all = [...app.savedSafes];
  const found: Address[] = [];
  for (const a of Array.isArray(indexed.data) ? indexed.data : []) {
    if (typeof a === 'string' && isAddress(a) && ![...all, ...found].some((s) => sameHex(s, a))) found.push(getAddress(a));
  }
  return (
    <div className="flex flex-col gap-6">
      <DeployNotice />
      {/* The Safes card only when there are Safes to list; the guide alone takes the full width otherwise. */}
      <Grid className={cn((all.length > 0 || found.length > 0) && '@4xl/main:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]')}>
        <Guide chooser more={{ open: <OpenSafe />, create: <Button className="self-start" onClick={() => navigate('/create')}><Plus />Create Safe</Button> }} />
        {(all.length > 0 || found.length > 0) && (
          <Card title={`Safes on ${app.chain.name}`} aside={app.backendChains !== undefined && !app.served && <Chip>no backend here</Chip>}>
            <div className="-mx-3 -my-1 flex flex-col">
              {all.map((a) => <SafeRow key={a} address={a} local />)}
              {found.length > 0 && <p className={cn('px-3 pb-1 text-xs text-mute', all.length > 0 && 'pt-3')}>Found by the backend: check its other owners.</p>}
              {found.map((a) => <SafeRow key={a} address={a} local={false} pad={all.length > 0} />)}
            </div>
          </Card>
        )}
      </Grid>
    </div>
  );
}

export function Create() {
  const app = useApp();
  const [, navigate] = useLocation();
  const dep = useDeployment();
  const [keys, setKeys] = useState<string[]>(app.account ? [app.account.publicKey, ''] : ['']);
  const [threshold, setThreshold] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const n = keys.filter(Boolean).length;

  const create = async () => {
    setError(null);
    setBusy(true);
    try {
      const publicKeys = await checkKeys(keys, app.unproven);
      const { to, data, safe } = buildCreateSafe({ publicKeys, threshold: Math.min(threshold, publicKeys.length) });
      const hash = await walletSend(app, to, data);
      await app.confirm(hash);
      const code = await app.client.getCode({ address: safe });
      if (!code || code === '0x') throw new Error('Safe not found after creation');
      await app.saveSafe(safe);
      toast.success('Safe created');
      navigate(`/safe/${safe}`);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <DeployNotice />
      {!app.account && <Notice>Add your leanSPHINCS key in <Link href="/settings/key" className="font-semibold underline">Settings</Link> to own this Safe.</Notice>}
      <Grid className="@4xl/main:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card title="Owners"><KeyList keys={keys} setKeys={setKeys} /></Card>
        <Card title="Threshold">
          <ThresholdField n={n} value={threshold} set={setThreshold} />
          <SpareWarning n={n} t={Math.min(threshold, n)} />
          {error && <p role="alert" className="text-sm text-danger-ink">{error}</p>}
          <Hint at="create-submit" side="top-end" className="self-end"><Button className="self-end" busy={busy} disabled={!dep.data?.deployed} onClick={create}>Create</Button></Hint>
        </Card>
      </Grid>
    </div>
  );
}

/**
 * Sends from the wallet with gas estimated on the app's RPC first: a revert or too little for gas reads as itself, not as
 * the wallet's generic error, and the wallet need not estimate on its own node.
 */
async function walletSend(app: ReturnType<typeof useApp>, to: Address, data: Hex): Promise<Hex> {
  const { address, wc } = await app.walletClient();
  const [gas, price, balance] = await Promise.all([
    app.client.estimateGas({ account: address, to, data }),
    app.client.estimateFeesPerGas().then((f) => f.maxFeePerGas, () => app.client.getGasPrice()),
    app.client.getBalance({ address }),
  ]);
  const limit = (gas * 6n) / 5n;
  const { symbol } = app.chain.nativeCurrency;
  if (balance < limit * price) throw new Error(`Your wallet needs about ${amountUp(limit * price)} ${symbol} for gas and holds ${amount(balance)} ${symbol}`);
  return wc.sendTransaction({ account: address, chain: wc.chain, to, data, gas: limit });
}
