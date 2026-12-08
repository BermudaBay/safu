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

## What changed in 2.0.5

- **FIPS 205 layout.** leanSPHINCS now follows leanVM's FIPS 205 layout: FIPS 205's addresses, hash inputs and
  signature order, and the public key `PK.seed ‖ PK.root` (2.0.4's was `root ‖ P`). Signatures are still 7,740 bytes,
  but keys and signatures of the two layouts do not verify under each other.
- **Verifier.** `LeanSphincsVerifier` is pinned to leanVM b813e67 and checked against the vectors of EthLib
  [`c4474ed`](https://github.com/ethereum/EthLib/tree/c4474ed422d83b6b735ef802ee43960abe1b788f/tests/cryptography/sphincs)
  and leanVM's known answer, an executable spec in plain Solidity (`contracts/test/spec/`), and differential
  fuzzing against that spec and leanVM's signer. It never reverts: every rejection returns false.
- **Signer.** leanVM's `lean_sphincs` and `keccak256` crates, vendored byte for byte in `sdk/wasm/vendor/leanvm`
  with one documented patch, `signing-key.patch`: a signing key keeps its top tree between signatures and wipes its
  copies of `SK.seed` and `SK.prf` on drop. Signatures stay byte-identical to leanVM's.
- **Same backup.** The 25-word backup is unchanged: the 2.0.5 key comes from the same seed as the earlier one, which
  now signs only for Safes on earlier deployments until they upgrade.
- **Contracts.** `SafuOwner` holds one `PUBLIC_KEY`, `SafuMigration` also upgrades Safu 2.0.4, and `Safu` reports
  2.0.5. `SafuOwnerFactory`'s code is unchanged; with the new verifier it has a new address.

## Upgrading a Safe from 2.0.4

Safes on Safu 2.0.4 and every earlier PQ deployment move to 2.0.5 with one transaction, each owner to their new key:

1. Each owner opens the Safe once with their key unlocked. The app registers the owner's new key for this Safe,
   signed with the earlier key, and shows "New key registered".
2. An owner opens **Settings → Setup** and selects **Upgrade to 2.0.5**. Owners who have not registered yet can be
   left out, and the threshold set anew.
3. The owners sign at the Safe's threshold, then execute.

The upgrade removes modules and guards. ECDSA Safes upgrade as before: Register, Propose, Sign, Execute.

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
  for the SDK's wasm and a CLI for forge tests; `sdk/wasm/leansphincs` keeps the earlier signer for earlier
  deployments.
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
| Upgrade of a 2.0.4 Safe, 1-of-1 | 579,352 |
| Upgrade of a 2.0.4 Safe, 2-of-3 | 1,311,323 |
| Upgrade of an ECDSA Safe (v1.4.1), 1-of-1 | 357,717 |

Transfers pay the EIP-7623 calldata floor: each signature adds 7,840 bytes of calldata, which the floor prices at about
310,000 gas, above the about 221,000 its calldata and execution would cost otherwise. So 2.0.5's cheaper verify (2.0.4:
82,108) leaves a transfer within 200 gas of 2.0.4's. Upgrades deploy one owner contract per key and pay the standard
cost instead.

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

### Earlier deployments

Their Safes keep signing with the earlier key until they upgrade. Each address is the same on every chain listed;
Safu 2.0.4 is verified on Sourcify (both chains) and Blockscout (Ethereum).

| Version | Singleton | Migration | Owner factory | Verifier | Chains |
|---|---|---|---|---|---|
| SafePQ 1.5.0 | `0x1D87fA8a8bf165085564657F8171e66F3a7D3372` | `0x1d05671880b35a9dc84a6fC7a3eD068A3Ef7108A` | `0x7721d84A589eA0587D7139Ea99d034e2a0BF7359` | `0x4de6526D75064ecC8FbCDB26a06B3E4473edEd61` | Ethereum, Gnosis |
| Safu 2.0.0 | `0x0c7B3613fF8Db23e0dDf72f88c57D32F0aDb7446` | `0x82728012066881F43D3a2baD1F7CCB65b5D9C12D` | `0x7721d84A589eA0587D7139Ea99d034e2a0BF7359` | `0x4de6526D75064ecC8FbCDB26a06B3E4473edEd61` | Ethereum, Gnosis |
| Safu 2.0.1 | `0xb1a7D2b99Bf3dfBAa15c2E754006DCb378920F95` | `0xD7854177F817d6D069B283a0Ff710703a99eE34F` | `0x7721d84A589eA0587D7139Ea99d034e2a0BF7359` | `0x4de6526D75064ecC8FbCDB26a06B3E4473edEd61` | Gnosis |
| Safu 2.0.2 | `0x0cC240b9cFe118c6383c9224eC9Ba9B85dd7D77E` | `0x8d792A9C57bAc005d4078BdD6A4fF4D97BFF8960` | `0x7721d84A589eA0587D7139Ea99d034e2a0BF7359` | `0x4de6526D75064ecC8FbCDB26a06B3E4473edEd61` | Gnosis |
| Safu 2.0.3 | `0xd9Bf4D5C9c596a1e53D83C923ACaA4ba9e264243` | `0x69202444C941195b3750E134eb8253662cA35BD7` | `0xe65c2c0a34333606e3389BC2Db03D07f6FC8c701` | `0x4de6526D75064ecC8FbCDB26a06B3E4473edEd61` | Ethereum, Gnosis |
| Safu 2.0.4 | `0x8a9730cf19808ab004759F6f14139C87b48C40DA` | `0xd76761422A02958848370e17664a1e1ccA884046` | `0x365E56bA2709d63c87541AD59bc40c0C0E1A1FAa` | `0x97440A65BAb301038c26c5A94a4762693145091a` | Ethereum, Gnosis |

## Credit

safu stands on the post-quantum signature work of **Nicolas Consigny** in
[nconsigny/SPHINCS-](https://github.com/nconsigny/SPHINCS-): the verifier in `contracts/src/verifier/` is a port of its
gas-optimised version, and Safu 2.0.4's verifier (`contracts/test/legacy/verifier/`) and the earlier deployments'
signer (`sdk/wasm/leansphincs`) are his.

The 2.0.5 scheme's specification and the signer's core come from leanEthereum's
[leanVM](https://github.com/leanEthereum/leanVM), with test vectors from [EthLib](https://github.com/ethereum/EthLib).

It builds on Safe itself: the Safe v1.5.0 contracts in `contracts/src/safe/` (changes above) are
[safe-smart-account](https://github.com/safe-fndn/safe-smart-account) by **Stefan George**, **Richard Meissner** and
the Safe team.

## License

`contracts/`: LGPL-3.0-only (verifier: MIT) · `sdk/`: MIT (embedded contract bytecode stays LGPL, vendored leanVM
code keeps leanVM's licences; see `sdk/NOTICE`) · `frontend/`, `backend/`: BUSL-1.1.
