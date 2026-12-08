# safu

Post-quantum Safe accounts: Safu 2.0.5, a Safe built on Safe v1.5.0, whose owners are
[leanSPHINCS](https://github.com/leanEthereum/leanVM/tree/b813e6792f81be77b6b6bef8baae539a0426fe48/crates/lean_sphincs)
keys. Each key lives in its own owner contract, which the Safe asks to check signatures (ERC-1271). Existing ECDSA
Safes migrate in place, keeping their address and assets. Works on today's Ethereum; no new EIPs.

Parameter set: leanSPHINCS as [leanVM](https://github.com/leanEthereum/leanVM) specifies it at
[`b813e67`](https://github.com/leanEthereum/leanVM/blob/b813e6792f81be77b6b6bef8baae539a0426fe48/doc/lean_sphincs/main.tex),
FIPS 205 (SLH-DSA) on Keccak-256 with WOTS+C and a three-layer hypertree: n = 16, hypertree 10+8+8, FORS 24×10,
WOTS+C (64 chains of 4 positions). 32-byte public keys (`PK.seed ‖ PK.root`), 7,740-byte signatures, 127-bit
classical security up to ~1.18·10⁹ signatures per key (leanVM's Lean proof); never sign more than 2³⁰ messages with
one key.

## Built from Safe and leanSPHINCS

Mostly published code, joined by a thin layer of safu's own (nSLOC: comments and blank lines left out):

- **[Safe v1.5.0](https://github.com/safe-fndn/safe-smart-account/tree/v1.5.0)** (audited), in `contracts/src/safe/`:
  33 of 39 files byte-identical; 144 nSLOC changed (+92 / −52), only to make `VERSION`, `signedMessages` and
  `checkNSignatures` virtual and to allow up to 8 transaction and module guards (`common/GuardList.sol`).
- **The verifier**, in `contracts/src/verifier/` (304 nSLOC): a port of
  [partylikeits1983/leanSPHINCS](https://github.com/partylikeits1983/leanSPHINCS) `8c06e0d`, the gas-optimised version
  of Nicolas Consigny's verifier, to leanVM's layout.
- **[leanVM](https://github.com/leanEthereum/leanVM)'s signer**, in `sdk/wasm/vendor/leanvm`: `lean_sphincs` and
  `keccak256` at b813e67, byte-identical but for `signing-key.patch` (+66 / −29 lines). `sdk/wasm/signer` builds them
  for the SDK's wasm and a CLI for forge tests.
- **safu's own, 159 nSLOC:** `Safu.sol` (36) accepts only registered leanSPHINCS owners, `SafuMigration.sol` (82)
  upgrades existing Safes, `SafuOwner.sol` and `SafuOwnerFactory.sol` (37) give each key its owner contract, and
  `ILeanSphincsVerifier.sol` (4) is the verifier's interface.

About 607 nSLOC new or changed in all; the rest is used as published.

## Performance

Gas on an Ethereum mainnet fork: `verify` and `isValidSignature` as call frames, the rest as transactions, each on its
own (accounts cold; 21,000 intrinsic gas, the EIP-7623 calldata floor and refunds included):

| | Gas |
|---|---|
| `LeanSphincsVerifier.verify`, valid signature | 76,555 (76,378–76,729) |
| `SafuOwner.isValidSignature`, verifier cold | 84,022 |
| Native transfer from a 1-of-1 Safe | 335,510 |
| Native transfer from a 2-of-3 Safe | 645,390 |
| SafuOwner deployment | 244,203 |
| Upgrade of an ECDSA Safe (v1.4.1), 1-of-1 | 357,717 |

Transfers pay the EIP-7623 calldata floor: each signature adds 7,840 bytes of calldata, which the floor prices at about
310,000 gas, above the about 221,000 its calldata and execution would cost otherwise. Upgrades deploy one owner contract
per key and pay the standard cost instead.

Signing, with the SDK's wasm in Node 24.9.0 on an Apple M3 Pro MacBook Pro (one thread, mean of 10): key generation
60 ms, a fresh signer's first signature 121 ms (it builds the top tree first), each later signature 58 ms,
verification 0.2 ms.

## Deployments

Safu 2.0.5 is deployed at the same addresses on Ethereum and Gnosis (CREATE2 through the deterministic deployer, salt
0; codehashes in `contracts/deployments.json`), verified on Sourcify (both chains) and Blockscout (Ethereum).

| Contract | Ethereum | Gnosis |
|---|---|---|
| LeanSphincsVerifier | [`0x920115EeEDc9CF2A6F0f3E169FDd921090ee7931`](https://etherscan.io/address/0x920115EeEDc9CF2A6F0f3E169FDd921090ee7931#code) | [`0x920115EeEDc9CF2A6F0f3E169FDd921090ee7931`](https://gnosisscan.io/address/0x920115EeEDc9CF2A6F0f3E169FDd921090ee7931#code) |
| SafuOwnerFactory | [`0x3f4Aa8446D2BcA8B3A7D80fA7696e06AFafcd695`](https://etherscan.io/address/0x3f4Aa8446D2BcA8B3A7D80fA7696e06AFafcd695#code) | [`0x3f4Aa8446D2BcA8B3A7D80fA7696e06AFafcd695`](https://gnosisscan.io/address/0x3f4Aa8446D2BcA8B3A7D80fA7696e06AFafcd695#code) |
| Safu | [`0x55d142b5b04289EC9d70ffA91CA71A1ce9c96366`](https://etherscan.io/address/0x55d142b5b04289EC9d70ffA91CA71A1ce9c96366#code) | [`0x55d142b5b04289EC9d70ffA91CA71A1ce9c96366`](https://gnosisscan.io/address/0x55d142b5b04289EC9d70ffA91CA71A1ce9c96366#code) |
| SafuMigration | [`0xdC1D82c91521aaC92ab3FB8E0bC4112D2C8C5D04`](https://etherscan.io/address/0xdC1D82c91521aaC92ab3FB8E0bC4112D2C8C5D04#code) | [`0xdC1D82c91521aaC92ab3FB8E0bC4112D2C8C5D04`](https://gnosisscan.io/address/0xdC1D82c91521aaC92ab3FB8E0bC4112D2C8C5D04#code) |

## Credits

safu stands on the post-quantum signature work of **Nicolas Consigny** in
[nconsigny/SPHINCS-](https://github.com/nconsigny/SPHINCS-): the verifier in `contracts/src/verifier/` is a port of its
gas-optimised version, [partylikeits1983/leanSPHINCS](https://github.com/partylikeits1983/leanSPHINCS) by
**Alexander John Lee**.

The leanSPHINCS specification and the signer's core come from leanEthereum's
[leanVM](https://github.com/leanEthereum/leanVM), with test vectors from [EthLib](https://github.com/ethereum/EthLib).

It builds on Safe itself: the Safe v1.5.0 contracts in `contracts/src/safe/` (changes above) are
[safe-smart-account](https://github.com/safe-fndn/safe-smart-account) by **Stefan George**, **Richard Meissner** and
the Safe team.

## License

`contracts/`: LGPL-3.0-only (verifier: MIT) · `sdk/`: MIT (embedded contract bytecode stays LGPL, vendored leanVM
code keeps leanVM's licences; see `sdk/NOTICE`) · `frontend/`, `backend/`: BUSL-1.1.
