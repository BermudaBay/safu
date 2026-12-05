import {
  decodeSafeTx, HistoryScan, knownTokens, logClients, LogsUnavailableError, rpcUnavailable, safeTxFromJson, type DecodedCall, type HistoryEntry, type QueuedTx,
  type SafeInfo, type Token,
} from '@safu/sdk';
import { ArrowDownLeft, ArrowUpRight, ChevronDown, Code, Plus, Puzzle, UserCog } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { zeroAddress, type Address } from 'viem';
import { Link, useLocation } from 'wouter';
import { useApp, useSafe } from '../lib/state.tsx';
import { amount, cn, errMsg, nameAndAddr, sameHex, shortAddr } from '../lib/utils.ts';
import { Button, CopyButton, Loading, Notice, Rows, Tabs, useBoxed, useFlat } from '../ui/kit.tsx';
import { useTokens } from './assets.tsx';
import { Messages } from './messages.tsx';
import {
  AuditLog, CallFacts, CallTree, DetailsBox, Expanded, Explorer, Facts, Party, migrateInfo, pendingTxs, QueueList, signSteps, singletonName, summary, tokenAmount, TransferFacts, TxInfo,
  TxType, validSigs, type AuditStep, type TxTitle,
} from './tx.tsx';

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });

/** One scan per chain, Safe, RPC and token list, kept while the app runs (tabs do not rescan). */
const scans = new Map<string, HistoryScan>();

function useScan(): HistoryScan {
  const app = useApp();
  const { address } = useSafe();
  const tokens = [...knownTokens(app.chainId).map((t) => t.address), ...(app.settings.tokens?.[app.chainId] ?? [])];
  const key = `${app.chainId}:${address}:${app.rpcUrl ?? ''}:${tokens.join()}`;
  const scan = scans.get(key) ?? new HistoryScan(app.client, app.chainId, address, tokens, { logs: () => logClients(app.chainId, app.rpcUrl) });
  scans.set(key, scan);
  useSyncExternalStore(scan.subscribe, () => scan.version);
  return scan;
}

type Desc = TxTitle & { decoded?: DecodedCall };

/** What a history entry did, titled as in Safe{Wallet}, with the net amount per asset (relay fees and refunds left out). */
function describe(e: HistoryEntry, info: SafeInfo, tokens: Token[], nameOf?: (a: string) => string | undefined): Desc {
  const who = (a: string) => nameAndAddr(a, nameOf?.(a));
  const safe = info.address;
  const decoded = e.safeTx && decodeSafeTx(e.safeTx);
  const fee = e.safeTx && e.safeTx.gasPrice > 0n ? e.safeTx.refundReceiver : undefined;
  const net = new Map<string, bigint>();
  const add = (k: string, v: bigint) => net.set(k, (net.get(k) ?? 0n) + v);
  for (const t of e.transfers) {
    const into = sameHex(t.to, safe);
    if (into === sameHex(t.from, safe) || (!into && sameHex(t.to, fee))) continue;
    add(t.token ?? '', into ? t.amount : -t.amount);
  }
  if (decoded && !e.failed) {
    for (const c of decoded.calls ?? [decoded]) if (c.operation === 0 && c.value && !sameHex(c.to, safe) && !sameHex(c.to, fee)) add('', -c.value);
  }
  const amounts = [...net].filter(([, v]) => v !== 0n).map(([k, v]): [Address | undefined, bigint] => [(k || undefined) as Address | undefined, v]);
  const firstIn = e.transfers.find((t) => sameHex(t.to, safe));
  const firstOut = e.transfers.find((t) => sameHex(t.from, safe) && !sameHex(t.to, fee));
  if (e.created) return { icon: Plus, type: 'Safe Account created', info: `${e.created.threshold} of ${e.created.owners.length} owners`, amounts };
  if (decoded) {
    const s = summary(decoded, info, tokens, nameOf);
    // A migration that moved the Safe to another singleton is an upgrade, whatever the Safe runs now.
    const t = e.upgradedTo ? { ...s, type: `Upgrade to ${singletonName(e.upgradedTo)}`, icon: UserCog, info: migrateInfo(decoded) ?? s.info } : s;
    // What moved, not what was asked: a failed send moved nothing, a swap shows both legs.
    const tone = t.tone && !amounts.length ? undefined : t.tone;
    return { ...t, tone, amounts, decoded };
  }
  if (e.safeTxHash) return { icon: Code, type: 'Safe transaction', info: firstOut ? `to ${who(firstOut.to)}` : shortAddr(e.safeTxHash, 10, 6), amounts };
  if (e.module) return { icon: Puzzle, type: 'Module transaction', info: who(e.module), amounts };
  if (firstIn && !firstOut) return { icon: ArrowDownLeft, tone: 'in', type: 'Received', info: `from ${who(firstIn.from)}`, amounts };
  return { icon: ArrowUpRight, tone: 'out', type: 'Sent', info: firstOut ? `to ${who(firstOut.to)}` : '', amounts };
}

const hashCell = (v: string, path?: string) => (
  <span className="flex items-center gap-0.5"><span className="text-address mr-1">{shortAddr(v, 10, 8)}</span><CopyButton value={v} />{path && <Explorer path={path} />}</span>
);

function HistoryRow({ e, q, tokens }: { e: HistoryEntry; q?: QueuedTx; tokens: Token[] }) {
  const app = useApp();
  const { info } = useSafe();
  const flat = useFlat();
  const [open, setOpen] = useState(false);
  if (!info) return null;
  const { symbol, decimals } = app.chain.nativeCurrency;
  const d = describe(e, info, tokens, app.nameOf);
  const nonce = q ? BigInt(q.tx.nonce) : e.safeTx?.nonce;
  const failed = e.failed || q?.failed;
  const status = failed ? <span className="text-xs font-semibold text-danger-ink">Failed</span> : <span className="text-xs font-semibold text-confirm-done-ink">Success</span>;

  const rows: [string, ReactNode][] = [['Transaction hash', hashCell(e.txHash, `tx/${e.txHash}`)]];
  if (e.safeTxHash) rows.push(['SafeTxHash', hashCell(e.safeTxHash)]);
  if (nonce !== undefined) rows.push(['Nonce', String(nonce)]);
  rows.push(['Block', e.block.toString()]);
  if (e.module) rows.push(['Module', <Party address={e.module} />]);
  if (e.payment) {
    const gas = e.safeTx?.gasToken;
    rows.push(['Gas refund', `${gas && !sameHex(gas, zeroAddress) ? tokenAmount(tokens, gas, e.payment) : `${amount(e.payment, decimals)} ${symbol}`}${e.safeTx ? ` to ${shortAddr(e.safeTx.refundReceiver)}` : ''}`]);
  }

  // What moved in or out of the Safe, each with its counterparty.
  const moves = e.transfers
    .filter((t) => sameHex(t.to, info.address) !== sameHex(t.from, info.address))
    .map((t) => {
      const into = sameHex(t.to, info.address);
      return { token: t.token, amount: t.amount, into, party: into ? t.from : t.to };
    });
  const call = d.decoded;
  const plainTransfer = !!call && call.operation === 0 && (call.function === 'transfer' || call.data === '0x');
  const main = e.created ? (
    <Facts rows={[
      ['Created', `${e.created.threshold} of ${e.created.owners.length} owners`],
      ['Owners', <span className="flex flex-col gap-1">{e.created.owners.map((o) => <Party key={o} address={o} />)}</span>],
    ]} />
  ) : call ? (
    <>
      <CallFacts call={call} title={d} tokens={tokens} />
      {!plainTransfer && moves.length > 0 && <TransferFacts items={moves} tokens={tokens} />}
    </>
  ) : moves.length ? <TransferFacts items={moves} tokens={tokens} /> : <Facts rows={[[d.type, d.info]]} />;

  const sigs = q ? validSigs(q, info) : [];
  const steps: AuditStep[] = [
    ...signSteps(sigs, info.threshold),
    e.created ? { kind: 'created', title: 'Safe Account created', by: e.executor, time: e.time }
      : { kind: failed ? 'failed' : 'executed', title: failed ? 'Failed' : e.safeTxHash || e.module ? 'Executed' : d.type, by: e.safeTxHash || e.module ? e.executor : undefined, time: e.time },
  ];

  return (
    <div className={cn(flat ? 'border-b border-border py-3 last:border-0' : 'card overflow-hidden', failed && 'opacity-80')}>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className={cn('flex w-full items-center gap-3 text-left', !flat && 'px-5 py-4', !flat && open && 'bg-surface-soft')}>
        {flat ? (
          <>
            <span className="flex min-w-0 flex-1 flex-col gap-1"><TxType t={d} /><TxInfo t={d} tokens={tokens} /></span>
            <span className="flex shrink-0 flex-col items-end gap-1">{status}{e.time && <span className="text-xs text-mute tabular-nums">{clock.format(e.time * 1000)}</span>}</span>
          </>
        ) : (
          <>
            <span className="w-8 shrink-0 text-sm text-body tabular-nums">{nonce !== undefined && String(nonce)}</span>
            <TxType t={d} className="w-44 shrink-0" />
            <span className="min-w-0 flex-1"><TxInfo t={d} tokens={tokens} /></span>
            <span className="w-[4.5rem] shrink-0 text-right text-xs text-mute tabular-nums">{e.time && clock.format(e.time * 1000)}</span>
            <span className="flex w-[4.5rem] shrink-0 justify-end">{status}</span>
          </>
        )}
        <ChevronDown className={cn('size-4 shrink-0 text-mute transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <Expanded
          main={(
            <>
              {main}
              <DetailsBox method={call?.function}>
                {call && <CallTree call={call} />}
                <Rows rows={rows} />
              </DetailsBox>
            </>
          )}
          audit={<AuditLog steps={steps} confirmations={q ? `${sigs.length}/${info.threshold}` : undefined} safeTxHash={e.safeTxHash} txHash={e.txHash} />}
        />
      )}
    </div>
  );
}

/** Executed Safe txs and transfers, newest first by day: the backend's executions (by receipt) and a log scan back
 *  from the head that the user extends with Load older. */
export function History() {
  const app = useApp();
  const { info, txs } = useSafe();
  const scan = useScan();
  const tokens = useTokens();
  const flat = useFlat();
  const boxed = useBoxed();
  // A missing RPC opens the RPC prompt; logs the RPC refuses only end the scan (see the notice below).
  const onError = (e: unknown) => {
    if (!(e instanceof LogsUnavailableError) && rpcUnavailable(e)) app.fail(e);
  };
  useEffect(() => {
    const executed = (txs ?? []).flatMap((q) => {
      if (!q.executed || !q.executionTxHash) return [];
      try {
        return [{ hash: q.executionTxHash, safeTx: safeTxFromJson(q.tx) }];
      } catch {
        return [{ hash: q.executionTxHash }];
      }
    });
    scan.add(executed).catch(() => {});
  }, [scan, txs]);
  useEffect(() => {
    scan.newer().catch(onError);
  }, [scan, app.epoch]);

  if (!info || (!scan.entries.length && (scan.top === undefined || scan.busy) && !scan.error)) return <Loading label="Loading history…" />;
  const byHash = new Map((txs ?? []).map((q) => [q.safeTxHash.toLowerCase(), q]));
  const groups: [string, HistoryEntry[]][] = [];
  for (const e of scan.entries) {
    const label = e.time ? day.format(e.time * 1000) : 'Date unknown';
    const last = groups[groups.length - 1];
    if (last?.[0] === label) last[1].push(e);
    else groups.push([label, [e]]);
  }
  const older = () => (scan.top === undefined ? scan.newer() : scan.older()).catch(onError);
  return (
    <div className="flex flex-col gap-4">
      {!groups.length && !scan.error && <div className={cn('text-center text-sm text-mute', boxed ? 'card py-6' : flat ? 'py-6' : 'card px-5 py-12')}>No transactions yet</div>}
      {groups.map(([label, list]) => (
        <section key={label} className={cn('flex flex-col', (!flat || boxed) && 'gap-2')}>
          <p className="section-label">{label}</p>
          <div className={cn('flex flex-col', !flat && 'gap-2', boxed && 'card px-4')}>
            {list.map((e) => <HistoryRow key={e.txHash} e={e} q={e.safeTxHash ? byHash.get(e.safeTxHash.toLowerCase()) : undefined} tokens={tokens} />)}
          </div>
        </section>
      ))}
      {scan.error instanceof LogsUnavailableError ? (
        <Notice title="Older history needs an RPC that serves logs">
          Set one for {app.chain.name} in <Link href="/settings" className="font-semibold text-ink underline underline-offset-4">Settings</Link>.
        </Notice>
      ) : scan.error ? (
        <Notice tone="warn" title="Couldn't load the history">
          {errMsg(scan.error)}
          <Button size="sm" variant="secondary" className="mt-2 block" onClick={older}>Try again</Button>
        </Notice>
      ) : null}
      {!scan.done && !scan.error && scan.floor !== undefined && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-mute">
            {scan.floorTime ? `Scanned back to ${day.format(scan.floorTime * 1000)}` : `Scanned back to block ${scan.floor}`}
          </span>
          <Button variant="secondary" size="sm" busy={scan.busy} onClick={older}>Load older</Button>
        </div>
      )}
    </div>
  );
}

/** Queue, History and Messages tabs, one route each. */
export function Transactions({ tab }: { tab: 'queue' | 'history' | 'messages' }) {
  const { address, info, txs } = useSafe();
  const [, navigate] = useLocation();
  return (
    <div className="flex flex-col gap-5">
      <Tabs
        value={tab}
        onChange={(t) => navigate(`/safe/${address}/transactions${t === 'queue' ? '' : `/${t}`}`)}
        items={[{ value: 'queue', label: 'Queue', badge: pendingTxs(txs, info).length }, { value: 'history', label: 'History' }, { value: 'messages', label: 'Messages' }]}
      />
      {tab === 'queue' ? <QueueList /> : tab === 'history' ? <History /> : <Messages />}
    </div>
  );
}
