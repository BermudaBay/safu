# safu

Post-quantum Safe accounts: Safu 2.0.6, a Safe built on Safe v1.5.0, whose owners are
[leanSPHINCS](https://github.com/ethereum/lean-sphincs/tree/164608fbb6652e77625b1d024ab85a8c738d808e) keys. Each key
lives in its own owner contract, which the Safe asks to check signatures (ERC-1271). Existing ECDSA Safes migrate in
place, keeping their address and assets, and so do Safes on Safu 2.0.5, the earlier deployment. Works on today's
Ethereum; no new EIPs.

Parameter set: `leanSPHINCS:n18:h5.5.18:k16a10w16v36T340`, as
[ethereum/lean-sphincs](https://github.com/ethereum/lean-sphincs) specifies it at
[`164608f`](https://github.com/ethereum/lean-sphincs/blob/164608fbb6652e77625b1d024ab85a8c738d808e/formal/Scheme/Spec.lean)
(its Lean specification is normative) and leanVM implements it in pull request
[#1076](https://github.com/leanEthereum/leanVM/pull/1076) at
[`d0eafcd`](https://github.com/leanEthereum/leanVM/tree/d0eafcdc75e3f71390c8ed137381cb855474ddb1/crates/lean_sphincs),
a draft that safu re-pins to its merge commit before deploying. FIPS 205 (SLH-DSA) on Keccak-256 with WOTS+C and a
three-layer hypertree: n = 18, hypertree 18+5+5, FORS 16×10, WOTS+C (36 chains of 16 positions, target sum 340).
36-byte public keys (`PK.seed ‖ PK.root`) and messages, 5,646-byte signatures, 143-bit classical security (strong
unforgeability in the random permutation model) for up to 340,000 signatures per key: never sign more than 340,000
messages with one key. Nothing counts them, neither the contracts nor the signer. ethereum/lean-sphincs marks the
scheme as under audit.

## Built from Safe and leanSPHINCS

Mostly published code, joined by a thin layer of safu's own (nSLOC: comments and blank lines left out):

- **[Safe v1.5.0](https://github.com/safe-fndn/safe-smart-account/tree/v1.5.0)** (audited), in `contracts/src/safe/`:
  37 of 38 files byte-identical; 11 nSLOC changed (+8 / −3), only to make `VERSION`, `signedMessages` and
  `checkNSignatures` virtual.
- **The verifier**, in `contracts/lean-sphincs/` (628 nSLOC): ethereum/lean-sphincs' reference verifier
  `LeanSphincs.sol` at 164608f, which its `evm/gen.py` generates, copied byte for byte with its tests (`PINNED`,
  SHA-256 sums) and built with safu's compiler settings.
- **[leanVM](https://github.com/leanEthereum/leanVM)'s signer**, in `sdk/wasm/vendor/leanvm`: `lean_sphincs` and
  `keccak256` at d0eafcd, byte-identical but for `signing-key.patch` (+48 / −3 lines). `sdk/wasm/vendor/leanvm-b813e67`
  keeps the b813e67 crates of Safu 2.0.5's keys (patch +66 / −29), so that those keys can sign their Safe's upgrade.
  `sdk/wasm/signer` builds both for the SDK's wasm and a CLI for forge tests.
- **safu's own, 170 nSLOC:** `Safu.sol` (36) accepts only registered leanSPHINCS owners, `SafuMigration.sol` (82)
  upgrades existing Safes, `SafuOwner.sol` and `SafuOwnerFactory.sol` (48) give each key its owner contract, and
  `ILeanSphincsVerifier.sol` (4) is the verifier's interface.

About 809 nSLOC new, changed or copied in all; the rest is used as published.

## Performance

Gas on an Ethereum mainnet fork: `verify` and `isValidSignature` as call frames, the rest as transactions, each on its
own (accounts cold; 21,000 intrinsic gas, the EIP-7623 calldata floor and refunds included):

| | Gas |
|---|---|
| `LeanSphincsVerifier.verify`, valid signature | 98,545 (98,437–98,678) |
| `SafuOwner.isValidSignature`, verifier cold | 105,150 |
| Native transfer from a 1-of-1 Safe | 265,648 |
| Native transfer from a 2-of-3 Safe | 478,730 |
| SafuOwner deployment | 311,609 |
| Upgrade of an ECDSA Safe (v1.4.1), 1-of-1 | 425,530 |
| Upgrade of a Safu 2.0.5 Safe, 1-of-1 | 624,286 |
| Upgrade of a Safu 2.0.5 Safe, 1-of-1, owner deployed beforehand | 340,140 |

Each signature adds about 5,760 bytes of calldata. Up to two signatures, a transaction pays its standard cost, about
211,000 gas per signature for its calldata and its verification; from three, the EIP-7623 calldata floor, about
226,000 gas per signature, sets the price. Upgrades deploy one owner contract per key, unless the owners are deployed
beforehand, as the relayer requires: then an upgrade from Safu 2.0.5 pays the floor of its 2.0.5 owners' 7,740-byte
signatures.

Signing, with the SDK's wasm in Node 24.15.0 on an Apple M1 Pro MacBook Pro (one thread, mean of 10): key generation
160 ms, a fresh signer's first signature 181 ms (it builds the top tree first), each later signature 23 ms,
verification 0.4 ms.

## Upgrading Safu 2.0.5 Safes

Safu 2.0.5 owners hold leanSPHINCS keys of leanVM b813e67 (32-byte public keys, 7,740-byte signatures, 127-bit
security), which Safu 2.0.6 does not accept. The same seed gives both keys, so a 2.0.5 Safe upgrades in place: its
2.0.5 owners sign one `SafuMigration.migrate`, which installs the 2.0.6 keys of their seeds and clears the Safe's
modules and guards. Before that, each owner registers its new key, signed through its 2.0.5 owner contract, so that the
others can check the keys they install; the app does this when an unlocked owner opens the Safe, and an owner who has
not registered can be left out. Safu 2.0.5 keeps up to 8 guards and 8 module guards; 2.0.6 has Safe's one of each
(`setGuard`, `setModuleGuard`), for the owners to set again if they still need it.

## Deployments

Safu 2.0.6 is not deployed yet: it waits for leanVM's pull request #1076 to merge. Built at the pinned commit, its
contracts go to the same addresses on every chain (CREATE2 through the deterministic deployer, salt 0; codehashes in
`contracts/deployments.json`):

| Contract | Address |
|---|---|
| LeanSphincsVerifier | `0x5DFCF4eC8c53C430d9b2c7DC39cA8F0A863Ddaee` |
| SafuOwnerFactory | `0xf3e505ef59Ec3e33D765B1D4710600aa5063E8E0` |
| Safu | `0x3529db5Fc819E8b2FBc034e1A23c1ea6F2e68D19` |
| SafuMigration | `0x94A5deC705f1858C9d235cb395629cda64F4441C` |

Safu 2.0.5 is deployed at the same addresses on Ethereum and Gnosis, verified on Sourcify (both chains) and Blockscout
(Ethereum); its deployment payloads are in `contracts/test/fixtures/deployments-2.0.5.json`.

| Contract | Ethereum | Gnosis |
|---|---|---|
| LeanSphincsVerifier | [`0x920115EeEDc9CF2A6F0f3E169FDd921090ee7931`](https://etherscan.io/address/0x920115EeEDc9CF2A6F0f3E169FDd921090ee7931#code) | [`0x920115EeEDc9CF2A6F0f3E169FDd921090ee7931`](https://gnosisscan.io/address/0x920115EeEDc9CF2A6F0f3E169FDd921090ee7931#code) |
| SafuOwnerFactory | [`0x3f4Aa8446D2BcA8B3A7D80fA7696e06AFafcd695`](https://etherscan.io/address/0x3f4Aa8446D2BcA8B3A7D80fA7696e06AFafcd695#code) | [`0x3f4Aa8446D2BcA8B3A7D80fA7696e06AFafcd695`](https://gnosisscan.io/address/0x3f4Aa8446D2BcA8B3A7D80fA7696e06AFafcd695#code) |
| Safu | [`0x55d142b5b04289EC9d70ffA91CA71A1ce9c96366`](https://etherscan.io/address/0x55d142b5b04289EC9d70ffA91CA71A1ce9c96366#code) | [`0x55d142b5b04289EC9d70ffA91CA71A1ce9c96366`](https://gnosisscan.io/address/0x55d142b5b04289EC9d70ffA91CA71A1ce9c96366#code) |
| SafuMigration | [`0xdC1D82c91521aaC92ab3FB8E0bC4112D2C8C5D04`](https://etherscan.io/address/0xdC1D82c91521aaC92ab3FB8E0bC4112D2C8C5D04#code) | [`0xdC1D82c91521aaC92ab3FB8E0bC4112D2C8C5D04`](https://gnosisscan.io/address/0xdC1D82c91521aaC92ab3FB8E0bC4112D2C8C5D04#code) |

## Credits

Safu 2.0.6's verifier, the normative leanSPHINCS specification and its Python reference signer come from
[ethereum/lean-sphincs](https://github.com/ethereum/lean-sphincs). The signer's core and its test vectors come from
leanEthereum's [leanVM](https://github.com/leanEthereum/leanVM); the b813e67 signer kept for Safu 2.0.5's keys is also
tested against [EthLib](https://github.com/ethereum/EthLib)'s vectors.

safu stands on the post-quantum signature work of **Nicolas Consigny** in
[nconsigny/SPHINCS-](https://github.com/nconsigny/SPHINCS-): Safu 2.0.5's verifier, still deployed, is a port of its
gas-optimised version, [partylikeits1983/leanSPHINCS](https://github.com/partylikeits1983/leanSPHINCS) by
**Alexander John Lee**.

It builds on Safe itself: the Safe v1.5.0 contracts in `contracts/src/safe/` (changes above) are
[safe-smart-account](https://github.com/safe-fndn/safe-smart-account) by **Stefan George**, **Richard Meissner** and
the Safe team.

## License

`contracts/`: LGPL-3.0-only (verifier: MIT OR Apache-2.0; Safu 2.0.5's: MIT) · `sdk/`: MIT (embedded contract
bytecode stays LGPL, vendored leanVM code keeps leanVM's licences; see `sdk/NOTICE`) · `frontend/`, `backend/`:
BUSL-1.1.
