# leanSPHINCS test vectors

leanVM's leanSPHINCS test vectors as JSON, which forge reads with `vm.readFile` and `vm.parseJson*`.
`LeanSphincsFixtures.sol` loads them into structs; `test/LeanSphincsFixtures.t.sol` checks them.

The scheme is `leanSPHINCS:n18:h8.8.10:k28a10:w4v72T142`: a public key `PK.seed || PK.root` and a message are 36
bytes, a signature 9930 bytes.

## Pins

| Source | Commit | Path | Licence |
| --- | --- | --- | --- |
| [leanVM](https://github.com/leanEthereum/leanVM) pull request #1076 | `23fc2efadd510794a15b5d6eea13a881c7cc6bb8` | `crates/lean_sphincs/tests/lean_sphincs/` | LICENSE-MIT and LICENSE-APACHE (no SPDX expression upstream) |

The converter refuses any input that differs from these SHA-256 pins:

| Input (under the leanVM path) | SHA-256 |
| --- | --- |
| `known_answer.hex` | `cbf8c5a6d22b3ce2581076ff1ea7abc6545e5e0e2da4409ccfd472a66a1ac7b2` |
| `known_answer_rejects.hex` | `8531446af8da831ab3af09e8f9582ad0f3ba171c15a578c434ef3d35d62756d8` |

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
counter, last chain value and last path node; then `digit_sum_{141,143}_{layer}`, the known answer with one layer's
counter the first whose codeword sums to one less or one more than the target 142, every chain opened at its digit,
so the target-sum check alone rejects them. Upstream's own test (`scheme.rs`, `known_answer_rejects`) checks both
properties; `test/LeanSphincsFixtures.t.sol` and `test/LeanSphincsSpec.t.sol` check them again here.

## Regenerate

```sh
git clone https://github.com/leanEthereum/leanVM leanVM
git -C leanVM checkout 23fc2efadd510794a15b5d6eea13a881c7cc6bb8
node scripts/leansphincs-fixtures.mjs leanVM
```

The output is deterministic: a regenerated file equals the committed one byte for byte.
