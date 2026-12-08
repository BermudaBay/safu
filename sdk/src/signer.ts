import { hashTypedData, type Address, type Hex } from 'viem';
import { ownerAddress } from './create.ts';
import { init, Signer, verify } from './lean-sphincs.ts';
import { safeMessageHash } from './message.ts';
import { keyProofTypedData } from './proof.ts';
import { ownerDigest, safeTxHash, type SafeTx } from './safe.ts';

/** A PQ owner for scripts and tests: one seed's key, signing as its SafuOwner. */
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

  signSafeTx({ chainId, safe, tx }: { chainId: number; safe: Address; tx: SafeTx }): { owner: Address; signature: Hex } {
    return { owner: this.owner, signature: this.#sign(safeTxHash({ chainId, safe, tx })) };
  }

  signSafeMessage({ chainId, safe, hash }: { chainId: number; safe: Address; hash: Hex }): { owner: Address; signature: Hex } {
    return { owner: this.owner, signature: this.#sign(safeMessageHash({ chainId, safe, hash })) };
  }

  /** The key's KeyProof. */
  keyProof(): Hex {
    return this.#sign(hashTypedData(keyProofTypedData(this.publicKey)));
  }

  /** Frees the key. */
  dispose(): void {
    this.#signer.dispose();
  }

  #sign(hash: Hex): Hex {
    const digest = ownerDigest(this.owner, hash);
    const signature = this.#signer.sign(digest);
    if (!verify(this.publicKey, digest, signature)) throw new Error('signature self-check failed');
    return signature;
  }
}
