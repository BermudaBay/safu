import { useApp } from '../lib/state.tsx';
import { cn } from '../lib/utils.ts';

/**
 * Bundled token logos (public/tokens, same origin): SVGs from BermudaBay/eezy (USDC, USDT, WBTC, wstETH, XAUt, sUSDS,
 * sUSDC), else
 * Safe{Wallet}'s own artwork from Safe's asset host. Bridged tokens on Gnosis wear their canonical token's logo, as in
 * Safe{Wallet}. Tokens without one (USDS, EURe, EURC, sDAI, custom tokens) get a letter disc.
 * Keys: `<chainId>:native` or `<chainId>:<lowercase address>`.
 */
const LOGOS: Record<string, string> = {
  '1:native': 'eth.png',
  '1:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': 'usdc.svg',
  '1:0xdac17f958d2ee523a2206206994597c13d831ec7': 'usdt.svg',
  '1:0x6b175474e89094c44da98b954eedeac495271d0f': 'dai.png',
  '1:0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2': 'weth.png',
  '1:0x2260fac5e5542a773aa44fbcfedf7c193bc2c599': 'wbtc.svg',
  '1:0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0': 'wsteth.svg',
  '1:0x6810e776880c02933d47db1b9fc05908e5386b96': 'gno.png',
  '1:0x68749665ff8d2d112fa859aa293f07a622782f38': 'xaut.svg',
  '1:0xa3931d71877c0e7a3148cb7eb4463524fec27fbd': 'susds.svg',
  '1:0xbc65ad17c5c0a2a4d159fa5a503f4992c7b545fe': 'susdc.svg',
  '100:native': 'xdai.png',
  '100:0xddafbb505ad214d7b80b1f830fccc89b60fb7a83': 'usdc.svg',
  '100:0x2a22f9c3b484c3629090feed35f17ff8f88f76f0': 'usdc.svg',
  '100:0x4ecaba5870353805a9f068101a40e0f32ed605c6': 'usdt.svg',
  '100:0xe91d153e0b41518a2ce8dd3d7944fa863463a97d': 'wxdai.png',
  '100:0x9c58bacc331c9aa871afd802db6379a98e80cedb': 'gno.png',
  '100:0x6a023ccd1ff6f2045c3309768ead9e68f978f6e1': 'weth.png',
  '100:0x6c76971f98945ae98dd7d4dfca8711ebea946ea6': 'wsteth.svg',
};

/** Logos that are not a disc (sUSDC's badge sits outside its circle): drawn whole, not cropped round. */
const UNCROPPED = new Set(['susdc.svg']);

export function tokenLogo(chainId: number, address?: string): string | undefined {
  const file = LOGOS[`${chainId}:${address ? address.toLowerCase() : 'native'}`];
  return file && `/tokens/${file}`;
}

/** A token's logo (no `address`: the chain's coin), else a neutral disc with its symbol's first letter. */
export function TokenIcon({ address, symbol, size = 32 }: { address?: string; symbol: string; size?: number }) {
  const { chainId } = useApp();
  const src = tokenLogo(chainId, address);
  if (src) {
    const round = !UNCROPPED.has(src.slice(src.lastIndexOf('/') + 1));
    return <img src={src} alt="" width={size} height={size} className={cn('shrink-0 object-contain', round && 'rounded-full')} style={{ width: size, height: size }} />;
  }
  return (
    <span
      aria-hidden
      className="flex shrink-0 items-center justify-center rounded-full bg-surface-pressed font-bold text-ink"
      style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.4)) }}
    >
      {(symbol.trim()[0] ?? '?').toUpperCase()}
    </span>
  );
}
