# safu

Post-quantum Safe accounts: Safu 2.0.2, a Safe built on Safe v1.5.0, whose owners are
[leanSPHINCS](https://github.com/ethereum/EthLib/tree/aa99d5fcfd84e51e337383c477c48f4fba290e00/EthLib/Cryptography/Sphincs)
keys. Each key lives in its own owner contract, which the Safe asks to check signatures (ERC-1271). Existing ECDSA
Safes migrate in place, keeping their address and assets. Works on today's Ethereum; no new EIPs.

Parameter set: leanSPHINCS "layered" ([EthLib PR #152](https://github.com/ethereum/EthLib/pull/152) at
[`aa99d5f`](https://github.com/ethereum/EthLib/commit/aa99d5fcfd84e51e337383c477c48f4fba290e00)): Keccak-256, n = 16,
hypertree 10+8+8, FORS 24×10, WOTS+C (64 chains, w = 4). 32-byte public keys, 7,740-byte signatures, 127-bit
security up to ~1.18·10⁹ signatures per key; never sign more than 2³⁰ messages with one key.

## Changes to Safe v1.5.0

`contracts/src/safe/` is [Safe v1.5.0](https://github.com/safe-fndn/safe-smart-account/tree/v1.5.0): 33 of its 39
files are byte-identical to the release. The other 6 change 144 nSLOC (+92 / −52; comments and blank lines left out, a
statement over several lines counted once):

| File | Change |
| --- | --- |
| `Safe.sol` | `VERSION`, `signedMessages` and `checkNSignatures` are virtual, so Safu reports its own version, ignores stored message approvals and checks its owners. Transaction guards run through `GuardManager`. |
| `base/GuardManager.sol`, `interfaces/IGuardManager.sol` | Up to 8 transaction guards (`setGuards` / `getGuards`) instead of one: pre-execution checks in order, post-execution checks in reverse. |
| `base/ModuleManager.sol`, `interfaces/IModuleManager.sol` | The same for module guards (`setModuleGuards` / `getModuleGuards`). |
| `common/GuardList.sol` (new) | A guard list's storage: the first guard and the count share v1.5.0's guard slot, the others follow. |

On top of it, 545 nSLOC of safu's own: `Safu.sol` (36), `SafuMigration.sol` (82), `SphincsOwner.sol` (17),
`SphincsOwnerFactory.sol` (22), and the leanSPHINCS verifier in `verifier/` (388), unchanged from Nicolas Consigny's.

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
