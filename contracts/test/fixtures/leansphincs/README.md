# leanSPHINCS test vectors

leanVM's leanSPHINCS test vectors as JSON, which forge reads with `vm.readFile` and `vm.parseJson*` (it cannot read
YAML). `LeanSphincsFixtures.sol` loads them into structs; `test/LeanSphincsFixtures.t.sol` checks them.

`LeanSphincsOneLeafKey.sol` adds a key no vector covers: PK.seed 0 and an all-zero tree around top leaf 677, under
which only the codeword's target sum can reject a signature. Its randomizer, counters and roots were found by search;
`test/LeanSphincsSpec.t.sol` and `test/LeanSphincsDiff.t.sol` check each property they rely on.

## Pins

| Source | Commit | Path | Licence |
| --- | --- | --- | --- |
| [leanVM](https://github.com/leanEthereum/leanVM) | `b813e6792f81be77b6b6bef8baae539a0426fe48` | `crates/lean_sphincs/tests/lean_sphincs/` | LICENSE-MIT and LICENSE-APACHE (no SPDX expression upstream) |
| [EthLib](https://github.com/ethereum/EthLib) | `c4474ed422d83b6b735ef802ee43960abe1b788f` | `tests/cryptography/sphincs/`, vendored by leanVM as `ethlib/` | CC0-1.0 |

The converter refuses any input that differs from these SHA-256 pins:

| Input (under the leanVM path) | SHA-256 |
| --- | --- |
| `ethlib/SHA256SUMS`, which pins every `data.yaml` | `3c19fed9db3c69960817550ad3efac63f67953d1264763258e388b37ad3c5a3e` |
| `known_answer.hex` | `23b5637e7f8753607b50d673c80de4561eea54c75aea92d2674d2f011a136b81` |

It also requires `ethlib/COMMIT` to name EthLib `c4474ed`.

## Files

Byte strings are lowercase hex with a `0x` prefix. Cases are sorted by name, which is the upstream case directory.
`rejected` is `true` where upstream's `output` is `null`: an input of the wrong length. A rejected case's output is `0x`.

| File | Source | Cases | Shape of each case |
| --- | --- | --- | --- |
| `key_gen.json` | `ethlib/key_gen/*/data.yaml` | 4, 2 rejected | `{ name, seed, rejected, publicKey }` |
| `sign.json` | `ethlib/sign/*/data.yaml` | 5, 2 rejected | `{ name, seed, message, rejected, signature }` |
| `verify.json` | `ethlib/verify/*/data.yaml` | 26: 3 verify, 19 do not, 4 rejected | `{ name, publicKey, message, signature, rejected, verifies }` |
| `known_answer.json` | `known_answer.hex` | 1 | `{ seed, message, publicKey, signature }` |

`key_gen.json`, `sign.json` and `verify.json` hold `{ "cases": [...] }`. `verifies` is `true` only where upstream's
`output` is `true`. The public key is `PK.seed || PK.root` (32 bytes); a signature is 7740 bytes.

`known_answer.hex` holds two lines, the public key and the signature. Its seed `SK.seed[i] = (37 i + 11) mod 256` and
message `M[i] = 7 i + 3` are those of leanVM's `known_answer` test (`scheme.rs`); it equals EthLib's `*_known_answer`
cases.

## Regenerate

```sh
git clone https://github.com/leanEthereum/leanVM leanVM
git -C leanVM checkout b813e6792f81be77b6b6bef8baae539a0426fe48
node scripts/leansphincs-fixtures.mjs leanVM
```

The output is deterministic: a regenerated file equals the committed one byte for byte.
