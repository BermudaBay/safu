// Module worker holding one seed's key for its life. Message [id, op, arg] -> reply [id, result, error].
import { initSync, Signer } from './lean-sphincs.ts';

type Scope = { onmessage: ((e: MessageEvent) => void) | null; postMessage(message: unknown): void };
const scope = self as unknown as Scope;

initSync();
let signer: Signer | undefined;

scope.onmessage = ({ data: [id, op, arg] }) => {
  try {
    let result: unknown;
    if (op === 'load') {
      if (signer) throw new Error('a key is loaded');
      try {
        signer = new Signer(arg);
      } finally {
        (arg as Uint8Array).fill(0);
      }
      result = { publicKey: signer.publicKey };
    } else if (op === 'sign') {
      if (!signer) throw new Error('no key loaded');
      result = signer.sign(arg);
    } else throw new Error(`unknown op ${op}`);
    scope.postMessage([id, result]);
  } catch (e) {
    scope.postMessage([id, undefined, String((e as Error)?.message ?? e)]);
  }
};
