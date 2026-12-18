# leanSPHINCS test vectors

The leanSPHINCS test vectors of Safu's n20 signer as JSON, which forge reads with `vm.readFile` and `vm.parseJson*`.
`LeanSphincsFixtures.sol` loads them into structs; `test/LeanSphincsFixtures.t.sol` checks them.

The scheme is `leanSPHINCS:160-v1` of ethereum/lean-sphincs: a public key `PK.seed || PK.root` and a message are 40
bytes, a signature 6772 bytes. Its verifier, which Safu deploys (`lean-sphincs/bytecode/leansphincs_initcode.hex`),
accepts the known answer (`test/LeanSphincsVerifier.t.sol`).

## Source

| Source | Path | Licence |
| --- | --- | --- |
| Safu's n20 signer: leanVM's `lean_sphincs` with `signing-key.patch` and `n20.patch` (`sdk/wasm/vendor/leanvm/PINNED`) | `sdk/wasm/vendor/leanvm/lean_sphincs/tests/lean_sphincs/` | LICENSE-MIT and LICENSE-APACHE (no SPDX expression upstream) |

leanVM implements only the n = 18 set, so the patched crate's `write_known_answers` test writes these files, not
leanVM. The signer's tests (`sdk/wasm/signer/tests/signer.rs`) check that crate against ethereum/lean-sphincs: the
keys and signatures of upstream's Python vectors byte for byte, its verdict on all of them, and the known answer of
`formal/Tests/Spec.lean`.

The converter refuses any input that differs from these SHA-256 pins:

| Input (under the path above) | SHA-256 |
| --- | --- |
| `known_answer.hex` | `36de3fc35da014653adf9b31152243c7a0dabe196dcc70dacf3cbe67e3893b3a` |
| `known_answer_rejects.hex` | `f8a787435bfbe20b252699babeb5f7d7b42491e3306552e96cc5e0b08161b1e6` |

## Files

Byte strings are lowercase hex with a `0x` prefix.

| File | Source | Cases | Shape |
| --- | --- | --- | --- |
| `known_answer.json` | `known_answer.hex` | 1 | `{ seed, message, publicKey, signature }` |
| `rejects.json` | `known_answer_rejects.hex` | 21, every one rejected | `{ "cases": [{ name, publicKey, message, signature }] }` |

`known_answer.hex` holds two lines, the public key and the signature. Its seed `SK.seed[i] = (37 i + 11) mod 256` and
message `M[i] = 7 i + 3` are those of the crate's `known_answer` test (`tests/lean_sphincs/scheme.rs`).

`known_answer_rejects.hex` holds one case a line, in the crate's order: the known answer with one bit flipped in the
public key's two values, the message, the randomizer, the first FORS secret, the last FORS path node and each layer's
counter, last chain value and last path node; then `digit_sum_{374,376}_{layer}`, the known answer with one layer's
counter the first whose codeword sums to one less or one more than the target 375, every chain opened at its digit,
so the target-sum check alone rejects them. The crate's own test (`src/scheme.rs`, `known_answer_rejects`) checks
both properties; `test/LeanSphincsFixtures.t.sol` and `test/LeanSphincsSpec.t.sol` check them again here.

## Regenerate

From the repository's root:

```sh
(cd sdk/wasm && cargo test --release --locked -p lean_sphincs --lib -- --ignored write_known_answers)
node scripts/leansphincs-fixtures.mjs
```

Both steps are deterministic: a regenerated file equals the committed one byte for byte.
