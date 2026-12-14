# Safu Post Quantum Safe Audit RFQ

Bermuda requests quotes for an audit of safu's on-chain core, Safu 2.0.6: 836 nSLOC of new, changed or copied Solidity (incl. inline assembly), six files, ethereum/lean-sphincs' verifier among them, and the changes to the Safe v1.5.0 base, plus the leanSPHINCS specification it implements (ethereum/lean-sphincs' normative Lean specification, 367 lines). The code is open source, so firms can review it before quoting.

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
| Languages | Solidity incl. inline assembly; specification in Lean |
| Lines of code | 836 nSLOC new, changed or copied: the 655 nSLOC leanSPHINCS verifier (ethereum/lean-sphincs' reference verifier, copied as is), 170 nSLOC of safu contracts and 11 changed in Safe v1.5.0. The rest of Safe v1.5.0 as published. Specification: 367 lines of Lean in 5 files (ethereum/lean-sphincs) |
| Latest audit completion date | ASAP |

## Project description

safu is a post-quantum Safe: Safu 2.0.6, built on Safe v1.5.0, whose owners sign with leanSPHINCS, a hash-based signature scheme. Existing ECDSA Safes migrate in place and keep their address and assets, and so do Safes of Safu 2.0.5, the earlier deployment, whose keys use leanSPHINCS's previous parameters. It works on today's Ethereum, with no new EIPs.

### What safu does

Safes hold some of the largest balances on Ethereum, and nearly all of them are controlled by ECDSA keys that a quantum computer could break once their public keys are exposed. safu replaces those owners with hash-based post-quantum keys, so the Safe's funds no longer depend on elliptic-curve signatures.

### How it works

- **SafuOwner contracts.** Each leanSPHINCS public key (40 bytes, `PK.seed ‖ PK.root`) lives in its own owner contract, created via CREATE2 by the SafuOwnerFactory, which accepts only 40-byte keys. The Safe asks it to check signatures through ERC-1271. The key signs the 40-byte message `0x0000000000000000 ‖ keccak256(abi.encode(owner, hash))`, so a signature is bound to its owner contract; the owner passes the key and the message to the verifier as words, as its interface takes them.
- **Safu singleton.** A Safe v1.5.0 subclass whose `checkNSignatures` accepts only ERC-1271 signatures from factory-registered leanSPHINCS owners. Stored message approvals are ignored, and signers and modules must be reachable in their linked lists. Guards are Safe v1.5.0's: one transaction guard and one module guard.
- **SafuMigration.** A delegatecall-only contract that switches a Safe 1.3.0 / 1.4.1 / 1.5.0 proxy, or a Safe of an earlier safu deployment (SafePQ 1.5.0, Safu 2.0.0 to 2.0.5), in place to Safu 2.0.6: it adds the leanSPHINCS owners, removes all other owners, disables modules and clears guards. On a Safu 2.0.6 Safe it only sets the owners, the threshold and the fallback handler. A Safu 2.0.5 Safe upgrades with the signatures of its 2.0.5 owners, which the deployed 2.0.5 verifier checks (leanVM b813e67: 32-byte keys, 7,740-byte signatures, 127-bit), and installs the 2.0.6 keys of the same seeds; each new key is first registered through its 2.0.5 owner contract (ERC-1271), off chain, so that co-owners can check the keys they install.
- **leanSPHINCS verifier.** ethereum/lean-sphincs' reference verifier `LeanSphincs.sol` at b8baf1b, which its `evm/gen.py` generates, copied byte for byte: one assembly block that verifies `leanSPHINCS:160-v1`, FIPS 205 (SLH-DSA) on Keccak-256 with WOTS+C one-time signatures and a hypertree of three layers (n = 20, heights 5, 5 and 20 from the bottom, FORS 17×10, WOTS+C with 40 chains of 16 positions, target sum 375). Public keys and messages are 40 bytes, signatures 6,772; the specification states 159-bit strong unforgeability (single user, random permutation model) for 130,687 signing requests per key, repeated ones included, in the standard profile that safu's signer uses. A valid signature costs about 108.4K gas with safu's compiler settings, and every rejection returns false without reverting. No leanVM release implements this parameter set: safu's signer is leanVM's at ae8153d, the merge of its pull request #1076 (n = 18), moved to it by safu's `n20.patch` and checked against ethereum/lean-sphincs' vectors.
- **Signer and SDK.** leanVM's Rust signer, vendored with two patches (one for the parameter set), compiled to wasm and inlined into the TypeScript SDK, next to the b813e67 signer of Safu 2.0.5's keys; the app signs in a Web Worker. Seeds come from the browser CSPRNG, are sealed with PBKDF2-SHA256 (600k) and AES-256-GCM, and back up as 25 words.
- **SDK and backend for private self-hosting.** Anyone can self-host the SDK and the backend privately. One container serves the web app and an API with an optional relayer (gas refunds, fee rebalancing via CoW Protocol).

### Status

- Open-source contracts (LGPL-3.0; verifier MIT) and SDK (MIT)
- Core components build on Ethereum research: leanSPHINCS as ethereum/lean-sphincs specifies it, with its reference verifier and Python signer (https://github.com/ethereum/lean-sphincs), and leanVM's Rust implementation (https://github.com/leanEthereum/leanVM), which safu moves to that parameter set with a patch
- Not audited yet. Only the Safe v1.5.0 base has upstream audits (Certora, Ackee). ethereum/lean-sphincs states that its scheme is under audit; its verifier stays in this audit's scope

### Objectives of this audit

1. Find and fix vulnerabilities in the contracts and the verifier.
2. Establish whether the leanSPHINCS integration is safe to hold large Safe balances.
3. Give Safe users and security funds a public report they can rely on.

## Security service scope

The on-chain verifier decides what counts as a valid signature, so the audit covers everything a signature has to pass: the leanSPHINCS specification, the assembly verifier, the safu contracts and the changes to the Safe v1.5.0 base. The code in scope is `contracts/lean-sphincs/src/LeanSphincs.sol` and `contracts/src`, of which `contracts/src/safe` only the changed lines.

### Code in scope

nSLOC as counted in the README: comments and blank lines dropped, a statement split over several lines counted once, inline assembly counted line by line.

| File (in `contracts`) | nSLOC | Focus |
| --- | --- | --- |
| `lean-sphincs/src/LeanSphincs.sol` | 655 | ethereum/lean-sphincs' verifier, copied as is: conformance to the Lean specification and formal verification against it, assembly correctness (it uses memory from 0 and ends every call in `return`), gas |
| `src/verifier/ILeanSphincsVerifier.sol` | 4 | The verifier's interface, `verify(bytes32 P, bytes32 root, bytes32 m0, bytes32 m1, bytes sig)`: the key's 20-byte halves and the message's last 8 bytes at the start of their words; a nonzero byte after them, or a signature of any length other than 6,772 bytes, returns false |
| `src/Safu.sol` | 36 | Signature checks: only ERC-1271 signatures of factory-registered owners, stored approvals ignored, linked-list integrity |
| `src/SafuMigration.sol` | 82 | Migration of ECDSA Safes and upgrade of earlier safu Safes, Safu 2.0.5 among them: version checks, leftover owners, modules and guards |
| `src/SafuOwner.sol` | 21 | The binding of key and owner contract, the 40-byte message and its words, the non-reverting verifier call |
| `src/SafuOwnerFactory.sol` | 27 | CREATE2 owner addresses of 40-byte keys, registration of the owners it deployed only |
| `src/safe/` (Safe v1.5.0 base) | 11 changed (+8 / −3) | 37 of 38 files byte-identical to upstream v1.5.0 (audited). The changes: virtual `VERSION`, `signedMessages` and `checkNSignatures` |
| Total | 836 | |

### Specification in scope

leanSPHINCS as ethereum/lean-sphincs specifies it at commit b8baf1b (https://github.com/ethereum/lean-sphincs/tree/b8baf1bfaf5037632236cad4cb3479dfc36985fb), whose Lean specification is normative. SLOC excludes blank lines and comments.

| Component | Language | SLOC | Focus |
| --- | --- | --- | --- |
| Specification, ethereum/lean-sphincs `formal/Scheme/Spec.lean` and the 4 files it imports (Keccak-256, SHAKE256, the random permutation model, the signature-scheme interface) | Lean 4 | 367 | Normative: parameters, encodings, domain separation, message framing, signing and verification. The target for formal verification of the verifier |

ethereum/lean-sphincs' Lean proofs (strong unforgeability at 159 bits, correctness, costs; `formal/Statements`, with the security model and signing limits in `formal/SECURITYMODEL.md`) are upstream's and not in scope.

### How the verifier was built and checked

- **Source.** ethereum/lean-sphincs' `evm/src/LeanSphincs.sol` at b8baf1b, which its `evm/gen.py` generates from `scripts/scheme.py`, copied byte for byte to `contracts/lean-sphincs` with upstream's tests (`lean-sphincs/test/LeanSphincs.t.sol`, 38 tests: the Python signer's vectors, rejects, changed lengths and padding), which run as is in their own forge profile. `lean-sphincs/PINNED` records the source and `lean-sphincs/SHA256SUMS` the hashes, which CI checks and which equal those in upstream's `evm/gas.json`.
- **Fixtures.** The test vectors of safu's signer (leanVM's crate with `n20.patch`, whose `write_known_answers` test writes them) as JSON in `contracts/test/fixtures/leansphincs`: its known answer and 21 rejects (the known answer with one bit flipped in the public key, the message, the randomizer, FORS and each layer, and on each layer a counter whose codeword sums to one less or one more than the target), converted by `scripts/leansphincs-fixtures.mjs`, which refuses input that differs from their SHA-256 pins. The verifier comes from ethereum/lean-sphincs and the vectors from safu's signer, so its accepting them checks in CI that the two implement the same scheme. The signer's own tests, also in CI, check it against ethereum/lean-sphincs directly: they reproduce byte for byte the keys and signatures of the Python signer's vectors in `lean-sphincs/test/LeanSphincs.t.sol` and the known answer of the Lean specification (`formal/Tests/Spec.lean`), and agree with upstream's verdict on all 37 of those vectors.
- **Executable spec.** `contracts/test/spec/LeanSphincsSpec.sol` (205 nSLOC, test only): the scheme's verification in plain Solidity, following `Scheme/Spec.lean`, which passes every fixture.
- **Differential fuzzing.** `contracts/test/LeanSphincsDiff.t.sol` checks that the verifier, the spec and safu's signer (through forge's FFI) agree on every vector, on the signer's signatures and their mutations, on nonzero padding and on random inputs. `contracts/test/LeanSphincsVerifier.t.sol` checks that the verifier rejects a change to every field of a signature, any other key or message, nonzero padding and any other length, and pins gas ceilings.
- **Compiler.** The project's default profile: solc 0.8.39, optimizer 200 runs, EVM prague, no metadata; not upstream's (solc 0.8.39, via-ir, 1,000,000 runs, cancun). Its runtime code is 6,088 bytes; a valid signature costs about 108.4K gas, against upstream's at most 91,330 with its settings (a warm call).

### Out of scope

- **Safe v1.5.0 base as published**: the unchanged lines of `contracts/src/safe`.
- **Off-chain code**: the SDK, the signer, the backend and the app. The signer vendors leanVM's `lean_sphincs` and `keccak256` at ae8153d byte for byte (`sdk/wasm/vendor/leanvm`, with a `PINNED` file and SHA-256 sums) except `signing-key.patch` (+48 / −3 lines in `lib.rs` and `scheme.rs`) and `n20.patch` (+75 / −73 in `lib.rs`, `hash.rs`, `wots.rs`, `scheme.rs` and a test), and the two known-answer files the patched crate writes, and the same crates at b813e67 for Safu 2.0.5's keys (`sdk/wasm/vendor/leanvm-b813e67`, with its own `signing-key.patch`, +66 / −29). `signing-key.patch` adds a `SigningKey` that keeps the top tree between signatures (leanVM's `sign` rebuilds it each time) and wipes its copies of `SK.seed` and `SK.prf` on drop; `n20.patch` sets the parameters of `leanSPHINCS:160-v1` and the digest's split into FORS bytes, tree index and leaf. The patched signer's signatures match ethereum/lean-sphincs' vectors byte for byte, and the b813e67 signer's leanVM's known answer and EthLib's vectors, as CI checks. Firms may quote a review of the patches and of safu's wasm adapter over both crates (`sdk/wasm/signer`, 223 SLOC of Rust) as an option.

### Known limitations

- **Secrets in wasm memory.** The signer wipes the seed and `SK.prf`, but values derived while signing, such as FORS secrets, can stay in freed wasm heap. The app keeps the key in a signing Web Worker and terminates the worker on lock, which discards its whole wasm memory.
- **Calldata sets most of the cost of PQ transactions.** Each signature adds 6,869 bytes of `execTransaction` calldata, which the EIP-7623 calldata floor prices at about 271,000 gas. With one signature a transaction pays its standard cost; from two, the floor sets the price or comes close. In forge, a native transfer costs 337,009 gas from a 1-of-1 Safe and 568,410 from a 2-of-3 (575,773 for its first); on a mainnet fork, 573,465 for a 2-of-3 Safe's first.
- **No on-chain check of the keys.** `migrate` installs the public keys it is given; a key nobody holds leaves an owner that can never sign. Off chain, the backend queues a migration only if each new key has a KeyProof under the 2.0.6 verifier.
- **Signature limit.** A key may serve at most 130,687 signing requests, repeated and failed ones included. The verifier is stateless and cannot count them, and the signer does not.

### Repository access

The code is open source at https://github.com/BermudaBay/safu. The README lists what is published code and what is safu's own: https://github.com/BermudaBay/safu#readme

## Required proposal contents

Proposals must cover all six items below. Bermuda compares quotes on effort and expertise, so incomplete proposals cannot be ranked. Firms may quote for all components or for individual ones.

1. **Quote per component.** Separate prices for the leanSPHINCS specification review, the verifier with formal verification, and the Safu contracts, plus the total.
2. **Indicative threats and out-of-scope risks.** The threats you expect per area, which will be turned into a threat model during the audit. State what you consider out of scope.
   - Hash-based signatures: parameter choice, forgery, key and signature limits
   - On-chain verification: assembly correctness, conformance to the leanSPHINCS specification, gas griefing, ERC-1271 handling
   - Migration and upgrade: the last ECDSA step, leftover modules, owners or guards (earlier safu Safes keep lists of up to 8 guards and module guards, packed from Safe's guard slots), and the move of earlier safu Safes to new keys
3. **Auditor profiles.** For every auditor on the engagement: background, relevant past audits and fit. Bermuda looks for proven experience in:
   - Hash-based post-quantum signatures (SPHINCS+, SLH-DSA, XMSS, WOTS)
   - Safe smart accounts and ERC-1271
   - EVM assembly and formal verification
   - Lean
4. **AI and tooling.** How AI will be used: models, harnesses, agents, and how humans validate AI findings. List all other tools (static analysis, symbolic execution, fuzzers, provers).
5. **Fuzzing and formal verification.** Where each adds the most assurance (verifier against ethereum/lean-sphincs' Lean specification, signature checks, migration), with methods, typical effort and expected coverage. Bermuda plans two independent rounds of formal verification.
6. **Effort and cost transparency.** Total hours per auditor, cost per auditor-hour, and total AI tokens spent (estimate and cost).

### Pricing template

Please include these figures in your proposal.

**Quote per component** (auditors, hours and quote in USD for each line)

- leanSPHINCS specification review (ethereum/lean-sphincs' Lean specification, 367 lines)
- Verifier (655 nSLOC assembly, ethereum/lean-sphincs'), incl. formal verification
- Safu contracts (170 nSLOC) and Safe v1.5.0 changes (11 nSLOC)
- Fuzzing (optional)
- Additional formal verification (optional)
- Signer patches (`signing-key.patch`, `n20.patch`) and wasm adapter (optional)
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
