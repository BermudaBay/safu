import { bytesToHex, hexToBytes, isAddressEqual, type Address, type Hex } from 'viem';
import initWasm, { initSync as initWasmSync, keyGen as wasmKeyGen, LeanSphincsSigner, verify as wasmVerify } from './wasm/leansphincs_layered.js';
import { WASM_BASE64 } from './wasm/wasm-inline.ts';
import { keyOwners, ownerAddress } from './create.ts';
import { safeMessageHash } from './message.ts';
import { keyProofDigest } from './proof.ts';
import { ownerDigest, safeTxHash, type SafeTx } from './safe.ts';

export const SIGNATURE_LENGTH = 7740;

let ready: Promise<void> | undefined;
let loaded = false;

function wasmBytes(): Uint8Array<ArrayBuffer> {
  const s = atob(WASM_BASE64);
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  return b;
}

/** Instantiates the inlined wasm once (browser main thread, service worker, Node). */
export function init(): Promise<void> {
  ready ??= initWasm({ module_or_path: wasmBytes() }).then(() => { loaded = true; });
  return ready;
}

/** Synchronous init for Node, workers and service workers. */
export function initSync(): void {
  if (!loaded) initWasmSync({ module: wasmBytes() });
  loaded = true;
  ready ??= Promise.resolve();
}

function need(): void {
  if (!loaded) throw new Error('leansphincs: call init() or initSync() first');
}

function bytes(x: Uint8Array | Hex, len: number, what: string): Uint8Array {
  const b = typeof x === 'string' ? hexToBytes(x) : x;
  if (b.length !== len) throw new TypeError(`${what}: expected ${len} bytes, got ${b.length}`);
  return b;
}

/** A leanSPHINCS key in wasm memory (Node, MV3 service worker). The seed is the whole private key. */
export class Signer {
  #inner: LeanSphincsSigner | undefined;
  readonly publicKey: Hex;

  constructor(seed: Uint8Array) {
    need();
    this.#inner = new LeanSphincsSigner(bytes(seed, 32, 'seed'));
    this.publicKey = bytesToHex(this.#inner.publicKey());
  }

  /** The 7,740-byte signature of a 32-byte message (deterministic, self-verified by the crate). */
  sign(message: Hex): Hex {
    if (!this.#inner) throw new Error('leansphincs: signer disposed');
    return bytesToHex(this.#inner.sign(bytes(message, 32, 'message')));
  }

  /** Frees the key (the crate zeroizes the seed on drop). */
  dispose(): void {
    this.#inner?.free();
    this.#inner = undefined;
  }
}

/** root ‖ P of a seed. */
export function keyGen(seed: Uint8Array): Hex {
  need();
  return bytesToHex(wasmKeyGen(bytes(seed, 32, 'seed')));
}

/** Off-chain verification, the same verdict as LeanSphincsLayeredAsm.verify. */
export function verify(publicKey: Hex, message: Hex, signature: Hex): boolean {
  need();
  const sig = hexToBytes(signature);
  if (sig.length !== SIGNATURE_LENGTH) return false;
  return wasmVerify(bytes(publicKey, 32, 'publicKey'), bytes(message, 32, 'message'), sig);
}

/** A PQ owner for scripts and tests: signs Safe txs and its KeyProof. */
export class LocalSigner {
  #signer: Signer;
  readonly publicKey: Hex;
  readonly owner: Address;

  constructor(seed: Uint8Array) {
    this.#signer = new Signer(seed);
    this.publicKey = this.#signer.publicKey;
    this.owner = ownerAddress(this.publicKey);
  }

  static async create(seed: Uint8Array): Promise<LocalSigner> {
    await init();
    return new LocalSigner(seed);
  }

  /** `owner`: the key's owner in the Safe, by default its current one (a Safe on an earlier deployment keeps an earlier one). */
  signSafeTx({ chainId, safe, tx, owner = this.owner }: { chainId: number; safe: Address; tx: SafeTx; owner?: Address }): { owner: Address; signature: Hex } {
    return { owner, signature: this.#signer.sign(ownerDigest(this.#own(owner), safeTxHash({ chainId, safe, tx }))) };
  }

  signSafeMessage({ chainId, safe, hash, owner = this.owner }: { chainId: number; safe: Address; hash: Hex; owner?: Address }): { owner: Address; signature: Hex } {
    return { owner, signature: this.#signer.sign(ownerDigest(this.#own(owner), safeMessageHash({ chainId, safe, hash }))) };
  }

  #own(owner: Address): Address {
    if (!keyOwners(this.publicKey).some((o) => isAddressEqual(o, owner))) throw new Error(`${owner} is not an owner of this key`);
    return owner;
  }

  keyProof(): Hex {
    return this.#signer.sign(keyProofDigest(this.publicKey));
  }

  dispose(): void {
    this.#signer.dispose();
  }
}
