import { decodeSafeTx, earlierDeployment, knownTokens, safeTxFromJson, safuVersion } from '@safu/sdk';
import { ArrowDownLeft, ArrowUpRight, Check, ChevronRight } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { BaseError, ContractFunctionZeroDataError } from 'viem';
import { Link, useLocation } from 'wouter';
import { keyRegistered } from '../lib/registrations.ts';
import { useApp, useSafe } from '../lib/state.tsx';
import { errMsg, shortAddr, usd } from '../lib/utils.ts';
import { qrModules } from '../lib/qr.ts';
import { AddressText, Blockie, Button, Card, Chip, Loading, Notice } from '../ui/kit.tsx';
import { AssetList, useAssets, useSafeValue, valueNote } from './assets.tsx';
import { Guide } from './safes.tsx';
import { Explorer, pendingTxs, summary, TxInfo, TxType, validSigs, type TxTitle } from './tx.tsx';

/** Upgrade banner, guards and modules. */
export function SafeNotices() {
  const { account } = useApp();
  const { info, address, registrations } = useSafe();
  if (!info) return null;
  const list = (a: string[]) => a.map((x) => shortAddr(x)).join(', ');
  const from = earlierDeployment(info.singleton);
  const registered = info.rekey && !!account && keyRegistered(info, registrations.data ?? [], account);
  return (
    <>
      {!info.isPQ && <Guide />}
      {from && (
        <Notice tone="warn" title={<>Upgrade to Safu {safuVersion}{registered && <Chip tone="ok"><Check className="size-3" />New key registered</Chip>}</>}>
          This Safe runs {from.name} {from.version}, an earlier deployment: upgrade it in <Link href={`/safe/${address}/settings`} className="font-semibold underline underline-offset-4">Settings → Setup</Link>.
        </Notice>
      )}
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
  // No contract at the address on this chain (the Safe lives on another one): say so, not the RPC's words.
  const none = error instanceof BaseError && !!error.walk((e) => e instanceof ContractFunctionZeroDataError);
  return (
    <Notice tone="warn" title={`Not a Safe on ${chain.name}`}>
      {none ? `No Safe is deployed at this address on ${chain.name}. Pick the chain it was created on in the header, and send funds to it only there.` : errMsg(error)}
    </Notice>
  );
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

/** A QR code of `text` (dark on white, with its quiet zone), as Safe{Wallet} shows on Receive. */
function QrCode({ text, className }: { text: string; className?: string }) {
  const m = qrModules(text);
  const n = m.length + 8;
  const d = m.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x + 4} ${y + 4}h1v1h-1z` : ''))).join('');
  return (
    <svg viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges" role="img" aria-label={`QR code: ${text}`} className={className}>
      <rect width={n} height={n} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}

/** The Safe at a glance, as Safe{Wallet}'s home opens: who it is, Send / Receive, and its key numbers. */
function Overview({ assets }: { assets: ReturnType<typeof useAssets> }) {
  const app = useApp();
  const { info, address, txs } = useSafe();
  const [, navigate] = useLocation();
  const [receive, setReceive] = useState(false);
  const value = useSafeValue(assets);
  if (!info) return null;
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <Blockie address={address} size={44} />
          <div className="min-w-0">
            {app.nameOf(address) && <p className="truncate text-base font-semibold">{app.nameOf(address)}</p>}
            <span className="flex min-w-0 items-center gap-0.5">
              <AddressText address={address} named={false} truncate className="min-w-0 text-sm text-body" />
              <Explorer path={`address/${address}`} />
            </span>
          </div>
        </div>
        <div className="flex min-w-0 gap-2 max-sm:w-full">
          {/* An ECDSA Safe upgrades from the guide card's Continue or Settings → Setup. */}
          {info.isPQ && <Button className="max-sm:min-w-0 max-sm:flex-1 max-sm:shrink" onClick={() => navigate(`/safe/${address}/new`)}><ArrowUpRight />Send</Button>}
          <Button variant="secondary" className="max-sm:min-w-0 max-sm:flex-1 max-sm:shrink" aria-expanded={receive} onClick={() => setReceive(!receive)}><ArrowDownLeft />Receive</Button>
        </div>
      </div>
      {receive && (
        <div className="flex flex-wrap items-center gap-4 rounded-lg bg-surface-soft p-4">
          <QrCode text={address} className="size-36 shrink-0 rounded-md" />
          <div className="flex min-w-0 flex-1 basis-56 flex-col gap-1">
            <p className="text-sm font-semibold">Receive on {app.chain.name}</p>
            <span className="flex min-w-0 items-center gap-1">
              <AddressText address={address} named={false} className="min-w-0 break-all text-sm" />
            </span>
            <p className="text-xs text-mute">Only send assets on {app.chain.name} to this address.</p>
          </div>
        </div>
      )}
      <div className="grid grid-cols-2 gap-4 border-t border-border pt-4 sm:grid-cols-4">
        <Stat label="Value"><span title={valueNote(value)}>{value.total !== undefined ? usd(value.total) : value.failed ? '–' : '…'}</span></Stat>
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
