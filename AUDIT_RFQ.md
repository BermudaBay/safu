# Safu Post Quantum Safe Audit RFQ

Bermuda requests quotes for an audit of safu's on-chain core, Safu 2.0.6: 843 lines of new, changed or copied code, namely ethereum/lean-sphincs' standalone verifier (640 lines of Geas EVM assembly and 23 nSLOC of Solidity), 169 nSLOC of safu's Solidity (incl. inline assembly) in four files and the changes to the Safe v1.5.0 base, plus the leanSPHINCS specification it implements (ethereum/lean-sphincs' normative Lean specification, 363 lines). The code is open source, so firms can review it before quoting.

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
| Framework | Foundry (forge, solc 0.8.39, optimizer 200 runs, EVM prague), forge-std v1.17.0; the verifier: geas v0.3.3, target Shanghai |
| Languages | Solidity incl. inline assembly; the verifier in Geas EVM assembly; specification in Lean |
| Lines of code | 843 new, changed or copied: the leanSPHINCS verifier (ethereum/lean-sphincs' standalone verifier, copied as is: 640 lines of Geas, 23 nSLOC of Solidity), 169 nSLOC of safu contracts and 11 changed in Safe v1.5.0. The rest of Safe v1.5.0 as published. Specification: 363 lines of Lean in 5 files (ethereum/lean-sphincs) |
| Latest audit completion date | ASAP |

## Project description

safu is a post-quantum Safe: Safu 2.0.6, built on Safe v1.5.0, whose owners sign with leanSPHINCS, a hash-based signature scheme. Existing ECDSA Safes migrate in place and keep their address and assets, and so do Safes of Safu 2.0.5, the earlier deployment, whose keys use leanSPHINCS's previous parameters. It works on today's Ethereum, with no new EIPs.

### What safu does

Safes hold some of the largest balances on Ethereum, and nearly all of them are controlled by ECDSA keys that a quantum computer could break once their public keys are exposed. safu replaces those owners with hash-based post-quantum keys, so the Safe's funds no longer depend on elliptic-curve signatures.

### How it works

- **SafuOwner contracts.** Each leanSPHINCS public key (40 bytes, `PK.seed ‖ PK.root`) lives in its own owner contract, created via CREATE2 by the SafuOwnerFactory, which accepts only 40-byte keys. The Safe asks it to check signatures through ERC-1271. The key signs the 40-byte message `0x0000000000000000 ‖ keccak256(abi.encode(owner, hash))`, so a signature is bound to its owner contract. The owner calls the verifier's `verify(bytes pk, bytes message, bytes sig)` in the canonical ABI encoding and treats `false` and a verifier call that reverts or runs out of gas alike as an invalid signature; it and the factory accept only a verifier with the pinned runtime codehash (`LeanSphincs.requireValidVerifier`).
- **Safu singleton.** A Safe v1.5.0 subclass whose `checkNSignatures` accepts only ERC-1271 signatures from factory-registered leanSPHINCS owners. Stored message approvals are ignored, and signers and modules must be reachable in their linked lists. Guards are Safe v1.5.0's: one transaction guard and one module guard.
- **SafuMigration.** A delegatecall-only contract that switches a Safe 1.3.0 / 1.4.1 / 1.5.0 proxy, or a Safe of an earlier safu deployment (SafePQ 1.5.0, Safu 2.0.0 to 2.0.5), in place to Safu 2.0.6: it adds the leanSPHINCS owners, removes all other owners, disables modules and clears guards. On a Safu 2.0.6 Safe it only sets the owners, the threshold and the fallback handler. A Safu 2.0.5 Safe upgrades with the signatures of its 2.0.5 owners, which the deployed 2.0.5 verifier checks (leanVM b813e67: 32-byte keys, 7,740-byte signatures, 127-bit), and installs the 2.0.6 keys of the same seeds; each new key is first registered through its 2.0.5 owner contract (ERC-1271), off chain, so that co-owners can check the keys they install.
- **leanSPHINCS verifier.** ethereum/lean-sphincs' standalone verifier at da3cf13, copied byte for byte: `asm/main.eas`, Geas EVM assembly for Shanghai (PUSH0), which geas v0.3.3 assembles into a 10,487-byte runtime, an 18-byte constructor (`asm/ctor.eas`) in front of it for the 10,505-byte init code, and `src/LeanSphincs.sol`, which pins the runtime's keccak256 as `RUNTIME_CODEHASH`. It verifies `leanSPHINCS:160-v1`, FIPS 205 (SLH-DSA) on Keccak-256 with WOTS+C one-time signatures and a hypertree of three layers (n = 20, heights 5, 5 and 20 from the bottom, FORS 17×10, WOTS+C with 40 chains of 16 positions, target sum 375). Public keys and messages are 40 bytes, signatures 6,772; the specification states 159-bit strong unforgeability (single user, random permutation model) for 130,687 signing requests per key, repeated ones included, in the standard profile that safu's signer uses. Its ABI is `verify(bytes pk, bytes message, bytes sig)`: a key, message or signature of another length, an off-sum codeword or a wrong root returns false; for inputs of 40, 40 and 6,772 bytes, calldata other than their canonical 7,108-byte encoding reverts, as does a call with value. A valid signature costs about 80.7K gas. safu deploys upstream's init code as is, with CREATE2 through the deterministic deployer. No leanVM release implements this parameter set: safu's signer is leanVM's at ae8153d, the merge of its pull request #1076 (n = 18), moved to it by safu's `n20.patch` and checked against ethereum/lean-sphincs' vectors.
- **Signer and SDK.** leanVM's Rust signer, vendored with two patches (one for the parameter set), compiled to wasm and inlined into the TypeScript SDK, next to the b813e67 signer of Safu 2.0.5's keys; the app signs in a Web Worker. Seeds come from the browser CSPRNG, are sealed with PBKDF2-SHA256 (600k) and AES-256-GCM, and back up as 25 words.
- **SDK and backend for private self-hosting.** Anyone can self-host the SDK and the backend privately. One container serves the web app and an API with an optional relayer (gas refunds, fee rebalancing via CoW Protocol).

### Status

- Open-source contracts (LGPL-3.0; verifier MIT OR Apache-2.0) and SDK (MIT)
- Core components build on Ethereum research: leanSPHINCS as ethereum/lean-sphincs specifies it, with its Geas verifier and Python reference signer (https://github.com/ethereum/lean-sphincs), and leanVM's Rust implementation (https://github.com/leanEthereum/leanVM), which safu moves to that parameter set with a patch
- Not audited yet. Only the Safe v1.5.0 base has upstream audits (Certora, Ackee). ethereum/lean-sphincs states that its scheme is under audit, and that audit's scope includes the verifier (`evm/asm`, `evm/bytecode`, `evm/src`); the verifier stays in this audit's scope

### Objectives of this audit

1. Find and fix vulnerabilities in the contracts and the verifier.
2. Establish whether the leanSPHINCS integration is safe to hold large Safe balances.
3. Give Safe users and security funds a public report they can rely on.

## Security service scope

The on-chain verifier decides what counts as a valid signature, so the audit covers everything a signature has to pass: the leanSPHINCS specification, the assembly verifier, the safu contracts and the changes to the Safe v1.5.0 base. The code in scope is the verifier in `contracts/lean-sphincs` (`asm/`, the `bytecode/` assembled from it, and `src/`) and `contracts/src`, of which `contracts/src/safe` only the changed lines.

### Code in scope

nSLOC as counted in the README: comments and blank lines dropped, a statement split over several lines counted once, inline assembly counted line by line. Geas is counted line by line, comments and blank lines dropped.

| File (in `contracts`) | nSLOC | Focus |
| --- | --- | --- |
| `lean-sphincs/asm/main.eas` | 625 (Geas) | ethereum/lean-sphincs' verifier, copied as is: conformance to the Lean specification and formal verification against it, assembly correctness (stack, memory layout, the checks of the calldata), gas |
| `lean-sphincs/asm/ctor.eas` | 15 (Geas) | The non-payable constructor that returns the runtime |
| `lean-sphincs/bytecode/` | assembled | `leansphincs.hex` (runtime, 10,487 bytes) and `leansphincs_initcode.hex` (10,505 bytes), as geas v0.3.3 assembles them from `asm/`; Safu deploys the init code as is |
| `lean-sphincs/src/ILeanSphincs.sol`, `LeanSphincs.sol` | 23 | The interface, `verify(bytes pk, bytes message, bytes sig)`, and the library that pins `RUNTIME_CODEHASH` (`requireValidVerifier`): another length, an off-sum codeword or a wrong root returns false; for the right lengths, non-canonical calldata (offsets, dirty padding, cut or extended) or a call with value reverts |
| `src/Safu.sol` | 36 | Signature checks: only ERC-1271 signatures of factory-registered owners, stored approvals ignored, linked-list integrity |
| `src/SafuMigration.sol` | 82 | Migration of ECDSA Safes and upgrade of earlier safu Safes, Safu 2.0.5 among them: version checks, leftover owners, modules and guards |
| `src/SafuOwner.sol` | 23 | The binding of key and owner contract, the 40-byte message, the verifier pinned by its codehash, the verifier call that never reverts (`staticcall`) |
| `src/SafuOwnerFactory.sol` | 28 | CREATE2 owner addresses of 40-byte keys, registration of the owners it deployed only, the verifier pinned by its codehash |
| `src/safe/` (Safe v1.5.0 base) | 11 changed (+8 / −3) | 37 of 38 files byte-identical to upstream v1.5.0 (audited). The changes: virtual `VERSION`, `signedMessages` and `checkNSignatures` |
| Total | 843 | 640 lines of Geas and 203 nSLOC of Solidity |

### Specification in scope

leanSPHINCS as ethereum/lean-sphincs specifies it at commit da3cf13 (https://github.com/ethereum/lean-sphincs/tree/da3cf13ac0e3fb9dc7acce7c0f375849a9830cc4), whose Lean specification is normative. SLOC excludes blank lines and comments.

| Component | Language | SLOC | Focus |
| --- | --- | --- | --- |
| Specification, ethereum/lean-sphincs `formal/Scheme/Spec.lean` and the 4 files it imports (Keccak-256, SHAKE256, the random permutation model, the signature-scheme interface) | Lean 4 | 363 | Normative: parameters, encodings, domain separation, message framing, signing and verification. The target for formal verification of the verifier |

ethereum/lean-sphincs' Lean proofs (strong unforgeability at 159 bits, correctness, costs; `formal/Statements`, with the security model and signing limits in `formal/SECURITYMODEL.md`) are upstream's, in the scope of its own audit, and not in this one's.

### How the verifier was built and checked

- **Source.** ethereum/lean-sphincs' `evm/` at da3cf13, copied byte for byte to `contracts/lean-sphincs`: `asm/main.eas` and `asm/ctor.eas`, the bytecode geas v0.3.3 assembles from them, `src/ILeanSphincs.sol`, `src/LeanSphincs.sol`, and upstream's tests (`lean-sphincs/test/LeanSphincs.t.sol`, 41 tests: the Python signer's vectors, every bit flip, ABI edge cases, the constructor and CREATE2, the codehash helpers), which CI runs as is with upstream's `foundry.toml`. `lean-sphincs/PINNED` records the source and `lean-sphincs/SHA256SUMS` the hashes, which CI checks. geas v0.3.3 assembles `asm/` into both hex files byte for byte, as upstream's Makefile checks; safu's CI does not run geas.
- **Deployment.** safu builds none of the verifier. `scripts/build-payloads.mjs` takes upstream's init code as is, checks that it ends with the runtime and that the runtime's keccak256 is `RUNTIME_CODEHASH`, and writes its CREATE2 deployment through the deterministic deployer (salt 0). `SafuOwnerFactory` and every `SafuOwner` refuse, in their constructors, a verifier of any other codehash (`LeanSphincs.requireValidVerifier`).
- **Fixtures.** The test vectors of safu's signer (leanVM's crate with `n20.patch`, whose `write_known_answers` test writes them) as JSON in `contracts/test/fixtures/leansphincs`: its known answer and 21 rejects (the known answer with one bit flipped in the public key, the message, the randomizer, FORS and each layer, and on each layer a counter whose codeword sums to one less or one more than the target), converted by `scripts/leansphincs-fixtures.mjs`, which refuses input that differs from their SHA-256 pins. The verifier comes from ethereum/lean-sphincs and the vectors from safu's signer, so its accepting them checks in CI that the two implement the same scheme. The signer's own tests, also in CI, check it against ethereum/lean-sphincs directly: they reproduce byte for byte the keys and signatures of the Python signer's vectors in `lean-sphincs/test/LeanSphincs.t.sol` and the known answer of the Lean specification (`formal/Tests/Spec.lean`), and agree with upstream's verdict on all 37 of those vectors.
- **Executable spec.** `contracts/test/spec/LeanSphincsSpec.sol` (204 nSLOC, test only): the scheme's verification in plain Solidity, following `Scheme/Spec.lean`, which passes every fixture.
- **Differential fuzzing.** `contracts/test/LeanSphincsDiff.t.sol` checks that the verifier, the spec and safu's signer (through forge's FFI) agree on every vector, on the signer's signatures and their mutations, keys and messages cut or extended among them, and on random inputs. `contracts/test/LeanSphincsVerifier.t.sol` checks that the verifier rejects a change to every field of a signature and any other key or message, returns false for any other length, reverts on a nonzero padding byte and on calldata cut or extended, and pins gas ceilings.
- **Gas.** As a call frame in forge, a valid signature costs 80,711 gas on average (80,658–80,766 over 128 of the signer's signatures), a random signature 23,267 (23,215–23,335; rejected early), an input of another length 510. Upstream's README gives 80,817–80,895 for a warm call.

### Out of scope

- **Safe v1.5.0 base as published**: the unchanged lines of `contracts/src/safe`.
- **Off-chain code**: the SDK, the signer, the backend and the app. The signer vendors leanVM's `lean_sphincs` and `keccak256` at ae8153d byte for byte (`sdk/wasm/vendor/leanvm`, with a `PINNED` file and SHA-256 sums) except `signing-key.patch` (+48 / −3 lines in `lib.rs` and `scheme.rs`) and `n20.patch` (+75 / −73 in `lib.rs`, `hash.rs`, `wots.rs`, `scheme.rs` and a test), and the two known-answer files the patched crate writes, and the same crates at b813e67 for Safu 2.0.5's keys (`sdk/wasm/vendor/leanvm-b813e67`, with its own `signing-key.patch`, +66 / −29). `signing-key.patch` adds a `SigningKey` that keeps the top tree between signatures (leanVM's `sign` rebuilds it each time) and wipes its copies of `SK.seed` and `SK.prf` on drop; `n20.patch` sets the parameters of `leanSPHINCS:160-v1` and the digest's split into FORS bytes, tree index and leaf. The patched signer's signatures match ethereum/lean-sphincs' vectors byte for byte, and the b813e67 signer's leanVM's known answer and EthLib's vectors, as CI checks. Firms may quote a review of the patches and of safu's wasm adapter over both crates (`sdk/wasm/signer`, 223 SLOC of Rust) as an option.

### Known limitations

- **Secrets in wasm memory.** The signer wipes the seed and `SK.prf`, but values derived while signing, such as FORS secrets, can stay in freed wasm heap. The app keeps the key in a signing Web Worker and terminates the worker on lock, which discards its whole wasm memory.
- **Calldata sets most of the cost of PQ transactions.** Each signature adds 6,869 bytes of `execTransaction` calldata, which the EIP-7623 calldata floor prices at about 271,000 gas. With one signature a transaction pays its standard cost; from two, the floor sets the price of a transfer. In forge, a native transfer costs 307,909 gas from a 1-of-1 Safe and 568,620 from a 2-of-3, its floor (568,980 for its second); on a mainnet fork, 569,370 for a 2-of-3 Safe's first.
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

- leanSPHINCS specification review (ethereum/lean-sphincs' Lean specification, 363 lines)
- Verifier (640 lines of Geas assembly and 23 nSLOC of Solidity, ethereum/lean-sphincs'), incl. formal verification
- Safu contracts (169 nSLOC) and Safe v1.5.0 changes (11 nSLOC)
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
