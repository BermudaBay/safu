import {
  applyRelayQuote, checkSigningPolicy, decodeSafeTx, deployments, isMultiSend, packEcdsaSignatures, packPqSignatures, prepareExecution, relayQuote,
  safeTxFromJson, safeTxHash, safeTxTypedData, toSafeTx, type Call, type DecodedCall, type QueuedTx, type SafeInfo, type SafeTx, type TxSignature,
} from '@safu/sdk';
import { ArrowLeft, ArrowRight, Check, ChevronDown } from 'lucide-react';
import { useContext, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { concat, isAddress, size, slice, zeroAddress, type Address, type Hex } from 'viem';
import { nextNonce, useApp, useLoad, useSafe, verifiedRegistrations } from '../lib/state.tsx';
import { amount, cn, sameHex, shortAddr } from '../lib/utils.ts';
import { AddressText, Button, Chip, ConfirmationsChip, Loading, Notice, Rows, Segmented, ShellCtx, useFlat } from '../ui/kit.tsx';
import { Hint, useGuide } from '../ui/guide.tsx';

const known = (a: string) => Object.entries(deployments).find(([, d]) => sameHex(d, a))?.[0];

function fmtArg(v: unknown): string {
  if (typeof v === 'bigint') return v.toString();
  if (Array.isArray(v)) return `[${v.map(fmtArg).join(', ')}]`;
  return String(v);
}

const flat = (c: DecodedCall): DecodedCall[] => [c, ...(c.calls ?? []).flatMap(flat)];
/** The keys of a migrate (owner edit) by delegatecall to SafePQMigration, else undefined. */
const migrationKeys = (c?: DecodedCall) =>
  c?.function === 'migrate' && c.operation === 1 && sameHex(c.to, deployments.SafePQMigration) ? (c.args?.[0] as Hex[]) : undefined;

function summary(c: DecodedCall, info: SafeInfo, symbol: string): [string, string] {
  const keys = migrationKeys(c);
  if (keys) return [info.isPQ ? 'Owners' : 'Migrate', `${c.args?.[1]} of ${keys.length} PQ keys`];
  if (c.function === 'multiSend' && c.calls) return ['Batch', `${c.calls.length} calls`];
  if (c.operation === 0 && c.function === 'enableModule' && sameHex(c.to, info.address)) return ['Enable module', shortAddr(c.args?.[0] as string)];
  if (c.operation === 0 && c.function === 'transfer' && c.args) {
    return ['Token transfer', `${c.args[1]} of ${known(c.to) ?? shortAddr(c.to)} to ${shortAddr(c.args[0] as string)}`];
  }
  if (c.operation === 0 && c.data === '0x') return ['Send', `${amount(c.value)} ${symbol} to ${shortAddr(c.to)}`];
  return [`${c.function ?? 'Call'}${c.operation === 1 ? ' (delegatecall)' : ''}`, `${known(c.to) ?? shortAddr(c.to)}`];
}

/** Non-zero refund fields of a Safe tx. */
function gasRows(tx: SafeTx): [string, ReactNode][] {
  const rows: [string, ReactNode][] = [];
  for (const k of ['safeTxGas', 'baseGas', 'gasPrice'] as const) if (tx[k] !== 0n) rows.push([k, String(tx[k])]);
  for (const k of ['gasToken', 'refundReceiver'] as const) if (!sameHex(tx[k], zeroAddress)) rows.push([k, <AddressText address={tx[k]} />]);
  return rows;
}

/** Module and message-signing warnings for a decoded tx. */
function TxWarnings({ call }: { call: DecodedCall }) {
  const all = flat(call);
  return (
    <>
      {all.filter((c) => c.function === 'enableModule').map((c, i) => (
        <Notice key={i} tone="warn" title="Enables a module">
          <AddressText address={String(c.args?.[0])} className="break-all" /> can move funds and change owners without any owner signature. Only enable a module you fully trust.
        </Notice>
      ))}
      {all.some((c) => sameHex(c.to, deployments.SignMessageLib)) && (
        <Notice tone="warn" title="Signs a message as the Safe">
          Any contract that checks EIP-1271 signatures (Permit2, Seaport, …) will accept this message. Only sign it if you know what the message is.
        </Notice>
      )}
    </>
  );
}

/** Owner-attested keys of a legacy Safe (key → owner); null when not a legacy migration. */
function useAttested(keys?: Hex[]) {
  const app = useApp();
  const { info } = useSafe();
  return useLoad(async () => {
    if (!keys || !info || info.isPQ || !app.served) return null;
    return new Map((await verifiedRegistrations(app.api, app.chainId, info)).map((r) => [r.publicKey.toLowerCase(), r.signer]));
  }, [keys?.join(), info?.address, info?.isPQ, info?.owners.length, app.chainId, app.served, app.backendUrl]);
}

/** Each new key with the owner who attested it (legacy Safe) or whether it is already an owner key (SafePQ). */
function KeysCheck({ keys, attested }: { keys: Hex[]; attested?: Map<string, Address> | null }) {
  const { info } = useSafe();
  return (
    <div className="flex flex-col gap-2 rounded-md border border-border p-3">
      <p className="text-sm font-semibold">New owner keys</p>
      {keys.map((k) => {
        const by = attested?.get(k.toLowerCase());
        return (
          <div key={k} className="flex flex-col gap-0.5 text-xs">
            <span className="text-address break-all">{k}</span>
            {info?.isPQ ? <span className="text-mute">{info.owners.some((o) => sameHex(o.publicKey, k)) ? 'current owner key' : 'new key'}</span>
              : by ? <span className="text-mute">attested by owner <AddressText address={by} className="break-all" /></span>
              : attested === undefined ? <span className="text-mute">checking…</span>
              : <span className="font-semibold text-danger-ink">not attested by any owner: do not sign</span>}
          </div>
        );
      })}
    </div>
  );
}

const unattested = (info: SafeInfo, keys?: Hex[], attested?: Map<string, Address> | null) =>
  !!keys && !info.isPQ && keys.some((k) => !attested?.has(k.toLowerCase()));

export function CallTree({ call }: { call: DecodedCall }) {
  const { chain } = useApp();
  const name = known(call.to);
  const rows: [string, ReactNode][] = [['To', <span className="flex flex-wrap items-center gap-1.5"><AddressText address={call.to} className="break-all" />{name && <Chip>{name}</Chip>}</span>]];
  if (call.value) rows.push(['Value', `${amount(call.value, chain.nativeCurrency.decimals)} ${chain.nativeCurrency.symbol}`]);
  if (call.function && !call.calls) call.args?.forEach((a, i) => rows.push([`Arg ${i}`, <span className="text-address break-all">{fmtArg(a)}</span>]));
  else if (!call.function && call.data !== '0x') rows.push(['Data', <span className="text-address break-all">{fmtArg(call.data)}</span>]);
  const { symbol, decimals } = chain.nativeCurrency;
  if (call.relay) {
    rows.push(['Max gas refund', <span className="flex flex-wrap items-center gap-1.5">{amount(call.relay.maxRefund, decimals)} {symbol} to <AddressText address={call.relay.receiver} truncate /></span>]);
    rows.push(['Relayer fee', call.relay.fees.length ? call.relay.fees.map((f) => (sameHex(f.asset, zeroAddress)
      ? `${amount(f.amount, decimals)} ${symbol}` : `${f.amount} of token ${shortAddr(f.asset)}`)).join(', ') : 'none']);
  }
  return (
    <div className="rounded-md border border-border p-3">
      <p className="mb-2 flex flex-wrap items-center gap-2 text-sm font-semibold">
        {call.function ?? (call.data === '0x' ? 'Transfer' : 'Call')}
        {call.operation === 1 && <Chip tone="warn">DELEGATECALL</Chip>}
      </p>
      <Rows rows={rows} />
      {call.calls && (
        <div className="mt-3 flex flex-col gap-2 border-l-2 border-border pl-3">
          {call.calls.map((c, i) => <CallTree key={i} call={c} />)}
        </div>
      )}
    </div>
  );
}

function fixV(sig: Hex): Hex {
  const v = Number(BigInt(slice(sig, 64, 65)));
  return v < 27 ? concat([slice(sig, 0, 64), v === 0 ? '0x1b' : '0x1c']) : sig;
}

/** The user's owner signature over a Safe tx: the PQ key for SafePQ, the ECDSA wallet for a legacy Safe. */
function useSigner() {
  const app = useApp();
  return async (info: SafeInfo, tx: SafeTx): Promise<TxSignature> => {
    const { chainId, platform } = app;
    const safe = info.address;
    const isOwner = (a: string) => info.owners.some((o) => sameHex(o.address, a));
    if (tx.operation === 0 && isMultiSend(tx.to)) throw new Error('A batch must be a delegatecall to MultiSend');
    await checkSigningPolicy(app.client, safe, tx, app.relay);
    if (info.isPQ) {
      const acc = app.account ?? (await app.connectKey());
      if (!acc) throw new Error('Add or unlock your key in Keys');
      if (!isOwner(acc.owner)) throw new Error('Your key is not an owner of this Safe');
      return { owner: acc.owner, signature: await platform.pq.signSafeTx({ chainId, safe, owner: acc.owner, tx }), kind: 'pq' };
    }
    const { address, wc } = await app.walletClient();
    if (!isOwner(address)) throw new Error('This wallet is not an owner of this Safe');
    return { owner: address, signature: fixV(await wc.signTypedData({ account: address, ...safeTxTypedData({ chainId, safe, tx }) })), kind: 'ecdsa' };
  };
}

function validSigs(q: QueuedTx, info: SafeInfo) {
  const kind = info.isPQ ? 'pq' : 'ecdsa';
  const seen = new Set<string>();
  return q.signatures.filter((s) => {
    const o = s.owner.toLowerCase();
    if (s.kind !== kind || !size(s.signature) || seen.has(o) || !info.owners.some((x) => sameHex(x.address, o))) return false;
    seen.add(o);
    return true;
  });
}

export function QueueRow({ q }: { q: QueuedTx }) {
  const app = useApp();
  const { info, reload } = useSafe();
  const compact = useContext(ShellCtx) === 'compact';
  const flat = useFlat();
  const guide = useGuide();
  const sign = useSigner();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<'sign' | 'exec' | null>(null);
  const parsed = (() => {
    try {
      const tx = safeTxFromJson(q.tx);
      return { tx, decoded: decodeSafeTx(tx) };
    } catch {
      return null;
    }
  })();
  const keys = migrationKeys(parsed?.decoded);
  const attested = useAttested(keys);
  if (!info) return null;
  if (!parsed) return <Notice tone="warn" title="Undecodable transaction"><span className="text-address break-all">{q.safeTxHash}</span></Notice>;
  const { tx, decoded } = parsed;
  const blocked = unattested(info, keys, attested.data);
  const reviewFirst = compact && !open;
  const [label, detail] = summary(decoded, info, app.chain.nativeCurrency.symbol);
  const sigs = validSigs(q, info);
  const me = info.isPQ ? app.account?.owner : app.wallet.address;
  const signed = !!me && sigs.some((s) => sameHex(s.owner, me));
  const superseded = tx.nonce < info.nonce;
  const ready = sigs.length >= info.threshold;
  const relayed = tx.gasPrice > 0n;
  const canRelay = relayed && !!app.relay && sameHex(app.relay.receiver, tx.refundReceiver);

  const run = (kind: 'sign' | 'exec', fn: () => Promise<void>) => async () => {
    setBusy(kind);
    try {
      await fn();
      reload();
    } catch (e) {
      app.fail(e);
    } finally {
      setBusy(null);
    }
  };
  const onSign = run('sign', async () => {
    if (blocked) throw new Error('A new key is not attested by any owner');
    if (!sameHex(safeTxHash({ chainId: app.chainId, safe: info.address, tx }), q.safeTxHash)) throw new Error('safeTxHash mismatch');
    await app.api.addSignature(app.chainId, q.safeTxHash, await sign(info, tx));
    toast.success('Signed');
  });
  const onRelay = run('exec', async () => {
    const { txHash } = await app.api.relay(app.chainId, q.safeTxHash);
    toast('Sent by the relayer');
    await app.confirm(txHash);
    toast.success('Executed');
    app.refresh();
  });
  const onExec = run('exec', async () => {
    const picked = sigs.slice(0, info.threshold).map(({ owner, signature }) => ({ owner, signature }));
    const signatures = info.isPQ ? packPqSignatures(picked) : packEcdsaSignatures(picked);
    const { address, wc } = await app.walletClient();
    const req = await prepareExecution(app.client, { safe: info.address, tx, signatures, from: address });
    const hash = await wc.sendTransaction({ account: address, chain: wc.chain, to: req.to, data: req.data, gas: req.gas });
    toast('Sent');
    await app.confirm(hash);
    toast.success('Executed');
    app.refresh();
  });

  // The guide's tip points here until the row is opened (it would cover the details).
  const mig = !open && !!guide?.migration && sameHex(guide.migration, q.safeTxHash);
  const action = superseded ? (
    <Chip tone="warn">superseded</Chip>
  ) : ready && tx.nonce === info.nonce ? (
    <Hint at={mig ? 'execute' : undefined} side="bottom-end">
      <Button size="sm" busy={busy === 'exec'} onClick={canRelay ? onRelay : onExec}><ArrowRight />{canRelay ? 'Relay' : 'Execute'}</Button>
    </Hint>
  ) : ready ? (
    <Chip>after #{String(info.nonce)}</Chip>
  ) : (
    <Hint at={mig ? 'sign' : undefined} side="bottom-end">
      <Button size="sm" variant="secondary" busy={busy === 'sign'} disabled={signed || (blocked && !reviewFirst)} onClick={reviewFirst ? () => setOpen(true) : onSign}>
        <Check />{signed ? 'Signed' : reviewFirst ? 'Review' : 'Sign'}
      </Button>
    </Hint>
  );

  return (
    <div className={cn(flat ? 'border-b border-border py-3 last:border-0' : 'card', superseded && 'opacity-60')}>
      <div className={cn('flex items-center gap-3', !flat && 'px-5 py-4')}>
        <button type="button" onClick={() => setOpen(!open)} className="flex min-w-0 flex-1 items-center gap-3 text-left" aria-expanded={open}>
          <span className="w-8 shrink-0 text-xs text-mute tabular-nums">#{String(tx.nonce)}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">{label}</span>
            <span className="block truncate text-xs text-body">{detail}</span>
          </span>
          <ChevronDown className={cn('size-4 shrink-0 text-mute transition-transform', open && 'rotate-180')} />
        </button>
        <ConfirmationsChip count={sigs.length} threshold={info.threshold} />
        {action}
      </div>
      {open && (
        <div className={cn('flex flex-col gap-3 text-sm', flat ? 'pt-3' : 'border-t border-border px-5 py-4')}>
          <TxWarnings call={decoded} />
          <CallTree call={decoded} />
          {keys && <KeysCheck keys={keys} attested={attested.data} />}
          {relayed && ready && tx.nonce === info.nonce && (
            <Notice tone="warn">
              Relayed tx: from your own wallet you pay the gas and the Safe still refunds {shortAddr(tx.refundReceiver)}.
              {canRelay && <Button size="sm" variant="secondary" className="mt-2" busy={busy === 'exec'} onClick={onExec}>Execute from my wallet</Button>}
            </Notice>
          )}
          <Rows rows={[
            ['Nonce', String(tx.nonce)],
            ...gasRows(tx),
            ['SafeTxHash', <span className="text-address break-all">{q.safeTxHash}</span>],
            ['Signed by', sigs.length ? sigs.map((s) => shortAddr(s.owner)).join(', ') : '—'],
          ]} />
        </div>
      )}
    </div>
  );
}

export function QueueList({ limit }: { limit?: number }) {
  const { served } = useApp();
  const { info, txs } = useSafe();
  const flat = useFlat();
  if (!served) return <Notice>No backend here.</Notice>;
  if (!info || txs === undefined) return <Loading />;
  const pending = (txs ?? []).filter((t) => !t.executed).sort((a, b) => (BigInt(a.tx.nonce) < BigInt(b.tx.nonce) ? -1 : 1));
  if (!pending.length) return <div className={cn('text-center text-sm text-mute', flat ? 'py-6' : 'card px-5 py-12')}>No transactions to sign</div>;
  return (
    <div className={cn('flex flex-col', !flat && 'gap-2')}>
      {pending.slice(0, limit).map((q) => <QueueRow key={q.safeTxHash} q={q} />)}
    </div>
  );
}

/** Decoded review of a call as the next Safe tx (optionally in the relayed form), then one Sign & propose prompt. */
export function Review({ call, onBack, onDone, check }: { call: Call; onBack: () => void; onDone: () => void; check?: () => Promise<void> }) {
  const app = useApp();
  const { info, txs, reload } = useSafe();
  const sign = useSigner();
  const [busy, setBusy] = useState(false);
  const [gas, setGas] = useState<'wallet' | 'relay'>('wallet');
  const relay = gas === 'relay' ? app.relay : undefined;
  const nonce = info ? nextNonce(info, txs) : 0n;
  const prep = useLoad(async () => {
    if (!info) return undefined;
    await check?.();
    let tx = toSafeTx(call, nonce);
    if (relay) tx = applyRelayQuote(tx, await relayQuote(app.api, app.chainId, info.address, tx));
    await checkSigningPolicy(app.client, info.address, tx, relay);
    return { tx, hash: safeTxHash({ chainId: app.chainId, safe: info.address, tx }) };
  }, [info?.address, app.chainId, nonce, call.to, call.data, call.value, relay?.receiver]);
  const decoded = decodeSafeTx(prep.data?.tx ?? call);
  const keys = migrationKeys(decoded);
  const attested = useAttested(keys);
  if (!info) return <Loading />;
  const me = info.isPQ ? app.account?.owner : app.wallet.address;
  const notOwner = !!me && !info.owners.some((o) => sameHex(o.address, me));
  const blocked = unattested(info, keys, attested.data);

  const propose = async () => {
    if (!prep.data) return;
    setBusy(true);
    try {
      await app.api.proposeTx(app.chainId, info.address, prep.data.tx, await sign(info, prep.data.tx));
      toast.success('Proposed and signed');
      reload();
      onDone();
    } catch (e) {
      app.fail(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {app.relay && (
        <Segmented
          className="self-start"
          value={gas}
          onChange={setGas}
          items={[{ value: 'wallet', label: 'Gas: my wallet' }, { value: 'relay', label: `Relayer (fee ${app.relay.feeBps / 100}%)` }]}
        />
      )}
      <TxWarnings call={decoded} />
      <CallTree call={decoded} />
      {keys && <KeysCheck keys={keys} attested={attested.data} />}
      <Rows rows={[['Nonce', String(nonce)], ...(prep.data ? gasRows(prep.data.tx) : []), ['SafeTxHash', prep.data ? <span className="text-address break-all">{prep.data.hash}</span> : '…']]} />
      {prep.error ? <Notice tone="warn" title="Cannot propose">{(prep.error as Error).message}</Notice> : null}
      {!app.served && <Notice>No backend here.</Notice>}
      {notOwner && <Notice>Only owners can propose.</Notice>}
      <div className="flex justify-between gap-2">
        <Button variant="secondary" onClick={onBack}><ArrowLeft />Back</Button>
        <Hint at={keys ? 'propose' : undefined} side="top-end">
          <Button busy={busy || prep.loading} disabled={!prep.data || !app.served || notOwner || blocked} onClick={propose}>Sign & propose</Button>
        </Hint>
      </div>
    </div>
  );
}

export const validAddress = (a: string) => isAddress(a.trim(), { strict: false });
