import { bytesToHex, hexToBytes, pad, size, slice, type Hex } from 'viem';
import type { earlierDeployments, safuScheme } from './deployments.ts';
import {
  initSync as instantiate, keyGen as wasmKeyGen, keyGenN16 as wasmKeyGenN16, Signer as WasmSigner, SignerN16 as WasmSignerN16,
  verify as wasmVerify, verifyN16 as wasmVerifyN16,
} from './wasm/lean_sphincs_signer.js';
import { WASM_BASE64 } from './wasm/lean_sphincs_signer_inline.ts';

/**
 * A SafuOwner's leanSPHINCS parameter set: 'n18' (leanSPHINCS:n18:h5.5.18:k16a10w16v36T340, as leanVM pull request
 * #1076 and ethereum/lean-sphincs specify it: about 143-bit security for at most SIGNATURE_LIMIT signatures a key) for
 * Safu 2.0.6 owners, 'n16' (leanVM b813e67, 127-bit) for the owners of Safu 2.0.5, an earlier deployment.
 */
export type Scheme = typeof safuScheme | (typeof earlierDeployments)[number]['scheme'];

/** The byte lengths of each scheme's public key (PK.seed ‖ PK.root), message and signature. */
export const SCHEMES = {
  n18: { publicKeyLength: 36, messageLength: 36, signatureLength: 5646 },
  n16: { publicKeyLength: 32, messageLength: 32, signatureLength: 7740 },
} as const satisfies Record<Scheme, { publicKeyLength: number; messageLength: number; signatureLength: number }>;

/** The length of a signature of the current scheme, n18. */
export const SIGNATURE_LENGTH = SCHEMES.n18.signatureLength;

/**
 * The most signatures an n18 key may make: its security claim (143-bit SUF-CMA) holds up to 340,000, and weakens past
 * it. Nothing counts them, the signer included.
 */
export const SIGNATURE_LIMIT = 340_000;

/**
 * The arguments of Safu 2.0.6's LeanSphincsVerifier.verify(P, root, m0, m1, sig) for an n18 public key PK.seed ‖ PK.root
 * and 36-byte message: each key half and the message's last 4 bytes at the start of a zeroed word, as SafuOwner passes
 * them. Throws for a key or message of any other length.
 */
export function verifierArgs(publicKey: Hex, message: Hex, signature: Hex): readonly [Hex, Hex, Hex, Hex, Hex] {
  const { publicKeyLength, messageLength } = SCHEMES.n18;
  if (size(publicKey) !== publicKeyLength || size(message) !== messageLength) {
    throw new Error(`lean-sphincs: expected a ${publicKeyLength}-byte public key and a ${messageLength}-byte message`);
  }
  const half = publicKeyLength / 2;
  const word = (part: Hex) => pad(part, { dir: 'right', size: 32 });
  return [word(slice(publicKey, 0, half)), word(slice(publicKey, half)), slice(message, 0, 32), word(slice(message, 32)), signature];
}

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

type WasmKey = { publicKey(): Uint8Array; sign(message: Uint8Array): Uint8Array; free(): void };

/** A key in wasm memory, made from a 32-byte seed, the whole secret key. */
abstract class WasmKeySigner {
  #inner: WasmKey | undefined;
  readonly publicKey: Hex;

  protected constructor(inner: WasmKey) {
    this.#inner = inner;
    this.publicKey = bytesToHex(inner.publicKey());
  }

  /** The deterministic signature of a message of the scheme's length, verified by the wasm before it is returned. */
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

/** A key of the current scheme, n18: 36-byte public key and message, 5,646-byte signature (Safu 2.0.6 owners). */
export class Signer extends WasmKeySigner {
  constructor(seed: Uint8Array) {
    assertInitialized();
    super(new WasmSigner(seed));
  }
}

/** A key of scheme n16: 32-byte public key and message, 7,740-byte signature (Safu 2.0.5 owners). */
export class SignerN16 extends WasmKeySigner {
  constructor(seed: Uint8Array) {
    assertInitialized();
    super(new WasmSignerN16(seed));
  }
}

/** The 36-byte n18 public key PK.seed ‖ PK.root of a 32-byte seed. */
export function keyGen(seed: Uint8Array): Hex {
  assertInitialized();
  return bytesToHex(wasmKeyGen(seed));
}

/** The 32-byte n16 public key PK.seed ‖ PK.root of a 32-byte seed. */
export function keyGenN16(seed: Uint8Array): Hex {
  assertInitialized();
  return bytesToHex(wasmKeyGenN16(seed));
}

/** The verdict of `scheme`'s verifier contract: false for a public key, message or signature of any other length. */
export function verifyWith(scheme: Scheme, publicKey: Hex, message: Hex, signature: Hex): boolean {
  assertInitialized();
  const lengths = SCHEMES[scheme];
  const [pk, msg, sig] = [hexToBytes(publicKey), hexToBytes(message), hexToBytes(signature)];
  if (pk.length !== lengths.publicKeyLength || msg.length !== lengths.messageLength || sig.length !== lengths.signatureLength) return false;
  return (scheme === 'n16' ? wasmVerifyN16 : wasmVerify)(pk, msg, sig);
}

/** Off-chain verification of an n18 signature, the verdict of Safu 2.0.6's LeanSphincsVerifier.verify. */
export function verify(publicKey: Hex, message: Hex, signature: Hex): boolean {
  return verifyWith('n18', publicKey, message, signature);
}

/** Off-chain verification of an n16 signature, the verdict of Safu 2.0.5's LeanSphincsVerifier.verify. */
export function verifyN16(publicKey: Hex, message: Hex, signature: Hex): boolean {
  return verifyWith('n16', publicKey, message, signature);
}
