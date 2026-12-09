/* tslint:disable */
/* eslint-disable */

/**
 * A key in wasm memory, the only copy of SK.seed and SK.prf, which `free()` wipes; values derived in signing
 * may stay.
 */
export class Signer {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The key of a 32-byte seed, the whole secret key; the seed's copy in wasm memory is wiped.
     */
    constructor(seed: Uint8Array | number[]);
    /**
     * The public key `PK.seed ‖ PK.root`.
     */
    publicKey(): Uint8Array;
    /**
     * The signature of a message, verified before it is returned.
     */
    sign(message: Uint8Array | number[]): Uint8Array;
}

/**
 * A key in wasm memory, the only copy of SK.seed and SK.prf, which `free()` wipes; values derived in signing
 * may stay.
 */
export class SignerN16 {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The key of a 32-byte seed, the whole secret key; the seed's copy in wasm memory is wiped.
     */
    constructor(seed: Uint8Array | number[]);
    /**
     * The public key `PK.seed ‖ PK.root`.
     */
    publicKey(): Uint8Array;
    /**
     * The signature of a message, verified before it is returned.
     */
    sign(message: Uint8Array | number[]): Uint8Array;
}

/**
 * The public key `PK.seed ‖ PK.root` of a 32-byte seed, leaving no copy of the seed in wasm memory.
 */
export function keyGen(seed: Uint8Array | number[]): Uint8Array;

/**
 * The public key `PK.seed ‖ PK.root` of a 32-byte seed, leaving no copy of the seed in wasm memory.
 */
export function keyGenN16(seed: Uint8Array | number[]): Uint8Array;

/**
 * Whether a signature of a message verifies under a public key; an input of any other length throws.
 */
export function verify(public_key: Uint8Array | number[], message: Uint8Array | number[], signature: Uint8Array | number[]): boolean;

/**
 * Whether a signature of a message verifies under a public key; an input of any other length throws.
 */
export function verifyN16(public_key: Uint8Array | number[], message: Uint8Array | number[], signature: Uint8Array | number[]): boolean;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_signer_free: (a: number, b: number) => void;
    readonly __wbg_signern16_free: (a: number, b: number) => void;
    readonly keyGen: (a: number, b: number) => [number, number, number, number];
    readonly keyGenN16: (a: number, b: number) => [number, number, number, number];
    readonly signer_new: (a: number, b: number) => [number, number, number];
    readonly signer_publicKey: (a: number) => [number, number];
    readonly signer_sign: (a: number, b: number, c: number) => [number, number, number, number];
    readonly signern16_new: (a: number, b: number) => [number, number, number];
    readonly signern16_publicKey: (a: number) => [number, number];
    readonly signern16_sign: (a: number, b: number, c: number) => [number, number, number, number];
    readonly verify: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly verifyN16: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
