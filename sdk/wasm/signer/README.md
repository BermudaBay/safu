# lean-sphincs-signer

leanSPHINCS as leanVM b813e67 implements it (`../vendor/leanvm`, see its `PINNED`), over byte slices of checked
lengths. A seed (`SK.seed`, the whole secret key), a message and a public key (`PK.seed ‖ PK.root`) are 32 bytes, a
signature 7,740 bytes. Signing is deterministic, and a signature is returned only after it verifies.

- The wasm that `@safu/sdk` inlines (`sdk/src/wasm/lean_sphincs_signer*`, built by `scripts/build-wasm.sh`):
  `keyGen(seed)`, `new Signer(seed)` with `publicKey()`, `sign(message)` and `free()`, and
  `verify(publicKey, message, signature)`. A live `Signer` holds the only copy of `SK.seed` and of `SK.prf` in wasm
  memory: `new Signer` and `keyGen` wipe the seed passed in, they and `sign` wipe the stack they used, and `free()`
  wipes the key. Other values derived while signing, such as FORS secrets, may remain in freed heap memory until the
  instance is discarded.
- A native CLI for forge's `vm.ffi`, for test keys only: its arguments are visible to other processes.

## CLI

Build, from `sdk/wasm`:

    cargo build --release --locked -p lean-sphincs-signer --bin lean-sphincs-signer

Usage, every argument hex with or without `0x`:

    lean-sphincs-signer keygen <seed32>                                     0x ‖ PK.seed ‖ PK.root
    lean-sphincs-signer sign <seed32> <message32>                           0x ‖ the 7,740-byte signature
    lean-sphincs-signer verify <publicKey32> <message32> <signature7740>    true or false

Output has no trailing newline. A malformed argument or an input of the wrong length prints the reason on stderr,
naming the argument but not its value, and exits with status 2, as does a `sign` whose signature does not verify.
From forge:

    string[] memory args = new string[](3);
    (args[0], args[1], args[2]) = (SIGNER, "keygen", vm.toString(seed));
    bytes32 publicKey = bytes32(vm.ffi(args));

`sign` likewise returns the signature as `bytes` from `vm.ffi`.

## Tests

From `sdk/wasm`, the vendored leanVM tests (EthLib's vectors, the known answer) and this crate's:

    cargo test --release --locked
