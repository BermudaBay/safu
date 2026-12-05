import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PRICE_DECIMALS, PRICE_ORACLE, usdValue } from '../src/index.ts';

test('usdValue: balance at an 8-decimal USD price, exact', () => {
  const usd = (n: number) => BigInt(Math.round(n * 10 ** PRICE_DECIMALS));
  assert.equal(usdValue(1_867_923_700n, 6, 99_980_000n), 186_755_011_526n); // 1867.9237 USDC at $0.9998 = $1867.55011526
  assert.equal(usdValue(10n ** 18n, 18, usd(1401.8083)), usd(1401.8083)); // 1 ETH
  assert.equal(usdValue(5n * 10n ** 17n, 18, usd(2)), usd(1)); // 0.5 at $2
  assert.equal(usdValue(0n, 18, usd(1)), 0n);
  assert.equal(usdValue(1n, 18, usd(1)), 0n, 'dust rounds down');
});

test('price oracles: Aave V3 on Ethereum and Gnosis', () => {
  assert.equal(PRICE_ORACLE[1], '0x54586bE62E3c3580375aE3723C145253060Ca0C2');
  assert.equal(PRICE_ORACLE[100], '0xeb0a051be10228213BAEb449db63719d6742F7c4');
  assert.equal(PRICE_ORACLE[10], undefined);
});
