# safu

Post-quantum Safe accounts: Safe v1.5.0 whose owners are leanSPHINCS keys (ERC-1271). Existing ECDSA Safes migrate
in place, keeping their address and assets. Works on today's Ethereum; no new EIPs.

`contracts/` SafePQ, SphincsOwner(Factory), SafePQMigration, leanSPHINCS verifier · `sdk/` signer and Safe tooling ·
`backend/` tx queue and relayer · `frontend/` web app · `scripts/` deploy, e2e

## License

`contracts/`: LGPL-3.0-only (verifier: MIT). `sdk/`: Apache-2.0 (embedded contract bytecode stays LGPL, wasm signer
MIT; see `sdk/NOTICE`). `frontend/`, `backend/`: BUSL-1.1.
