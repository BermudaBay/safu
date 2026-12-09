# safu

Post-quantum Safe accounts: Safu 2.0.6, a Safe built on Safe v1.5.0, whose owners are
[leanSPHINCS](https://github.com/leanEthereum/leanVM/tree/23fc2efadd510794a15b5d6eea13a881c7cc6bb8/crates/lean_sphincs)
keys. Each key lives in its own owner contract, which the Safe asks to check signatures (ERC-1271). Existing ECDSA
Safes migrate in place, keeping their address and assets, and so do Safes on Safu 2.0.5, the earlier deployment.
Works on today's Ethereum; no new EIPs.

Parameter set: leanSPHINCS as leanVM specifies it in pull request
[#1076](https://github.com/leanEthereum/leanVM/pull/1076) at
[`23fc2ef`](https://github.com/leanEthereum/leanVM/blob/23fc2efadd510794a15b5d6eea13a881c7cc6bb8/doc/lean_sphincs/main.tex),
a draft that safu re-pins to its merge commit before deploying. FIPS 205 (SLH-DSA) on Keccak-256 with WOTS+C and a
three-layer hypertree (`leanSPHINCS:n18:h8.8.10:k28a10:w4v72T142`): n = 18, hypertree 10+8+8, FORS 28×10, WOTS+C (72
chains of 4 positions). 36-byte public keys (`PK.seed ‖ PK.root`) and messages, 9,930-byte signatures, 143-bit
classical security (strong unforgeability) for up to 2³⁰ signatures per key, as the pull request's specification
states: never sign more than 2³⁰ messages with one key.

## Built from Safe and leanSPHINCS

Mostly published code, joined by a thin layer of safu's own (nSLOC: comments and blank lines left out):

- **[Safe v1.5.0](https://github.com/safe-fndn/safe-smart-account/tree/v1.5.0)** (audited), in `contracts/src/safe/`:
  33 of 39 files byte-identical; 144 nSLOC changed (+92 / −52), only to make `VERSION`, `signedMessages` and
  `checkNSignatures` virtual and to allow up to 8 transaction and module guards (`common/GuardList.sol`).
- **The verifier**, in `contracts/src/verifier/` (305 nSLOC): a port of
  [partylikeits1983/leanSPHINCS](https://github.com/partylikeits1983/leanSPHINCS) `8c06e0d`, the gas-optimised version
  of Nicolas Consigny's verifier, to the layout of leanVM's pull request #1076.
- **[leanVM](https://github.com/leanEthereum/leanVM)'s signer**, in `sdk/wasm/vendor/leanvm`: `lean_sphincs` and
  `keccak256` at 23fc2ef, byte-identical but for `signing-key.patch` (+62 / −25 lines). `sdk/wasm/vendor/leanvm-b813e67`
  keeps the b813e67 crates of Safu 2.0.5's keys (patch +66 / −29), so that those keys can sign their Safe's upgrade.
  `sdk/wasm/signer` builds both for the SDK's wasm and a CLI for forge tests.
- **safu's own, 170 nSLOC:** `Safu.sol` (36) accepts only registered leanSPHINCS owners, `SafuMigration.sol` (82)
  upgrades existing Safes, `SafuOwner.sol` and `SafuOwnerFactory.sol` (48) give each key its owner contract, and
  `ILeanSphincsVerifier.sol` (4) is the verifier's interface.

About 619 nSLOC new or changed in all; the rest is used as published.

## Performance

Gas on an Ethereum mainnet fork: `verify` and `isValidSignature` as call frames, the rest as transactions, each on its
own (accounts cold; 21,000 intrinsic gas, the EIP-7623 calldata floor and refunds included):

| | Gas |
|---|---|
| `LeanSphincsVerifier.verify`, valid signature | 92,466 (92,235–92,631) |
| `SafuOwner.isValidSignature`, verifier cold | 101,599 |
| Native transfer from a 1-of-1 Safe | 422,990 |
| Native transfer from a 2-of-3 Safe | 820,390 |
| SafuOwner deployment | 310,776 |
| Upgrade of an ECDSA Safe (v1.4.1), 1-of-1 | 424,697 |
| Upgrade of a Safu 2.0.5 Safe, 1-of-1 | 623,178 |
| Upgrade of a Safu 2.0.5 Safe, 1-of-1, owner deployed beforehand | 339,930 |

Transfers pay the EIP-7623 calldata floor: each signature adds about 10,030 bytes of calldata, which the floor prices
at about 397,000 gas, above the about 279,000 its calldata and execution would cost otherwise. Upgrades deploy one
owner contract per key and pay the standard cost instead, unless the owners are deployed beforehand, as the relayer
requires: then an upgrade from Safu 2.0.5 pays the floor of its 2.0.5 owners' 7,740-byte signatures.

Signing, with the SDK's wasm in Node 24.15.0 on an Apple M1 Pro MacBook Pro (one thread, mean of 10): key generation
83 ms, a fresh signer's first signature 159 ms (it builds the top tree first), each later signature 75 ms,
verification 0.4 ms.

## Upgrading Safu 2.0.5 Safes

Safu 2.0.5 owners hold leanSPHINCS keys of leanVM b813e67 (32-byte public keys, 7,740-byte signatures, 127-bit
security), which Safu 2.0.6 does not accept. The same seed gives both keys, so a 2.0.5 Safe upgrades in place: its
2.0.5 owners sign one `SafuMigration.migrate`, which installs the 2.0.6 keys of their seeds and clears the Safe's
modules and guards. Before that, each owner registers its new key, signed through its 2.0.5 owner contract, so that the
others can check the keys they install; the app does this when an unlocked owner opens the Safe, and an owner who has
not registered can be left out.

## Deployments

Safu 2.0.6 is not deployed yet: it waits for leanVM's pull request #1076 to merge. Built at the pinned commit, its
contracts go to the same addresses on every chain (CREATE2 through the deterministic deployer, salt 0; codehashes in
`contracts/deployments.json`):

| Contract | Address |
|---|---|
| LeanSphincsVerifier | `0x2038bb51466284124e3C351395214eDC6ddB6423` |
| SafuOwnerFactory | `0x6b44d7288C1830e92b67F817aC734B3Ff51455D2` |
| Safu | `0x8f2f774018EE7aC944E385f6900FFb624Eb80dC4` |
| SafuMigration | `0x83D06f5F018A47B2656f42F7792Cedb62ab246b0` |

Safu 2.0.5 is deployed at the same addresses on Ethereum and Gnosis, verified on Sourcify (both chains) and Blockscout
(Ethereum); its deployment payloads are in `contracts/test/fixtures/deployments-2.0.5.json`.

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

The leanSPHINCS specification, the signer's core and its test vectors come from leanEthereum's
[leanVM](https://github.com/leanEthereum/leanVM); the b813e67 signer kept for Safu 2.0.5's keys is also tested against
[EthLib](https://github.com/ethereum/EthLib)'s vectors.

It builds on Safe itself: the Safe v1.5.0 contracts in `contracts/src/safe/` (changes above) are
[safe-smart-account](https://github.com/safe-fndn/safe-smart-account) by **Stefan George**, **Richard Meissner** and
the Safe team.

## License

`contracts/`: LGPL-3.0-only (verifier: MIT) · `sdk/`: MIT (embedded contract bytecode stays LGPL, vendored leanVM
code keeps leanVM's licences; see `sdk/NOTICE`) · `frontend/`, `backend/`: BUSL-1.1.
