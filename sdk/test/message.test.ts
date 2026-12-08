import assert from 'node:assert/strict';
import { test } from 'node:test';
import { concat, encodeAbiParameters, encodeFunctionData, hashMessage, hashTypedData, keccak256, stringToHex, zeroAddress } from 'viem';
import { decodeSafeTx, deployments, messageHash, parseTypedData, safeMessageHash, signMessageLibAbi } from '../src/index.ts';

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

test('decodeSafeTx: a delegatecall to SignMessageLib decodes as signMessage(hash)', () => {
  const hash = hashMessage('hello safu');
  const data = encodeFunctionData({ abi: signMessageLibAbi, functionName: 'signMessage', args: [hash] });
  const d = decodeSafeTx({ to: deployments.SignMessageLib, value: 0n, data, operation: 1, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: zeroAddress, refundReceiver: zeroAddress, nonce: 0n });
  assert.equal(d.function, 'signMessage');
  assert.equal(d.args?.[0], hash);
});

test('safeMessageHash: the CompatibilityFallbackHandler message hash for the Safe', () => {
  const safe = '0x2222222222222222222222222222222222222222';
  const hash = messageHash({ kind: 'text', text: 'hello safu' });
  const word = (types: string[], values: unknown[]) => keccak256(encodeAbiParameters(types.map((type) => ({ type })), values));
  const domain = word(['bytes32', 'uint256', 'address'], [keccak256(stringToHex('EIP712Domain(uint256 chainId,address verifyingContract)')), 100n, safe]);
  const struct = word(['bytes32', 'bytes32'], [keccak256(stringToHex('SafeMessage(bytes message)')), keccak256(encodeAbiParameters([{ type: 'bytes32' }], [hash]))]);
  assert.equal(safeMessageHash({ chainId: 100, safe, hash }), keccak256(concat(['0x1901', domain, struct])));
});
