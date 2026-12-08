# Safu Post Quantum Safe Audit RFQ

Bermuda requests quotes for an audit of safu's on-chain core, Safu 2.0.5: 607 nSLOC of new or changed Solidity (incl. inline assembly), six files and the changes to the Safe v1.5.0 base, plus the leanSPHINCS specification it implements (leanVM's, about 1,040 lines of Lean and 316 lines of LaTeX). The code is open source, so firms can review it before quoting.

*This RFQ is preliminary and may change in the coming days. Budget estimates may change based on the best offers received.*

Contact: jan@bermudabay.xyz · Telegram @Encrypt_it

## At a glance

| Item | Details |
| --- | --- |
| Project | safu (by Bermuda) |
| Project types | Wallet / Smart Account, Cryptography, Account Abstraction |
| Website | https://safu.bermudabay.xyz |
| Services needed | Smart contract audit, cryptography review, formal verification, fuzzing |
| Repository | https://github.com/BermudaBay/safu |
| Framework | Foundry (forge, solc 0.8.39, optimizer 200 runs, EVM prague), forge-std v1.17.0 |
| Languages | Solidity incl. inline assembly; specification in LaTeX and Lean |
| Lines of code | 607 nSLOC new or changed: the 304 nSLOC leanSPHINCS verifier, 159 nSLOC of safu contracts and 144 changed in Safe v1.5.0. The rest of Safe v1.5.0 as published. Specification: ~1,040 lines of Lean in 6 files and 316 lines of LaTeX, both leanVM's |
| Latest audit completion date | ASAP |

## Project description

safu is a post-quantum Safe: Safu 2.0.5, built on Safe v1.5.0, whose owners sign with leanSPHINCS, a hash-based signature scheme. Existing ECDSA Safes migrate in place and keep their address and assets. It works on today's Ethereum, with no new EIPs.

### What safu does

Safes hold some of the largest balances on Ethereum, and nearly all of them are controlled by ECDSA keys that a quantum computer could break once their public keys are exposed. safu replaces those owners with hash-based post-quantum keys, so the Safe's funds no longer depend on elliptic-curve signatures.

### How it works

- **SafuOwner contracts.** Each leanSPHINCS public key (32 bytes, `PK.seed ‖ PK.root`) lives in its own owner contract, created via CREATE2 by the SafuOwnerFactory. The Safe asks it to check signatures through ERC-1271. The key signs `keccak256(abi.encode(owner, hash))`, so a signature is bound to its owner contract.
- **Safu singleton.** A Safe v1.5.0 subclass whose `checkNSignatures` accepts only ERC-1271 signatures from factory-registered leanSPHINCS owners. Stored message approvals are ignored, and signers and modules must be reachable in their linked lists. Safu also supports up to 8 transaction and module guards.
- **SafuMigration.** A delegatecall-only contract that switches a Safe 1.3.0 / 1.4.1 / 1.5.0 proxy, or a Safe of an earlier safu deployment (SafePQ 1.5.0, Safu 2.0.0 to 2.0.4), in place to Safu 2.0.5: it adds the leanSPHINCS owners, removes all other owners, disables modules and clears guards. On a Safu 2.0.5 Safe it only sets the owners, the threshold and the fallback handler.
- **leanSPHINCS verifier.** An assembly verifier for leanSPHINCS as leanVM b813e67 specifies it: FIPS 205 (SLH-DSA) on Keccak-256, with WOTS+C one-time signatures and a hypertree of three layers (n = 16, heights 8, 8 and 10 from the bottom, FORS 24×10). Signatures are 7,740 bytes; leanVM states 127-bit classical security up to 1.182·10⁹ signatures per key, proved in Lean. A valid signature costs about 76.6K gas, and every rejection returns false without reverting.
- **Signer and SDK.** leanVM's Rust signer, vendored with one patch, compiled to wasm and inlined into the TypeScript SDK; the app signs in a Web Worker. Seeds come from the browser CSPRNG, are sealed with PBKDF2-SHA256 (600k) and AES-256-GCM, and back up as 25 words.
- **SDK and backend for private self-hosting.** Anyone can self-host the SDK and the backend privately. One container serves the web app and an API with an optional relayer (gas refunds, fee rebalancing via CoW Protocol).

### Status

- Open-source contracts (LGPL-3.0; verifier MIT) and SDK (MIT)
- Core components build on Ethereum research: leanSPHINCS as leanVM specifies and implements it (https://github.com/leanEthereum/leanVM), EthLib's test vectors (https://github.com/ethereum/EthLib), and Nicolas Consigny's SPHINCS work at https://github.com/nconsigny/SPHINCS-, through its gas-optimised version https://github.com/partylikeits1983/leanSPHINCS
- Not audited yet. Only the Safe v1.5.0 base has upstream audits (Certora, Ackee)

### Objectives of this audit

1. Find and fix vulnerabilities in the contracts and the verifier.
2. Establish whether the leanSPHINCS integration is safe to hold large Safe balances.
3. Give Safe users and security funds a public report they can rely on.

## Security service scope

The on-chain verifier decides what counts as a valid signature, so the audit covers everything a signature has to pass: the leanSPHINCS specification, the assembly verifier, the safu contracts and the changes to the Safe v1.5.0 base. The code in scope is `contracts/src`, of which `contracts/src/safe` only the changed lines.

### Code in scope

nSLOC as counted in the README: comments and blank lines dropped, a statement split over several lines counted once, inline assembly counted line by line.

| File (in `contracts/src`) | nSLOC | Focus |
| --- | --- | --- |
| `verifier/LeanSphincsVerifier.sol` | 304 | Conformance to leanVM's specification, formal verification against its Lean statement, assembly correctness, gas |
| `verifier/ILeanSphincsVerifier.sol` | 4 | The verifier's interface, `verify(bytes32 publicKey, bytes32 message, bytes sig)` |
| `Safu.sol` | 36 | Signature checks: only ERC-1271 signatures of factory-registered owners, stored approvals ignored, linked-list integrity |
| `SafuMigration.sol` | 82 | Migration of ECDSA Safes and upgrade of earlier safu Safes: version checks, leftover owners, modules and guards |
| `SafuOwner.sol` | 15 | The binding of key and owner contract, the non-reverting verifier call |
| `SafuOwnerFactory.sol` | 22 | CREATE2 owner addresses, registration of the owners it deployed only |
| `safe/` (Safe v1.5.0 base) | 144 changed (+92 / −52) | 33 of 39 files byte-identical to upstream v1.5.0 (audited). The changes: virtual `VERSION`, `signedMessages` and `checkNSignatures`, and the new `GuardList` for up to 8 transaction and module guards |
| Total | 607 | |

### Specification in scope

leanSPHINCS as leanVM specifies it at commit b813e67 (https://github.com/leanEthereum/leanVM/tree/b813e6792f81be77b6b6bef8baae539a0426fe48). SLOC excludes blank lines and comments.

| Component | Language | SLOC | Focus |
| --- | --- | --- | --- |
| Specification, `doc/lean_sphincs/main.tex` | LaTeX | 316 | Parameters, security level, the 2³⁰ signature limit, domain separation, the departures from FIPS 205 |
| Lean statement, `formal/Statement/LeanSphincs.lean` and the 5 files of `formal/Statement` it imports | Lean 4 | ~1,040 | The target for formal verification of the verifier |

leanVM's own Lean proof of the security bound (`formal/lean_sphincs`, about 46,000 lines) is upstream's and not in scope. Its `formal/LIMITATIONS.md` lists what the proofs leave open, among them correctness: no end statement says that an honest signature verifies.

### How the verifier was built and checked

- **Base.** partylikeits1983/leanSPHINCS 8c06e0d (MIT, Nicolas Consigny), a gas-optimised version of the nconsigny/SPHINCS- verifier for the layout of EthLib PR #152. The port keeps its assembly structure and rewrites it to leanVM's layout: FIPS 205's 32-byte big-endian address, `Th` as the first 16 bytes of `keccak256(PK.seed ‖ ADRS ‖ payload)`, `H_msg` as two calls with a big-endian counter, WOTS+C's encoding hash with address type 7, FORS roots compressed by `T_k`, and layer heights 8, 8 and 10 from the bottom.
- **Fixtures.** leanVM's test vectors as JSON in `contracts/test/fixtures/leansphincs`: EthLib c4474ed's key_gen (4 cases), sign (5) and verify (26) vectors and leanVM's known answer, converted by `scripts/leansphincs-fixtures.mjs`, which refuses input that differs from their SHA-256 pins.
- **Executable spec.** `contracts/test/spec/LeanSphincsSpec.sol` (206 nSLOC, test only): leanVM's verification in plain Solidity, which passes every fixture.
- **Differential fuzzing.** `contracts/test/LeanSphincsDiff.t.sol` checks that the verifier, the spec and leanVM's signer (through forge's FFI) agree on every vector, on the signer's signatures and their mutations, and on random inputs. `contracts/test/LeanSphincsVerifier.t.sol` checks that the verifier rejects a change to every field of a signature, any other key or message, and any other length, and pins gas ceilings.
- **Compiler.** The project's default profile: solc 0.8.39, optimizer 200 runs, EVM prague, no metadata. Its runtime code is 2,758 bytes.

### Out of scope

- **Safe v1.5.0 base as published**: the unchanged lines of `contracts/src/safe`.
- **Safu 2.0.4's verifier** (`LeanSphincsLayeredAsm`, 295 nSLOC, byte-identical to nconsigny/SPHINCS- commit 4c76aaf) and the earlier `SafuOwner` and `SafuOwnerFactory`, now test fixtures in `contracts/test/legacy`, with which local tests build 2.0.4 Safes. The verifier stays on chain for Safes not yet upgraded; Safu 2.0.5 never calls it.
- **Off-chain code**: the SDK, the signer, the backend and the app. The signer vendors leanVM's `lean_sphincs` and `keccak256` at b813e67 byte for byte (`sdk/wasm/vendor/leanvm`, with a `PINNED` file and SHA-256 sums) except `signing-key.patch` (+66 / −29 lines in `lib.rs` and `scheme.rs`). The patch adds a `SigningKey` that keeps the top tree between signatures and wipes its copies of `SK.seed` and `SK.prf` on drop; signatures stay byte-identical, as EthLib's vectors and the known answer check in CI. Firms may quote a review of the patch and of safu's wasm adapter over the crates (`sdk/wasm/signer`, 172 SLOC of Rust) as an option.

### Design context: the upgrade from 2.0.4

Safes on Safu 2.0.4 and the earlier safu deployments have owners with keys in 2.0.4's layout (`root ‖ P`), which the 2.0.5 verifier does not accept. They move to 2.0.5 with one `SafuMigration.migrate` that installs each owner's new key (same seed, leanVM's layout), signed at the Safe's threshold by the current owners with their earlier keys.

The new keys are collected off chain, per Safe. Each owner's earlier `SafuOwner` signs, through ERC-1271, the typed-data registration `PQOwnerRegistration(address safe, bytes32 publicKey)` under the domain `{name: "safu", version: "1", chainId}`. The backend verifies it with an `eth_call` to `isValidSignature`, and accepts it only from a current owner and for a key proven under the 2.0.5 verifier. The app blocks signing an upgrade with any key that is not a verified registration of a current owner, and the SDK's signing policy refuses a migrate that installs a current owner's earlier key.

This process is in scope as design context: whether the on-chain upgrade is safe given it. Its off-chain code is not.

### Known limitations

- **Secrets in wasm memory.** The signer wipes the seed and `SK.prf`, but values derived while signing, such as FORS secrets, can stay in freed wasm heap. The app keeps the key in a signing Web Worker and terminates the worker on lock, which discards its whole wasm memory.
- **The EIP-7623 calldata floor sets the cost of PQ transactions.** Each signature adds 7,840 bytes of `execTransaction` calldata, which the floor prices at about 310,000 gas, above the about 221,000 its calldata and execution would cost otherwise. A native transfer costs 335,510 gas from a 1-of-1 Safe and 645,390 from a 2-of-3. 2.0.5's verifier, about 5.5K gas cheaper per signature than 2.0.4's, leaves both within 200 gas of 2.0.4's.
- **No on-chain check of the key layout.** `migrate` installs the keys it is given. Upgrading with the owners' earlier keys leaves a Safe no key can sign for, as a test shows; only the off-chain checks above prevent it.
- **Signature limit.** A key may sign at most 2³⁰ messages. The verifier is stateless and cannot count them; the signer must.

### Repository access

The code is open source at https://github.com/BermudaBay/safu. The README lists what is published code and what is safu's own: https://github.com/BermudaBay/safu#readme

## Required proposal contents

Proposals must cover all six items below. Bermuda compares quotes on effort and expertise, so incomplete proposals cannot be ranked. Firms may quote for all components or for individual ones.

1. **Quote per component.** Separate prices for the leanSPHINCS specification review, the verifier with formal verification, and the Safu contracts, plus the total.
2. **Indicative threats and out-of-scope risks.** The threats you expect per area, which will be turned into a threat model during the audit. State what you consider out of scope.
   - Hash-based signatures: parameter choice, forgery, key and signature limits
   - On-chain verification: assembly correctness, conformance to leanVM's specification, gas griefing, ERC-1271 handling
   - Migration and upgrade: the last ECDSA step, leftover modules, owners or guards, and the move of earlier safu Safes to new keys
3. **Auditor profiles.** For every auditor on the engagement: background, relevant past audits and fit. Bermuda looks for proven experience in:
   - Hash-based post-quantum signatures (SPHINCS+, SLH-DSA, XMSS, WOTS)
   - Safe smart accounts and ERC-1271
   - EVM assembly and formal verification
   - Lean
4. **AI and tooling.** How AI will be used: models, harnesses, agents, and how humans validate AI findings. List all other tools (static analysis, symbolic execution, fuzzers, provers).
5. **Fuzzing and formal verification.** Where each adds the most assurance (verifier against leanVM's Lean statement, signature checks, migration), with methods, typical effort and expected coverage. Bermuda plans two independent rounds of formal verification.
6. **Effort and cost transparency.** Total hours per auditor, cost per auditor-hour, and total AI tokens spent (estimate and cost).

### Pricing template

Please include these figures in your proposal.

**Quote per component** (auditors, hours and quote in USD for each line)

- leanSPHINCS specification review (leanVM's: 316 lines of LaTeX, ~1,040 lines of Lean)
- Verifier (304 nSLOC assembly), incl. formal verification
- Safu contracts (159 nSLOC) and Safe v1.5.0 changes (144 nSLOC, incl. multi-guard)
- Fuzzing (optional)
- Additional formal verification (optional)
- Signer patch and wasm adapter (optional)
- Total

**Per auditor**

- Name and role
- Relevant experience
- Components covered
- Hours
- Rate in USD per hour
- Cost in USD

**AI usage**

- Total tokens spent and their cost in USD

## Evaluation and process

Bermuda selects auditors on expertise fit first and price second. Proposals are compared on:

- Proven experience with hash-based signatures, Safe, EVM assembly and Lean
- Quality of the indicative threats and out-of-scope risks, and depth of the methodology, including AI, fuzzing and formal verification
- Transparency of hours, rates and token spend
- Price per component and in total
- Availability against the completion date

### Process

1. Firm reviews the public repository.
2. Firm submits its proposal with all six required items.
3. Bermuda holds calls with shortlisted firms.
4. Bermuda selects firms per component, including two independent formal verification teams.
5. Audit, fix review and final public report.

### Funding

Bermuda estimates the engagement at USD 145,000–640,000 in three tiers. Which tier is commissioned depends on the funds collected and the offers received. Bermuda collects the funds through donations. Bermuda invites TheDAO Security Fund, the Arbitrum Security Council, Justin Drake and Taylor Monahan to help oversee the selection of providers and the disbursement of funds after collection. Engagements start as funding is secured. Any unused funds will be donated to TheDAO Security Fund.

| Tier | Scope | Estimate (USD) |
| --- | --- | --- |
| Basic | Manual audit, property-level formal verification in two independent rounds, fuzzing, AI-assisted review and fix review | ~145k |
| Good | Basic plus an independent re-audit by a second firm and a full functional-correctness proof of the verifier against the Lean specification in two rounds | ~290k |
| Deep | Premium-depth audit and deep formal verification by top teams, or alternative approaches for hardened security | ~640k |
