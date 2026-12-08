# PQ Vault: project log (Dec 6–8, 2026)

What has been built, decided, deployed and verified so far, in order. For how the code works see
the [README](../README.md), [contracts walkthrough](contracts-walkthrough.md),
[threat model](threat-model.md) and [audit scope](audit-scope.md).

PQ Vault is a Chromium extension wallet that upgrades an existing Starknet account **in place**
(same address, same funds) so every transaction needs two signatures: the usual ECDSA one and a
post-quantum Falcon-512 one. Both keys come from one set of recovery words.

> Status: **live on Starknet mainnet, experimental and unaudited.** Small amounts only.

---

## 1. Summary

| Area | State |
| --- | --- |
| Contracts | 6 classes declared on mainnet (253 STRK in fees), guard deployed. Also pinned for Sepolia. |
| Extension | Builds for Sepolia (`dist`) and mainnet (`dist-mainnet`). Chrome Web Store package ready, not submitted. |
| Web preview | Two Render static sites from `render.yaml`: Sepolia and mainnet. Redeploys on push to `main`. |
| First real vault | `0x717bb5…67324d` upgraded on mainnet Dec 7 (2 transactions, 3.42 STRK fees). Verified. |
| Tests | Kit + extension unit/fuzz tests, Cairo tests, devnet e2e (Sepolia and mainnet forks), browser e2e, independent key deriver. |
| Verification | `npm run verify:hybrid -- <address>` checks any vault on-chain without keys; `--words` adds owner checks. |
| Audit | Not done. Scope document written. |

---

## 2. Timeline

### Dec 6: testnet MVP

- Built the wallet from build spec v0.1 on top of the upstream contracts
  (`0xjuno/starknet-pq-account` at `b92ee9c`, MIT, kept unmodified as a submodule).
- TypeScript kit ported from upstream with exact parity (same keys for the three derivation
  profiles, same Falcon felt layout, same proof hashes), plus stricter rules: no way to build
  `upgrade` without `migrate`, only SHAKE-256 verifiers, derived ECDSA key must match the chain.
- MV3 extension: vault (scrypt + AES-256-GCM), popup, approval window, dapp wallet API.
- **Gate 1 passed**: upstream `testnet-v1` reproduced from a clean checkout (109/109 Cairo tests,
  every class hash matches). Playwright e2e harness for the real extension on Sepolia.

### Dec 7: hardening (gates and threat model)

- **Gates 2 and 3** as real transactions on a devnet fork of Sepolia: OpenZeppelin, Argent
  0.3.1/0.4.0/0.5.0, Xverse, OKX and Braavos 1.2.0 accounts migrate in place, send a hybrid transfer
  and reject ECDSA-only. A tampered key proof reverts and leaves the account unchanged.
- Key profile v0.1 test vectors; seeded-RNG proof parity with upstream.
- Docs: contracts walkthrough and threat model.
- Safety checks added:
  - The account is re-read right before every signature; two RPC providers must answer and agree.
  - Half-migrated accounts (class replaced, keys not registered) are treated as an emergency: red
    toolbar badge, notification, banner, one-click rescue with `migrate`.
  - Dapp calls to the account itself or to the switch guard are refused.
  - Encrypted vault moved from `chrome.storage.local` to IndexedDB (pages and content scripts
    cannot open it). Session storage isolation checked in the real extension.
- Dev web preview: the popup and background running in a normal browser tab.

### Dec 7: weak spots closed (gates 6, 7, 11, K6)

- **Gate 6**: an independent implementation (`tools/independent-deriver/`, Python + Falcon
  reference C) reproduces all 42 key vectors and 6 signature vectors and matches the TS kit on random
  inputs.
- **Gate 7**: `ClassicalRollback` contract: one transaction back to a plain OpenZeppelin account,
  clearing the post-quantum storage first. Tested in snforge, devnet e2e and the extension UI.
- **Gate 11**: fuzz/negative tests on keys, proofs, signatures, verifier switch and class paths
  (snforge fuzzer ~600 runs, mutation-checked; fast-check in the kit and extension).
- **K6 and RPC**: Falcon signing moved to PQClean's constant-time reference compiled to
  WebAssembly; every signature is checked by an independent verifier before use; RPC retries and
  clearer refusals.

### Dec 7: mainnet release

- Mainnet accepts only Sierra 1.10.0, so contracts were rebuilt with **Scarb 2.22.0** (snforge
  0.65.0). Class hashes differ from Sepolia's; `release.ts` pins both and picks by network
  (`PQ_NETWORK` / build-time `__PQ_NETWORK__`).
- Before spending anything, the same build passed on a devnet fork of mainnet: contract tests,
  the kit's devnet suite and the real mainnet extension (setup, dapp flow, restore, rollback,
  emergency rescue). A hybrid transfer cost about 0.14 STRK there.
- `scripts/deploy-mainnet.mts` declared all classes and deployed the guard. Decisions:
  - The "531 STRK" quote covered everything; the 187 STRK option skipped the optional classes.
    Chosen: **everything** ("go with 531"). Actual cost: **253 STRK**.
  - Declaring is permanent and the fees are not refundable (Starknet has no "close account"
    refund like Solana rent).
  - The 4 MB PF-small declare was refused as too large; sent **gzip-compressed** (~0.7 MB) instead.

| Class | Mainnet class hash |
| --- | --- |
| HybridMigratableAccount | `0x5045c724cbb4f395231cbdfe41bfd5ca2799a97ac5cd8331356613581fb40d8` |
| HybridShakeAccount (default verifier) | `0x57ee28a53d97b8a6d209cbbce454767546abad45332f32e394028b59c987a4c` |
| HybridPoseidonAccount | `0x3297fd14cdff829c74f581d9ce4d5f578fe273435d26589ef9a1483a7d5baa0` |
| HybridShakeVerifierPfSmall (faster, not selected yet) | `0x4321d51ad923202d31007b907a1bd39dcba06bb7e0cf090aadb33c1fbdd451b` |
| VerifierSwitchGuard | `0x5c9ec30a24e573e08cad04ad71204f8fd638767b8a6c80a3ba085f3bf3c38d5` |
| ClassicalRollback | `0x5a4139df6b927db5a46cc915525b6e1f6b7e9d757ef91014139409d69257f7a` |

Guard instance: `0x4b7dc4f864e1ed4f4d5aff8982e9dc306f501bbdeb9c7dc565ca23539116f81` (salt
`0x5051205661756c7420677561726420763120`, `unique = false`, so anyone can recompute the address).
Deployer: `0x01a82523dfdd991fc4db1f1880eb453e934fa44bd265268e25b77f3fe3c48b83`. All transaction
hashes: [`release/mainnet.json`](../release/mainnet.json).

Problems hit and fixed on the way:

| Problem | Fix |
| --- | --- |
| Mainnet rejected Sierra 1.8 classes | Rebuilt with Scarb 2.22.0, pins split by network |
| Pinned guard address was stale | Recomputed from class + salt |
| Devnet 0.10.1 could not compile Sierra 1.10; 0.11/0.12 hung forking over TLS | Devnet 0.12 behind a local HTTP forwarder with retries |
| `waitForTransaction` falsely reported evictions | Receipt polling instead |
| Declare body too large | gzip-compressed request |

### Dec 7: the four open items

- Faster verifier (PF-small) declared on mainnet (optional; default stays the baseline until audited).
- Chrome Web Store package: `scripts/package-extension.mjs`, `scripts/store-images.mjs`,
  `store/listing.md`, `store/privacy-policy.md`.
- Audit request: [`docs/audit-scope.md`](audit-scope.md).
- Tests on Sepolia and mainnet forks (`scripts/devnet-prepare.mts`).

### Dec 7: hosted web preview (Render)

- `render.yaml`: two static sites, `pq-vault-preview` (Sepolia) and `pq-vault-preview-mainnet`,
  strict CSP and security headers, no indexing. Redeploys on every push to `main`.
- The preview runs the real popup and background in one page. It is **not** the extension's
  security model: test words on Sepolia, small amounts on mainnet, never a main wallet's words.
- Network banner per site; storage key per network so the two never mix.

### Dec 7: usability fixes from testing

| Reported | Fix |
| --- | --- |
| "Why only Sepolia?" on the recovery screen | Network-aware text |
| No copy button for the recovery words | Copy button; clipboard cleared after 60 s |
| STRK balance only showed after a page refresh | Balances refresh every 15 s on the home screen and on tab focus |
| Mainnet upgrade failed: "Resources bounds … exceed balance" | Priority tip capped at L2 gas price / 10; balance checked against the fee **limit** before sending |
| Fees not stated clearly | Fee box: estimated fee, fee limit (most you can be charged), tip part, your balance |
| Raw RPC dumps as error messages | Plain sentences with a **Details** toggle (`shared/errors.ts`): fee limit vs balance, nonce, signature, mempool eviction, rate limit, network, contract refusal. Says "nothing was sent" when true. |

The failed upgrade attempt was refused before submission: no fee was charged.

### Dec 7: first mainnet vault upgraded

Account `0x717bb53016d25bd2b449659e0185b5fc3444196758db3ddcaa3cd40f667324d` (an OpenZeppelin
account created by the wallet), after topping up to ~29.96 STRK:

| Transaction | Block | Fee |
| --- | --- | --- |
| `0x45703d97e937cf374373dfaeacfa315eb77a7140ada6f61545632e9b5d107b0` (upgrade + migrate) | 19149343 | 2.59 STRK |
| `0x21f5b4a2a3ec66162617453c99683f70a28b8e32f458957e80163c417feb11` | 19149355 | 0.84 STRK |

Now on `HybridMigratableAccount` with the SHAKE-256 baseline verifier. Balance after: 26.54 STRK.

### Dec 7: on-chain verification script

`scripts/verify-hybrid.mts` (`npm run verify:hybrid`). Read-only: never sends or spends.

- **Anyone, no keys:** right network; account on the pinned class; verifier pinned; all classes
  declared and equal to a build of this repo's source; Falcon key registered; empty, random and
  forged signatures rejected (also as a simulated transaction).
- **Owner, `--words`** (read without echo, never sent): stored keys equal the keys from the words;
  ECDSA + Falcon accepted; ECDSA alone, Falcon alone, or either key wrong rejected, as signature
  checks and as simulated transfers.
- Tested on a devnet hybrid account with public test words (all pass; rejections for the right
  reason, "Account: invalid signature"), on a plain account (correctly FAILS), and on the mainnet
  vault above: **all 19 keyless checks pass**. The owner checks are for the owner to run.

### Hand-over: upgrade an existing wallet without its recovery words (Dec 8)

- Asking for another wallet's recovery words is a red flag, so existing accounts can now be
  **handed over** instead: this wallet makes NEW keys, the account's own wallet (Ready/Argent X,
  Braavos, ...) signs one upgrade transaction that installs them, and only the new keys control
  the account afterwards. Same address and funds. The contract already allowed it (`migrate`
  takes any key pair that proves itself); only the kit refused a different key.
- Kit: `migrationCalls(..., { handover: true })`. Engine: `prepareHandover(address)` (calls for
  the other wallet, a fee estimate, the key index kept reserved) and `finishHandover(...)` (waits,
  checks the stored keys, adds the account, runs the usual hybrid test transfer).
- Devnet (Sepolia fork): OpenZeppelin, Argent 0.4.0 and 0.5.0, Braavos 1.2.0 all hand over; the
  new keys sign; the old key alone, or old ECDSA + new Falcon, is rejected. Without the flag the
  kit still refuses keys that don't match.

---

## 3. Questions answered along the way

- **Can the 253 STRK of declare fees be recovered?** No. Declaring is a one-time network fee;
  classes stay declared and anyone can use them.
- **Importing the words into another wallet (Argent, Braavos…)?** It will likely not find the
  vault; even with the address it can only sign ECDSA, so every send is rejected. Funds stay safe.
  Use PQ Vault (extension or preview) on another device instead. To use other wallets again, use
  *Return to a classical account* (loses the quantum protection).
- **Importing the private key elsewhere?** The exported private key is the ECDSA key only. It can
  no longer move funds alone; that is the point of the upgrade. The words remain the master secret.

---

## 4. Open items

**Security (urgent)**
- The deployer key and RPC key were shared in chat and must be treated as compromised. Move the
  remaining ~296.5 STRK out of the deployer `0x01a825…3c48b83` and rotate the RPC API key.

**Before wider use**
- Independent audit of contracts, verifiers and extension key handling ([scope](audit-scope.md)).
- Owner-mode `verify:hybrid --words` run by the vault owner.
- Gate 5 (restore on a fresh profile) manual run; gate 8 (fee tolerance vs receipts);
  gate 9 (three real dapps); gate 10 (paymaster, M2); gate 12 (passkey lock).
- Chrome Web Store submission.
- Braavos derivation still unconfirmed; Xverse/OKX assumed to match Argent.

**Working agreements**
- Every commit is pushed to `main` (Render redeploys from it). Fast-forward only, never force.
- Secrets (`.env`: RPC URL with key, deployer key) are never printed or committed.

---

## 5. Commit history

| Commit | Date | Change |
| --- | --- | --- |
| fea7952 | Dec 6 | Hybrid ECDSA + Falcon-512 wallet extension (testnet MVP) |
| 1c4ed52 | Dec 6 | Gate 1 passes; Playwright e2e harness on Sepolia |
| e3fb209 | Dec 7 | Refuse dapp calls to the account itself or the switch guard |
| b3add65 | Dec 7 | Gates 2 and 3 on a devnet forked from Sepolia |
| 3443160 | Dec 7 | Profile v0.1 test vectors; seeded-RNG proof parity |
| 4e38d13 | Dec 7 | Contracts walkthrough and threat model |
| 133e770 | Dec 7 | Check the account before signing; half-migrated = emergency |
| 090b4d4 | Dec 7 | Session storage isolation check; logging guard |
| 681420e | Dec 7 | Threat model C3, E4, K3, K5; README gates 6 and 12 |
| a49ca55 | Dec 7 | Encrypted vault in IndexedDB |
| 3002c97 | Dec 7 | Two RPC providers must agree; emergency toolbar badge |
| 08ecfa4 | Dec 7 | e2e: emergency flow on a devnet fork |
| 43d5dfe | Dec 7 | Dev web preview in a normal browser tab |
| c7b12fa | Dec 7 | Web preview: free port, clear message |
| 973d002 | Dec 7 | e2e: full extension flow on a devnet fork |
| fb4a751 | Dec 7 | Close gates 6, 7, 11; harden K6, RPC, emergency |
| 6ad2672 | Dec 7 | devnet e2e prints revert reasons |
| 6cb722c | Dec 7 | Mainnet release: Sierra 1.10, network-aware pins, mainnet build |
| eccd617 | Dec 7 | PF-small declared (gzip), store package, audit scope |
| a8e88aa | Dec 7 | Render blueprint (Sepolia) |
| c8e596b | Dec 7 | Mainnet web preview; copy button for recovery words |
| 8c88174 | Dec 7 | Balance auto-refresh |
| ab878ff | Dec 7 | Tip cap, balance vs fee limit, explicit fees |
| 725a69d | Dec 7 | Plain-language errors with Details |
| 1b1624e | Dec 7 | Fee error says which balance it means |
| 8205401 | Dec 7 | `verify-hybrid` script |
