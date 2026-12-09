# Safu Post Quantum Safe Audit RFQ

Bermuda requests quotes for an audit of safu's on-chain core, Safu 2.0.6: 619 nSLOC of new or changed Solidity (incl. inline assembly), six files and the changes to the Safe v1.5.0 base, plus the leanSPHINCS specification it implements (leanVM's, about 1,120 lines of Lean and 188 lines of LaTeX). The code is open source, so firms can review it before quoting.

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
| Lines of code | 619 nSLOC new or changed: the 305 nSLOC leanSPHINCS verifier, 170 nSLOC of safu contracts and 144 changed in Safe v1.5.0. The rest of Safe v1.5.0 as published. Specification: ~1,120 lines of Lean in 6 files and 188 lines of LaTeX, both leanVM's |
| Latest audit completion date | ASAP |

## Project description

safu is a post-quantum Safe: Safu 2.0.6, built on Safe v1.5.0, whose owners sign with leanSPHINCS, a hash-based signature scheme. Existing ECDSA Safes migrate in place and keep their address and assets, and so do Safes of Safu 2.0.5, the earlier deployment, whose keys use leanSPHINCS's previous parameters. It works on today's Ethereum, with no new EIPs.

### What safu does

Safes hold some of the largest balances on Ethereum, and nearly all of them are controlled by ECDSA keys that a quantum computer could break once their public keys are exposed. safu replaces those owners with hash-based post-quantum keys, so the Safe's funds no longer depend on elliptic-curve signatures.

### How it works

- **SafuOwner contracts.** Each leanSPHINCS public key (36 bytes, `PK.seed ‖ PK.root`) lives in its own owner contract, created via CREATE2 by the SafuOwnerFactory, which accepts only 36-byte keys. The Safe asks it to check signatures through ERC-1271. The key signs the 36-byte message `0x00000000 ‖ keccak256(abi.encode(owner, hash))`, so a signature is bound to its owner contract.
- **Safu singleton.** A Safe v1.5.0 subclass whose `checkNSignatures` accepts only ERC-1271 signatures from factory-registered leanSPHINCS owners. Stored message approvals are ignored, and signers and modules must be reachable in their linked lists. Safu also supports up to 8 transaction and module guards.
- **SafuMigration.** A delegatecall-only contract that switches a Safe 1.3.0 / 1.4.1 / 1.5.0 proxy, or a Safe of an earlier safu deployment (SafePQ 1.5.0, Safu 2.0.0 to 2.0.5), in place to Safu 2.0.6: it adds the leanSPHINCS owners, removes all other owners, disables modules and clears guards. On a Safu 2.0.6 Safe it only sets the owners, the threshold and the fallback handler. A Safu 2.0.5 Safe upgrades with the signatures of its 2.0.5 owners, which the deployed 2.0.5 verifier checks (leanVM b813e67: 32-byte keys, 7,740-byte signatures, 127-bit), and installs the 2.0.6 keys of the same seeds; each new key is first registered through its 2.0.5 owner contract (ERC-1271), off chain, so that co-owners can check the keys they install.
- **leanSPHINCS verifier.** An assembly verifier for leanSPHINCS as leanVM's pull request #1076 specifies it at 23fc2ef: FIPS 205 (SLH-DSA) on Keccak-256, with WOTS+C one-time signatures and a hypertree of three layers (n = 18, heights 8, 8 and 10 from the bottom, FORS 28×10, WOTS+C with 72 chains). Public keys and messages are 36 bytes, signatures 9,930; the specification states 143-bit classical strong unforgeability for 2³⁰ signatures per key. A valid signature costs about 92.5K gas, and every rejection returns false without reverting. The pull request is a draft: safu re-pins to its merge commit before deploying.
- **Signer and SDK.** leanVM's Rust signer, vendored with one patch, compiled to wasm and inlined into the TypeScript SDK, next to the b813e67 signer of Safu 2.0.5's keys; the app signs in a Web Worker. Seeds come from the browser CSPRNG, are sealed with PBKDF2-SHA256 (600k) and AES-256-GCM, and back up as 25 words.
- **SDK and backend for private self-hosting.** Anyone can self-host the SDK and the backend privately. One container serves the web app and an API with an optional relayer (gas refunds, fee rebalancing via CoW Protocol).

### Status

- Open-source contracts (LGPL-3.0; verifier MIT) and SDK (MIT)
- Core components build on Ethereum research: leanSPHINCS as leanVM specifies, implements and tests it (https://github.com/leanEthereum/leanVM), and Nicolas Consigny's SPHINCS work at https://github.com/nconsigny/SPHINCS-, through Alexander John Lee's gas-optimised version https://github.com/partylikeits1983/leanSPHINCS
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
| `verifier/LeanSphincsVerifier.sol` | 305 | Conformance to leanVM's specification, formal verification against its Lean statement, assembly correctness, gas |
| `verifier/ILeanSphincsVerifier.sol` | 4 | The verifier's interface, `verify(bytes publicKey, bytes message, bytes sig)`: any length other than 36, 36 and 9,930 bytes returns false |
| `Safu.sol` | 36 | Signature checks: only ERC-1271 signatures of factory-registered owners, stored approvals ignored, linked-list integrity |
| `SafuMigration.sol` | 82 | Migration of ECDSA Safes and upgrade of earlier safu Safes, Safu 2.0.5 among them: version checks, leftover owners, modules and guards |
| `SafuOwner.sol` | 21 | The binding of key and owner contract, the 36-byte message, the non-reverting verifier call |
| `SafuOwnerFactory.sol` | 27 | CREATE2 owner addresses of 36-byte keys, registration of the owners it deployed only |
| `safe/` (Safe v1.5.0 base) | 144 changed (+92 / −52) | 33 of 39 files byte-identical to upstream v1.5.0 (audited). The changes: virtual `VERSION`, `signedMessages` and `checkNSignatures`, and the new `GuardList` for up to 8 transaction and module guards |
| Total | 619 | |

### Specification in scope

leanSPHINCS as leanVM specifies it in pull request #1076 at commit 23fc2ef (https://github.com/leanEthereum/leanVM/tree/23fc2efadd510794a15b5d6eea13a881c7cc6bb8), a draft; the audit follows its merge commit once it merges. SLOC excludes blank lines and comments.

| Component | Language | SLOC | Focus |
| --- | --- | --- | --- |
| Specification, `doc/lean_sphincs/main.tex` | LaTeX | 188 | Parameters, security level, the 2³⁰ signature limit, domain separation, message framing, the departures from FIPS 205 |
| Lean statement, `formal/Statement/LeanSphincs.lean` and the 5 files of `formal/Statement` it imports | Lean 4 | ~1,120 | The target for formal verification of the verifier |

leanVM's own Lean proof of the security bound (`formal/lean_sphincs`) is upstream's and not in scope. Its `formal/LIMITATIONS.md` lists what the proofs leave open, among them correctness: no end statement says that an honest signature verifies.

### How the verifier was built and checked

- **Base.** partylikeits1983/leanSPHINCS 8c06e0d (MIT, Nicolas Consigny), a gas-optimised version of the nconsigny/SPHINCS- verifier for the layout of EthLib PR #152. The port keeps its assembly structure and rewrites it to the layout of leanVM's pull request #1076: FIPS 205's 22-byte compressed address, `Th` as the first 18 bytes of `keccak256(PK.seed ‖ ADRS ‖ payload)`, the message framed as `0x00 ‖ 40 ‖ ctx ‖ M` under a fixed 40-byte context, `H_msg` as two calls on a 132-byte input, WOTS+C's encoding hash with address type 7 and a 4-byte big-endian counter, FORS roots compressed by `T_k`, and layer heights 8, 8 and 10 from the bottom.
- **Fixtures.** leanVM's test vectors as JSON in `contracts/test/fixtures/leansphincs`: its known answer and 21 rejects (the known answer with one bit flipped in the public key, the message, the randomizer, FORS and each layer, and on each layer a counter whose codeword sums to one less or one more than the target), converted by `scripts/leansphincs-fixtures.mjs`, which refuses input that differs from their SHA-256 pins. EthLib, whose vectors Safu 2.0.5 used, has dropped leanSPHINCS.
- **Executable spec.** `contracts/test/spec/LeanSphincsSpec.sol` (211 nSLOC, test only): leanVM's verification in plain Solidity, which passes every fixture.
- **Differential fuzzing.** `contracts/test/LeanSphincsDiff.t.sol` checks that the verifier, the spec and leanVM's signer (through forge's FFI) agree on every vector, on the signer's signatures and their mutations, and on random inputs. `contracts/test/LeanSphincsVerifier.t.sol` checks that the verifier rejects a change to every field of a signature, any other key or message, and any other length, and pins gas ceilings.
- **Compiler.** The project's default profile: solc 0.8.39, optimizer 200 runs, EVM prague, no metadata. Its runtime code is 3,076 bytes.

### Out of scope

- **Safe v1.5.0 base as published**: the unchanged lines of `contracts/src/safe`.
- **Off-chain code**: the SDK, the signer, the backend and the app. The signer vendors leanVM's `lean_sphincs` and `keccak256` at 23fc2ef byte for byte (`sdk/wasm/vendor/leanvm`, with a `PINNED` file and SHA-256 sums) except `signing-key.patch` (+62 / −25 lines in `lib.rs` and `scheme.rs`), and the same crates at b813e67 for Safu 2.0.5's keys (`sdk/wasm/vendor/leanvm-b813e67`, with its own patch, +66 / −29). The patch adds a `SigningKey` that keeps the top tree between signatures and wipes its copies of `SK.seed` and `SK.prf` on drop; signatures stay byte-identical, as the known answers (and EthLib's vectors for b813e67) check in CI. Firms may quote a review of the patches and of safu's wasm adapter over both crates (`sdk/wasm/signer`, 223 SLOC of Rust) as an option.

### Known limitations

- **Secrets in wasm memory.** The signer wipes the seed and `SK.prf`, but values derived while signing, such as FORS secrets, can stay in freed wasm heap. The app keeps the key in a signing Web Worker and terminates the worker on lock, which discards its whole wasm memory.
- **The EIP-7623 calldata floor sets the cost of PQ transactions.** Each signature adds about 10,030 bytes of `execTransaction` calldata, which the floor prices at about 397,000 gas, above the about 279,000 its calldata and execution would cost otherwise. A native transfer costs 422,990 gas from a 1-of-1 Safe and 820,390 from a 2-of-3.
- **No on-chain check of the keys.** `migrate` installs the public keys it is given; a key nobody holds leaves an owner that can never sign. Off chain, the backend queues a migration only if each new key has a KeyProof under the 2.0.6 verifier.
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

- leanSPHINCS specification review (leanVM's: 188 lines of LaTeX, ~1,120 lines of Lean)
- Verifier (305 nSLOC assembly), incl. formal verification
- Safu contracts (170 nSLOC) and Safe v1.5.0 changes (144 nSLOC, incl. multi-guard)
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
