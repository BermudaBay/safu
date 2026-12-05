# Safu Post Quantum Safe Audit RFQ

Bermuda requests quotes for an audit of safu's on-chain core: about 1,860 SLOC of Solidity (incl. inline assembly), of which about 420 nSLOC are new or changed, plus the leanSPHINCS specification it implements (about 1,100 lines of Lean). The code is open source, so firms can review it before quoting.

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
| Framework | Foundry (forge, solc 0.8.39; verifier pinned to solc 0.8.33 via-IR), forge-std v1.17.0 |
| Languages | Solidity incl. inline assembly; specification in Lean |
| Lines of code | ~1,860 SLOC of Solidity. About 420 nSLOC new or changed: 157 safu contracts, 144 changed in Safe v1.5.0, 119 changed in the 388 nSLOC leanSPHINCS verifier. The rest of Safe v1.5.0 as published. Specification: ~1,100 lines of Lean in 14 files |
| Latest audit completion date | ASAP |

## Project description

safu is a post-quantum Safe: Safu 2.0.3, built on Safe v1.5.0, whose owners sign with leanSPHINCS, a hash-based signature scheme. Existing ECDSA Safes migrate in place and keep their address and assets. It works on today's Ethereum, with no new EIPs.

### What safu does

Safes hold some of the largest balances on Ethereum, and nearly all of them are controlled by ECDSA keys that a quantum computer could break once their public keys are exposed. safu replaces those owners with hash-based post-quantum keys, so the Safe's funds no longer depend on elliptic-curve signatures.

### How it works

- **SafuOwner contracts.** Each leanSPHINCS public key (32 bytes) lives in its own owner contract, created via CREATE2 by the SafuOwnerFactory. The Safe asks it to check signatures through ERC-1271.
- **Safu singleton.** A Safe v1.5.0 subclass whose `checkNSignatures` accepts only ERC-1271 signatures from factory-registered SPHINCS owners. Stored message approvals are ignored, and signers and modules must be reachable in their linked lists. Safu also supports up to 8 transaction and module guards.
- **SafuMigration.** A delegatecall-only contract that switches a Safe 1.3.0 / 1.4.1 / 1.5.0 proxy in place to Safu: it adds the SPHINCS owners, removes all ECDSA owners, disables modules and clears guards.
- **leanSPHINCS verifier.** An assembly verifier for the "layered" parameter set (Keccak-256, n = 16, hypertree 10+8+8, FORS 24×10, WOTS+C). Signatures are 7,740 bytes, with 127-bit security up to ~1.18·10⁹ signatures per key.
- **Signer and SDK.** A Rust signer compiled to wasm and inlined into the TypeScript SDK. Seeds come from the browser CSPRNG, are sealed with PBKDF2-SHA256 (600k) and AES-256-GCM, and back up as 25 words.
- **SDK and backend for private self-hosting.** Anyone can self-host the SDK and the backend privately. One container serves the web app and an API with an optional relayer (gas refunds, fee rebalancing via CoW Protocol).

### Status

- Open-source contracts (LGPL-3.0) and SDK (MIT)
- Core components build on Ethereum Foundation research: leanSPHINCS from https://github.com/ethereum/EthLib/pull/152 and Nicolas Consigny's SPHINCS work at https://github.com/nconsigny/SPHINCS-
- Not audited yet. Only the Safe v1.5.0 base has upstream audits (Certora, Ackee)

### Objectives of this audit

1. Find and fix vulnerabilities in the contracts and the verifier.
2. Establish whether the leanSPHINCS integration is safe to hold large Safe balances.
3. Give Safe users and security funds a public report they can rely on.

## Security service scope

The on-chain verifier decides what counts as a valid signature, so the audit covers everything a signature has to pass: the leanSPHINCS specification, the assembly verifier, the safu contracts and Safu's changes to Safe v1.5.0.

### Code in scope

SLOC excludes blank lines and comments; Solidity figures are nSLOC as counted in the README. About 420 nSLOC of Solidity are new or changed; the rest of Safe v1.5.0 is used as published.

| Component | Language | SLOC | Focus |
| --- | --- | --- | --- |
| leanSPHINCS parameter set (EthLib PR #152, not merged; pinned at commit aa99d5f) | Lean (specification) | ~1,100 (14 files) | Parameters, security level, the 2³⁰ signature limit, domain separation |
| leanSPHINCS verifier (LeanSphincsLayeredAsm.sol) | Solidity / assembly | 388, of which 119 differ from upstream (nconsigny/SPHINCS- commit 4c76aaf) | Conformance to the spec, formal verification, solc 0.8.33 via-IR compiler risk. About 31% of the code differs from upstream (unrolled layerRoot loops, new chainBlock function, own interface), and the upstream Lean proofs do not cover the layered variant |
| Safu contracts (Safu, SafuMigration, SafuOwner, SafuOwnerFactory) | Solidity | 157 | Signature checks, migration from ECDSA Safes, owner registration, linked-list integrity |
| Safe v1.5.0 base | Solidity | 1,308, of which 144 changed (+92 / −52) | 33 of 39 files byte-identical to upstream (audited). Review the 144 changed nSLOC: virtual VERSION, signedMessages and checkNSignatures, and the new GuardList for up to 8 transaction and module guards |
| Total | | ~1,860 Solidity + ~1,100 Lean | |

### Repository access

The code is open source at https://github.com/BermudaBay/safu. The README lists what is published code and what is safu's own: https://github.com/BermudaBay/safu#readme

## Required proposal contents

Proposals must cover all six items below. Bermuda compares quotes on effort and expertise, so incomplete proposals cannot be ranked. Firms may quote for all components or for individual ones.

1. **Quote per component.** Separate prices for the leanSPHINCS specification review, verifier formal verification, and the Safu contracts with Safe v1.5.0 changes, plus the total.
2. **Indicative threats and out-of-scope risks.** The threats you expect per area, which will be turned into a threat model during the audit. State what you consider out of scope.
   - Hash-based signatures: parameter choice, forgery, key and signature limits
   - On-chain verification: assembly correctness, gas griefing, ERC-1271 handling
   - Migration from ECDSA Safes: the last ECDSA step, leftover modules, owners or guards, and the new multi-guard list (up to 8 guards, sharing storage slots with Safe v1.5.0)
3. **Auditor profiles.** For every auditor on the engagement: background, relevant past audits and fit. Bermuda looks for proven experience in:
   - Hash-based post-quantum signatures (SPHINCS+, XMSS, WOTS)
   - Safe smart accounts and ERC-1271
   - EVM assembly and formal verification
   - Lean
4. **AI and tooling.** How AI will be used: models, harnesses, agents, and how humans validate AI findings. List all other tools (static analysis, symbolic execution, fuzzers, provers).
5. **Fuzzing and formal verification.** Where each adds the most assurance (verifier against the Lean specification, signature checks, migration), with methods, typical effort and expected coverage. Bermuda plans two independent rounds of formal verification.
6. **Effort and cost transparency.** Total hours per auditor, cost per auditor-hour, and total AI tokens spent (estimate and cost).

### Pricing template

Please include these figures in your proposal.

**Quote per component** (auditors, hours and quote in USD for each line)

- leanSPHINCS specification review (~1,100 lines of Lean)
- Verifier (388 nSLOC assembly), incl. formal verification
- Safu contracts (157 nSLOC) and Safe v1.5.0 changes (144 nSLOC, incl. multi-guard)
- Fuzzing (optional)
- Additional formal verification (optional)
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
