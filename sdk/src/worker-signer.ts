import type { Hex } from 'viem';
import type { AccountKeys } from './keys.ts';
import type { Scheme } from './lean-sphincs.ts';

/** Browser main thread: one seed's keys live in a module worker, so keygen and signing never block the UI. */
export class WorkerSigner {
  #worker: Worker;
  #n = 0;
  #pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  #terminated = false;
  #keys: AccountKeys = { publicKey: '0x', legacyPublicKey: '0x' };

  /** Spawns the worker and loads a copy of `seed`, which the worker wipes; a failed load terminates the worker. */
  static async create(seed: Uint8Array): Promise<WorkerSigner> {
    const s = new WorkerSigner(new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }));
    const copy = Uint8Array.from(seed);
    try {
      s.#keys = (await s.#call('load', copy, [copy.buffer])) as AccountKeys;
    } catch (e) {
      s.terminate();
      throw e;
    }
    return s;
  }

  private constructor(worker: Worker) {
    this.#worker = worker;
    worker.onmessage = ({ data: [id, result, error] }) => {
      const p = this.#pending.get(id);
      this.#pending.delete(id);
      if (error === undefined) p?.resolve(result);
      else p?.reject(new Error(error));
    };
    worker.onerror = (e) => {
      for (const p of this.#pending.values()) p.reject(e.error ?? new Error(e.message));
      this.#pending.clear();
    };
  }

  /** The n18 key, PK.seed ‖ PK.root (36 bytes). */
  get publicKey(): Hex {
    return this.#keys.publicKey;
  }

  /** The n16 key of Safu 2.0.5 owners, PK.seed ‖ PK.root (32 bytes). */
  get legacyPublicKey(): Hex {
    return this.#keys.legacyPublicKey;
  }

  #call(op: string, arg: unknown, transfer: Transferable[] = []): Promise<unknown> {
    if (this.#terminated) return Promise.reject(new Error('worker signer terminated'));
    const id = ++this.#n;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#worker.postMessage([id, op, arg], transfer);
    });
  }

  /** The signature by the key of `scheme`: 5,646 bytes of a 36-byte message (n18), 7,740 bytes of a 32-byte one (n16). */
  sign(message: Hex, scheme: Scheme): Promise<Hex> {
    return this.#call('sign', [message, scheme]) as Promise<Hex>;
  }

  /** Kills the worker and its whole wasm memory, keys and signing values included; pending and later calls reject. */
  terminate(): void {
    this.#worker.terminate();
    this.#terminated = true;
    for (const p of this.#pending.values()) p.reject(new Error('worker signer terminated'));
    this.#pending.clear();
  }
}
