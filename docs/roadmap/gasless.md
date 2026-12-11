# Gas-free and cheaper hybrid transactions, fees in any token

Status: research and design, Dec 11, 2026. No code changed. All web sources were accessed
2026-12-11 unless another date is given. "Code" means this repo or the upstream contracts at
`b92ee9c` (same files as `quantum-resistant-startnet/contracts/src`).

## Summary

- **Our hybrid account cannot use any paymaster today.** It has no SNIP-9 outside execution, and
  every Starknet paymaster (AVNU, SNIP-29, starknet.js) sends user calls through
  `execute_from_outside(_v2)`. Starknet has no protocol-level paymaster either.
- **To get gasless or sponsored transactions we need a new account class** (call it v2): the
  current class plus SNIP-9 V2. Every hybrid account then upgrades once more (one hybrid
  transaction, same address). The new class must be audited. Do it in the same audit as the current
  class, not after.
- **To make transactions cheaper we need a faster Falcon verifier.** The Provably Fast "small"
  verifier is already declared on mainnet and costs about 45% less (29.6M vs 53.9M L2 gas per
  transfer). Make it the default only after it is audited.
- **Recommendation:** (1) design class v2 now and put it in the audit scope; (2) after the audit, ship
  v2 together with an audited faster verifier; (3) then turn on AVNU "gasless" (the user pays fees in
  USDC and other tokens; no API key, no cost to us); (4) add sponsored ("gas-free") transactions
  only if the founders want to pay for users' gas, through a small backend and AVNU credits or the
  Propulsion program.

## 1. Where we are

### What a transaction costs

| Transaction | L2 gas | Fee at today's price | Source |
| --- | ---: | ---: | --- |
| ECDSA transfer (any classic wallet) | ~1.2–1.45M | ~0.025 STRK, ~$0.001 | OZ `pq-accounts/USAGE.md`; upstream `contracts/docs/wallet-integration.md` |
| Hybrid transfer, baseline SHAKE verifier (our default) | 53.9M | ~1.09 STRK, ~$0.048 | upstream `wallet-integration.md` (Sepolia receipts) |
| Hybrid transfer, PF-small verifier (declared, not selected) | 29.6M | ~0.60 STRK, ~$0.026 | upstream `bench/pf06/README.md` (Sepolia receipts, 2026-10-27) |
| Migration (one time) | 50–153M | 1–3 STRK | upstream `contracts/docs/wallet-coverage.md`; first mainnet vault paid 2.59 STRK (`docs/project-log.md`) |

Price inputs, read on 2026-12-11 around 01:15 UTC: L2 gas price 20,167,731,354 fri, so 0.0202
STRK per 1M L2 gas, read from a public RPC. STRK was $0.0437 (CoinGecko) to $0.0440 (Coinbase).
The ~1.0–1.14 STRK people see per hybrid transfer matches 50–57M L2 gas, which is the baseline
verifier.

### Does the hybrid class implement SNIP-9?

**No.** From the code (`upstream/contracts/src/migratable.cairo`, `utils/execution.cairo`):

- The entry points are `__execute__`, `__validate__`, `__validate_declare__`, `is_valid_signature`,
  `supports_interface`, the migration and rotation functions, `set_verifier_class_hash` and `upgrade`.
  There is no `execute_from_outside`, no `execute_from_outside_v2` and no
  `is_valid_outside_execution_nonce`.
- `supports_interface` answers true only for SRC-5 and SRC-6.
- `__execute__` asserts that the caller is 0, so only the protocol can call it, never a relayer.
- A read-only ABI probe of the mainnet class `0x5045c724…40d8` on 2026-12-11 found only `upgrade`,
  `perform_upgrade` and `execute_after_upgrade` among the upgrade and outside-execution names.
- Upstream already lists this as a gap: "After migration, wallet extras such as SRC-9 outside
  execution (paymasters, session keys) … are not available yet" (upstream `README.md`). The
  extension says the same in the upgrade screen (`packages/extension/src/ui/popup.tsx`, "session
  keys, paymasters / gasless transactions").
- `packages/extension/src/background/swap.ts` lists `execute_from_outside` in `BANNED`. An AVNU
  swap build, or a dapp, can never get the account to sign an outside-execution call through the
  swap path. Keep that ban when SNIP-9 is added: outside executions must come only from the
  wallet's own paymaster flow.

### Which accounts can use AVNU's paymaster today

AVNU decides support from `supports_interface` with the SNIP-9 V1 and V2 IDs, or from the class ABI
for deploys. Its open-source code has no class-hash allowlist
(`avnu-labs/paymaster`, `paymaster-starknet/src/transaction/version.rs`). Whether the hosted service
adds one is unconfirmed.

Read-only ABI probe of mainnet classes, 2026-12-11:

| Class | Outside execution | Paymaster today |
| --- | --- | --- |
| Argent 0.5.0 `0x0734…b2c2`, Argent 0.4.0 `0x0360…927f`, Xverse `0x663f…d024` | V1 and V2 | Yes |
| OKX `0x1c0b…fcb` (Argent 0.3.0 base) | V1 only | Yes (V1) |
| Braavos 1.2.0 `0x0395…bf8a` | V2 | Yes; AVNU's code has Braavos special cases |
| OpenZeppelin `0x05b4b537…3564` (the class this wallet creates before upgrading) | V2 | Yes |
| **Our HybridMigratableAccount `0x5045…40d8`** | **None** | **No** |

So a user's account can use gasless transactions **before** the upgrade and loses them **after** it.
Tell users this on the upgrade screen; it already says so.

## 2. How Starknet paymasters work (findings)

### SNIP-9 outside execution

Source: https://github.com/starknet-io/SNIPs/blob/main/SNIPS/snip-9.md (status Review, created 2023-10-11).

- **V1**
  - Interface ID `0x68cfd18b92d1907b8ba3cc324900277f5a3622099431ea85dd8089255e4181`.
  - `execute_from_outside(outside_execution, signature)`.
  - SNIP-12 revision 0 (Pedersen) hashing.
- **V2**
  - Interface ID `0x1d1144bb2138366ff28d8e9ab57456b1d332ac42196230c3a602003c89872`.
  - `execute_from_outside_v2(outside_execution, signature: Span<felt252>)`.
  - SNIP-12 revision 1 (Poseidon) hashing. Domain name `Account.execute_from_outside`, version
    is the integer 2.
- **Struct and checks**
  - Struct: `{caller, nonce, execute_after: u64, execute_before: u64, calls}`.
  - `caller` may be `'ANY_CALLER'`. The time window is strict.
  - Nonces are kept separate from the protocol nonce. They must be unique, and used nonces are
    stored.
- **OpenZeppelin `SRC9Component`** (cairo-contracts v4.0.1, 2026-08-26;
  `packages/account/src/extensions/src9/src9.cairo`)
  - Implements V2 only.
  - Checks, in order: the caller, the time window and the nonce. It then hashes the message, calls
    the account's own `is_valid_signature` through a dispatcher, and runs the calls.
  - **It does not block self-calls and allows reentrancy.**
- **Argent's version** (argent-contracts-starknet, `src/outside_execution/`) adds a reentrancy
  guard and refuses most self-calls.
- **The signature is checked during execution, not in `__validate__`.** For a hybrid account,
  the relayer pays for the Falcon check (and passes the cost on), and the 100M validation gas cap
  does not apply to it.

### SNIP-29 paymaster API

Source: https://github.com/starknet-io/SNIPs/blob/main/SNIPS/snip-29.md (Review, created 2025-02-05;
authors StarkWare and AVNU).

- **Methods**
  - `paymaster_isAvailable`
  - `paymaster_getSupportedTokens`
  - `paymaster_buildTransaction`: returns OutsideExecution typed data plus a fee quote
  - `paymaster_executeTransaction`: takes that typed data and the user's signature, returns a tx
    hash
  - `paymaster_trackingIdToLatestHash`
- **Fee modes**
  - `sponsored`: someone else pays. The spec says this "does not guarantee sponsorship".
  - `default` with a `gas_token`: the user pays in that token. The calls end with one ERC-20
    transfer to the paymaster.
- **SNIP-9 is required** for every invoke. The only path without a user signature is a deploy-only
  request. In AVNU's open-source code the *sponsored* deploy-only path seems to skip the SNIP-9
  check. That is from reading the code; the hosted service is unconfirmed, and it does not help
  with invokes.
- **No protocol-native paymaster.** The sequencer still rejects any v3 transaction with non-empty
  `paymaster_data` (`starkware-libs/sequencer`, `crates/apollo_gateway/src/stateless_transaction_validator.rs`,
  main branch). The docs say "Currently this value is always empty"
  (https://docs.starknet.io/resources/transactions-reference/). SNIP-20 "Enshrined Paymasters" has
  had no activity since 2024-09-19 (https://community.starknet.io/t/snip-20-enshrined-paymasters-for-erc-20-tokens/114697).
  Mainnet ran Starknet 0.14.4 on 2026-12-11.

### AVNU paymaster

Docs: https://docs.avnu.fi/docs/paymaster/index.md, `/gasfree.md`, `/propulsion-program.md`,
https://docs.avnu.fi/api/paymaster/sponsor-activity.md. The pages carry no dates.

| | Gasless (user pays in a token) | Gas-free / sponsored (we pay) |
| --- | --- | --- |
| API key | **None needed** | Needed, from https://portal.avnu.fi (log in with a deployed Starknet wallet). Sent as `x-paymaster-api-key`. AVNU says to keep it server-side, so **we need a small backend proxy**: the key must never ship in the extension. |
| Who pays | The user, in USDC, USDT, ETH, STRK, WBTC and others (34 tokens on mainnet in our probe) | Us, from prepaid **STRK credits** topped up in the portal. Sepolia credits are free and unlimited. |
| AVNU's fee | Not published. In the code the user signs a transfer of the quoted *maximum*, and we found no refund. | Not published. The usage API reports `strkGasFees` and `remainingStrkCredits`. |
| Funding help | — | Starknet Foundation **Propulsion Program**: "up to $1M coverage", monthly USD reimbursements; apply at propulsion.starknet.org |

- **Hosts:** `https://starknet.paymaster.avnu.fi` (mainnet) and `https://sepolia.paymaster.avnu.fi`.
  starknet.js has both built in.
- **Read-only probe, 2026-12-11:**
  - `paymaster_isAvailable` returned `true` on both networks.
  - Mainnet supported tokens included STRK, ETH, USDC `0x33068f…35fb` (priced at 22.72 STRK) and
    USDT.
- **Open source:** https://github.com/avnu-labs/paymaster (Rust, last commit 2026-10-16).
  - The LICENSE file says GPL-3.0 while the README says AGPLv3. Ask a lawyer before running a
    modified copy as a service.
- **starknet.js:** `PaymasterRpc`, `account.buildPaymasterTransaction`,
  `estimatePaymasterTransactionFee`, `executePaymasterTransaction(calls, details, maxFeeInGasToken)`.
  The built-in `assertPaymasterTransactionSafety` checks that the calls match exactly and the fee
  is under the cap (https://starknetjs.com/docs/guides/account/paymaster).
- **Quotes for a Falcon account will likely be too low.** From reading AVNU's code:
  `buildTransaction` simulates with `SkipValidate` and adds extra gas only for Braavos accounts
  (a hard-coded 46.64M). The real relayer transaction includes our `is_valid_signature`
  (30–55M gas). It is re-estimated at execute time and fails with `MAX_AMOUNT_TOO_LOW` if the
  signed fee transfer is too small.
  - Nothing is lost when this happens; the transaction just does not go through.
  - It must be tested on Sepolia. AVNU would probably need to add an overhead for our class hash,
    or we self-host.

### What Ready X and Braavos offer

- **Ready X**
  - App Store listing (v1.6.0 notes): "Zero gas fees on mobile: Every transaction on mobile is
    sponsored." (https://apps.apple.com/us/app/ready-x-starknet-wallet/id6744935604)
  - Starknet "Starter Pack" post (2025-09-04): "gasless UX on browser, gasfree on mobile".
  - Who pays and what the limits are: not published.
  - Ready announced on Nov 13, 2026 that its main app now runs on Base; the Starknet product
    continues as "Ready X" (https://www.ready.co/blog/ready-is-now-on-base).
- **Braavos**
  - https://braavos.app: "On Braavos mobile, you can send, swap, invest and stake gas free".
  - Bitcoin bridging is advertised at 0 gas.
  - No terms are published.
- **Both build this on SNIP-9 accounts and AVNU.** This is the feature gap users will notice most
  against them.

## 3. Falcon verification cost: options and trade-offs

Measurements use different meters (Sierra gas in snforge, the resource meter, L2 gas from receipts).
Compare only numbers taken with the same meter.

| Option | Gas (as published) | Standard Falcon? | What it takes | Security trade-off |
| --- | --- | --- | --- | --- |
| A. Baseline OZ SHAKE verifier (today) | 53.9M L2 gas per transfer (our receipts) | Yes (SHAKE-256 hash-to-point) | Nothing | Unaudited (OZ README: "Experimental and unaudited") |
| B. PF-small (Provably Fast `fj_dee1326c`), **already declared on mainnet** `0x4321…451b` | 29.6M per transfer (Sepolia receipts) | Yes | Per account: one guarded switch transaction (86.8M gas, ~1.75 STRK once). The default changes in `release.ts`. | Contest-optimized, generated code, unaudited. A bug that **rejects** valid signatures locks accounts permanently (threat model C14). Audit first. |
| C. A new verifier built from OZ's Nov 2026 optimizations (cairo-contracts PR #1784, merged 2026-11-16: `__validate__` 45.4M → 32.0M) or newer challenge records (record page: 25.9M Sierra gas; one press report gave 24.1M on 2026-10-27; the "24.0M" figure we were given is unconfirmed) | ~25–32M Sierra gas | Yes, but OZ notes these are "not FN-DSA (FIPS 206) implementations" (encoding is contract-specific) | New verifier class: declare, pin, audit. The signer may need a matching encoding. | Same as B; also newer code |
| D. Non-standard hash-to-point (Poseidon or BLAKE2s). We have `HybridPoseidonAccount` declared on mainnet. | ~12–14M on OZ's resource meter. OZ's devnet receipts show ~31M L2 gas per invoke. Fees use a meter 1.7–2.7× the resource meter (OZ README). | **No** | New signer (our WASM signer is SHAKE only). The kit refuses Poseidon (threat model C6), and the guard refuses a scheme change (`bench/pf06`). | Not standard Falcon. Relies on Poseidon behaving as a random oracle. No standard library can check the signatures. Third-party prototypes are unaudited (e.g. beartec-jpg/falcon-starknet-poseidon). **Not recommended.** |
| E. Protocol help (Falcon builtin or Keccak syscall) | — | — | Nothing we control. SNIP-32 proposes a Keccak-f1600 syscall that would cut most of the SHAKE cost (https://community.starknet.io/t/snip-32-expose-keccak-f-1600-permutation-syscall/115770). No Falcon precompile SNIP was found. | — |

Standards status: FIPS 206 (FN-DSA) is still not final. NIST's "New plan for FN-DSA" (pqc-forum,
2026-09-28) revises the draft. A future FN-DSA may need a key rotation and a new verifier (threat
model C13).

Falcon cost trend: the Falcon-512 challenge started around 2026-10-18 with the OZ baseline at
48.4M (https://postquantum.provably.fast/, CryptoBriefing 2026-10-29). Costs are falling every few
weeks. Do not declare a new verifier until the audit picks one.

## 4. Options for gas-free and fees in any token

| # | Option | User effect | Needs | Cost to us |
| --- | --- | --- | --- | --- |
| 1 | Do nothing on chain; show fees in USD and warn before the upgrade | Pays ~$0.05 in STRK per transaction | — | — |
| 2 | Faster audited verifier (option B or C above) | ~45–55% cheaper; still pays STRK | Audit | Declare (C only) |
| 3 | **Class v2 with SNIP-9 V2 + AVNU gasless** | Pays fees in USDC, USDT, ETH and others; no STRK needed | Class v2, audit, one upgrade transaction per account | Declare fee; no running cost |
| 4 | Class v2 + AVNU sponsored | Pays nothing, for actions we choose | Option 3, plus API key, backend proxy, abuse limits | Every sponsored tx: ~$0.03–0.05 now. 1,000 users × 20 tx a month ≈ $600–1,000 a month. Propulsion may reimburse. |
| 5 | Class v2 + our own paymaster (self-hosted AVNU code) | Same as 3 or 4 | Option 3, plus a relayer account funded with STRK, hosting, monitoring, a licence review | Infra plus gas; full control of quotes |
| 6 | Protocol-native paymaster | — | Not available | — |

Before the upgrade the user's account still has SNIP-9 (OpenZeppelin, Argent, Braavos classes).
In principle the **upgrade transaction itself** could be paid in USDC through AVNU for an
OpenZeppelin-class account, because OZ's SRC9 allows the self-calls `upgrade` and `migrate`.
Argent blocks most self-calls in outside execution. This is a nice-to-have, and it needs its own
review: a dapp must never be able to build that request.

## 5. Recommendation

1. **Now (no money):**
   - Keep the fee box. Add a USD value next to every fee, plus a one-line comparison ("about $0.05;
     ordinary Starknet transfers cost about $0.001").
   - On the upgrade screen, say that gasless transactions go away until v2.
2. **Before the audit starts:**
   - Write class v2 = current class + SNIP-9 V2 + reentrancy guard + no self-calls from outside
     execution.
   - Put it in the audit scope with the current class and the verifier we want to ship (PF-small, or
     an OZ-optimized one if it is ready).
   - Auditing v1 alone and v2 later costs two audits and two upgrades for users.
3. **After the audit:**
   - Declare v2 and the chosen verifier, and offer "Update your vault" (one hybrid transaction,
     paid in STRK, because v1 has no SNIP-9).
   - Turn on AVNU gasless (user pays in USDC and others) once a Sepolia test shows the quotes are
     high enough.
4. **Only if the founders want to pay for users' gas:**
   - Sponsored mode for chosen actions (for example the first 10 transactions, or the upgrade
     follow-up).
   - Run it through a small backend that holds the AVNU key, with per-account and per-day caps.
   - Apply to Propulsion first.

## 6. Engineering steps (class v2 and paymaster)

Contracts (in this repo's `contracts/` package; the upstream repo stays unmodified):

1. Add `HybridMigratableAccountV2`.
   - Same storage names as v1 (`Account_public_key`, `ecdsa_public_key`, `falcon_public_key`,
     `Migratable_verifier_class_hash`), so an in-place upgrade keeps the keys.
   - Plus a nonce map for outside execution.
2. Add `execute_from_outside_v2` and `is_valid_outside_execution_nonce`.
   - Use the SNIP-12 revision 1 hash exactly as OZ `SRC9Component` does (pin the OZ version).
   - Refuse when no Falcon key is registered (the bootstrap state).
   - Verify with the same `_verify(hash, signature)` as `__validate__`: 62 felts, ECDSA and Falcon.
3. Refuse calls in an outside execution whose `to` is the account itself.
   - This blocks `upgrade`, `migrate`, the rotations and `set_verifier_class_hash`.
   - Add a reentrancy guard.
   - Reason: the Falcon rotation proof uses the *current* ECDSA key (see `background/policy.ts`).
     Key and class changes must stay in normal, wallet-built transactions.
4. Make `supports_interface` also answer true for the SNIP-9 V2 ID.
5. Upgrade path v1 → v2: v1's self-only `upgrade(new_class)`, hybrid-signed.
   - New accounts migrate straight to v2.
   - Check that `ClassicalRollback` works from v2. Leftover outside-execution nonces are harmless;
     list them for the auditors.
6. Tests (snforge):
   - replayed nonce, expired and early windows, wrong caller
   - ECDSA-only and Falcon-only signatures rejected
   - self-call refused
   - bootstrap state refused
   - v1 → v2 upgrade keeps both keys and the verifier
   - rollback from v2
7. Dry-run the declare with `scripts/deploy-mainnet.mts` to get the exact fee. For reference, all
   six current classes cost 253 STRK; one account class is a fraction of that.

Kit and extension:

1. `release.ts`:
   - Pin v2.
   - `isPinnedAccountClass` accepts v1 and v2.
   - `migrationCalls` targets v2.
   - Add `upgradeToV2Calls`, which refuses unless the stored keys equal the derived keys.
2. Paymaster flow in the service worker, using `PaymasterRpc`:
   - Build the transaction and check that the returned calls equal ours plus one fee transfer to
     the forwarder.
   - Compute our own fee estimate *with* the signature check. Refuse if AVNU's maximum is below it
     (it will fail) or above a set multiple of it.
   - Sign the typed data with the hybrid signer and execute.
   - Show "fee: 0.03 USDC" in the approval window.
3. Dapps:
   - Refuse `wallet_signTypedData` whose domain is `Account.execute_from_outside` (any revision).
     The approval window today shows typed data as JSON only (threat model E3).
   - Keep `execute_from_outside` in the swap `BANNED` list.
4. Sepolia test plan:
   - Upgrade a test vault to v2.
   - `paymaster_buildTransaction` in default mode with USDC: does execute succeed or return
     `MAX_AMOUNT_TOO_LOW`?
   - Repeat in sponsored mode with a Sepolia API key.
   - Record gas and fees in `docs/project-log.md`.
5. Sponsored mode only: a backend (one endpoint that forwards `paymaster_buildTransaction` and
   `paymaster_executeTransaction` with the key).
   - Limits per account, per day and per action.
   - No user data stored beyond what rate limiting needs.
   - Update the privacy policy, since account addresses then pass through our server.

Effort (rough): contracts and tests 1–2 weeks; kit and extension 1–2 weeks; backend for
sponsorship 3–5 days; audit time comes on top.

## 7. What needs the founders

| Decision or action | Type |
| --- | --- |
| Approve class v2 (SNIP-9 V2) and put it in the audit scope | Decision |
| Choose the verifier to ship: PF-small (declared) or wait for an OZ-optimized one | Decision (affects audit scope and cost) |
| Declare fee for v2 and maybe a new verifier (tens of STRK; exact figure from a dry run) | Money |
| Gas-free at all? If yes: budget per month, which actions, caps per user | Money, policy |
| AVNU portal account (needs a deployed Starknet wallet to log in) and API key; apply to Propulsion | Accounts, keys |
| Ask AVNU to add a validation overhead for our class hash, if Sepolia shows low quotes | Contact (founders only) |
| Self-hosting: the AVNU paymaster licence is inconsistent (GPL-3.0 file vs AGPLv3 README) | Legal |
| Sponsored mode needs a backend: hosting, key storage, privacy policy update | Accounts, legal |
