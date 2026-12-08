import {
  applyRelayQuote, checkSigningPolicy, decodeDowngrade, decodeSafeTx, deleteProposalHash, deleteProposalTypedData, deployments, earlierDeployments, isMultiSend, keyOwnerOf, knownTokens, maxGasRefund, packEcdsaSignatures, packPqSignatures, prepareExecution,
  relayQuote, SAFE_MIGRATION, safeTxFromJson, safeTxHash, safeTxTypedData, safuVersion, simulateCall, toSafeTx, withoutRelay, type Call, type DecodedCall, type Downgrade, type QueuedTx, type SafeInfo, type SafeTx, type Token,
  type TxSignature,
} from '@safu/sdk';
import { ArrowLeft, ArrowRight, ArrowUpRight, Ban, Check, ChevronDown, Clock, Code, ExternalLink, Hash, Layers, PenLine, Plus, Puzzle, Settings2, Trash2, UserCog, X, type LucideIcon } from 'lucide-react';
import { useContext, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { concat, isAddress, size, slice, zeroAddress, type Address, type Hex, type PublicClient } from 'viem';
import { attestedKeys, changesKeys } from '../lib/registrations.ts';
import { nextNonce, useApp, useLoad, useSafe } from '../lib/state.tsx';
import { savedMessages, messageText, type SavedMessage } from '../lib/messages.ts';
import { amount, amountUp, cn, nameAndAddr, sameHex, shortAddr, visualAmount } from '../lib/utils.ts';
import {
  AddressText, Blockie, Button, buttonVariants, Chip, ConfirmationsChip, CopyButton, Loading, Menu, menuItem, Notice, Rows, ShellCtx, useBoxed, useFlat,
} from '../ui/kit.tsx';
import { Hint, useGuide } from '../ui/guide.tsx';
import { TokenIcon } from '../ui/token.tsx';

export const known = (a: string) =>
  Object.entries(deployments).find(([, d]) => sameHex(d, a))?.[0]
  ?? earlierDeployments.flatMap((d) => [[d.singleton, `${d.name} ${d.version}`], [d.migration, `${d.name}Migration ${d.version}`]]).find(([d]) => sameHex(d, a))?.[1]
  ?? (sameHex(a, SAFE_MIGRATION.address) ? 'SafeMigration' : undefined);

/** `v` units of `token`: with its symbol when listed, else raw units and its address. */
export function tokenAmount(tokens: readonly Token[], token: Address, v: bigint): string {
  const t = tokens.find((x) => sameHex(x.address, token));
  return t ? `${amount(v, t.decimals)} ${t.symbol}` : `${v} of ${known(token) ?? shortAddr(token)}`;
}

/** Proposals not executed whose nonce is still open. */
export const pendingTxs = (txs?: QueuedTx[] | null, info?: SafeInfo) =>
  info ? (txs ?? []).filter((t) => !t.executed && BigInt(t.tx.nonce) >= info.nonce) : [];

function fmtArg(v: unknown): string {
  if (typeof v === 'bigint') return v.toString();
  if (Array.isArray(v)) return `[${v.map(fmtArg).join(', ')}]`;
  return String(v);
}

const flat = (c: DecodedCall): DecodedCall[] => [c, ...(c.calls ?? []).flatMap(flat)];
/** The keys of a migrate (owner edit) by delegatecall to SafuMigration, else undefined. */
export const migrationKeys = (c?: DecodedCall) =>
  c?.function === 'migrate' && c.operation === 1 && sameHex(c.to, deployments.SafuMigration) ? (c.args?.[0] as Hex[]) : undefined;

/** A singleton's name: the current Safu, an earlier deployment, or its address. */
export function singletonName(a: string) {
  if (sameHex(a, deployments.Safu)) return `Safu ${safuVersion}`;
  const d = earlierDeployments.find((x) => sameHex(x.singleton, a));
  return d ? `${d.name} ${d.version}` : shortAddr(a);
}

/** "t of n leanSPHINCS keys" for a decoded migrate, else undefined. */
export const migrateInfo = (c: DecodedCall) =>
  c.function === 'migrate' && Array.isArray(c.args?.[0]) ? `${c.args?.[1]} of ${(c.args[0] as unknown[]).length} leanSPHINCS keys` : undefined;

/** A list row's title, as Safe{Wallet} shows it: type (icon + label) and info (an amount, or a short description). */
export type TxTitle = {
  type: string;
  icon: LucideIcon;
  tone?: 'in' | 'out';
  /** Shown when there is no amount, and as the row's tooltip. */
  info: string;
  /** Net amounts per asset (undefined: the native coin), signed from the Safe's side. */
  amounts: [Address | undefined, bigint][];
};

const SETTINGS: Record<string, string> = {
  addOwnerWithThreshold: 'Add owner', removeOwner: 'Remove owner', swapOwner: 'Swap owner', changeThreshold: 'Change threshold',
  enableModule: 'Enable module', disableModule: 'Disable module', setGuard: 'Set guard', setModuleGuard: 'Set module guard',
  setFallbackHandler: 'Set fallback handler', changeMasterCopy: 'Change implementation',
};

/** An empty call from the Safe to itself: proposed at a taken nonce, it rejects the transaction there (as in Safe{Wallet}). */
const isRejection = (c: { to: Address; value: bigint; data: Hex; operation: number }, safe: Address) =>
  c.operation === 0 && sameHex(c.to, safe) && c.value === 0n && size(c.data) === 0;

/** The title of a decoded Safe tx (queue amounts come from the call; history replaces them with what moved). */
export function summary(
  c: DecodedCall, info: SafeInfo, tokens: readonly Token[] = [], nameOf: (a: string) => string | undefined = () => undefined,
): TxTitle {
  const who = (a: string) => nameAndAddr(a, nameOf(a));
  const keys = migrationKeys(c);
  if (keys) {
    const type = !info.isPQ ? 'Upgrade to leanSPHINCS' : info.outdated ? `Upgrade to Safu ${safuVersion}` : 'Change owners';
    return { type, icon: UserCog, info: `${c.args?.[1]} of ${keys.length} leanSPHINCS keys`, amounts: [] };
  }
  const down = decodeDowngrade(c, info.address, c.relay?.receiver);
  // Every owner of a Safu is a leanSPHINCS owner, so the new owners are exactly the added ones (also in history).
  if (down) {
    const names = down.added.length <= 2 ? down.added.map(who).join(', ') : `${who(down.added[0])} +${down.added.length - 1}`;
    return { type: 'Back to ECDSA owners', icon: UserCog, info: `${down.threshold} of ${down.added.length} ECDSA owners: ${names}`, amounts: [] };
  }
  if (isRejection(c, info.address)) return { type: 'Rejection', icon: Ban, info: 'Replaces the other transaction at this nonce', amounts: [] };
  if (c.function === 'multiSend' && c.calls) return { type: 'Batch', icon: Layers, info: `${c.calls.length} action${c.calls.length === 1 ? '' : 's'}`, amounts: [] };
  if (c.operation === 0 && c.function && sameHex(c.to, info.address)) {
    const a = c.args?.find((x) => typeof x === 'string' && isAddress(x)) as string | undefined;
    const detail = c.function === 'changeThreshold' ? `Threshold ${c.args?.[0]}` : a ? who(a) : c.function;
    return { type: SETTINGS[c.function] ?? c.function, icon: c.function.includes('odule') ? Puzzle : Settings2, info: detail, amounts: [] };
  }
  if (c.operation === 1 && sameHex(c.to, deployments.SignMessageLib)) return { type: 'Sign message', icon: PenLine, info: 'On-chain message signature', amounts: [] };
  if (c.operation === 0 && c.function === 'transfer' && c.args) {
    const to = c.args[0] as string;
    const v = c.args[1] as bigint;
    const listed = tokens.some((t) => sameHex(t.address, c.to));
    return { type: 'Sent', icon: ArrowUpRight, tone: 'out', info: `${tokenAmount(tokens, c.to, v)} to ${who(to)}`, amounts: listed ? [[c.to, -v]] : [] };
  }
  if (c.operation === 0 && c.data === '0x') return { type: 'Sent', icon: ArrowUpRight, tone: 'out', info: `to ${who(c.to)}`, amounts: c.value ? [[undefined, -c.value]] : [] };
  return {
    type: known(c.to) ?? who(c.to),
    icon: Code,
    info: `${c.function ?? 'Contract interaction'}${c.operation === 1 ? ' (delegatecall)' : ''}`,
    amounts: c.value && c.operation === 0 ? [[undefined, -c.value]] : [],
  };
}

/** Type column: icon (red out, green in) and label. */
export function TxType({ t, className }: { t: TxTitle; className?: string }) {
  return (
    <span className={cn('flex min-w-0 items-center gap-2', className)}>
      <t.icon className={cn('size-4 shrink-0', t.tone === 'out' ? 'text-danger-ink' : t.tone === 'in' ? 'text-confirm-done-ink' : 'text-mute')} />
      <span className="truncate text-sm">{t.type}</span>
    </span>
  );
}

/** A token's mark (its blockie; the native coin by its initial) and the signed amount: -10,000 EURE, 25,000 EURE. */
function AssetAmount({ token, v, tokens, plain }: { token?: Address; v: bigint; tokens: readonly Token[]; plain?: boolean }) {
  const { chain } = useApp();
  const t = token && tokens.find((x) => sameHex(x.address, token));
  const sign = v < 0n && !plain ? '-' : '';
  const abs = v < 0n ? -v : v;
  const text = !token ? `${sign}${visualAmount(abs, chain.nativeCurrency.decimals)} ${chain.nativeCurrency.symbol}`
    : t ? `${sign}${visualAmount(abs, t.decimals)} ${t.symbol}` : `${sign}${tokenAmount(tokens, token, abs)}`;
  return (
    <span className="inline-flex min-w-0 items-center gap-2" title={text}>
      <TokenIcon address={token} symbol={token ? (t?.symbol ?? '?') : chain.nativeCurrency.symbol} size={20} />
      <span className={cn('truncate text-sm tabular-nums', !plain && 'font-semibold')}>{text}</span>
    </span>
  );
}

/** Info column: the amount (out and in: "-27.09K USDC to 25,000 EURE"), else the description. */
export function TxInfo({ t, tokens }: { t: TxTitle; tokens: readonly Token[] }) {
  const out = t.amounts.filter(([, v]) => v < 0n);
  const inn = t.amounts.filter(([, v]) => v > 0n);
  if (!t.amounts.length) return <span className="block min-w-0 truncate text-sm text-body" title={t.info}>{t.info}</span>;
  if (out.length === 1 && inn.length === 1) {
    return (
      <span className="flex min-w-0 flex-wrap items-center gap-x-2" title={t.info}>
        <AssetAmount token={out[0][0]} v={out[0][1]} tokens={tokens} /><span className="text-sm text-mute">to</span><AssetAmount token={inn[0][0]} v={inn[0][1]} tokens={tokens} />
      </span>
    );
  }
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-3" title={t.info}>
      {t.amounts.slice(0, 2).map(([a, v]) => <AssetAmount key={a ?? ''} token={a} v={v} tokens={tokens} />)}
      {t.amounts.length > 2 && <span className="text-xs text-mute">+{t.amounts.length - 2} more</span>}
    </span>
  );
}

export function Explorer({ path }: { path: string }) {
  const { chain } = useApp();
  if (!chain.explorer) return null;
  return (
    <a href={`${chain.explorer}/${path}`} target="_blank" rel="noreferrer" aria-label="View on explorer" title="View on explorer"
      className="rounded p-1 text-mute transition-colors hover:bg-surface-soft hover:text-ink">
      <ExternalLink className="size-3.5" />
    </a>
  );
}

/** An address as Safe{Wallet} shows a counterparty: blockie, full address (and saved name), copy, explorer. */
export function Party({ address }: { address: string }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Blockie address={address} size={24} />
      <AddressText address={address} className="min-w-0 break-all" />
      <Explorer path={`address/${address}`} />
    </span>
  );
}

/** Label and value rows of the expanded card's summary ("Sent  15,000 EURE", "To  0x…"). */
export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2">
      {rows.map(([k, v], i) => [<span key={`k${i}`} className="font-semibold">{k}</span>, <span key={`v${i}`} className="min-w-0">{v}</span>])}
    </div>
  );
}

/** "Sent 15,000 EURE / To 0x…" for a transfer; one line per transfer when there are several. */
export function TransferFacts({ items, tokens }: { items: { token?: Address; amount: bigint; into: boolean; party: string }[]; tokens: readonly Token[] }) {
  if (items.length === 1) {
    const [t] = items;
    return <Facts rows={[[t.into ? 'Received' : 'Sent', <AssetAmount token={t.token} v={t.amount} tokens={tokens} plain />], [t.into ? 'From' : 'To', <Party address={t.party} />]]} />;
  }
  return (
    <div className="flex flex-col gap-2">
      {items.map((t, i) => (
        <span key={i} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-semibold">{t.into ? 'Received' : 'Sent'}</span>
          <AssetAmount token={t.token} v={t.amount} tokens={tokens} plain />
          <span className="text-mute">{t.into ? 'from' : 'to'}</span>
          <Party address={t.party} />
        </span>
      ))}
    </div>
  );
}

/** The collapsible "Transaction details" box with the method as a chip. */
export function DetailsBox({ method, open, children }: { method?: string; open?: boolean; children: ReactNode }) {
  return (
    <details open={open} className="group rounded-lg border border-border">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 font-semibold [&::-webkit-details-marker]:hidden">
        Transaction details
        <span className="ml-auto flex items-center gap-2">
          {method && <Chip className="font-mono">{method}</Chip>}
          <ChevronDown className="size-4 text-mute transition-transform group-open:rotate-180" />
        </span>
      </summary>
      <div className="flex min-w-0 flex-col gap-3 border-t border-border p-4">{children}</div>
    </details>
  );
}

export type AuditStep = { kind: 'created' | 'signed' | 'executed' | 'failed' | 'pending'; title: string; by?: string; time?: number };
const STEP_ICON = { created: Plus, signed: PenLine, executed: Check, failed: X, pending: Clock } as const;
const fullTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });

/** Safe{Wallet}'s audit log: created, each signature, executed; with the hashes to copy and the explorer link. */
export function AuditLog({ steps, confirmations, safeTxHash, txHash }: { steps: AuditStep[]; confirmations?: string; safeTxHash?: string; txHash?: string }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <span className="text-xs font-bold tracking-wider text-body uppercase">Audit log</span>
        {confirmations && <Chip><Check className="size-3" />{confirmations}</Chip>}
        <span className="ml-auto flex items-center">
          {safeTxHash && <CopyButton value={safeTxHash} label="Copy the safeTxHash" icon={<Hash className="size-3.5" />} />}
          {txHash && <CopyButton value={txHash} label="Copy the transaction hash" />}
          {txHash && <Explorer path={`tx/${txHash}`} />}
        </span>
      </div>
      <ol className="flex flex-col">
        {steps.map((s, i) => {
          const Icon = STEP_ICON[s.kind];
          return (
            <li key={i} className="relative flex gap-3 pb-4 last:pb-0">
              {i < steps.length - 1 && <span aria-hidden className="absolute top-8 bottom-0 left-[15px] w-px bg-border" />}
              <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-soft',
                s.kind === 'failed' ? 'text-danger-ink' : s.kind === 'pending' ? 'text-mute' : 'text-ink')}><Icon className="size-4" /></span>
              <span className="flex min-w-0 flex-1 flex-col pt-1">
                <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className={cn('font-semibold', s.kind === 'pending' && 'text-body')}>{s.title}</span>
                  {s.time && <span className="text-xs text-mute">{fullTime.format(s.time * 1000)}</span>}
                </span>
                {s.by && <span className="text-xs text-mute">By <AddressText address={s.by} named={false} truncate /></span>}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** The expanded card: what the tx does on the left, the audit log on the right (stacked when narrow or flat). */
export function Expanded({ main, audit }: { main: ReactNode; audit: ReactNode }) {
  const flat = useFlat();
  return (
    <div className={cn('grid min-w-0 text-sm', flat ? 'gap-5 pt-3' : 'border-t border-border @3xl/main:grid-cols-[minmax(0,1fr)_20rem]')}>
      <div className={cn('flex min-w-0 flex-col gap-4', !flat && 'p-5')}>{main}</div>
      <div className={cn(!flat && 'border-t border-border p-5 @3xl/main:border-t-0 @3xl/main:border-l')}>{audit}</div>
    </div>
  );
}

/** The card's summary of a decoded call: Sent / To for transfers, Interacted with for contracts, else the title. */
export function CallFacts({ call, title, tokens }: { call: DecodedCall; title: TxTitle; tokens: readonly Token[] }) {
  const { chain } = useApp();
  if (call.operation === 0 && call.function === 'transfer' && call.args) {
    return <TransferFacts items={[{ token: call.to, amount: call.args[1] as bigint, into: false, party: call.args[0] as string }]} tokens={tokens} />;
  }
  if (call.operation === 0 && call.data === '0x') return <TransferFacts items={[{ amount: call.value, into: false, party: call.to }]} tokens={tokens} />;
  if (title.icon === Code) {
    const rows: [string, ReactNode][] = [['Interacted with', <Party address={call.to} />]];
    if (call.value) rows.push(['Value', `${amount(call.value, chain.nativeCurrency.decimals)} ${chain.nativeCurrency.symbol}`]);
    return <Facts rows={rows} />;
  }
  return <Facts rows={[[title.type, title.info]]} />;
}

/** Created (by the proposer, whose signature comes first), then each owner signature as Signed (i/threshold). */
export function signSteps(sigs: { owner: string }[], threshold: number): AuditStep[] {
  if (!sigs.length) return [];
  return [{ kind: 'created', title: 'Created', by: sigs[0].owner }, ...sigs.map((s, i): AuditStep => ({ kind: 'signed', title: `Signed (${i + 1}/${threshold})`, by: s.owner }))];
}

type Native = { symbol: string; decimals: number };

/** Who pays the gas, then the non-zero refund fields of a Safe tx. */
function gasRows(tx: SafeTx, { symbol, decimals }: Native): [string, ReactNode][] {
  const rows: [string, ReactNode][] = [
    ['Gas', tx.gasPrice > 0n ? `Relayer, paid back by the Safe (up to ${amountUp(maxGasRefund(tx), decimals)} ${symbol})` : 'Paid by the wallet that executes'],
  ];
  for (const k of ['safeTxGas', 'baseGas', 'gasPrice'] as const) if (tx[k] !== 0n) rows.push([k, String(tx[k])]);
  for (const k of ['gasToken', 'refundReceiver'] as const) if (!sameHex(tx[k], zeroAddress)) rows.push([k, <AddressText address={tx[k]} />]);
  return rows;
}

/** Throws when the Safe's own simulation says the call fails now; a Safe that cannot simulate is not held up. */
async function callWorks(client: PublicClient, safe: Address, call: Call): Promise<void> {
  const sim = await simulateCall(client, safe, call).catch(() => undefined);
  if (!sim || sim.success) return;
  throw new Error(call.value > (await client.getBalance({ address: safe })) ? 'The Safe holds less than it sends.' : 'The call fails when the Safe runs it now.');
}

/** Why a relayed tx cannot run yet: the Safe refunds the relayer's gas from its own balance (as the relayer checks). */
function refundShortfall(tx: SafeTx, balance: bigint, { symbol, decimals }: Native): string | undefined {
  const need = maxGasRefund(tx);
  if (tx.gasPrice === 0n || balance >= need) return undefined;
  return `The relayer is paid back from the Safe's own balance: this Safe holds ${amount(balance, decimals)} ${symbol} and needs at least ${amountUp(need, decimals)} ${symbol}.`;
}

/** The message a SignMessageLib call signs: its text when it was proposed from this device, else only its hash. */
export function MessageNotice({ hash, message }: { hash?: Hex; message?: SavedMessage }) {
  const app = useApp();
  const saved = useLoad(() => savedMessages(app.platform.storage), [hash]);
  const m = message ?? (hash ? saved.data?.[hash.toLowerCase()] : undefined);
  return (
    <Notice tone="warn" title="Signs a message as the Safe">
      <span className="flex flex-col gap-2">
        <span>Any contract that checks EIP-1271 signatures (Permit2, Seaport, …) will accept this message. Only sign it if you know what the message is.</span>
        {m ? (
          <>
            {m.origin && <span className="text-xs text-mute">Requested by {m.origin}</span>}
            <pre className="max-h-60 overflow-auto rounded-md bg-surface-soft p-3 font-mono text-xs whitespace-pre-wrap break-all text-ink">{messageText(m.message)}</pre>
          </>
        ) : (
          <span className="text-xs text-mute">Not proposed from this device: only its hash is known.</span>
        )}
        {hash && <span className="text-xs">Hash <span className="text-address break-all">{hash}</span></span>}
      </span>
    </Notice>
  );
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
      {all.filter((c) => sameHex(c.to, deployments.SignMessageLib)).map((c, i) => <MessageNotice key={`m${i}`} hash={c.args?.[0] as Hex | undefined} />)}
      {all.some((c) => c.operation === 1 && sameHex(c.to, SAFE_MIGRATION.address)) && (
        <Notice tone="warn" title="Ends PQAI protection">
          The Safe becomes a standard Safe 1.5.0 again: the new owners sign with ECDSA keys, and no leanSPHINCS key can sign for it.
          A standard Safe also obeys owner or module entries written outside its lists, which Safu ignores: if you did not create
          this Safe, or it ever ran a delegatecall you do not fully trust, move the assets to a new Safe instead.
        </Notice>
      )}
    </>
  );
}

/** The keys a migrate may install on a Safe that changes keys (key → owner), undefined while loading; null on other Safes. */
function useAttested(): Map<string, Address> | null | undefined {
  const { account } = useApp();
  const { info, registrations } = useSafe();
  if (!info || !changesKeys(info)) return null;
  if (registrations.loading && !registrations.data) return undefined;
  return attestedKeys(info, registrations.data ?? [], account);
}

/** Each new key with its owner (an ECDSA Safe's attested key, a rekey Safe's new owner key) or whether it is already an owner key (Safu). */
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
            {attested === null ? <span className="text-mute">{info?.owners.some((o) => sameHex(o.publicKey, k)) ? 'current owner key' : 'new key'}</span>
              : by ? <span className="text-mute">{info?.isPQ ? 'new key of owner' : 'attested by owner'} <AddressText address={by} className="break-all" /></span>
              : attested === undefined ? <span className="text-mute">checking…</span>
              : <span className="font-semibold text-danger-ink">{info?.isPQ ? 'not the new key of any owner' : 'not attested by any owner'}: do not sign</span>}
          </div>
        );
      })}
    </div>
  );
}

/**
 * A downgrade's new owners (address book names shown, the connected wallet marked, any other address flagged) and its
 * threshold; a warning when the unknown addresses alone could sign for the Safe.
 */
function DowngradeCheck({ down }: { down: Downgrade }) {
  const app = useApp();
  const mine = (a: string) => sameHex(a, app.wallet.address);
  const unknown = down.added.filter((a) => !mine(a) && !app.nameOf(a));
  return (
    <div className="flex flex-col gap-2 rounded-md border border-border p-3">
      <p className="text-sm font-semibold">New owners: {String(down.threshold)} of {down.added.length} sign</p>
      {down.added.map((a) => (
        <div key={a} className="flex flex-col gap-0.5 text-xs">
          <AddressText address={a} className="break-all" />
          {mine(a) ? <span className="text-mute">your wallet</span> : unknown.includes(a) && <span className="text-mute">not in your address book</span>}
        </div>
      ))}
      {BigInt(unknown.length) >= down.threshold && (
        <p className="text-xs font-semibold text-danger-ink">Addresses you have not saved could sign for this Safe without you: check every address before you sign.</p>
      )}
    </div>
  );
}

const unattested = (info: SafeInfo, keys?: Hex[], attested?: Map<string, Address> | null) =>
  !!keys && changesKeys(info) && keys.some((k) => !attested?.has(k.toLowerCase()));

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
      ? `${amount(f.amount, decimals)} ${symbol}` : tokenAmount(knownTokens(chain.id), f.asset, f.amount))).join(', ') : 'none']);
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

/** The user's owner signature over a Safe tx: the leanSPHINCS key for Safu, the ECDSA wallet for a legacy Safe. */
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
      if (!acc) throw new Error('Add or unlock your leanSPHINCS key first: Settings → leanSPHINCS key');
      const owner = keyOwnerOf(info, acc);
      if (!owner) throw new Error('Your key is not an owner of this Safe');
      return { owner, signature: await platform.pq.signSafeTx({ chainId, safe, owner, tx }), kind: 'pq' };
    }
    const { address, wc } = await app.walletClient();
    if (!isOwner(address)) throw new Error('This wallet is not an owner of this Safe');
    return { owner: address, signature: fixV(await wc.signTypedData({ account: address, ...safeTxTypedData({ chainId, safe, tx }) })), kind: 'ecdsa' };
  };
}

export function validSigs(q: QueuedTx, info: SafeInfo) {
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
  const { info, reload, assets, txs } = useSafe();
  const compact = useContext(ShellCtx) === 'compact';
  const flat = useFlat();
  const guide = useGuide();
  const sign = useSigner();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<'sign' | 'exec' | 'delete' | null>(null);
  const [redo, setRedo] = useState<Call | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const parsed = (() => {
    try {
      const tx = safeTxFromJson(q.tx);
      return { tx, decoded: decodeSafeTx(tx) };
    } catch {
      return null;
    }
  })();
  const keys = migrationKeys(parsed?.decoded);
  const attested = useAttested();
  if (!info) return null;
  if (!parsed) return <Notice tone="warn" title="Undecodable transaction"><span className="text-address break-all">{q.safeTxHash}</span></Notice>;
  const { tx, decoded } = parsed;
  const blocked = unattested(info, keys, attested);
  const down = decodeDowngrade(decoded, info.address, decoded.relay?.receiver);
  // A downgrade is signed only after opening the row, where its new owners are listed.
  const reviewFirst = (compact || !!down) && !open;
  const tokens = knownTokens(app.chainId);
  const title = summary(decoded, info, tokens, app.nameOf);
  const sigs = validSigs(q, info);
  const me = info.isPQ ? app.account && keyOwnerOf(info, app.account) : app.wallet.address;
  const signed = !!me && sigs.some((s) => sameHex(s.owner, me));
  const superseded = tx.nonce < info.nonce;
  const ready = sigs.length >= info.threshold;
  const relayed = tx.gasPrice > 0n;
  const canRelay = relayed && !!app.relay && sameHex(app.relay.receiver, tx.refundReceiver);
  // The freshest native balance: balances are read again every POLL_MS, the Safe's details less often.
  const short = refundShortfall(tx, assets.data?.find((a) => !a.address)?.balance ?? info.balance, app.chain.nativeCurrency);
  // Checked live before relaying or executing: whoever sends it, the Safe pays the refund, and info may be stale.
  const checkRefund = async (t: SafeTx = tx) => {
    const why = refundShortfall(t, await app.client.getBalance({ address: info.address }), app.chain.nativeCurrency);
    if (why) throw new Error(`${why} Send some ${app.chain.nativeCurrency.symbol} to the Safe first.`);
  };
  // Execute: the relayer when it can, else the connected wallet; the menu of a relayed tx offers both. Either sends the
  // tx as signed, so nobody signs again: a relayed tx still refunds its relayer from the Safe, which needs the balance.
  const viaRelay = canRelay && !short;
  const viaWallet = !short;
  const relayerNote = !app.relay ? 'Relayer unavailable' : !canRelay ? 'Signed for another relayer' : short ? 'Safe balance too low' : 'Gas paid back by the Safe';
  const walletNote = short ? 'Safe balance too low' : 'Your wallet pays gas; the Safe still refunds the relayer';
  const resign = () => {
    const t = withoutRelay(tx, info.address, app.relay);
    setRedo({ to: t.to, value: t.value, data: t.data, operation: t.operation });
    setOpen(true);
  };

  // Reject: an empty tx at this nonce, signed and executed like any other. Delete: off chain, the proposer only.
  const isOwner = !!me && info.owners.some((o) => sameHex(o.address, me));
  const rejectionQueued = (txs ?? []).some((t) => !t.executed && t.tx.nonce === q.tx.nonce && t.safeTxHash !== q.safeTxHash
    && t.tx.operation === 0 && sameHex(t.tx.to, info.address) && t.tx.value === '0' && t.tx.data === '0x');
  const canReject = !superseded && isOwner && !isRejection(tx, info.address) && !rejectionQueued;
  const canDelete = !superseded && !!me && !!q.proposer && sameHex(q.proposer, me);

  const run = (kind: 'sign' | 'exec' | 'delete', fn: () => Promise<void>) => async () => {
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
    if (blocked) throw new Error(info.isPQ ? 'A key is not the new key of any owner' : 'A new key is not attested by any owner');
    if (!sameHex(safeTxHash({ chainId: app.chainId, safe: info.address, tx }), q.safeTxHash)) throw new Error('safeTxHash mismatch');
    await app.api.addSignature(app.chainId, q.safeTxHash, await sign(info, tx));
    toast.success('Signed');
  });
  const onRelay = run('exec', async () => {
    await checkRefund();
    const { txHash } = await app.api.relay(app.chainId, q.safeTxHash);
    toast('Sent by the relayer');
    await app.confirm(txHash);
    toast.success('Executed');
    app.refresh();
  });
  const execFromWallet = async (t: SafeTx, s: TxSignature[]) => {
    await checkRefund(t);
    // With safeTxGas 0 a failing call reverts the whole execution (GS013): say why instead of a bare revert.
    if (t.safeTxGas === 0n) await callWorks(app.client, info.address, t).catch((e: Error) => { throw new Error(`${e.message} Reject it to free the queue.`); });
    const picked = s.slice(0, info.threshold).map(({ owner, signature }) => ({ owner, signature }));
    const signatures = info.isPQ ? packPqSignatures(picked) : packEcdsaSignatures(picked);
    const { address, wc } = await app.walletClient();
    const req = await prepareExecution(app.client, { safe: info.address, tx: t, signatures, from: address });
    const hash = await wc.sendTransaction({ account: address, chain: wc.chain, to: req.to, data: req.data, gas: req.gas });
    toast('Sent');
    await app.confirm(hash);
    toast.success('Executed');
    app.refresh();
  };
  const onWallet = run('exec', () => execFromWallet(tx, sigs));
  const onDelete = run('delete', async () => {
    const { chainId, platform } = app;
    const safe = info.address;
    const proposer = q.proposer!;
    const digest = deleteProposalHash({ chainId, safe, safeTxHash: q.safeTxHash });
    let sig: TxSignature;
    if (info.isPQ) {
      const acc = app.account ?? (await app.connectKey());
      if (!acc) throw new Error('Add or unlock your leanSPHINCS key first: Settings → leanSPHINCS key');
      sig = { owner: proposer, signature: await platform.pq.signSafeMessage({ chainId, safe, owner: proposer, hash: digest }), kind: 'pq' };
    } else {
      const { address, wc } = await app.walletClient();
      if (!sameHex(address, proposer)) throw new Error('Connect the wallet that proposed this transaction');
      sig = { owner: address, signature: fixV(await wc.signTypedData({ account: address, ...deleteProposalTypedData({ chainId, safe, safeTxHash: q.safeTxHash }) })), kind: 'ecdsa' };
    }
    await app.api.deleteTx(chainId, q.safeTxHash, sig);
    toast.success('Deleted from the queue');
  });
  const primary = viaRelay ? onRelay : viaWallet ? onWallet : undefined;

  // The guide's tip points here until the row is opened (it would cover the details).
  const mig = !open && !!guide?.migration && sameHex(guide.migration, q.safeTxHash);
  const action = superseded ? (
    <Chip tone="warn">superseded</Chip>
  ) : ready && tx.nonce === info.nonce ? (
    // One split button, as in Safe{Wallet}: Execute, and the arrow inside it opens the choice (relayed txs only).
    <Hint at={mig ? 'execute' : undefined} side="bottom-end">
      <div className="flex shrink-0 items-stretch">
        <Button size="sm" className={cn(relayed && 'rounded-r-none pr-2.5')} busy={busy === 'exec'} disabled={!primary} title={primary ? undefined : 'Safe balance too low'} onClick={primary}>
          <ArrowRight />Execute
        </Button>
        {relayed && (
          <Menu
            label="Execute with"
            align="end"
            trigger={<ChevronDown />}
            buttonClassName={cn(buttonVariants({ size: 'sm' }), 'w-7 rounded-l-none border-l border-primary-foreground/25 px-0')}
          >
            {(close) => (
              <>
                <button type="button" className={cn(menuItem, 'flex-col items-start gap-0 disabled:pointer-events-none disabled:opacity-50')} disabled={!viaRelay || !!busy} onClick={() => { close(); onRelay(); }}>
                  <span className="font-semibold">Relayer</span>
                  <span className="text-xs text-mute">{relayerNote}</span>
                </button>
                <button type="button" className={cn(menuItem, 'flex-col items-start gap-0 disabled:pointer-events-none disabled:opacity-50')} disabled={!viaWallet || !!busy} onClick={() => { close(); onWallet(); }}>
                  <span className="font-semibold">Connected wallet</span>
                  <span className="text-xs text-mute">{walletNote}</span>
                </button>
                {isOwner && (
                  <button type="button" className={cn(menuItem, 'flex-col items-start gap-0 disabled:pointer-events-none disabled:opacity-50')} disabled={!!busy} onClick={() => { close(); resign(); }}>
                    <span className="font-semibold">Re-sign for wallet gas</span>
                    <span className="text-xs text-mute">Owners sign a copy; the Safe pays nothing back</span>
                  </button>
                )}
              </>
            )}
          </Menu>
        )}
      </div>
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
      {/* No overflow-hidden on the card: it would clip the guide's tip under the action button. */}
      <div className={cn('flex items-center gap-3', !flat && 'px-5 py-4', !flat && open && 'rounded-t-[inherit] bg-surface-soft')}>
        <button type="button" onClick={() => setOpen(!open)} className="flex min-w-0 flex-1 items-center gap-3 text-left" aria-expanded={open}>
          <span className="w-8 shrink-0 text-sm text-body tabular-nums">{String(tx.nonce)}</span>
          {flat ? (
            <span className="flex min-w-0 flex-1 flex-col gap-1"><TxType t={title} /><TxInfo t={title} tokens={tokens} /></span>
          ) : (
            <>
              <TxType t={title} className="w-44 shrink-0" />
              <span className="min-w-0 flex-1"><TxInfo t={title} tokens={tokens} /></span>
            </>
          )}
          <ChevronDown className={cn('size-4 shrink-0 text-mute transition-transform', open && 'rotate-180')} />
        </button>
        <ConfirmationsChip count={sigs.length} threshold={info.threshold} />
        {action}
      </div>
      {open && (
        <Expanded
          main={redo ? (
            <Review
              call={redo}
              nonce={tx.nonce}
              onBack={() => setRedo(null)}
              onDone={() => { setRedo(null); reload(); }}
            />
          ) : (
            <>
              <TxWarnings call={decoded} />
              <CallFacts call={decoded} title={title} tokens={tokens} />
              {keys && <KeysCheck keys={keys} attested={attested} />}
              {down && <DowngradeCheck down={down} />}
              {relayed && ready && tx.nonce === info.nonce && short && (
                <Notice tone="warn" title="Safe balance too low">
                  {short} Send some {app.chain.nativeCurrency.symbol} to the Safe first, or re-sign it for wallet gas (arrow next to Execute).
                </Notice>
              )}
              <DetailsBox method={decoded.function} open>
                <CallTree call={decoded} />
                <Rows rows={[['Nonce', String(tx.nonce)], ...gasRows(tx, app.chain.nativeCurrency), ['SafeTxHash', <span className="text-address break-all">{q.safeTxHash}</span>]]} />
              </DetailsBox>
              {(canReject || canDelete) && (
                <div className="flex flex-wrap justify-end gap-2">
                  {canDelete && (
                    <Button size="sm" variant="secondary" busy={busy === 'delete'} onClick={confirmDelete ? onDelete : () => setConfirmDelete(true)}>
                      <Trash2 />{confirmDelete ? 'Delete from queue?' : 'Delete'}
                    </Button>
                  )}
                  {canReject && <Button size="sm" variant="secondary" onClick={() => setRedo({ to: info.address, value: 0n, data: '0x', operation: 0 })}><Ban />Reject</Button>}
                </div>
              )}
            </>
          )}
          audit={(
            <AuditLog
              steps={[
                ...signSteps(sigs, info.threshold),
                superseded ? { kind: 'failed', title: 'Superseded by another tx at this nonce' }
                  : ready ? { kind: 'pending', title: tx.nonce === info.nonce ? 'Can be executed' : `Executable after #${info.nonce}` }
                  : { kind: 'pending', title: `Needs ${info.threshold - sigs.length} more signature${info.threshold - sigs.length === 1 ? '' : 's'}` },
              ]}
              confirmations={`${sigs.length}/${info.threshold}`}
              safeTxHash={q.safeTxHash}
            />
          )}
        />
      )}
    </div>
  );
}

export function QueueList({ limit }: { limit?: number }) {
  const { served } = useApp();
  const { info, txs } = useSafe();
  const flat = useFlat();
  const boxed = useBoxed();
  if (!served) return <Notice>No backend here.</Notice>;
  if (!info || txs === undefined) return <Loading />;
  const pending = (txs ?? []).filter((t) => !t.executed).sort((a, b) => (BigInt(a.tx.nonce) < BigInt(b.tx.nonce) ? -1 : 1));
  if (!pending.length) return <div className={cn('text-center text-sm text-mute', boxed ? 'card py-6' : flat ? 'py-6' : 'card px-5 py-12')}>No transactions to sign</div>;
  return (
    <div className={cn('flex flex-col', !flat && 'gap-2', boxed && 'card px-4')}>
      {pending.slice(0, limit).map((q) => <QueueRow key={q.safeTxHash} q={q} />)}
    </div>
  );
}

const GAS = [
  { value: 'wallet', title: 'Connected wallet', note: 'The wallet that executes pays the gas' },
  { value: 'relay', title: 'Relayer', note: 'The Safe pays the gas back' },
] as const;

/** Decoded review of a call as the next Safe tx (optionally in the relayed form), then one Sign prompt (it proposes too). */
export function Review({ call, onBack, onDone, check, nonce: fixed }: {
  call: Call; onBack: () => void; onDone: (q: QueuedTx) => void; check?: () => Promise<void>;
  /** A taken nonce, for a rejection; else the next free one. */
  nonce?: bigint;
}) {
  const app = useApp();
  const { info, txs, reload } = useSafe();
  const sign = useSigner();
  const [busy, setBusy] = useState(false);
  const [gas, setGas] = useState<'wallet' | 'relay'>('wallet');
  const relay = gas === 'relay' ? app.relay : undefined;
  const nonce = fixed ?? (info ? nextNonce(info, txs) : 0n);
  const prep = useLoad(async () => {
    if (!info) return undefined;
    await check?.();
    let tx = toSafeTx(call, nonce);
    if (relay) tx = applyRelayQuote(tx, await relayQuote(app.api, app.chainId, info.address, tx));
    await checkSigningPolicy(app.client, info.address, tx, relay);
    // The relayer's quote already ran the call; gas from a wallet gets the same check, so nothing unfundable is queued.
    if (!relay) await callWorks(app.client, info.address, call);
    const short = relay ? refundShortfall(tx, await app.client.getBalance({ address: info.address }), app.chain.nativeCurrency) : undefined;
    return { tx, hash: safeTxHash({ chainId: app.chainId, safe: info.address, tx }), short };
  }, [info?.address, app.chainId, nonce, call.to, call.data, call.value, relay?.receiver]);
  const decoded = decodeSafeTx(prep.data?.tx ?? call);
  const keys = migrationKeys(decoded);
  const attested = useAttested();
  if (!info) return <Loading />;
  const me = info.isPQ ? app.account && (keyOwnerOf(info, app.account) ?? app.account.owner) : app.wallet.address;
  const notOwner = !!me && !info.owners.some((o) => sameHex(o.address, me));
  const blocked = unattested(info, keys, attested);
  const down = decodeDowngrade(decoded, info.address, decoded.relay?.receiver);

  const propose = async () => {
    if (!prep.data) return;
    setBusy(true);
    try {
      const q = await app.api.proposeTx(app.chainId, info.address, prep.data.tx, await sign(info, prep.data.tx));
      toast.success('Proposed and signed');
      reload();
      onDone(q);
    } catch (e) {
      app.fail(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <TxWarnings call={decoded} />
      <CallTree call={decoded} />
      {keys && <KeysCheck keys={keys} attested={attested} />}
      {down && <DowngradeCheck down={down} />}
      <Rows rows={[['Nonce', String(nonce)], ...(prep.data ? gasRows(prep.data.tx, app.chain.nativeCurrency) : []), ['SafeTxHash', prep.data ? <span className="text-address break-all">{prep.data.hash}</span> : '…']]} />
      {prep.error ? <Notice tone="warn" title="Cannot propose">{(prep.error as Error).message}</Notice> : null}
      {prep.data?.short && (
        <Notice tone="warn" title="Safe balance too low to relay">
          {prep.data.short} Send some {app.chain.nativeCurrency.symbol} to the Safe first, or let a connected wallet pay the gas (arrow next to Sign).
        </Notice>
      )}
      {!app.served && <Notice>No backend here.</Notice>}
      {notOwner && <Notice>Only owners can propose.</Notice>}
      <div className="flex justify-between gap-2">
        <Button variant="secondary" onClick={onBack}><ArrowLeft />Back</Button>
        <Hint at={keys ? 'propose' : undefined} side="top-end">
          <div className="flex items-stretch">
            <Button className={cn(app.relay && 'rounded-r-none')} busy={busy || prep.loading} disabled={!prep.data || !!prep.data.short || !app.served || notOwner || blocked} onClick={propose}>Sign</Button>
            {app.relay && (
              <Menu
                label="Gas paid by"
                align="end"
                trigger={<ChevronDown />}
                buttonClassName={cn(buttonVariants(), 'w-9 rounded-l-none border-l border-primary-foreground/25 px-0')}
              >
                {(close) => GAS.map((g) => (
                  <button key={g.value} type="button" className={cn(menuItem, 'justify-between gap-4')} disabled={busy} onClick={() => { close(); setGas(g.value); }}>
                    <span className="flex flex-col"><span className="font-semibold">{g.title}</span><span className="text-xs text-mute">{g.note}</span></span>
                    <Check className={cn('text-ink', gas !== g.value && 'invisible')} />
                  </button>
                ))}
              </Menu>
            )}
          </div>
        </Hint>
      </div>
    </div>
  );
}

export const validAddress = (a: string) => isAddress(a.trim(), { strict: false });
