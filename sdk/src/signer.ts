import { hashTypedData, type Address, type Hex } from 'viem';
import type { Registration } from './api.ts';
import { ownerAddress, ownerKey } from './create.ts';
import { init, Signer, SignerN16, verifyWith } from './lean-sphincs.ts';
import { safeMessageHash } from './message.ts';
import { registrationHash } from './migrate.ts';
import { keyProofTypedData } from './proof.ts';
import { ownerDigest, safeTxHash, type SafeTx } from './safe.ts';

/** A PQ owner for scripts and tests: one seed's n18 and n16 key, each signing as the owners of its scheme. */
export class LocalSigner {
  #signer: Signer;
  #signerN16: SignerN16;
  readonly publicKey: Hex;
  readonly legacyPublicKey: Hex;
  readonly owner: Address;

  constructor(seed: Uint8Array) {
    this.#signer = new Signer(seed);
    try {
      this.#signerN16 = new SignerN16(seed);
    } catch (e) {
      this.#signer.dispose();
      throw e;
    }
    this.publicKey = this.#signer.publicKey;
    this.legacyPublicKey = this.#signerN16.publicKey;
    this.owner = ownerAddress(this.publicKey);
  }

  static async create(seed: Uint8Array): Promise<LocalSigner> {
    await init();
    return new LocalSigner(seed);
  }

  /** `owner`: the key's owner in the Safe, by default its current one (a Safu 2.0.5 Safe keeps the n16 key's owner). */
  signSafeTx({ chainId, safe, tx, owner = this.owner }: { chainId: number; safe: Address; tx: SafeTx; owner?: Address }): { owner: Address; signature: Hex } {
    return { owner, signature: this.#signAs(owner, safeTxHash({ chainId, safe, tx })) };
  }

  /** `owner`: as for signSafeTx. */
  signSafeMessage({ chainId, safe, hash, owner = this.owner }: { chainId: number; safe: Address; hash: Hex; owner?: Address }): { owner: Address; signature: Hex } {
    return { owner, signature: this.#signAs(owner, safeMessageHash({ chainId, safe, hash })) };
  }

  /** Registers the n18 key for `safe`, signed as `owner`, the seed's owner in it (ERC-1271 of that SafuOwner). */
  signRegistration({ chainId, safe, owner }: { chainId: number; safe: Address; owner: Address }): Registration {
    const publicKey = this.publicKey;
    return { safe, publicKey, signer: owner, signature: this.#signAs(owner, registrationHash({ chainId, safe, publicKey })) };
  }

  /** The n18 key's KeyProof. */
  keyProof(): Hex {
    return this.#signAs(this.owner, hashTypedData(keyProofTypedData(this.publicKey)));
  }

  /** Frees both keys. */
  dispose(): void {
    try {
      this.#signer.dispose();
    } finally {
      this.#signerN16.dispose();
    }
  }

  #signAs(owner: Address, hash: Hex): Hex {
    const key = ownerKey(owner, this);
    if (!key) throw new Error(`${owner} is not an owner of this key`);
    const digest = ownerDigest(owner, hash, key.scheme);
    const signature = (key.scheme === 'n16' ? this.#signerN16 : this.#signer).sign(digest);
    if (!verifyWith(key.scheme, key.publicKey, digest, signature)) throw new Error('signature self-check failed');
    return signature;
  }
}
