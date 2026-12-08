// Module worker holding one seed's current and legacy key for its life. Message [id, op, arg] -> reply [id, result, error].
import type { Hex } from 'viem';
import { initSync, LegacySigner, Signer, type Scheme } from './lean-sphincs.ts';

type Scope = { onmessage: ((e: MessageEvent) => void) | null; postMessage(message: unknown): void };
const scope = self as unknown as Scope;

initSync();
let signer: Signer | undefined;
let legacySigner: LegacySigner | undefined;

scope.onmessage = ({ data: [id, op, arg] }) => {
  try {
    let result: unknown;
    if (op === 'load') {
      if (signer || legacySigner) throw new Error('a key is loaded');
      try {
        signer = new Signer(arg);
        legacySigner = new LegacySigner(arg);
      } finally {
        (arg as Uint8Array).fill(0);
      }
      result = { publicKey: signer.publicKey, legacyPublicKey: legacySigner.publicKey };
    } else if (op === 'sign') {
      const [message, scheme] = arg as [Hex, Scheme];
      if (scheme !== 'leanvm' && scheme !== 'legacy') throw new Error(`unknown scheme ${scheme}`);
      const key = scheme === 'legacy' ? legacySigner : signer;
      if (!key) throw new Error('no key loaded');
      result = key.sign(message);
    } else throw new Error(`unknown op ${op}`);
    scope.postMessage([id, result]);
  } catch (e) {
    scope.postMessage([id, undefined, String((e as Error)?.message ?? e)]);
  }
};
