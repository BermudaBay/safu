import { getAddress, type Address, type PublicClient } from 'viem';
import { MULTICALL3 } from './tokens.ts';

/**
 * Aave V3's price oracle per chain (bgd-labs/aave-address-book: AaveV3Ethereum.ORACLE, AaveV3Gnosis.ORACLE): the USD
 * price of each asset its market lists, 8 decimals, from Chainlink feeds. Read on chain like everything else here, so
 * prices need no price API.
 */
export const PRICE_ORACLE: Record<number, Address> = {
  1: '0x54586bE62E3c3580375aE3723C145253060Ca0C2',
  100: '0xeb0a051be10228213BAEb449db63719d6742F7c4',
};

/** USD prices from PRICE_ORACLE carry 8 decimals. */
export const PRICE_DECIMALS = 8;

/**
 * Assets the oracle has no source for, priced as a listed twin (keys lowercase; `native` is the chain's coin): the coin
 * as its wrapped token, a pegged token as its peer on the same peg.
 */
const PRICED_AS: Record<number, Record<string, Address>> = {
  1: {
    native: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', // ETH as WETH
    '0x39b8b6385416f4ca36a20319f70d28621895279d': '0x1aBaEA1f7C830bD89Acc67eC4af516284b1bC33c', // Monerium EURe as EURC
  },
  100: {
    native: '0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d', // xDAI as WXDAI
    '0x4ecaba5870353805a9f068101a40e0f32ed605c6': '0xDDAfbb505ad214D7b80b1f830fcCc89B60fb7A83', // USDT on xDai as USDC on xDai
    '0x420ca0f9b9b604ce0fd9c18ef134c705e5fa3430': '0xcB444e90D8198415266c6a2724b7900fb12FC56E', // Monerium EURe as EURe v1
  },
};

const oracleAbi = [
  { type: 'function', name: 'getAssetPrice', stateMutability: 'view', inputs: [{ name: 'asset', type: 'address' }], outputs: [{ type: 'uint256' }] },
] as const;

/**
 * USD prices (PRICE_DECIMALS) of the chain's coin and of `tokens`, keyed `native` or by lowercase address, in one eth_call.
 * An asset the oracle cannot price is left out (its call reverts or returns 0); so is every asset on a chain without one.
 */
export async function usdPrices(client: PublicClient, chainId: number, tokens: readonly Address[]): Promise<Map<string, bigint>> {
  const oracle = PRICE_ORACLE[chainId];
  const out = new Map<string, bigint>();
  if (!oracle) return out;
  const alias = PRICED_AS[chainId] ?? {};
  const keys = [...new Set(['native', ...tokens.map((t) => t.toLowerCase())])];
  const asked = keys.map((k) => ({ key: k, asset: alias[k] ?? (k === 'native' ? undefined : getAddress(k)) })).filter((a): a is { key: string; asset: Address } => !!a.asset);
  const r = await client.multicall({
    contracts: asked.map((a) => ({ address: oracle, abi: oracleAbi, functionName: 'getAssetPrice', args: [a.asset] }) as const),
    multicallAddress: MULTICALL3,
    allowFailure: true,
    batchSize: 0,
  });
  asked.forEach((a, i) => {
    const p = r[i];
    if (p.status === 'success' && typeof p.result === 'bigint' && p.result > 0n) out.set(a.key, p.result);
  });
  return out;
}

/** `balance` (with `decimals`) at `price` (PRICE_DECIMALS), in USD with PRICE_DECIMALS: exact, for summing before display. */
export function usdValue(balance: bigint, decimals: number, price: bigint): bigint {
  return (balance * price) / 10n ** BigInt(decimals);
}
