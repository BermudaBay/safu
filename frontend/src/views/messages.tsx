import { decodeSafeTx, deployments, isMessageSigned, safeTxFromJson, type QueuedTx } from '@safu/sdk';
import { ChevronDown, PenLine, Plus } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { Hex } from 'viem';
import { useLocation } from 'wouter';
import { messageText, savedMessages, type SavedMessage } from '../lib/messages.ts';
import { useApp, useLoad, useSafe } from '../lib/state.tsx';
import { cn, sameHex, shortAddr } from '../lib/utils.ts';
import { Button, Loading, Notice, Rows, useFlat } from '../ui/kit.tsx';
import { AuditLog, Expanded, Explorer, QueueRow, signSteps, validSigs } from './tx.tsx';

/** The message hash a Safe tx signs through SignMessageLib, else undefined. */
function signedHash(q: QueuedTx): Hex | undefined {
  try {
    const d = decodeSafeTx(safeTxFromJson(q.tx));
    return d.operation === 1 && sameHex(d.to, deployments.SignMessageLib) && d.function === 'signMessage' ? (d.args?.[0] as Hex) : undefined;
  } catch {
    return undefined;
  }
}

const preview = (m?: SavedMessage) => (m ? messageText(m.message).replace(/\s+/g, ' ').slice(0, 120) : undefined);

/** An executed message signature: the message, and whether the Safe's ERC-1271 check now accepts it. */
function SignedRow({ q, hash, saved }: { q: QueuedTx; hash: Hex; saved?: SavedMessage }) {
  const app = useApp();
  const { info, address } = useSafe();
  const flat = useFlat();
  const [open, setOpen] = useState(false);
  const valid = useLoad(() => isMessageSigned(app.client, address, hash), [address, hash, app.chainId]);
  if (!info) return null;
  const status = q.failed ? <span className="text-xs font-semibold text-danger-ink">Failed</span>
    : valid.data ? <span className="text-xs font-semibold text-confirm-done-ink">Signed</span>
    : <span className="text-xs font-semibold text-mute">{valid.loading ? 'Checking…' : 'Not valid'}</span>;
  const sigs = validSigs(q, info);
  return (
    <div className={cn(flat ? 'border-b border-border py-3 last:border-0' : 'card overflow-hidden')}>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className={cn('flex w-full items-center gap-3 text-left', !flat && 'px-5 py-4', !flat && open && 'bg-surface-soft')}>
        <span className="w-8 shrink-0 text-sm text-body tabular-nums">{q.tx.nonce}</span>
        <span className={cn('flex min-w-0 items-center gap-2', !flat && 'w-44 shrink-0')}><PenLine className="size-4 shrink-0 text-mute" /><span className="truncate text-sm">Sign message</span></span>
        <span className="min-w-0 flex-1 truncate text-sm text-body">{preview(saved) ?? shortAddr(hash, 10, 8)}</span>
        <span className="flex shrink-0 justify-end">{status}</span>
        <ChevronDown className={cn('size-4 shrink-0 text-mute transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <Expanded
          main={(
            <>
              {saved ? (
                <pre className="max-h-72 overflow-auto rounded-md bg-surface-soft p-3 font-mono text-xs whitespace-pre-wrap break-all">{messageText(saved.message)}</pre>
              ) : <p className="text-mute">Not proposed from this device: only its hash is known.</p>}
              <Rows rows={[
                ['Message hash', <span className="text-address break-all">{hash}</span>],
                ...(saved?.origin ? [['Requested by', saved.origin] as [string, string]] : []),
                ['Verify', <span className="font-mono text-xs">isValidSignature(hash, 0x)</span>],
                ['SafeTxHash', <span className="text-address break-all">{q.safeTxHash}</span>],
                ...(q.executionTxHash ? [['Transaction', <span className="flex items-center gap-1"><span className="text-address">{shortAddr(q.executionTxHash, 10, 8)}</span><Explorer path={`tx/${q.executionTxHash}`} /></span>] as [string, ReactNode]] : []),
              ]} />
            </>
          )}
          audit={(
            <AuditLog
              steps={[...signSteps(sigs, info.threshold), { kind: q.failed ? 'failed' : 'executed', title: q.failed ? 'Failed' : 'Executed' }]}
              confirmations={`${sigs.length}/${info.threshold}`}
              safeTxHash={q.safeTxHash}
              txHash={q.executionTxHash}
            />
          )}
        />
      )}
    </div>
  );
}

/** Messages the Safe signs on chain (SignMessageLib): pending ones to sign and execute, signed ones to check. */
export function Messages() {
  const app = useApp();
  const { info, txs, address } = useSafe();
  const flat = useFlat();
  const [, navigate] = useLocation();
  const saved = useLoad(() => savedMessages(app.platform.storage), [txs?.length]);
  if (!app.served) return <Notice>No backend here.</Notice>;
  if (!info || txs === undefined) return <Loading />;
  const list = (txs ?? [])
    .map((q) => ({ q, hash: signedHash(q) }))
    .filter((x): x is { q: QueuedTx; hash: Hex } => !!x.hash)
    .sort((a, b) => (BigInt(b.q.tx.nonce) > BigInt(a.q.tx.nonce) ? 1 : -1));
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-body">The Safe signs a message with a transaction its owners approve; apps verify it on chain.</p>
        {info.isPQ && <Button size="sm" onClick={() => navigate(`/safe/${address}/new/message`)}><Plus />Sign message</Button>}
      </div>
      {!list.length ? (
        <div className={cn('text-center text-sm text-mute', flat ? 'py-6' : 'card px-5 py-12')}>No messages yet</div>
      ) : (
        <div className={cn('flex flex-col', !flat && 'gap-2')}>
          {list.map(({ q, hash }) => (q.executed
            ? <SignedRow key={q.safeTxHash} q={q} hash={hash} saved={saved.data?.[hash.toLowerCase()]} />
            : <QueueRow key={q.safeTxHash} q={q} />))}
        </div>
      )}
    </div>
  );
}
