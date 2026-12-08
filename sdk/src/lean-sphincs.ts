import { bytesToHex, hexToBytes, type Hex } from 'viem';
import { initSync as instantiate, keyGen as wasmKeyGen, Signer as WasmSigner, verify as wasmVerify } from './wasm/lean_sphincs_signer.js';
import { WASM_BASE64 } from './wasm/lean_sphincs_signer_inline.ts';

/** The length of a leanSPHINCS signature in bytes. */
export const SIGNATURE_LENGTH = 7740;

let ready: Promise<void> | undefined;
let loaded = false;

function wasmBytes(): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(WASM_BASE64), (c) => c.charCodeAt(0));
}

/** Compiles the inlined wasm asynchronously, then instantiates it unless initSync() has (browser main thread, service worker, Node). */
export function init(): Promise<void> {
  ready ??= WebAssembly.compile(wasmBytes()).then((module) => {
    if (!loaded) instantiate({ module });
    loaded = true;
  });
  return ready;
}

/** Synchronous init for Node, workers and service workers. */
export function initSync(): void {
  if (!loaded) instantiate({ module: wasmBytes() });
  loaded = true;
  ready ??= Promise.resolve();
}

function assertInitialized(): void {
  if (!loaded) throw new Error('lean-sphincs: call init() or initSync() first');
}

/** A leanSPHINCS key as leanVM b813e67 implements it, in wasm memory, made from a 32-byte seed, the whole secret key. */
export class Signer {
  #inner: WasmSigner | undefined;
  readonly publicKey: Hex;

  constructor(seed: Uint8Array) {
    assertInitialized();
    this.#inner = new WasmSigner(seed);
    this.publicKey = bytesToHex(this.#inner.publicKey());
  }

  /** The deterministic 7,740-byte signature of a 32-byte message, verified by the wasm before it is returned. */
  sign(message: Hex): Hex {
    if (!this.#inner) throw new Error('lean-sphincs: signer disposed');
    return bytesToHex(this.#inner.sign(hexToBytes(message)));
  }

  /** Frees the key, wiping its seed from wasm memory; the signer counts as disposed even if the wasm throws. */
  dispose(): void {
    const inner = this.#inner;
    this.#inner = undefined;
    inner?.free();
  }
}

/** The 32-byte public key PK.seed ‖ PK.root of a 32-byte seed. */
export function keyGen(seed: Uint8Array): Hex {
  assertInitialized();
  return bytesToHex(wasmKeyGen(seed));
}

/** Off-chain verification, the verdict of LeanSphincsVerifier.verify: false for a signature of any length but 7,740 bytes. */
export function verify(publicKey: Hex, message: Hex, signature: Hex): boolean {
  assertInitialized();
  const sig = hexToBytes(signature);
  if (sig.length !== SIGNATURE_LENGTH) return false;
  return wasmVerify(hexToBytes(publicKey), hexToBytes(message), sig);
}
