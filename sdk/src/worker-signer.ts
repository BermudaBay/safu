import type { Hex } from 'viem';

/** Browser main thread: the key lives in a module worker, so keygen and signing never block the UI. */
export class WorkerSigner {
  #worker: Worker;
  #n = 0;
  #pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  publicKey: Hex = '0x';

  /** Spawns the worker and loads a copy of `seed`, which the worker wipes. */
  static async create(seed: Uint8Array): Promise<WorkerSigner> {
    const s = new WorkerSigner(new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }));
    const copy = Uint8Array.from(seed);
    s.publicKey = (await s.#call('load', copy, [copy.buffer])) as Hex;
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

  #call(op: string, arg: unknown, transfer: Transferable[] = []): Promise<unknown> {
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

  /** Kills the worker and the wasm memory that held the key. */
  terminate(): void {
    this.#worker.terminate();
  }
}
