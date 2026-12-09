// Module worker holding one seed's n18 and n16 key for its life. Message [id, op, arg] -> reply [id, result, error].
import type { Hex } from 'viem';
import { initSync, Signer, SignerN16, type Scheme } from './lean-sphincs.ts';

type Scope = { onmessage: ((e: MessageEvent) => void) | null; postMessage(message: unknown): void };
const scope = self as unknown as Scope;

initSync();
let signer: Signer | undefined;
let signerN16: SignerN16 | undefined;

scope.onmessage = ({ data: [id, op, arg] }) => {
  try {
    let result: unknown;
    if (op === 'load') {
      if (signer || signerN16) throw new Error('a key is loaded');
      try {
        signer = new Signer(arg);
        signerN16 = new SignerN16(arg);
      } finally {
        (arg as Uint8Array).fill(0);
      }
      result = { publicKey: signer.publicKey, legacyPublicKey: signerN16.publicKey };
    } else if (op === 'sign') {
      const [message, scheme] = arg as [Hex, Scheme];
      if (scheme !== 'n18' && scheme !== 'n16') throw new Error(`unknown scheme ${scheme}`);
      const key = scheme === 'n16' ? signerN16 : signer;
      if (!key) throw new Error('no key loaded');
      result = key.sign(message);
    } else throw new Error(`unknown op ${op}`);
    scope.postMessage([id, result]);
  } catch (e) {
    scope.postMessage([id, undefined, String((e as Error)?.message ?? e)]);
  }
};
