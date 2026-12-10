# leanSPHINCS test vectors

leanVM's leanSPHINCS test vectors as JSON, which forge reads with `vm.readFile` and `vm.parseJson*`.
`LeanSphincsFixtures.sol` loads them into structs; `test/LeanSphincsFixtures.t.sol` checks them.

The scheme is `leanSPHINCS:n18:h5.5.18:k16a10w16v36T340`: a public key `PK.seed || PK.root` and a message are 36
bytes, a signature 5646 bytes. ethereum/lean-sphincs specifies the same scheme, and its reference verifier
(`lean-sphincs/src/LeanSphincs.sol`) accepts the known answer (`test/LeanSphincsVerifier.t.sol`).

## Pins

| Source | Commit | Path | Licence |
| --- | --- | --- | --- |
| [leanVM](https://github.com/leanEthereum/leanVM) pull request #1076 | `d0eafcdc75e3f71390c8ed137381cb855474ddb1` | `crates/lean_sphincs/tests/lean_sphincs/` | LICENSE-MIT and LICENSE-APACHE (no SPDX expression upstream) |

The converter refuses any input that differs from these SHA-256 pins:

| Input (under the leanVM path) | SHA-256 |
| --- | --- |
| `known_answer.hex` | `0a74b0ba492a2f158146ff23e907eccb3a83d1f8a46331f355f1d541c5fe2ad9` |
| `known_answer_rejects.hex` | `0ab03addfab46c24b4f25390f05145c27e5961a92375d0675882b3e4c138762c` |

The same files are vendored, byte for byte, in `sdk/wasm/vendor/leanvm/lean_sphincs/tests/lean_sphincs/`.

## Files

Byte strings are lowercase hex with a `0x` prefix.

| File | Source | Cases | Shape |
| --- | --- | --- | --- |
| `known_answer.json` | `known_answer.hex` | 1 | `{ seed, message, publicKey, signature }` |
| `rejects.json` | `known_answer_rejects.hex` | 21, every one rejected | `{ "cases": [{ name, publicKey, message, signature }] }` |

`known_answer.hex` holds two lines, the public key and the signature. Its seed `SK.seed[i] = (37 i + 11) mod 256` and
message `M[i] = 7 i + 3` are those of leanVM's `known_answer` test (`tests/lean_sphincs/scheme.rs`).

`known_answer_rejects.hex` holds one case a line, in upstream's order: the known answer with one bit flipped in the
public key's two values, the message, the randomizer, the first FORS secret, the last FORS path node and each layer's
counter, last chain value and last path node; then `digit_sum_{339,341}_{layer}`, the known answer with one layer's
counter the first whose codeword sums to one less or one more than the target 340, every chain opened at its digit,
so the target-sum check alone rejects them. Upstream's own test (`scheme.rs`, `known_answer_rejects`) checks both
properties; `test/LeanSphincsFixtures.t.sol` and `test/LeanSphincsSpec.t.sol` check them again here.

## Regenerate

```sh
git clone https://github.com/leanEthereum/leanVM leanVM
git -C leanVM checkout d0eafcdc75e3f71390c8ed137381cb855474ddb1
node scripts/leansphincs-fixtures.mjs leanVM
```

The output is deterministic: a regenerated file equals the committed one byte for byte.
