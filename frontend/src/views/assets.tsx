import { balances, knownTokens, type Token, type TokenBalance } from '@safu/sdk';
import { ArrowUpRight, Plus, RefreshCw, X } from 'lucide-react';
import { useContext, useState } from 'react';
import { getAddress, type Address } from 'viem';
import { useLocation } from 'wouter';
import { useApp, useLoad, useSafe } from '../lib/state.tsx';
import { amount, cn, errMsg, sameHex, visualAmount } from '../lib/utils.ts';
import { AddressText, Blockie, Button, Card, CopyButton, Field, Input, Loading, Notice, ShellCtx, useFlat } from '../ui/kit.tsx';
import { validAddress } from './tx.tsx';

/** The native coin (no address) or a token, with the Safe's balance; `custom` when the user added it. */
export type Asset = Omit<TokenBalance, 'address'> & { address?: Address; custom?: boolean };
type Assets = ReturnType<typeof useAssets>;

/** The user's token addresses on this chain. */
export function useCustomTokens(): Address[] {
  const app = useApp();
  return app.settings.tokens?.[app.chainId] ?? [];
}

/** Native coin first, then the curated and the user's tokens, with balances (one eth_call). */
export function useAssets() {
  const app = useApp();
  const { address } = useSafe();
  const custom = useCustomTokens();
  return useLoad(async (): Promise<Asset[]> => {
    const { native, tokens } = await balances(app.client, address, knownTokens(app.chainId), custom);
    const { name, symbol, decimals } = app.chain.nativeCurrency;
    return [{ name, symbol, decimals, balance: native }, ...tokens.map((t) => ({ ...t, custom: custom.some((c) => sameHex(c, t.address)) }))];
  }, [address, app.chainId, app.rpcUrl, custom.join()]);
}

/** Token metadata for amounts: the curated list, plus the user's tokens once their metadata is read. */
export function useTokens(): Token[] {
  const { chainId } = useApp();
  const assets = useAssets();
  return [...knownTokens(chainId), ...(assets.data ?? []).filter((a): a is Asset & Token => !!a.address && !!a.custom)];
}

function AssetIcon({ asset, size = 32 }: { asset: Asset; size?: number }) {
  if (asset.address) return <Blockie address={asset.address} size={size} />;
  return (
    <span aria-hidden className="flex shrink-0 items-center justify-center rounded-full bg-ink text-xs font-bold text-on-ink" style={{ width: size, height: size }}>
      {asset.symbol.slice(0, 1)}
    </span>
  );
}

/** Where to send funds: the Safe's address on this chain. */
function Receive() {
  const { chain } = useApp();
  const { address } = useSafe();
  return (
    <div className="flex flex-col items-center gap-2 py-8 text-center">
      <p className="text-sm font-semibold">No assets</p>
      <span className="flex max-w-full items-center gap-1">
        <AddressText address={address} className="min-w-0" />
        <CopyButton value={address} label="Copy Safe address" />
      </span>
      <p className="text-xs text-mute">Only send on {chain.name}</p>
    </div>
  );
}

/** Assets with a balance (custom ones always); `limit` shows the first few without actions. */
export function AssetList({ assets, limit }: { assets: Assets; limit?: number }) {
  const app = useApp();
  const { address, info } = useSafe();
  const [, navigate] = useLocation();
  const compact = useContext(ShellCtx) === 'compact';
  const custom = useCustomTokens();
  const [zero, setZero] = useState(false);
  if (assets.error) {
    return (
      <Notice tone="warn" title="Couldn't load balances">
        {errMsg(assets.error)}
        <Button size="sm" variant="secondary" className="mt-2 block" onClick={assets.reload}>Try again</Button>
      </Notice>
    );
  }
  if (!assets.data) return <Loading />;
  const held = assets.data.filter((a) => a.balance > 0n || a.custom);
  const rows = limit ? held.slice(0, limit) : zero ? assets.data : held;
  const hidden = assets.data.length - held.length;
  const toggle = !limit && hidden > 0 && (
    <button type="button" className="mt-3 self-start text-xs font-semibold text-mute hover:text-ink" onClick={() => setZero(!zero)}>
      {zero ? 'Hide zero balances' : `Show ${hidden} with zero balance`}
    </button>
  );
  // An empty Safe: how to receive, and still the way to its zero balances.
  if (!held.length && !zero) return <div className="flex flex-col"><Receive />{toggle}</div>;
  const remove = (a: Asset) => app.saveSettings({ tokens: { ...app.settings.tokens, [app.chainId]: custom.filter((c) => !sameHex(c, a.address)) } });
  const send = (a: Asset) => navigate(`/safe/${address}/new/${a.address ? `erc20/${a.address}` : 'eth'}`);
  // As Safe{Wallet} lists them: Asset (mark + name) | Balance (25,000 EURE) | Send; the exact amount on hover.
  const table = !limit && !compact;
  const cols = table ? 'grid grid-cols-[minmax(0,1fr)_minmax(0,14rem)_8.5rem] items-center gap-4' : 'flex items-center gap-3';
  return (
    <div className="flex flex-col">
      {table && (
        <div className={cn(cols, 'border-b border-border pb-2 text-xs text-mute')}>
          <span>Asset</span><span className="text-right">Balance</span><span />
        </div>
      )}
      {rows.map((a) => (
        <div key={a.address ?? 'native'} className={cn(cols, 'min-h-14 border-b border-border py-2.5 last:border-0')}>
          <span className={cn('flex min-w-0 items-center gap-3', !table && 'flex-1')}>
            <AssetIcon asset={a} size={compact ? 28 : 32} />
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold">{a.name}</span>
              {!table && !limit && <span className="block truncate text-xs text-mute">{a.symbol}</span>}
            </span>
          </span>
          <span
            className={cn('truncate text-right text-sm tabular-nums', table || limit ? 'font-normal' : 'font-semibold', a.balance === 0n && 'text-mute')}
            title={`${amount(a.balance, a.decimals, a.decimals)} ${a.symbol}`}
          >
            {visualAmount(a.balance, a.decimals)}{(table || limit) && ` ${a.symbol}`}
          </span>
          {!limit && (
            <span className={cn('flex shrink-0 items-center justify-end gap-1', compact && 'w-[4.25rem]')}>
              {a.custom && (
                <Button variant="ghost" size="icon-sm" aria-label={`Remove ${a.symbol}`} title="Remove token" onClick={() => remove(a)}><X /></Button>
              )}
              {info?.isPQ && (compact
                ? <Button variant="ghost" size="icon-sm" aria-label={`Send ${a.symbol}`} title={`Send ${a.symbol}`} onClick={() => send(a)}><ArrowUpRight /></Button>
                : <Button variant="secondary" size="sm" title={`Send ${a.symbol}`} onClick={() => send(a)}><ArrowUpRight />Send</Button>)}
            </span>
          )}
        </div>
      ))}
      {toggle}
    </div>
  );
}

function AddToken({ onDone }: { onDone: () => void }) {
  const app = useApp();
  const { address } = useSafe();
  const custom = useCustomTokens();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setError(null);
    if (!validAddress(value)) return setError('Not an address');
    const token = getAddress(value.trim());
    if ([...knownTokens(app.chainId).map((t) => t.address), ...custom].some((a) => sameHex(a, token))) return setError('Already listed');
    setBusy(true);
    try {
      if (!(await balances(app.client, address, [], [token])).tokens.length) throw new Error(`Not an ERC-20 token on ${app.chain.name}`);
      await app.saveSettings({ tokens: { ...app.settings.tokens, [app.chainId]: [...custom, token] } });
      onDone();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex items-start gap-2">
      <Field className="min-w-0 flex-1" label="Token address" error={error} htmlFor="add-token">
        <Input id="add-token" mono autoFocus placeholder="0x…" value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
      </Field>
      <Button busy={busy} onClick={add}>Add</Button>
    </div>
  );
}

export function Assets() {
  const assets = useAssets();
  const flat = useFlat();
  const [adding, setAdding] = useState(false);
  return (
    <Card
      title={flat ? undefined : 'Tokens'}
      aside={(
        <div className="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="icon-sm" aria-label="Refresh balances" title="Refresh balances" disabled={assets.loading} onClick={assets.reload}>
            <RefreshCw className={cn(assets.loading && 'animate-spin')} />
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setAdding(!adding)}>{adding ? <X /> : <Plus />}{adding ? 'Cancel' : 'Add token'}</Button>
        </div>
      )}
    >
      {adding && <AddToken onDone={() => setAdding(false)} />}
      <AssetList assets={assets} />
    </Card>
  );
}
