# safu

Post-quantum Safe accounts: Safu 2.0.6, a Safe built on Safe v1.5.0, whose owners are
[leanSPHINCS](https://github.com/ethereum/lean-sphincs/tree/da3cf13ac0e3fb9dc7acce7c0f375849a9830cc4) keys. Each key
lives in its own owner contract, which the Safe asks to check signatures (ERC-1271). Existing ECDSA Safes migrate in
place, keeping their address and assets. Works on today's Ethereum; no new EIPs.

Parameter set: `leanSPHINCS:160-v1`, as
[ethereum/lean-sphincs](https://github.com/ethereum/lean-sphincs) specifies it at
[`da3cf13`](https://github.com/ethereum/lean-sphincs/blob/da3cf13ac0e3fb9dc7acce7c0f375849a9830cc4/formal/Scheme/Spec.lean)
(its Lean specification is normative). FIPS 205 (SLH-DSA) on Keccak-256 with WOTS+C and a three-layer hypertree:
n = 20, hypertree 20+5+5, FORS 17×10, WOTS+C (40 chains of 16 positions, target sum 375). 40-byte public keys
(`PK.seed ‖ PK.root`) and messages, 6,772-byte signatures, 159-bit classical security (strong unforgeability, single
user, in the random permutation model) for up to 130,687 signing requests per key, repeated ones included: never sign
more than 130,687 times with one key. Nothing counts them, neither the contracts nor the signer.
ethereum/lean-sphincs marks the scheme as under audit. No leanVM release implements it: safu's signer is leanVM's at
[`ae8153d`](https://github.com/leanEthereum/leanVM/tree/ae8153db6b1d4e1baa47e4921bbf64352d99e7f0/crates/lean_sphincs),
the merge of pull request #1076 (n = 18), moved to this parameter set by safu's `n20.patch` and checked against
ethereum/lean-sphincs' vectors.

## Built from Safe and leanSPHINCS

Mostly published code, joined by a thin layer of safu's own (nSLOC: comments and blank lines left out):

- **[Safe v1.5.0](https://github.com/safe-fndn/safe-smart-account/tree/v1.5.0)** (audited), in `contracts/src/safe/`:
  37 of 38 files byte-identical; 11 nSLOC changed (+8 / −3), only to make `VERSION`, `signedMessages` and
  `checkNSignatures` virtual.
- **The verifier**, in `contracts/lean-sphincs/` (640 lines of Geas, 23 nSLOC of Solidity): ethereum/lean-sphincs'
  standalone verifier at da3cf13, in the scope of its ongoing audit, copied byte for byte from its `evm/` with its
  tests (`PINNED`, SHA-256 sums). `asm/main.eas` is Geas EVM assembly for Shanghai, which geas v0.3.3 assembles into
  `bytecode/leansphincs.hex`, a 10,487-byte runtime that takes `verify(bytes pk, bytes message, bytes sig)` in the
  canonical ABI encoding only; `src/LeanSphincs.sol` pins its keccak256 as `RUNTIME_CODEHASH`. safu builds none of
  it: it deploys upstream's init code (`bytecode/leansphincs_initcode.hex`, 10,505 bytes) with CREATE2, and
  `SafuOwnerFactory` and `SafuOwner` refuse a verifier of any other codehash (`LeanSphincs.requireValidVerifier`).
- **[leanVM](https://github.com/leanEthereum/leanVM)'s signer**, in `sdk/wasm/vendor/leanvm`: `lean_sphincs` and
  `keccak256` at ae8153d, byte-identical but for `signing-key.patch` (+48 / −3 lines), `n20.patch` (+75 / −73),
  which moves leanVM's n = 18 set to `leanSPHINCS:160-v1`, and the two known-answer files the patched crate writes.
  The signer's tests check the result against ethereum/lean-sphincs: the keys and signatures of the four vectors its
  Python signer made from the seeds 09^32 and 07^32 byte for byte, its verdicts on all 37 of its vectors, and the
  known answer of its Lean specification. `sdk/wasm/signer` builds it for the SDK's wasm and a CLI for forge tests.
- **safu's own, 169 nSLOC:** `Safu.sol` (36) accepts only registered leanSPHINCS owners, `SafuMigration.sol` (82)
  upgrades existing Safes, and `SafuOwner.sol` and `SafuOwnerFactory.sol` (51) give each key its owner contract,
  which calls the verifier.

About 843 lines new, changed or copied in all, 203 nSLOC of Solidity and 640 lines of Geas; the rest is used as
published.

## Performance

Gas of transactions on an Ethereum mainnet fork, as their receipts give it (one run of `node scripts/e2e.mjs`, anvil at
block 26566000, whose random keys and addresses move the figures by a few hundred gas; 21,000 intrinsic gas, the
EIP-7623 calldata floor and refunds included), and of `verify` and `isValidSignature` as call frames in forge (mean,
with the range):

| | Gas |
|---|---|
| `LeanSphincsVerifier.verify`, valid signature (128 signatures) | 80,711 (80,658–80,766) |
| `SafuOwner.isValidSignature`, verifier cold (8 keys) | 86,464 (86,417–86,492) |
| Creation of a 2-of-3 Safe, its 3 owner contracts included | 1,121,322 |
| Native transfer from a 2-of-3 Safe, 2 signatures | 569,370 |
| The same, relayed (with the relayer's gas refund) | 574,860 |
| 3 SafuOwner deployments, in all | 882,180 |
| Migration of a 2-of-2 ECDSA Safe (v1.4.1), its 2 owner contracts included | 718,118 |

Each signature adds 6,869 bytes of calldata (65 + 32 + 6,772), which the EIP-7623 calldata floor prices at about
271,000 gas. With one signature, a transaction pays its standard cost; from two, the floor sets the price of a
transfer. In forge, a transfer from a 1-of-1 Safe costs 307,909 (floor 296,870); a 2-of-3 Safe's first transfer pays
its floor, 568,620 (standard 517,389), and so does its second, 568,980 (standard 475,475). Upgrades deploy one owner
contract per key, unless the owners are deployed beforehand, as the relayer requires.

Signing, with the SDK's wasm in Node 24.9.0 on an Apple M3 Pro MacBook Pro (one thread, mean of 10 keys): key
generation 132 ms, a fresh signer's first signature 143 ms (it builds the top tree first), each later signature 18 ms,
verification 0.3 ms.

## Deployments

Safu 2.0.6 is deployed at the same addresses on Ethereum and Gnosis (CREATE2 through the deterministic deployer,
salt 0; codehashes in `contracts/deployments.json`). SafuOwnerFactory, Safu and SafuMigration are verified on Sourcify
(both chains); the verifier is ethereum/lean-sphincs' assembled bytecode, pinned by its codehash.

| Contract | Ethereum | Gnosis |
|---|---|---|
| LeanSphincsVerifier | [`0x71cD4b5b53dDaf14ffdC27db7865DafA059653d6`](https://etherscan.io/address/0x71cD4b5b53dDaf14ffdC27db7865DafA059653d6#code) | [`0x71cD4b5b53dDaf14ffdC27db7865DafA059653d6`](https://gnosisscan.io/address/0x71cD4b5b53dDaf14ffdC27db7865DafA059653d6#code) |
| SafuOwnerFactory | [`0xd417b748e84b9Cc8C69E39dDA2862e2A7948488E`](https://etherscan.io/address/0xd417b748e84b9Cc8C69E39dDA2862e2A7948488E#code) | [`0xd417b748e84b9Cc8C69E39dDA2862e2A7948488E`](https://gnosisscan.io/address/0xd417b748e84b9Cc8C69E39dDA2862e2A7948488E#code) |
| Safu | [`0xDEf2a9f284b50B9Ad9dcF1bF5143b51bE5B30a50`](https://etherscan.io/address/0xDEf2a9f284b50B9Ad9dcF1bF5143b51bE5B30a50#code) | [`0xDEf2a9f284b50B9Ad9dcF1bF5143b51bE5B30a50`](https://gnosisscan.io/address/0xDEf2a9f284b50B9Ad9dcF1bF5143b51bE5B30a50#code) |
| SafuMigration | [`0x0b35747Fc5719469A70e482641072bF379968417`](https://etherscan.io/address/0x0b35747Fc5719469A70e482641072bF379968417#code) | [`0x0b35747Fc5719469A70e482641072bF379968417`](https://gnosisscan.io/address/0x0b35747Fc5719469A70e482641072bF379968417#code) |

## Credits

Safu 2.0.6's verifier, the normative leanSPHINCS specification, its Python reference signer and the vectors that
check safu's signer come from [ethereum/lean-sphincs](https://github.com/ethereum/lean-sphincs). The signer's core comes
from leanEthereum's [leanVM](https://github.com/leanEthereum/leanVM).

safu stands on the post-quantum signature work of **Nicolas Consigny** in
[nconsigny/SPHINCS-](https://github.com/nconsigny/SPHINCS-) and its gas-optimised version,
[partylikeits1983/leanSPHINCS](https://github.com/partylikeits1983/leanSPHINCS) by **Alexander John Lee**, on which
safu's first verifiers were built.

It builds on Safe itself: the Safe v1.5.0 contracts in `contracts/src/safe/` (changes above) are
[safe-smart-account](https://github.com/safe-fndn/safe-smart-account) by **Stefan George**, **Richard Meissner** and
the Safe team.

## License

`contracts/`: LGPL-3.0-only (verifier: MIT OR Apache-2.0; test fixtures keep their own licences) · `sdk/`: MIT
(embedded contract bytecode stays LGPL, vendored leanVM code keeps leanVM's licences; see `sdk/NOTICE`) ·
`frontend/`, `backend/`: BUSL-1.1.
