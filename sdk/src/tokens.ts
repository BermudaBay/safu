import { getAddress, isAddress, isAddressEqual, multicall3Abi, type Address, type ContractFunctionParameters, type PublicClient } from 'viem';
import { erc20Abi } from './abi.ts';
import list from './tokens.json' with { type: 'json' };

export type Token = { address: Address; symbol: string; name: string; decimals: number };
export type TokenBalance = Token & { balance: bigint };

/** Multicall3: the same address on every chain safu offers. */
export const MULTICALL3: Address = '0xcA11bde05977b3631167028862bE2a173976CA11';

/** A token list `{ [chainId]: Token[] }`: checksummed addresses, unique per chain, a symbol and name, 0 to 36 decimals. */
export function parseTokens(json: unknown): Record<number, Token[]> {
  const out: Record<number, Token[]> = {};
  for (const [id, entries] of Object.entries(json as Record<string, unknown>)) {
    if (!/^[1-9]\d*$/.test(id) || !Array.isArray(entries)) throw new Error(`bad token list for chain ${id}`);
    const seen = new Set<string>();
    out[Number(id)] = entries.map((t: Partial<Token>) => {
      const { address, symbol, name, decimals } = t;
      const ok = typeof address === 'string' && isAddress(address) && getAddress(address) === address && !seen.has(address)
        && typeof symbol === 'string' && !!symbol && typeof name === 'string' && Number.isInteger(decimals) && decimals! >= 0 && decimals! <= 36;
      if (!ok) throw new Error(`bad token ${String(address)} on chain ${id}`);
      seen.add(address);
      return { address, symbol, name, decimals: decimals! };
    });
  }
  return out;
}

const curated = parseTokens(list);

/** The curated tokens of a chain (each checked on chain when the list was written). */
export const knownTokens = (chainId: number): Token[] => curated[chainId] ?? [];

/** The native balance and the balances of `tokens` and `extra` (user-added) tokens, in one eth_call through Multicall3.
 *  An extra token's symbol, name and decimals are read in the same call; one that does not answer as an ERC-20 is
 *  dropped, as is a listed token whose balanceOf fails. */
export async function balances(
  client: PublicClient, owner: Address, tokens: Token[], extra: Address[] = [],
): Promise<{ native: bigint; tokens: TokenBalance[] }> {
  const custom = extra.filter((a, i) => !tokens.some((t) => isAddressEqual(t.address, a)) && extra.findIndex((b) => isAddressEqual(a, b)) === i);
  const read = (address: Address, functionName: 'balanceOf' | 'symbol' | 'name' | 'decimals') =>
    ({ address, abi: erc20Abi, functionName, args: functionName === 'balanceOf' ? [owner] : [] }) as ContractFunctionParameters;
  const contracts = [
    { address: MULTICALL3, abi: multicall3Abi, functionName: 'getEthBalance', args: [owner] } as ContractFunctionParameters,
    ...tokens.map((t) => read(t.address, 'balanceOf')),
    ...custom.flatMap((a) => [read(a, 'balanceOf'), read(a, 'symbol'), read(a, 'name'), read(a, 'decimals')]),
  ];
  const r = await client.multicall({ contracts, multicallAddress: MULTICALL3, allowFailure: true, batchSize: 0 });
  const value = (i: number) => (r[i].status === 'success' ? r[i].result : undefined);
  const native = value(0);
  if (typeof native !== 'bigint') throw new Error('Multicall3 getEthBalance failed');
  const out: TokenBalance[] = [];
  tokens.forEach((t, i) => {
    const b = value(1 + i);
    if (typeof b === 'bigint') out.push({ ...t, balance: b });
  });
  custom.forEach((address, i) => {
    const [b, symbol, name, decimals] = [0, 1, 2, 3].map((k) => value(1 + tokens.length + 4 * i + k));
    if (typeof b !== 'bigint' || typeof decimals !== 'number' || decimals > 36) return;
    const sym = typeof symbol === 'string' && symbol ? symbol.slice(0, 16) : '???';
    out.push({ address: getAddress(address), symbol: sym, name: typeof name === 'string' ? name.slice(0, 64) : sym, decimals, balance: b });
  });
  return { native, tokens: out };
}
