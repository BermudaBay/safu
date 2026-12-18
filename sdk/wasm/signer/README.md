# lean-sphincs-signer

leanSPHINCS over byte slices of checked lengths, in two parameter sets, each vendored with its `PINNED`:

| Scheme | Source | Public key | Message | Signature | Used by |
|---|---|---|---|---|---|
| `n20` | `leanSPHINCS:160-v1` of ethereum/lean-sphincs `b8baf1b`: leanVM `ae8153d` with `n20.patch` (`../vendor/leanvm`) | 40 bytes | 40 bytes | 6,772 bytes | Safu 2.0.6 owners |
| `n16` | leanVM `b813e67` (`../vendor/leanvm-b813e67`) | 32 bytes | 32 bytes | 7,740 bytes | Safu 2.0.5 owners, to sign their Safe's upgrade |

A seed (`SK.seed`, the whole secret key) is 32 bytes in both, and one seed has a key in each. A public key is
`PK.seed ‖ PK.root`. Signing is deterministic, and a signature is returned only after it verifies. An `n20` key
holds 159 bits for at most 130,687 signing requests, repeated ones included, which nothing here counts.

- The wasm that `@safu/sdk` inlines (`sdk/src/wasm/lean_sphincs_signer*`, built by `scripts/build-wasm.sh`):
  `keyGen(seed)`, `new Signer(seed)` with `publicKey()`, `sign(message)` and `free()`, and
  `verify(publicKey, message, signature)` for `n20`; `keyGenN16`, `SignerN16` and `verifyN16` for `n16`. A live
  signer holds the only copy of `SK.seed` and of `SK.prf` in wasm memory: the constructors and the key generators
  wipe the seed passed in, they and `sign` wipe the stack they used, and `free()` wipes the key. Other values derived
  while signing, such as FORS secrets, may remain in freed heap memory until the instance is discarded.
- A native CLI for forge's `vm.ffi`, for test keys only: its arguments are visible to other processes.

## CLI

Build, from `sdk/wasm`:

    cargo build --release --locked -p lean-sphincs-signer --bin lean-sphincs-signer

Usage, every argument hex with or without `0x`; `--scheme` defaults to `n20`:

    lean-sphincs-signer [--scheme n20|n16] keygen <seed32>                          0x ‖ PK.seed ‖ PK.root
    lean-sphincs-signer [--scheme n20|n16] sign <seed32> <message>                  0x ‖ the signature
    lean-sphincs-signer [--scheme n20|n16] verify <publicKey> <message> <signature> true or false

Output has no trailing newline. A malformed argument or an input of the wrong length prints the reason on stderr,
naming the argument but not its value, and exits with status 2, as does a `sign` whose signature does not verify.
From forge:

    string[] memory args = new string[](5);
    (args[0], args[1], args[2], args[3], args[4]) = (SIGNER, "--scheme", "n20", "keygen", vm.toString(seed));
    bytes memory publicKey = vm.ffi(args);

`sign` likewise returns the signature as `bytes` from `vm.ffi`.

## Tests

From `sdk/wasm`, both vendored leanVM test suites (for `n20` the known answer and its 21 reject cases, both written by
the patched crate, and the hash layout; for `n16` EthLib's vectors and the known answer) and this crate's, which check
`n20` against ethereum/lean-sphincs `da3cf13`: the keys and signatures of its Python signer's vectors
(`contracts/lean-sphincs/test/LeanSphincs.t.sol`) byte for byte, its verdicts on all 37, and the known answer of its
Lean specification (`tests/lean_spec_known_answer.hex`, from `formal/Tests/Spec.lean`):

    cargo test --release --locked
