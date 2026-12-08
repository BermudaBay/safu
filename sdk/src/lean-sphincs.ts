import { bytesToHex, hexToBytes, type Hex } from 'viem';
import type { earlierDeployments, safuScheme } from './deployments.ts';
import { initSync as instantiateLegacy, keyGen as legacyWasmKeyGen, LeanSphincsSigner as LegacyWasmSigner, verify as legacyWasmVerify } from './wasm/leansphincs_layered.js';
import { initSync as instantiate, keyGen as wasmKeyGen, Signer as WasmSigner, verify as wasmVerify } from './wasm/lean_sphincs_signer.js';
import { WASM_BASE64 } from './wasm/lean_sphincs_signer_inline.ts';
import { WASM_BASE64 as LEGACY_WASM_BASE64 } from './wasm/wasm-inline.ts';

/** The scheme of a SafuOwner's key: 'leanvm' for Safu 2.0.5 owners, 'legacy' for the owners of every earlier deployment. */
export type Scheme = typeof safuScheme | (typeof earlierDeployments)[number]['scheme'];

/** The length of a leanSPHINCS signature in bytes, in either scheme. */
export const SIGNATURE_LENGTH = 7740;

let ready: Promise<void> | undefined;
let loaded = false;

function wasmBytes(base64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

/** Compiles both schemes' inlined wasm asynchronously, then instantiates it unless initSync() has (browser main thread, service worker, Node). */
export function init(): Promise<void> {
  ready ??= Promise.all([WebAssembly.compile(wasmBytes(WASM_BASE64)), WebAssembly.compile(wasmBytes(LEGACY_WASM_BASE64))]).then(([module, legacyModule]) => {
    if (!loaded) {
      instantiate({ module });
      instantiateLegacy({ module: legacyModule });
    }
    loaded = true;
  });
  return ready;
}

/** Synchronous init of both schemes for Node, workers and service workers. */
export function initSync(): void {
  if (!loaded) {
    instantiate({ module: wasmBytes(WASM_BASE64) });
    instantiateLegacy({ module: wasmBytes(LEGACY_WASM_BASE64) });
  }
  loaded = true;
  ready ??= Promise.resolve();
}

function assertInitialized(): void {
  if (!loaded) throw new Error('lean-sphincs: call init() or initSync() first');
}

type WasmKey = { publicKey(): Uint8Array; sign(message: Uint8Array): Uint8Array; free(): void };

/** A key in wasm memory, made from a 32-byte seed, the whole secret key. */
abstract class WasmKeySigner {
  #inner: WasmKey | undefined;
  readonly publicKey: Hex;

  protected constructor(inner: WasmKey) {
    this.#inner = inner;
    this.publicKey = bytesToHex(inner.publicKey());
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

/** A key of the current scheme, leanSPHINCS as leanVM b813e67 implements it (the owners of Safu 2.0.5). */
export class Signer extends WasmKeySigner {
  constructor(seed: Uint8Array) {
    assertInitialized();
    super(new WasmSigner(seed));
  }
}

/** A key of the legacy scheme, EthLib's leanSPHINCS (the owners of Safu 2.0.4 and every earlier deployment). */
export class LegacySigner extends WasmKeySigner {
  constructor(seed: Uint8Array) {
    assertInitialized();
    super(new LegacyWasmSigner(seed));
  }
}

/** The 32-byte public key PK.seed ‖ PK.root of a 32-byte seed. */
export function keyGen(seed: Uint8Array): Hex {
  assertInitialized();
  return bytesToHex(wasmKeyGen(seed));
}

/** The legacy 32-byte public key root ‖ P of a 32-byte seed. */
export function legacyKeyGen(seed: Uint8Array): Hex {
  assertInitialized();
  return bytesToHex(legacyWasmKeyGen(seed));
}

/** Off-chain verification, the verdict of LeanSphincsVerifier.verify: false for a signature of any length but 7,740 bytes. */
export function verify(publicKey: Hex, message: Hex, signature: Hex): boolean {
  assertInitialized();
  const sig = hexToBytes(signature);
  if (sig.length !== SIGNATURE_LENGTH) return false;
  return wasmVerify(hexToBytes(publicKey), hexToBytes(message), sig);
}

/** Off-chain verification, the verdict of Safu 2.0.4's LeanSphincsLayeredAsm.verify: false for a signature of any length but 7,740 bytes. */
export function legacyVerify(publicKey: Hex, message: Hex, signature: Hex): boolean {
  assertInitialized();
  const sig = hexToBytes(signature);
  if (sig.length !== SIGNATURE_LENGTH) return false;
  return legacyWasmVerify(hexToBytes(publicKey), hexToBytes(message), sig);
}

/** The verdict of `scheme`'s verify. */
export function verifyWith(scheme: Scheme, publicKey: Hex, message: Hex, signature: Hex): boolean {
  return scheme === 'legacy' ? legacyVerify(publicKey, message, signature) : verify(publicKey, message, signature);
}
