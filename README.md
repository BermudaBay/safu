# safu

Post-quantum Safe accounts: Safu 2.0.4, a Safe built on Safe v1.5.0, whose owners are
[leanSPHINCS](https://github.com/ethereum/EthLib/tree/aa99d5fcfd84e51e337383c477c48f4fba290e00/EthLib/Cryptography/Sphincs)
keys. Each key lives in its own owner contract, which the Safe asks to check signatures (ERC-1271). Existing ECDSA
Safes migrate in place, keeping their address and assets. Works on today's Ethereum; no new EIPs.

Parameter set: leanSPHINCS "layered" ([EthLib PR #152](https://github.com/ethereum/EthLib/pull/152) at
[`aa99d5f`](https://github.com/ethereum/EthLib/commit/aa99d5fcfd84e51e337383c477c48f4fba290e00)): Keccak-256, n = 16,
hypertree 10+8+8, FORS 24×10, WOTS+C (64 chains, w = 4). 32-byte public keys, 7,740-byte signatures, 127-bit
security up to ~1.18·10⁹ signatures per key; never sign more than 2³⁰ messages with one key.

## Built from Safe and leanSPHINCS

Mostly published code, joined by a thin layer of safu's own (nSLOC: comments and blank lines left out):

- **[Safe v1.5.0](https://github.com/safe-fndn/safe-smart-account/tree/v1.5.0)** (audited), in `contracts/src/safe/`:
  33 of 39 files byte-identical; 144 nSLOC changed (+92 / −52), only to make `VERSION`, `signedMessages` and
  `checkNSignatures` virtual and to allow up to 8 transaction and module guards (`common/GuardList.sol`).
- **Nicolas Consigny's leanSPHINCS** ([nconsigny/SPHINCS-](https://github.com/nconsigny/SPHINCS-)): the verifier in
  `contracts/src/verifier/` (295 nSLOC, byte-identical to upstream commit 4c76aaf) and the signer in
  `sdk/wasm/leansphincs`.
- **safu's own, 161 nSLOC:** `Safu.sol` (36) accepts only registered leanSPHINCS owners, `SafuMigration.sol` (82)
  upgrades existing Safes, `SafuOwner.sol` and `SafuOwnerFactory.sol` (39) give each key its owner contract, and
  `ILeanSphincsLayered.sol` (4) is the verifier's interface.

About 305 nSLOC new or changed in all; the rest is used as published.

## Deployments

Safu 2.0.4, at the same addresses on Ethereum and Gnosis; verified on Sourcify (both chains) and Blockscout (Ethereum).

| Contract | Ethereum | Gnosis |
|---|---|---|
| LeanSphincsLayeredAsm | [`0x97440A65BAb301038c26c5A94a4762693145091a`](https://etherscan.io/address/0x97440A65BAb301038c26c5A94a4762693145091a#code) | [`0x97440A65BAb301038c26c5A94a4762693145091a`](https://gnosisscan.io/address/0x97440A65BAb301038c26c5A94a4762693145091a#code) |
| SafuOwnerFactory | [`0x365E56bA2709d63c87541AD59bc40c0C0E1A1FAa`](https://etherscan.io/address/0x365E56bA2709d63c87541AD59bc40c0C0E1A1FAa#code) | [`0x365E56bA2709d63c87541AD59bc40c0C0E1A1FAa`](https://gnosisscan.io/address/0x365E56bA2709d63c87541AD59bc40c0C0E1A1FAa#code) |
| Safu | [`0x8a9730cf19808ab004759F6f14139C87b48C40DA`](https://etherscan.io/address/0x8a9730cf19808ab004759F6f14139C87b48C40DA#code) | [`0x8a9730cf19808ab004759F6f14139C87b48C40DA`](https://gnosisscan.io/address/0x8a9730cf19808ab004759F6f14139C87b48C40DA#code) |
| SafuMigration | [`0xd76761422A02958848370e17664a1e1ccA884046`](https://etherscan.io/address/0xd76761422A02958848370e17664a1e1ccA884046#code) | [`0xd76761422A02958848370e17664a1e1ccA884046`](https://gnosisscan.io/address/0xd76761422A02958848370e17664a1e1ccA884046#code) |

## Credit

safu stands on the post-quantum signature work of **Nicolas Consigny** in
[nconsigny/SPHINCS-](https://github.com/nconsigny/SPHINCS-): the leanSPHINCS verifier (`contracts/src/verifier/`) and
the signer in `sdk/wasm/leansphincs` come from this work.

It builds on Safe itself: the Safe v1.5.0 contracts in `contracts/src/safe/` (changes above) are
[safe-smart-account](https://github.com/safe-fndn/safe-smart-account) by **Stefan George**, **Richard Meissner** and
the Safe team.

## License

`contracts/`: LGPL-3.0-only (verifier: MIT) · `sdk/`: MIT (embedded contract bytecode stays LGPL; see `sdk/NOTICE`) ·
`frontend/`, `backend/`: BUSL-1.1.
