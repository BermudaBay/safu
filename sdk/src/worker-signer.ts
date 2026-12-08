import type { Hex } from 'viem';

/** Browser main thread: one seed's key lives in a module worker, so keygen and signing never block the UI. */
export class WorkerSigner {
  #worker: Worker;
  #n = 0;
  #pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  #terminated = false;
  #publicKey: Hex = '0x';

  /** Spawns the worker and loads a copy of `seed`, which the worker wipes; a failed load terminates the worker. */
  static async create(seed: Uint8Array): Promise<WorkerSigner> {
    const s = new WorkerSigner(new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }));
    const copy = Uint8Array.from(seed);
    try {
      s.#publicKey = ((await s.#call('load', copy, [copy.buffer])) as { publicKey: Hex }).publicKey;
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

  /** The public key, PK.seed ‖ PK.root. */
  get publicKey(): Hex {
    return this.#publicKey;
  }

  #call(op: string, arg: unknown, transfer: Transferable[] = []): Promise<unknown> {
    if (this.#terminated) return Promise.reject(new Error('worker signer terminated'));
    const id = ++this.#n;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#worker.postMessage([id, op, arg], transfer);
    });
  }

  /** The 7,740-byte signature of a 32-byte message. */
  sign(message: Hex): Promise<Hex> {
    return this.#call('sign', message) as Promise<Hex>;
  }

  /** Kills the worker and its whole wasm memory, key and signing values included; pending and later calls reject. */
  terminate(): void {
    this.#worker.terminate();
    this.#terminated = true;
    for (const p of this.#pending.values()) p.reject(new Error('worker signer terminated'));
    this.#pending.clear();
  }
}
