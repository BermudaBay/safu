import { buildMigrationTx, deployments, registrationTypedData, type Call, type Registration } from '@safu/sdk';
import { Check } from 'lucide-react';
import { useState } from 'react';
import { isAddressEqual, type Hex } from 'viem';
import { Link } from 'wouter';
import { useApp, useLoad, useSafe, verifiedRegistrations } from '../lib/state.tsx';
import { cn, errMsg, sameHex } from '../lib/utils.ts';
import { Hint, useGuide } from '../ui/guide.tsx';
import { AddressText, Blockie, Button, Card, Chip, Grid, Loading, Notice } from '../ui/kit.tsx';
import { checkKeys, SpareWarning, ThresholdField } from './owners.tsx';
import { Guide } from './safes.tsx';
import { QueueList, Review } from './tx.tsx';

export function Migrate() {
  const app = useApp();
  const guide = useGuide();
  const { info, address, reload } = useSafe();
  const regs = useLoad(
    async () => (app.served && info && !info.isPQ ? verifiedRegistrations(app.api, app.chainId, info) : null),
    [address, app.chainId, app.served, app.backendUrl, info?.owners.map((o) => o.address).join()],
  );
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [threshold, setThreshold] = useState(0);
  const [call, setCall] = useState<Call | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!info) return <Loading />;
  if (info.isPQ) {
    return (
      <Notice title="leanSPHINCS owners">
        Already upgraded. <Link href={`/safe/${address}/owners`} className="font-semibold underline underline-offset-4">Owners</Link>
      </Notice>
    );
  }
  if (!app.served) return <Notice>No backend here.</Notice>;

  const byOwner = new Map<string, Registration>();
  for (const r of regs.data ?? []) byOwner.set(r.signer.toLowerCase(), r);
  const keys = [...new Set([...byOwner.values()].map((r) => r.publicKey.toLowerCase() as Hex))];
  const attesters = (k: Hex) => [...byOwner.values()].filter((r) => sameHex(r.publicKey, k)).map((r) => r.signer);
  const chosen = keys.filter((k) => picked[k] !== false);
  const t = Math.min(threshold || info.threshold, Math.max(chosen.length, 1));
  // Registered with the key in use: nothing left to do here. Another key of this wallet can still replace it.
  const wallet = app.wallet.address;
  const mine = wallet ? byOwner.get(wallet.toLowerCase()) : undefined;
  const canRegister = !mine || (!!app.account && !sameHex(mine.publicKey, app.account.publicKey));

  const notices = [
    'After migration only the leanSPHINCS keys control this Safe.',
    info.modules.length > 0 && `${info.modules.length} module${info.modules.length > 1 ? 's' : ''} will be disabled.`,
    (info.guards.length > 0 || info.moduleGuards.length > 0) && 'Guards will be removed.',
    !isAddressEqual(info.fallbackHandler, deployments.CompatibilityFallbackHandler) && 'The fallback handler will be replaced.',
  ].filter(Boolean) as string[];

  const register = async () => {
    setBusy('register');
    try {
      const acc = app.account ?? (await app.connectKey());
      if (!acc) throw new Error('Add or unlock your leanSPHINCS key first: Settings → leanSPHINCS key');
      const { address: signer, wc } = await app.walletClient();
      if (!info.owners.some((o) => sameHex(o.address, signer))) throw new Error('This wallet is not an owner of this Safe');
      const signature = await wc.signTypedData({ account: signer, ...registrationTypedData({ chainId: app.chainId, safe: address, publicKey: acc.publicKey }) });
      await app.api.putKey(acc.publicKey, acc.proof);
      await app.api.putRegistration(app.chainId, { safe: address, publicKey: acc.publicKey, signer, signature });
      regs.reload();
      guide?.reload();
    } catch (e) {
      app.fail(e);
    } finally {
      setBusy(null);
    }
  };

  const propose = async () => {
    setError(null);
    setBusy('propose');
    try {
      setCall(buildMigrationTx({ safe: address, publicKeys: await checkKeys(chosen, app.unproven), threshold: t }));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(null);
    }
  };

  if (call) return <Card><Review call={call} onBack={() => setCall(null)} onDone={() => { setCall(null); reload(); }} /></Card>;

  return (
    <div className="flex flex-col gap-6">
      <Guide />
      <Notice tone="warn" title="What changes">
        <ul className="list-disc pl-5">{notices.map((n) => <li key={n}>{n}</li>)}</ul>
      </Notice>
      <Grid>
        <Card title="Register">
          {regs.loading && !regs.data ? <Loading /> : (
            <div className="flex flex-col gap-2">
              {info.owners.map((o) => {
                const r = byOwner.get(o.address.toLowerCase());
                return (
                  <div key={o.address} className="flex items-center gap-3 rounded-md border border-border px-3 py-2.5">
                    <Blockie address={o.address} size={24} />
                    <AddressText address={o.address} className="min-w-0 flex-1" />
                    {r ? <Chip tone="ok"><Check className="size-3" />registered</Chip> : <Chip>pending</Chip>}
                  </div>
                );
              })}
            </div>
          )}
          {canRegister && (
            <Hint at="register" flow className="items-start self-start">
              <Button variant="secondary" className="self-start" busy={busy === 'register'} onClick={register}>{mine ? 'Register my current key' : 'Register my key'}</Button>
            </Hint>
          )}
        </Card>

        <Card title="Propose">
          {keys.length === 0 ? <p className="text-sm text-mute">No registered keys yet</p> : (
            <>
              <div className="flex flex-col gap-2">
                {keys.map((k) => (
                  <label key={k} className={cn('flex items-center gap-3 rounded-md border border-border px-3 py-2.5 text-sm', picked[k] === false && 'opacity-60')}>
                    <input type="checkbox" checked={picked[k] !== false} onChange={(e) => setPicked({ ...picked, [k]: e.target.checked })} />
                    <span className="min-w-0 flex-1">
                      <span className="text-address block break-all">{k}</span>
                      {attesters(k).map((a) => <span key={a} className="block text-xs text-mute">attested by <AddressText address={a} className="break-all" /></span>)}
                    </span>
                    {app.account && sameHex(k, app.account.publicKey) && <Chip tone="brand">you</Chip>}
                  </label>
                ))}
              </div>
              <ThresholdField n={chosen.length} value={t} set={setThreshold} />
              <SpareWarning n={chosen.length} t={t} />
              {error && <p role="alert" className="text-sm text-danger-ink">{error}</p>}
              <Hint at="propose" flow className="items-start self-start"><Button className="self-start" busy={busy === 'propose'} disabled={!chosen.length} onClick={propose}>Next</Button></Hint>
            </>
          )}
        </Card>
      </Grid>

      <Card title="Sign and execute">
        <QueueList />
      </Card>
    </div>
  );
}
