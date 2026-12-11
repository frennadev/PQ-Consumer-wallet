# Upgrading Ready X, Braavos, OKX and Xverse accounts in place

Status: research and design, Dec 11, 2026. No code changed. Web sources were accessed 2026-12-11
unless another date is given. The on-chain facts come from a read-only ABI probe of mainnet
classes through a public RPC on 2026-12-11 (block ~19,313,400).

## Summary

- **The upgrade itself works for every common class.**
  - Classes migrated in place with real transactions: Argent 0.3.0, 0.3.1, 0.4.0, 0.5.0, Xverse,
    OKX, Braavos 1.0, 1.1, 1.2 and OpenZeppelin.
  - Evidence: Sepolia, all of them (upstream `contracts/docs/wallet-coverage.md`); devnet forks, a
    subset (`packages/kit/test/devnet.e2e.test.ts`).
- **The weak part is importing an account from its recovery words.** The wallet must derive the
  same key the original wallet derived. Research changes two things:
  - **Xverse uses a different path**: `m/44'/9004'/i'/0/0` from the BIP39 seed. The extension
    tells Xverse users to pick the Ready/Argent option, so their import is refused. The refusal
    is safe, but it is a dead end for them.
  - **OKX publishes its derivation**, and it is the Argent one. Our "unconfirmed" label can go,
    apart from a rare leading-zero-byte case.
- **Braavos is still unconfirmed against first-party code**, but every public source agrees with our
  profile. Confirm it with real Braavos wallets (zero-cost test below).
- **The Chrome listing over-claims in three places.** It names Xverse and Braavos imports without
  caveats, says "protect your crypto" without limits, and never says "experimental, unaudited". Exact
  replacement text is in section 5.
- Guardians, Braavos hardware signers, multisig, Ledger and Cairo 0 accounts are refused. That is
  correct; we need better messages and a "what to do" for each (section 4).

## 1. What the kit and extension support today

Sources:
- `packages/kit/src/account.ts`: `classifyClass`, `inspectAccount`, `migrationCalls`.
- `packages/kit/src/keys.ts`: the derivation profiles.
- `packages/kit/src/release.ts`: the pinned classes.
- `packages/extension/src/background/wallet.ts`: `importAccount`, `prepareHandover`.
- `packages/extension/src/ui/popup.tsx`: the `PROFILES` list.

### Account detection and migration

| Wallet class | How the kit recognises it | Migration calls | Tested |
| --- | --- | --- | --- |
| Argent 0.3.0 / 0.3.1 / 0.4.0 / 0.5.0 | `get_name` in `ArgentAccount`, `ArgentAccountXverse`, `OkxAccount`; `upgrade(new_implementation, data\|calldata)` | `upgrade(migratable, data)` (1 call) | Sepolia (all four); devnet (0.3.1, 0.4.0, 0.5.0) |
| Xverse `0x663f…d024` (an Argent 0.4.0 build) | same | same | Sepolia and devnet |
| OKX Cairo 1 `0x1c0b…fcb` (Argent 0.3.0 base) | same | same | Sepolia and devnet |
| Braavos 1.0.0 / 1.1.0 / 1.2.0 | `get_signers`, `get_multisig_threshold`, `upgrade(upgrade_to)` | `[upgrade, migrate]` | Sepolia (all three); devnet (1.2.0) |
| OpenZeppelin-style | `upgrade(new_class_hash)` + `get_public_key` | `[upgrade, migrate]` | Sepolia and devnet |
| Cairo 0, accounts without a self-upgrade entry point | — | refused | — |

The class allowlist is per network in `release.ts`. Only the pinned `HybridMigratableAccount` and
the two pinned SHAKE verifiers can be installed. Class hashes never come from user input.

On 2026-12-11 the ABI probe found that Argent 0.5.0 **does** still expose `get_owner` (and
`get_owners_info`). Import of 0.5.0 accounts therefore works. The comment in
`readCurrentEcdsaKey` ("0.5 exposes guids only") is out of date; fix it so nobody "fixes" working
code.

### Derivation profiles vs. what the wallets really do

| Wallet | What the wallet does (public source) | Our profile | Verdict |
| --- | --- | --- | --- |
| Ready X / Argent X | BIP39 → ETH key `m/44'/60'/0'/0/0` → that key as BIP32 master seed → `m/44'/9004'/0'/0/i` → grindKey (argent-x `ArgentSigner.ts`, `WalletCryptoSharedService.ts`; repo last pushed 2025-03-14) | `argentx` | **Matches.** Checked upstream against argent-x vectors. |
| OKX | Same as Argent: ETH key at `m/44'/60'/0'/0/0`, then `m/44'/9004'/0'/0/i`, grindKey (okx/js-wallet-sdk `coin-starknet/src/StarknetWallet.ts`, last commit 2026-06-03) | `argentx` | **Matches**, except perhaps ~1 phrase in 256: OKX passes the full 32-byte ETH key, while Argent and our kit drop leading zero bytes. Unconfirmed; try both when the first fails. |
| Xverse | BIP39 seed → `m/44'/9004'/{account}'/0/0` → grindKey (secretkeylabs/xverse-core `starknet/utils.ts`, develop branch pushed 2026-11-18). The **account** level changes, not the last index. | UI says `argentx` | **Wrong profile.** Xverse account 0 equals our `pq` profile at index 0. Accounts 1+ need a new `xverse` profile. |
| Braavos | BIP39 seed straight into BIP32, `m/44'/9004'/0'/0/i`, grindKey. Sources: a Braavos developer on the Starknet forum (2022-12-07, https://community.starknet.io/t/account-keys-and-addresses-derivation-standard/1230) and a third-party reimplementation (starknet-innovation/bramble). | `braavos` (= `pq`) | **Probably matches; unconfirmed** against first-party code (threat model K8). |
| OpenZeppelin / this wallet | `m/44'/9004'/0'/0/i` from the BIP39 seed | `pq` | Ours |
| Ledger (Ready X, Braavos) | Key made on the device from an EIP-2645 path, e.g. `m/2645'/1195502025'/1148870696'/0'/0'/i` for Argent X (argent-x `derivationPaths.ts`; LedgerHQ/app-starknet v2.4.1) | none | **Cannot be imported from words.** On chain it looks like a normal account. |

### What else exists

- **Hand-over.** `prepareHandover` and `finishHandover` live in the service worker. The other
  wallet signs the upgrade, so we never need its words. Tested on devnet for OZ, Argent 0.4/0.5 and
  Braavos 1.2. **No screen uses it yet**, and the other wallet needs a web page to receive the
  calls. This is the right answer for Ledger and for "I don't want to type my Braavos words into
  another wallet".
- **Drops.** Dropped protections need consent: the Braavos daily limit, and the Argent guardian if
  the user removes it first. Accounts that need a co-signature (`info.needs`) are refused, by
  hand-over too.

## 2. What is missing (engineering)

| # | Gap | Fix | Effort |
| --- | --- | --- | --- |
| 1 | Xverse users are sent to the wrong profile | Add an `xverse` ECDSA profile (`m/44'/9004'/i'/0/0`), with vectors and a second implementation in `tools/independent-deriver` (gate 6). Add a UI option "Xverse". The Falcon key is unchanged: it is per profile index, from the same seed. | 1–2 days |
| 2 | OKX leading-zero edge case | When the `argentx` key does not match an OKX account, also try the full-32-byte variant. Add a test vector with a phrase whose ETH key starts with `0x00`. | 0.5 day |
| 3 | Braavos derivation unconfirmed | The zero-cost address test below, with 3+ real Braavos phrases. Then drop "unconfirmed" in the UI and close K8. | 0.5 day after founders supply test wallets |
| 4 | OKX labelled "unconfirmed" | Confirmed by OKX's published SDK; change the label after test #2 | trivial |
| 5 | Unclear refusals | Map each `inspectAccount` reason to a plain message with a next step (section 4) | 1 day |
| 6 | Ledger and guardian users have no path | Hand-over screen plus a small hand-over web page that connects to the other wallet (get-starknet) and asks it to sign the prepared calls | 3–5 days, plus review |
| 7 | OKX Cairo 0 accounts | OKX's JS SDK still computes Cairo 0 proxy addresses. Those users must first upgrade to Cairo 1 in OKX (its SDK has `CreateSignedUpgradeCairo1Tx`). Say so. | message only |
| 8 | Stale comment about Argent 0.5 | Fix the comment in `readCurrentEcdsaKey` | trivial |

## 3. How to test each class

### Test A: derivation, zero cost, no transaction

A Starknet address is computed from the public key, the class and the constructor, so we can
confirm a derivation without deploying anything.

1. Founders install Ready X, Braavos, OKX Wallet and Xverse in a **separate Chrome profile**. In
   each, create a **new throwaway wallet**, never funded. Write down the words and the addresses of
   accounts 1 and 2.
2. Engineering adds `packages/kit/test/fixtures/real-wallets.json` with
   `{wallet, words, index, address}`. These are public test words; mark them "never fund".
3. A unit test derives the key per profile and computes the counterfactual address:

   | Wallet | Class | Constructor | Salt |
   | --- | --- | --- | --- |
   | Argent 0.4 | `0x0360…927f` | `[0, pk, 1]` | pk |
   | Xverse | `0x663f…d024` | `[0, pk, 1]` | pk |
   | Braavos | base class `0x03d1…c201` | `[pk]` | pk |
   | OKX | the class and constructor its SDK uses (Cairo 0 proxy or `0x1c0b…fcb` with `[pk, 0]`) | | |

   The test asserts equality with the recorded address. If a wallet uses a newer class, read
   the class from the deployed account instead, which needs one deploy (test B).
4. Pass = all wallets, indices 0 and 1. Then update `keys.ts`, the UI labels and the threat model
   (K8).

### Test B: the upgrade through the real extension, Sepolia

1. Fund the throwaway accounts from the Sepolia faucet and deploy them in their own wallet (one
   transaction each).
2. Import into the Sepolia build with the right profile: `npm run build`, load `dist` unpacked.
3. Upgrade. Then run `npm run verify:hybrid -- <address> --words` with
   `PQ_NETWORK=SN_SEPOLIA RPC_URL=<Sepolia RPC>`. It must pass all checks.
4. Send a hybrid transfer. Run "Return to classical": ClassicalRollback is not yet declared on
   Sepolia (`release.ts`), so declare it first or skip this step.
5. Record the transaction hashes in `docs/project-log.md`.

### Test C: regression on a devnet fork (already automated)

```sh
starknet-devnet --seed 0 --port 5050 --fork-network <Sepolia RPC v0_10>
PQ_DEVNET=http://127.0.0.1:5050 npx vitest run --root packages/kit test/devnet.e2e.test.ts
# mainnet pins:
PQ_NETWORK=SN_MAIN PQ_DEVNET=http://127.0.0.1:5050 npx tsx scripts/devnet-prepare.mts
```

- Add Argent 0.3.0 and Braavos 1.0/1.1 to the `WALLETS` list. Sepolia covered them; devnet does not.
- Run the Xverse and OKX entries with their real profiles once #1 and #2 land. Today they use `pq`.
- Add a guardian case: deploy Argent 0.4 with a guardian and assert that `inspectAccount` reports
  `needs` and that `migrationCalls` throws.
- Add a Braavos case with a secp256r1 signer and assert it is refused.

### Test D: mainnet, small amounts

One account per class, created by the founders, about 5 STRK each (migration 1–3 STRK, plus test
transfers). Use `verify:hybrid --words`.

## 4. Guardians, 2FA, multisig, hardware signers

How to detect each on chain (the kit already does most of this), and what to tell users.

| Setup | On-chain check | Kit today | Message to the user |
| --- | --- | --- | --- |
| Argent/Ready guardian (incl. Ready "Smart Account" email 2FA, where Argent's server is the guardian) | 0.5: `get_guardian()` ≠ 0 or `get_guardians_guids()` non-empty. 0.3/0.4: `get_guardian()`, `get_guardian_backup()`. When a guardian is set, every call except escapes, **including `upgrade`**, needs owner + guardian (argent-contracts-starknet `docs/argent_account_escape.md`). | `needs` "guardian co-signature" → refused | "This account has a guardian (2FA). The upgrade would remove it, and needs the guardian's approval. Remove the guardian in Ready X first, then come back. Without a guardian you lose Ready's account recovery." |
| Argent multiple owners (0.5) | `get_owners_guids()` length > 1 | refused | "Accounts with several owners can't be upgraded yet." |
| Argent owner not a STARK key (passkey, Ethereum signer) | `get_owner_type()` ≠ 0 | refused | "This account is controlled by a passkey or another key type. Not supported." |
| Argent multisig | `get_name()` = `'ArgentMultisig'`; `get_threshold()`, `get_signer_guids()`. Classes listed in argent-contracts-starknet `deployments/multisig.txt`. | classified `argent-other` or `other` → refused | "Multisig accounts can't be upgraded." |
| Braavos hardware signer (the phone's secure enclave, secp256r1) or WebAuthn | `get_signers()` has secp256r1 or webauthn entries | refused | "Remove the hardware signer in Braavos first. Braavos can also remove it with your seed phrase after a waiting period (default 4 days)." (braavos-account-cairo README, `deferred_remove_signers`) |
| Braavos multisig | `get_multisig_threshold()` ≠ 0 | refused | "Turn off multisig in Braavos first." |
| Braavos Multi Owner Account (MOA) | different class (`0x041b…a5c3`, `0x003a…2e94`) | `other` → refused | "Not supported." |
| Braavos daily withdrawal limit | `get_withdrawal_limit_low()` ≠ 0 | allowed after consent (`drops`) | Already shown: "the daily limit will be removed" |
| Ledger (Ready X or Braavos) | Not visible on chain: a normal STARK owner | key mismatch → "these words do not control this account" | Add: "If this account uses a Ledger, its key is on the Ledger, not in your words. Use hand-over (coming)." |
| Cairo 0 (old Argent/Braavos/OKX proxies) | class has no `sierra_program` | refused | "Update this account in its own wallet first." |

Policy: never upgrade an account where we cannot see every signer. Keep refusing unknown classes
(`other`).

## 5. Chrome listing: over-claims and exact fixes (`store/listing.md`)

Against the Chrome Web Store policies:
- "Misleading or Unexpected Behavior" forbids "Claimed functionalities that are not possible to
  implement" and security products "that do not provide any discernible … protection"
  (https://developer.chrome.com/docs/webstore/program-policies/unexpected-behavior).
- "Impersonation" forbids implying endorsement by other companies
  (https://developer.chrome.com/docs/webstore/program-policies/impersonation-and-intellectual-property).

Our own wording rule D13 says to state what is not protected.

| Where | Today | Problem | Replace with |
| --- | --- | --- | --- |
| Summary (manifest `description` in `packages/extension/build.mjs`, 132 chars max) | "The post-quantum wallet for Starknet. Protect your crypto from quantum computers. Same address, same funds, nothing to move." | "Protect your crypto" covers more than the product does (bridges, other contracts, funds before upgrade) | "Starknet wallet that upgrades your account in place to post-quantum signing (ECDSA + Falcon-512). Same address. Experimental." (125 characters) |
| Description, paragraph 2 | "…Even a quantum computer that can forge ECDSA cannot move your funds." | True only for this account, only after the upgrade, and only if the verifier is sound | "…After the upgrade, a quantum computer that can forge ECDSA signatures still cannot sign transactions from this account without your Falcon key." |
| "What it does", bullet 1 | "Accounts made by Ready (Argent), Braavos, OKX, Xverse or OpenZeppelin-style wallets from the same words can be added by their address" | Xverse import goes to the wrong profile today; Braavos is unconfirmed; guardian, hardware-signer, multisig, Ledger and Cairo 0 accounts are refused; "Ready" now names Ready's Base product | Until gaps #1–#3 ship: "Existing Starknet accounts from Ready X (formerly Argent X) and OKX, and OpenZeppelin-style accounts, can be added by address with the same recovery words. Braavos and Xverse support is in testing. Accounts with a guardian, hardware signer, Ledger or multisig cannot be upgraded." After the fixes: drop "in testing" for the confirmed wallets. |
| Missing | — | No experimental or audit status anywhere in the listing | Add at the top of the description: "Experimental and not yet audited. Use small amounts." Replace with the audit link once the audit is published. |
| "Good to know" | "hybrid transactions cost more gas than ordinary ones" | Vague | "Hybrid transactions cost more: about 1 STRK (around $0.05) each today, against a fraction of a cent for an ordinary Starknet transfer. Gasless and pay-in-USDC transactions are not available after the upgrade." |
| Privacy tab, host permissions | lists `starknet-mainnet.g.alchemy.com` | `build.mjs` adds that host only when a built-in RPC is set (`BUILTIN_RPC`) | Check the packaged manifest. List exactly the hosts in it. |
| Description, last bullet | "Reads the chain from two RPC providers" | Mainnet ships two public RPCs plus an optional built-in one; threat model E4 says "three by default" | "Reads the chain from several RPC providers and refuses to sign if they disagree." |

Third-party names (Ready X, Braavos, OKX, Xverse, OpenZeppelin) are used only to say where an
account came from. Do not use their logos. Do not say "works with" or "partner".

## 6. What needs the founders

| Item | Type |
| --- | --- |
| Create throwaway wallets in Ready X, Braavos (2 phrases), OKX and Xverse and send the words and first two addresses to engineering (tests A, B) | Accounts (about 1 hour) |
| ~25 STRK for mainnet test D (5 classes × ~5 STRK) | Money (about $1) |
| Approve the listing text in section 5 before submission | Decision, legal wording |
| Decide whether Ledger and guardian users get the hand-over web page now or after the audit | Decision |
| Who is allowed to publish the store listing (two-person rule, threat model E5) | Accounts, keys |
