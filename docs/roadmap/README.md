# Roadmap: what to do next, in order

Dec 11, 2026. A one-page plan combining four research documents:

- [`gasless.md`](gasless.md): gas-free and cheaper transactions, fees in any token
- [`wallet-upgrades.md`](wallet-upgrades.md): Braavos, OKX and Xverse imports, guardians and
  multisig, Chrome listing fixes
- [`audit.md`](audit.md): scope, code freeze, firms, cost
- [`onramp-sessions-mobile.md`](onramp-sessions-mobile.md): fiat on-ramp, session keys, mobile

Every fact and source is in those documents.

## The five things to know

1. **After the upgrade our accounts cannot use a paymaster.** The hybrid class has no SNIP-9
   outside execution. Every Starknet paymaster needs it, including AVNU, the one behind Ready X's
   and Braavos's gas-free offers. Fixing it means a new account class ("v2"): one more upgrade
   transaction per user, and an audit.
2. **Transactions cost about $0.05** (53.9M L2 gas, ~1.09 STRK), against about $0.001 for an
   ordinary transfer. Falcon verification is the cost. The already-declared PF-small verifier cuts
   it by ~45%, and newer OZ work may cut more. None of it is audited.
3. **Some imports are wrong or unconfirmed.** Xverse uses a different derivation path than the one
   the UI points to, so Xverse imports fail (safely). OKX is confirmed to match Argent. Braavos
   probably matches but needs a test with real wallets.
4. **The Chrome listing over-claims.** "Protect your crypto" has no limits stated; Xverse and
   Braavos are named without caveats; nothing says "experimental, unaudited". Replacement text is
   ready.
5. **No Falcon verifier in Cairo has ever been audited publicly.** Our audit is the gate to
   everything else. Expect $80k–$350k and 6–10 weeks.

## Ranked plan

| # | Work | Why now | Effort (eng) | Depends on | Founders must |
| --- | --- | --- | --- | --- | --- |
| 1 | Rotate the deployer key and RPC key shared in chat; move the remaining STRK (`docs/project-log.md`) | Open security item; needed before any audit | hours | — | Do it (keys) |
| 2 | Fix the listing text and the in-app import labels; clearer refusal messages (guardian, Braavos hardware signer, multisig, Ledger, Cairo 0) | Before the store submission | 1–2 days | — | Approve the wording |
| 3 | Derivation fixes: new `xverse` profile, OKX zero-byte variant, Braavos confirmed by a zero-cost address test | Users of those wallets cannot import today | 2–3 days | Throwaway wallets from founders | Create test wallets (≈1 h); ~25 STRK for mainnet class tests |
| 4 | Ramp "Buy" link opened in a new tab (STRK, ETH, USDC on Starknet) | New users arrive with no STRK | 1–2 days | Ramp API key | Ramp KYB; decide referral fee and disclosure; privacy policy update |
| 5 | Design and build class v2 = current class + SNIP-9 V2 (no self-calls, reentrancy guard), with tests. Choose the verifier to ship. Add the hand-over screen. | Must be in the audit, or users upgrade twice and we pay for two audits | 3–5 weeks | — | Approve v2 and the verifier choice |
| 6 | **Audit**: contracts + verifier (one firm), wallet (another firm), then fix review | Gate for real funds, store trust, v2 and the faster verifier | freeze + 6–10 weeks | 1, 5 | Budget $80k–$350k; get quotes, NDAs; apply for Seed Grants / EF-Areta subsidy |
| 7 | Ship post-audit: declare v2 and the chosen verifier, "Update your vault" flow, publish the report, bug bounty | Users get cheaper transactions and paymaster support | 1–2 weeks | 6 | Declare fees (tens of STRK); bounty budget |
| 8 | AVNU **gasless** (user pays fees in USDC and other tokens). Test the Falcon gas quotes on Sepolia first. | Removes "you need STRK first" | 1–2 weeks | 7 | AVNU contact if quotes are too low |
| 9 | Optional: **sponsored** gas for chosen actions, through a small backend holding the AVNU key | Match Ready X and Braavos "gas-free" | 1 week + ops | 8 | Monthly budget and caps; AVNU portal key; Propulsion application; hosting |
| 10 | Mobile prerequisites now (entity, D-U-N-S, Apple org account, Play account). React Native app after the audit. | Store accounts take weeks | app: 6–10 weeks | 6 | Legal entity and accounts; mobile security review budget |
| — | Session keys | **Not now.** Session keys are ECDSA-only (not post-quantum), need v2, and the draft SNIP rejects our 62-felt signature | — | 6, final SNIP | Confirm "not now" |

## Decisions for the founders, in one list

1. **Class v2 with SNIP-9 V2 goes into the audit scope:** yes or no. Recommended: yes.
2. **Verifier to ship:** PF-small (declared, ~45% cheaper) or wait for a newer OZ-optimized verifier.
   This sets the audit scope and price.
3. **Audit budget and tier:** top tier (~$150k–$350k), or mid tier / contest mix (~$80k–$180k).
   Plus applications to Seed Grants and the EF/Areta subsidy.
4. **Gas-free:** pay users' gas or not. If yes: budget, which actions, caps. Users paying in USDC
   (gasless) costs us nothing.
5. **On-ramp:** sign up with Ramp; take a referral fee or not.
6. **Listing wording:** approve the replacement text in `wallet-upgrades.md` section 5.
7. **Mobile:** start the entity and store accounts now, and build after the audit.
8. **Session keys:** not now.

## Accounts, keys, money and legal at a glance

| | Items |
| --- | --- |
| Money | Audit $80k–$350k; mainnet class tests ~25 STRK; v2 and verifier declares (tens of STRK); optional gas sponsorship (~$600–1,000 a month per 1,000 active users at today's prices); bug bounty; Apple $99/year |
| Accounts | Ramp partner; AVNU portal (optional); MoonPay (optional); Apple organization; Google Play; grant applications |
| Keys | Rotate the deployer and RPC keys; AVNU API key only on a backend; two-person store publishing |
| Legal | Ramp and MoonPay KYB; privacy policy updates (on-ramp, backend); NDAs with auditors; AVNU paymaster licence if self-hosted; affiliate disclosure; entity for the app stores |
