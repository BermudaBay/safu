import { ArrowUpRight, Layers } from 'lucide-react';
import { Link, useLocation } from 'wouter';
import { useApp, useSafe } from '../lib/state.tsx';
import { amount, errMsg, shortAddr } from '../lib/utils.ts';
import { AddressText, Blockie, Button, Card, Chip, CopyButton, Loading, Notice, Rows } from '../ui/kit.tsx';
import { Guide } from './safes.tsx';
import { QueueList } from './tx.tsx';

/** Upgrade banner, guards and modules. */
export function SafeNotices() {
  const { info } = useSafe();
  if (!info) return null;
  const list = (a: string[]) => a.map((x) => shortAddr(x)).join(', ');
  return (
    <>
      {!info.isPQ && <Guide />}
      {info.guards.length > 0 && <Notice title="Guards">{list(info.guards)}</Notice>}
      {info.moduleGuards.length > 0 && <Notice title="Module guards">{list(info.moduleGuards)}</Notice>}
      {info.modules.length > 0 && (
        <Notice tone="warn" title={`${info.modules.length} enabled module${info.modules.length > 1 ? 's' : ''}`}>
          Each module can move funds and change owners without any owner signature{info.isPQ ? '' : ' (migration removes them)'}.
          {info.modules.map((m) => <AddressText key={m} address={m} className="block break-all" />)}
        </Notice>
      )}
    </>
  );
}

export function SafeError() {
  const { error } = useSafe();
  const { chain } = useApp();
  return <Notice tone="warn" title={`Not a Safe on ${chain.name}`}>{errMsg(error)}</Notice>;
}

export function Dashboard() {
  const app = useApp();
  const { info, error, address } = useSafe();
  const [, navigate] = useLocation();
  if (error) return <SafeError />;
  if (!info) return <Loading />;
  const { symbol, decimals } = app.chain.nativeCurrency;
  return (
    <div className="flex flex-col gap-6">
      <SafeNotices />
      <div className="grid items-start gap-6 @4xl/main:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          <Card>
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <p className="text-sm text-mute">Balance</p>
                <p className="mt-1.5 text-3xl font-bold leading-none tracking-tight tabular-nums">{amount(info.balance, decimals)} {symbol}</p>
              </div>
              {info.isPQ && (
                <div className="flex gap-2">
                  <Button variant="secondary" onClick={() => navigate(`/safe/${address}/new/batch`)}><Layers />Batch</Button>
                  <Button onClick={() => navigate(`/safe/${address}/new`)}><ArrowUpRight />Send</Button>
                </div>
              )}
            </div>
          </Card>
          <Card title="Queue" aside={<Link href={`/safe/${address}/queue`} className="text-sm font-semibold hover:underline">View all</Link>}>
            <QueueList limit={3} />
          </Card>
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <Card title="Owners" aside={<Chip>{info.threshold} of {info.owners.length}</Chip>}>
            <div className="-mx-2 flex flex-col">
              {info.owners.map((o) => (
                <div key={o.address} className="flex items-center gap-3 rounded-lg px-2 py-2">
                  <Blockie address={o.address} size={28} />
                  <span className="min-w-0 flex-1">
                    <AddressText address={o.address} truncate className="block" />
                    {o.publicKey && <span className="block truncate text-xs text-mute">key {shortAddr(o.publicKey, 10, 6)}</span>}
                  </span>
                  {o.publicKey ? <Chip tone="brand">PQ</Chip> : <Chip tone="warn">ECDSA</Chip>}
                  <CopyButton value={o.publicKey ?? o.address} label={o.publicKey ? 'Copy public key' : 'Copy address'} />
                </div>
              ))}
            </div>
          </Card>
          <Card>
            <Rows rows={[
              ['Nonce', String(info.nonce)],
              ['Version', `${info.version}${info.isPQ ? ' · SafePQ' : ''}`],
              ['Network', app.chain.name],
            ]} />
          </Card>
        </div>
      </div>
    </div>
  );
}
