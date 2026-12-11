# Audit: scope packet, code freeze, firms, cost

Status: research and design, Dec 11, 2026. Nobody was contacted. Web sources were accessed
2026-12-11 unless another date is given. Cost figures are ranges from public data, not quotes.

## Summary

- **Nobody has publicly audited a Falcon verifier in Cairo** (or in Solidity). The OpenZeppelin
  cairo-pq-verifiers README says "Experimental and unaudited"; StarkWare's blog of 2026-07-20 says
  the same. Our verifier review would be the first.
- **Split the work into two engagements:**
  1. Contracts and the verifier, with a firm that has both Cairo and cryptography depth.
  2. The extension (key derivation, WebAssembly Falcon signer, vault, dapp API), with a wallet or
     browser-security firm.
- **Freeze the class v2 decision first** (SNIP-9, see `gasless.md`) and the verifier choice (baseline,
  PF-small or a newer OZ one). The audit should cover exactly what users will run.
- **Budget:** about $120k–$350k at top-tier firms for everything. A mid-tier or contest mix costs
  roughly half that. Calendar time is about 6–10 weeks of audits plus fix review. Funding
  routes exist (section 5); none is a dedicated Starknet audit subsidy.
- **Fix before sending anything:** `docs/audit-scope.md` says the wallet repo is "(public)". It is
  private and must stay private. Auditors get access under NDA.

## 1. Scope packet

This updates `docs/audit-scope.md`. Line counts are from the working tree on 2026-12-11.

| # | Component | Path | Size | Engagement | Priority |
| --- | --- | --- | --- | --- | --- |
| 1 | Migratable hybrid account v1 (live on mainnet) | `upstream/contracts/src/migratable.cairo`, `utils/` | 456 + 109 lines | Contracts | Must |
| 2 | Hybrid verifier glue (ECDSA + Falcon split, verifier entry points) | `upstream/contracts/src/hybrid.cairo` | 454 lines | Contracts | Must |
| 3 | Verifier switch guard | `upstream/contracts/src/guard.cairo` | 75 lines | Contracts | Must |
| 4 | Class v2 with SNIP-9 V2 (if approved) | `contracts/src/` (new) | ~150–250 lines on top of 1 | Contracts | Must if v2 ships |
| 5 | Rollback helper | `contracts/src/rollback.cairo` | 235 lines | Contracts | Must |
| 6 | Falcon-512 verifier we ship: OZ baseline SHAKE (`upstream/vendor/cairo-pq-verifiers`, pinned `bece5c07`) **or** PF-small patch (`upstream/vendor/provably-fast/falcon-512/`) | ~15,800 / ~20,300 lines, mostly generated | Contracts (crypto) | Must, for the one we ship |
| 7 | Key derivation, migration, rotation, rescue and rollback builders, chain readers | `packages/kit/src/` | ~900 lines TS | Wallet | Must |
| 8 | Falcon in WebAssembly (PQClean `falcon-512/clean` at `0586a824`, glue, build reproducibility, stack wiping, timing) | `packages/kit/wasm/`, `falcon_ref.ts` | 67 lines glue + PQClean | Wallet (crypto) | Must |
| 9 | Extension service worker: vault (scrypt + AES-GCM, IndexedDB), session, dapp API, policy, RPC agreement, swaps, emergency detection | `packages/extension/src/background`, `shared`, `inpage.ts`, `content.ts` | ~3,700 lines TS | Wallet | Must |
| 10 | Extension UI (approval window, what the user sees before signing) | `packages/extension/src/ui` | ~2,450 lines TSX | Wallet | Should (approval window and fee display at least) |
| 11 | Paymaster flow (if v2 ships before the audit) | new | small | Wallet | Must if shipped |

Note: `docs/audit-scope.md` still says "~2,200 lines" for the extension. That is out of date
(about 6,150 lines including the UI).

Generated verifier code: ask the firm to review the **generator, the encoding and hint logic, and
the differential tests** against the reference, not 15,800 lines by hand. Hand over the
generator inputs and vectors (upstream `bench/pf01`, `pf03`, `pf04`).

### Questions for the auditors

Keep the seven questions in `docs/audit-scope.md` and add:

1. Class v2 only:
   - Can an outside execution change keys, the verifier or the class?
   - Can a replay or reentrancy get through?
   - Does the upgrade v1 → v2 keep keys and the verifier?
2. Completeness of the shipped verifier: does it accept every signature the WebAssembly signer
   produces, including edge-case norms? A failure here locks accounts forever (threat model C14).
3. The new derivation profiles (Xverse, the OKX zero-byte variant; see `wallet-upgrades.md`).
4. AVNU paymaster responses: can a malicious paymaster get anything signed beyond the user's
   calls plus one fee transfer?

### Material to send

- Threat model: `docs/threat-model.md`. Update the status of K8, E3 and C12 first.
- Contracts walkthrough: `docs/contracts-walkthrough.md`.
- How to run the tests:
  - `npm test`, `npm run test:contracts`, upstream `scarb test` (109 tests)
  - devnet e2e
  - browser e2e (`e2e/`)
  - `npm run test:independent`
- Toolchain pins: Scarb 2.22.0, snforge 0.65.0, starknet.js 10.8.0, `@noble/post-quantum`
  0.6.1, PQClean `0586a824`.
- Mainnet class hashes and declare transactions: `release/mainnet.json`.
- Prior informal reviews:
  - Upstream `SECURITY.md`: a 2026-10-27 forum review by Carlos (Zealynx) of the upstream class,
    two findings, fixed in `5a1269f`.
  - A 2026-11-16 maintainer finding, fixed in `4832ddd`.

## 2. Code-freeze checklist

Based on the Trail of Bits audit-prep checklist (https://trailofbits.com/skills/audit-prep-assistant/),
the Consensys guide (https://diligence.consensys.io/blog/2019/09/how-to-prepare-for-a-smart-contract-audit)
and the SEAL framework
(https://frameworks.securityalliance.org/external-security-reviews/smart-contracts/expectation.html).

Two weeks before:
- [ ] Decide on class v2 (SNIP-9) and the verifier to ship. Write them down in `docs/project-log.md`.
- [ ] All tests green on a clean clone (`npm ci`; `git submodule update --init`). Contract coverage
      above 80%; dead code removed.
- [ ] Every dependency pinned exactly, dev dependencies included. `playwright ^1.49.1` is still
      a range (threat model E6).
- [ ] Mark vendored and generated code (upstream, OZ verifier, PF patch, PQClean) with a source and
      commit each.
- [ ] Run the Cairo static analysers (Caracal, Amarna) and fix or document their output.
- [ ] Update the threat model and the walkthrough. Mark every OPEN item.
- [ ] Remove secrets from history. Rotate the deployer key and RPC key that were shared in chat
      (`docs/project-log.md`, "Security (urgent)").

Freeze day:
- [ ] Tag `audit-2027-xx` on a dedicated branch. Send the commit hash. Nothing merges into the
      audited paths until the report.
- [ ] A short "how to build and reproduce class hashes" note (`contracts`: `scarb build`;
      `scripts/deploy-mainnet.mts` dry run).
- [ ] Name one contact per engagement. Set up a private channel for findings.

After:
- [ ] Fix on separate commits, one per finding. Fix review round (usually $5k–$20k per pass,
      Sherlock market reference, updated 2026-11-13).
- [ ] Publish the report. Link it from the store listing and README; the listing then drops
      "not yet audited".
- [ ] Bug bounty: Immunefi or Cantina. Example minimums for a critical: OpenZeppelin $5k–$25k
      on Immunefi; Cantina has a free tier capped at $50k
      (https://immunefi.com/bug-bounty/openzeppelin/information/, https://cantina.xyz/solutions/bounties).

## 3. Candidate firms (public evidence only; nobody contacted)

### Contracts and verifier

| Firm | Cairo / Starknet evidence | PQ / crypto evidence | Fit |
| --- | --- | --- | --- |
| **Trail of Bits** | Starknet core contracts (report 2022-11-02); Aura on Starknet (2023-08); StarkEx diff (2025-08); Cairo tools Amarna and a Cairo scanner | liboqs review (2025-04, 5 weeks); QRL ML-DSA + XMSS (announced 2026-08-04); its own ML-DSA/SLH-DSA Go libraries | **Only firm with public evidence in Cairo, PQ crypto and wallets** (Phantom, 2022-11). Top price. |
| **zkSecurity** | Stwo-Cairo verifier for StarkWare (report 2025-08-06, 3 weeks); Herodotus Integrity Cairo verifier (2024-09-23); Tongo on Starknet (2025-10-13) | Lattice-adjacent work (RingSIS in Linea, 2024-06) | Strong for a **verifier** review: proof-system and crypto specialists who audit Cairo verifiers |
| **Nethermind Security** | Argent and Braavos account contracts (PublicAuditReports repo); Ekubo (4,044 LOC, 15 engineer-weeks, 2024-03-22); AVNU paymaster forwarders | None found | Knows the account classes we migrate from |
| **ChainSecurity** | Argent Account + Multisig (2024-05-30); StarkWare Starknet Perpetual (2025-09-15); Herodotus CairoLib (2023-11-10) | None found | Strong on account contracts |
| **Consensys Diligence** | Argent Account & Multisig (2023-06); Argent v3 updates (2024-01) | None found | Also did the MetaMask Starknet Snap (2023-06) |
| **Zellic** | Audits every OpenZeppelin Cairo Contracts release (v1–v4, 2025-01 to 2026-07) | None found | Knows OZ's SRC9 and account code, which is the base of class v2 |
| **Cairo Security Clan** | Starknet-only firm (Argent Gifting, Vesu, Paradex, Ekubo) | None found | Mid-tier price |
| **Code4rena** (contest) | Kakarot Cairo, $170k pot for 15.4k LOC (2024-09); LayerZero Starknet, $100k (2025-10) | — | Option for a second pass after a firm |
| OpenZeppelin | Many Cairo audits | **Wrote cairo-pq-verifiers**, so not independent for item 6 | Possible for the account, not the verifier |

### PQ crypto specialists (verifier soundness, WebAssembly signer, side channels)

| Firm | Evidence |
| --- | --- |
| **Neodyme** | Quantus Network Dilithium + HD wallet in Rust (2 auditors, 2025-11-01 to 12-15; 1 critical, 2 high). This is the closest precedent to our wallet: a PQ scheme plus seed-phrase derivation. https://neodyme.io/reports/Quantus_Dilithium_HDWallet.pdf |
| **Quarkslab** | Found CVE-2024-54137 in HQC, which affected PQClean; offers PQC audits |
| **Halborn** | QRL qrypto.js ML-DSA in pure JavaScript (completed 2026-04-03); also a Chrome extension wallet audit (Fuelet) |
| NCC Group | Falcon implementation research; no public Falcon audit found |

### Browser-extension wallet

| Firm | Evidence |
| --- | --- |
| **Least Authority** | Rabby extension (2024-12-12, second review 2025-09-02); Phantom extension + mobile (2024-06-07); MetaMask Snaps (2023) |
| **Cure53** | Trust Wallet extension (2023-04); MetaMask extension (2017); several Snap pentests |
| **Trail of Bits** | Phantom (2022-11) |
| **Consensys Diligence** | MetaMask Starknet Snap (2023-06, 4 person-days) |
| **Halborn** | Fuelet Chrome extension |

Sources for every row are in the research notes, gathered 2026-12-11: firm report pages, the
Nethermind PublicAuditReports and Cairo-Security-Clan Audit-Portfolio repos,
https://github.com/OpenZeppelin/cairo-contracts/tree/main/audits, https://reports.zksecurity.xyz,
and https://code4rena.com/reports/2024-09-kakarot.

**Shortlist to ask for quotes:**
- Contracts and verifier: Trail of Bits; zkSecurity; ChainSecurity or Nethermind.
- Wallet: Least Authority, Cure53 or Neodyme. Neodyme if the WebAssembly Falcon signer is the
  focus.

## 4. Cost and time

Public reference points:

- **Trail of Bits rate:** $25,000 per engineer-week, from its own Arbitrum ARDC application
  (https://forum.arbitrum.foundation/t/arbitrum-research-development-collective-elections-applications/20805).
  This is the most reliable public rate.
- **SEAL framework** (© 2026):
  - Roughly $1k–$60k per week.
  - Under 1k lines: 1–2 weeks. 1k–4k lines: 2–5 weeks.
- **Sherlock market reference** (published 2026-02-18, updated 2026-11-13,
  https://www.sherlock.xyz/post/smart-contract-audit-pricing-a-market-reference-for-2026):
  - $40k–$100k for a mid-complexity protocol.
  - **Cairo is priced 30–45% above EVM.** This is a vendor claim.
  - Fix review: $5k–$20k.
- **Nethermind on Ekubo:** about 3.6–3.7 engineer-weeks per 1k lines of Cairo
  (https://ekubo.org/docs/integration-guides/reference/audits).
- **Engagement sizes we can compare with:**
  - zkSecurity Stwo-Cairo verifier: 3 weeks.
  - Trail of Bits liboqs: 5 weeks.
  - Neodyme Dilithium + HD wallet: 2 people, about 6 weeks.
  - Hacken wallet audit: 10–20 business days.

Estimates for our scope (inference from the above, not quotes):

| Engagement | Effort | Top tier | Mid tier |
| --- | --- | --- | --- |
| Cairo account v1 + v2 + guard + rollback (~1.5k lines) | 3–6 engineer-weeks, 2–3 weeks calendar | $75k–$150k | $25k–$80k |
| Falcon verifier (generator, encoding, hints, differential tests; one variant) | 2–5 weeks, 1–3 people | $50k–$150k | — |
| Second verifier variant as a diff | +1–2 weeks | +$25k–$50k | — |
| Wallet: kit, WebAssembly signer, service worker, approval UI | 2–4 engineer-weeks, 10–20 business days | $50k–$100k | $25k–$60k |
| Fix review, each round | — | $5k–$20k | $5k–$20k |
| **Total** | **~6–10 weeks calendar** (can run in parallel) | **~$150k–$350k** | **~$80k–$180k** |

Firms often book 4–12 weeks ahead. Ask early.

## 5. Funding

| Route | What | Fit |
| --- | --- | --- |
| Starknet Foundation Seed Grants | Up to $25k in STRK for MVPs not yet in market; KYC/KYB; 3-month spend plan; decision in about 4 weeks (https://www.starknet.io/grants/seed-grants/). The page does not say whether audits are an eligible use. | Good first step; ask whether audits count |
| Starknet Growth Grants | Up to $1M, for live projects (https://www.starknet.io/grants/growth-grants/) | After launch |
| EF + Areta Audit Subsidy Program | Covers up to 30% of audit costs, $1M total, 20+ firms, monthly cohorts (announced 2026-04-14, https://www.theblock.co/post/397427/). Whether Starknet projects qualify is unconfirmed. | Ask |
| EF Ecosystem Support Program | Cryptography and security tracks (https://esp.ethereum.foundation/) | Possible for the open verifier work |
| Zealynx Partners | Shared-cost security work for equity or revenue share (https://partners.zealynx.io/) | Last resort; Zealynx has no public Cairo audits |
| Cantina coverage | Up to $300k bounty and exploit coverage for 30 days after a Spearbit/Cantina review (https://docs.cantina.xyz/cantina-bug-bounty-coverage/cantina-coverage-details) | If Cantina does the review |

No dedicated Starknet Foundation audit subsidy was found. That none exists is unconfirmed.

Shared interest: StarkWare and the Starknet Foundation run the Falcon gas challenge
(https://postquantum.provably.fast/). An audit of a Falcon verifier helps the whole ecosystem, so
co-funding it is a reasonable ask.

## 6. What needs the founders

| Item | Type |
| --- | --- |
| Budget: $80k–$350k depending on firms; decide top tier vs mid tier vs a contest mix | Money |
| Freeze date and the scope decisions (class v2, verifier) | Decision |
| Contact the shortlisted firms for quotes; sign NDAs; give read access to the private repo | Contact, accounts, legal |
| Apply for Seed Grants and the EF/Areta subsidy; ask whether audits are eligible | Accounts, legal (KYB) |
| Fix `docs/audit-scope.md` ("public") before sharing it; decide what the published report may quote (the report will name files and code) | Legal |
| Rotate the deployer and RPC keys flagged in `docs/project-log.md` before the freeze | Keys |
| Bug bounty budget and platform after the audit | Money |
