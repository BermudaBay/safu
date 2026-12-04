/* tslint:disable */
/* eslint-disable */

/**
 * A key held in WASM memory. Construction builds the top tree once; `sign` then costs ~165 K hashes.
 */
export class LeanSphincsSigner {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * From the 32-byte seed S_0 (EthLib's keyGen). Keep the seed secret: it is the whole private key.
     */
    constructor(seed: Uint8Array | number[]);
    /**
     * pkRoot = root ‖ 0^16, the verifier's second key word.
     */
    pkRoot(): Uint8Array;
    /**
     * pkSeed = P ‖ 0^16, the verifier's first key word.
     */
    pkSeed(): Uint8Array;
    /**
     * root ‖ P (32 bytes).
     */
    publicKey(): Uint8Array;
    /**
     * The 7,740-byte signature of a 32-byte message.
     */
    sign(message: Uint8Array | number[]): Uint8Array;
}

/**
 * root ‖ P of a 32-byte seed.
 */
export function keyGen(seed: Uint8Array | number[]): Uint8Array;

/**
 * The verdict on a 32-byte public key root ‖ P, a 32-byte message and a 7,740-byte signature.
 */
export function verify(public_key: Uint8Array | number[], message: Uint8Array | number[], signature: Uint8Array | number[]): boolean;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_leansphincssigner_free: (a: number, b: number) => void;
    readonly keyGen: (a: number, b: number) => [number, number, number, number];
    readonly leansphincssigner_new: (a: number, b: number) => [number, number, number];
    readonly leansphincssigner_pkRoot: (a: number) => [number, number];
    readonly leansphincssigner_pkSeed: (a: number) => [number, number];
    readonly leansphincssigner_publicKey: (a: number) => [number, number];
    readonly leansphincssigner_sign: (a: number, b: number, c: number) => [number, number, number, number];
    readonly verify: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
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
