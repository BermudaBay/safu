# safu

Post-quantum Safe accounts: Safu 2.0.3, a Safe built on Safe v1.5.0, whose owners are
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
  `contracts/src/verifier/` (388 nSLOC, of which 119 differ from upstream commit 4c76aaf: unrolled `layerRoot` loops, a
  new `chainBlock` function and its own interface) and the signer in `sdk/wasm/leansphincs`.
- **safu's own, 157 nSLOC:** `Safu.sol` (36) accepts only registered leanSPHINCS owners, `SafuMigration.sol` (82)
  upgrades existing Safes, `SafuOwner.sol` and `SafuOwnerFactory.sol` (39) give each key its owner contract.

About 420 nSLOC new or changed in all; the rest is used as published.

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
