import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hashMessage, hashTypedData, zeroAddress } from 'viem';
import { decodeSafeTx, deployments, messageHash, parseTypedData, signMessageCall } from '../src/index.ts';

const typed = {
  domain: { name: 'Example', version: '1', chainId: 1, verifyingContract: '0x52908400098527886E0F7030069857D2E4169EE7' },
  types: { Mail: [{ name: 'contents', type: 'string' }] },
  primaryType: 'Mail',
  message: { contents: 'hello' },
} as const;

test('messageHash: EIP-191 for text, EIP-712 for typed data', () => {
  assert.equal(messageHash({ kind: 'text', text: 'hello safu' }), hashMessage('hello safu'));
  assert.equal(messageHash({ kind: 'typed', typedData: typed }), hashTypedData(typed));
});

test('parseTypedData: typed JSON parses, text and other JSON do not, broken typed data throws', () => {
  assert.equal(hashTypedData(parseTypedData(JSON.stringify(typed))!), hashTypedData(typed));
  assert.equal(parseTypedData('just text'), undefined);
  assert.equal(parseTypedData('{"a":1}'), undefined);
  assert.throws(() => parseTypedData(JSON.stringify({ ...typed, primaryType: 'Nope' })));
});

test('signMessageCall: a delegatecall to SignMessageLib that decodes as signMessage(hash)', () => {
  const hash = hashMessage('hello safu');
  const call = signMessageCall(hash);
  assert.equal(call.to, deployments.SignMessageLib);
  assert.equal(call.operation, 1);
  assert.equal(call.value, 0n);
  const d = decodeSafeTx({ ...call, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: zeroAddress, refundReceiver: zeroAddress, nonce: 0n });
  assert.equal(d.function, 'signMessage');
  assert.equal(d.args?.[0], hash);
});
