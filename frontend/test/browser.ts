import { Worker as ThreadWorker } from 'node:worker_threads';

type Listener = (event: object) => void;

export class ModuleWorker {
  static spawned: ModuleWorker[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { error?: unknown; message: string }) => void) | null = null;
  terminated = false;
  #thread: ThreadWorker;

  constructor(url: URL) {
    const bootstrap = `import { parentPort } from 'node:worker_threads';
globalThis.self = { onmessage: null, postMessage: (message) => parentPort.postMessage(message) };
parentPort.on('message', (data) => globalThis.self.onmessage({ data }));
await import(${JSON.stringify(url.href)});`;
    this.#thread = new ThreadWorker(new URL(`data:text/javascript,${encodeURIComponent(bootstrap)}`));
    this.#thread.on('message', (data) => this.onmessage?.({ data }));
    this.#thread.on('error', (error: Error) => this.onerror?.({ error, message: error.message }));
    ModuleWorker.spawned.push(this);
  }

  postMessage(message: unknown, transfer: Transferable[] = []): void {
    this.#thread.postMessage(message, transfer as ArrayBuffer[]);
  }

  terminate(): void {
    this.terminated = true;
    void this.#thread.terminate();
  }
}

const items = new Map<string, string>();
const listeners = new Map<string, Listener[]>();

export function dispatch(type: string, event: object): void {
  for (const listener of listeners.get(type) ?? []) listener(event);
}

Object.assign(globalThis, {
  Worker: ModuleWorker,
  localStorage: {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, String(value)),
    removeItem: (key: string) => void items.delete(key),
    clear: () => items.clear(),
  },
  addEventListener: (type: string, listener: Listener) => void listeners.set(type, [...(listeners.get(type) ?? []), listener]),
});
