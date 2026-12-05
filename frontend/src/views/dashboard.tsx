import { decodeSafeTx, knownTokens, safeTxFromJson } from '@safu/sdk';
import { ArrowDownLeft, ArrowUpRight, ChevronRight, ShieldCheck } from 'lucide-react';
import { useContext, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { useApp, useSafe } from '../lib/state.tsx';
import { errMsg, shortAddr } from '../lib/utils.ts';
import { Hint } from '../ui/guide.tsx';
import { AddressText, Blockie, Button, Card, Chip, CopyButton, Loading, Notice, ShellCtx } from '../ui/kit.tsx';
import { AssetList, useAssets } from './assets.tsx';
import { Guide } from './safes.tsx';
import { Explorer, pendingTxs, summary, TxInfo, TxType, validSigs, type TxTitle } from './tx.tsx';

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

const ViewAll = ({ href }: { href: string }) => <Link href={href} className="text-sm font-semibold hover:underline">View all</Link>;

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-xs text-mute">{label}</span>
      <span className="truncate text-lg font-semibold tabular-nums">{children}</span>
    </div>
  );
}

/** The Safe at a glance, as Safe{Wallet}'s home opens: who it is, Send / Receive, and its key numbers. */
function Overview({ assets }: { assets: ReturnType<typeof useAssets> }) {
  const app = useApp();
  const { info, address, txs } = useSafe();
  const [, navigate] = useLocation();
  const [receive, setReceive] = useState(false);
  const compact = useContext(ShellCtx) === 'compact';
  if (!info) return null;
  const held = assets.data?.filter((a) => a.balance > 0n || a.custom).length;
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <Blockie address={address} size={44} />
          <div className="min-w-0">
            <p className="truncate text-base font-semibold">{app.nameOf(address) ?? 'Safe Account'}</p>
            <span className="flex min-w-0 items-center gap-0.5">
              <AddressText address={address} named={false} truncate className="min-w-0 text-sm text-body" />
              <CopyButton value={address} label="Copy Safe address" />
              <Explorer path={`address/${address}`} />
            </span>
          </div>
        </div>
        <div className="flex gap-2">
          {info.isPQ ? <Button onClick={() => navigate(`/safe/${address}/new`)}><ArrowUpRight />Send</Button> : (
            // The guide points here on mobile; beside the web sidebar it points at the sidebar's button.
            <Hint at={compact ? 'nav-migrate' : undefined} side="bottom-end">
              <Button onClick={() => navigate(`/safe/${address}/migrate`)}><ShieldCheck />Upgrade</Button>
            </Hint>
          )}
          <Button variant="secondary" aria-expanded={receive} onClick={() => setReceive(!receive)}><ArrowDownLeft />Receive</Button>
        </div>
      </div>
      {receive && (
        <div className="flex flex-col gap-1 rounded-lg bg-surface-soft p-4">
          <p className="text-sm font-semibold">Receive on {app.chain.name}</p>
          <span className="flex min-w-0 items-center gap-1">
            <span className="text-address min-w-0 break-all text-sm">{address}</span>
            <CopyButton value={address} label="Copy Safe address" />
          </span>
          <p className="text-xs text-mute">Only send assets on {app.chain.name} to this address.</p>
        </div>
      )}
      <div className="grid grid-cols-2 gap-4 border-t border-border pt-4 sm:grid-cols-4">
        <Stat label="Tokens">{held ?? '…'}</Stat>
        <Stat label="Pending">{txs === undefined ? '…' : pendingTxs(txs, info).length}</Stat>
        <Stat label="Threshold">{info.threshold} of {info.owners.length}</Stat>
        <Stat label="Owner keys">
          <Link href={`/safe/${address}/settings`} className={info.isPQ ? 'hover:underline' : 'text-warning-ink hover:underline'}>
            {info.isPQ ? 'leanSPHINCS' : 'ECDSA'}
          </Link>
        </Stat>
      </div>
    </Card>
  );
}

/** Pending transactions as Safe{Wallet}'s home lists them: nonce, type and info, confirmations; each opens the queue. */
function PendingList({ limit }: { limit: number }) {
  const app = useApp();
  const { info, txs, address } = useSafe();
  if (!app.served) return <p className="text-sm text-mute">No backend here.</p>;
  if (!info || txs === undefined) return <Loading />;
  const list = pendingTxs(txs, info).sort((a, b) => (BigInt(a.tx.nonce) < BigInt(b.tx.nonce) ? -1 : 1));
  if (!list.length) return <p className="py-8 text-center text-sm text-mute">No transactions to sign</p>;
  const tokens = knownTokens(app.chainId);
  return (
    <div className="-mx-2 flex flex-col">
      {list.slice(0, limit).map((q) => {
        let t: TxTitle | undefined;
        try {
          t = summary(decodeSafeTx(safeTxFromJson(q.tx)), info, tokens, app.nameOf);
        } catch {
          t = undefined;
        }
        const sigs = validSigs(q, info).length;
        return (
          <Link key={q.safeTxHash} href={`/safe/${address}/transactions`} className="flex min-h-14 items-center gap-3 rounded-lg px-2 py-2 hover:bg-surface-soft">
            <span className="w-6 shrink-0 text-sm text-body tabular-nums">{q.tx.nonce}</span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              {t ? <><TxType t={t} /><TxInfo t={t} tokens={tokens} /></> : <span className="text-sm text-mute">Undecodable transaction</span>}
            </span>
            <Chip tone={sigs >= info.threshold ? 'ok' : 'neutral'}>{sigs}/{info.threshold}</Chip>
            <ChevronRight className="size-4 shrink-0 text-mute" />
          </Link>
        );
      })}
    </div>
  );
}

/** The Safe's home, laid out like Safe{Wallet}'s: overview, top assets, pending transactions. */
export function Dashboard() {
  const { info, error, address } = useSafe();
  const assets = useAssets();
  if (error) return <SafeError />;
  if (!info) return <Loading />;
  return (
    <div className="flex flex-col gap-6">
      <SafeNotices />
      <Overview assets={assets} />
      <div className="grid items-start gap-6 @4xl/main:grid-cols-2">
        <Card title="Top assets" aside={<ViewAll href={`/safe/${address}/assets`} />}>
          <AssetList assets={assets} limit={5} />
        </Card>
        <Card title="Pending transactions" aside={<ViewAll href={`/safe/${address}/transactions`} />}>
          <PendingList limit={5} />
        </Card>
      </div>
    </div>
  );
}
