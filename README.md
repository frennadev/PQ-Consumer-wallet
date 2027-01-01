# PQ Vault (working name TBD)

A Chromium extension wallet that upgrades an existing Starknet account **in place** (same
address, same funds) so every transaction needs both its ECDSA signature and a Falcon-512
signature. Built from build spec v0.1 (`Quantum-safe vault for Starknet_ build spec v0.1 … .pdf`).

> **Experimental. Unaudited. Sepolia testnet only.** Spec section 8: no real funds on mainnet
> until an independent audit of the contracts, verifiers and extension key handling is complete.
> Protects how the account *authorizes transactions* only. It does not cover bridges, Ethereum
> settlement or other wallets (decision D13 wording).

## Layout

| Path | What it is |
| --- | --- |
| `upstream/` | Git submodule, fork base (D1): `0xjuno/starknet-pq-account` at `b92ee9c` (MIT). Cairo contracts, verifiers, guard, release manifest, original JS kit. Unmodified. |
| `packages/kit/` | TypeScript port of the upstream kit (`pq_account_kit.mjs`, `pq_keys.mjs`, `falcon_adapter.mjs`) plus pinned release classes. Browser-safe. |
| `packages/extension/` | MV3 extension: service worker (vault, signing, wallet API), popup, approval window, content scripts. |
| `packages/checker/` | Public page. Paste a Solana address and see the key, how long it has been public, and the balances. It calls `GET /exposure/:address` on the relayer. |
| `packages/kit/wasm/` | Falcon-512 from the PQClean reference (pinned commit) compiled to WebAssembly; `build.sh` regenerates `kit/src/falcon_wasm.ts`. |
| `contracts/` | Our Cairo package (Scarb 2.22, snforge 0.65): `ClassicalRollback` (gate 7) and the on-chain fuzz/rollback tests (gate 11) against the pinned upstream classes. |
| `tools/independent-deriver/` | Second, independent implementation of the key profile (Python + Falcon reference C), gate 6. |
| `proofs/tx-decoder/` | Lean 4 model of the exact-width System / SPL transfer decoder fragment. See that folder’s README for what is and is not proven. |

## Mainnet (experimental, unaudited)

All six classes declared on Starknet mainnet on Dec 7, 2026 (253 STRK in fees) from the Scarb 2.22.0 build (mainnet accepts only
Sierra 1.10.0, so the hashes differ from Sepolia's; `release.ts` pins both). Transactions are in
[`release/mainnet.json`](release/mainnet.json).

| Class | Mainnet class hash |
| --- | --- |
| HybridMigratableAccount | `0x5045c724cbb4f395231cbdfe41bfd5ca2799a97ac5cd8331356613581fb40d8` |
| HybridShakeAccount (default verifier) | `0x57ee28a53d97b8a6d209cbbce454767546abad45332f32e394028b59c987a4c` |
| HybridPoseidonAccount | `0x3297fd14cdff829c74f581d9ce4d5f578fe273435d26589ef9a1483a7d5baa0` |
| VerifierSwitchGuard (instance `0x4b7dc4f8…6f81`) | `0x5c9ec30a24e573e08cad04ad71204f8fd638767b8a6c80a3ba085f3bf3c38d5` |
| ClassicalRollback | `0x5a4139df6b927db5a46cc915525b6e1f6b7e9d757ef91014139409d69257f7a` |
| HybridShakeVerifierPfSmall (optional, not selected) | `0x4321d51ad923202d31007b907a1bd39dcba06bb7e0cf090aadb33c1fbdd451b` |

Before declaring, the same build passed on a devnet fork of mainnet: the contract tests (ours and
upstream's 109), the kit's devnet suite and the real mainnet extension (setup, flow with dapp,
restore, rollback, emergency rescue). A hybrid transfer cost 0.14 STRK there.

```sh
cd contracts && scarb build                          # Scarb 2.22.0
PQ_NETWORK=SN_MAIN npm run build --workspace packages/extension   # -> packages/extension/dist-mainnet
PQ_NETWORK=SN_MAIN npx tsx scripts/deploy-mainnet.mts             # dry run; --send declares
PQ_NETWORK=SN_MAIN PQ_DEVNET=http://127.0.0.1:5050 npx tsx scripts/devnet-prepare.mts  # on a mainnet fork
```

The mainnet build checks that every RPC reports SN_MAIN before reading or signing through it,
and ships public RPCs (publicnode, zan, and an Alchemy fallback); add your own in Settings. Solana mainnet reads go
through the relayer at `https://aether-relayer.onrender.com/v1/rpc`, so the node URL is not in
the package. Still unaudited: use small amounts only. Audit request: [`docs/audit-scope.md`](docs/audit-scope.md).
Chrome Web Store package and listing: `node scripts/package-extension.mjs`, [`store/listing.md`](store/listing.md).
Version 0.3.0.

Large declares are sent gzip-compressed (`deploy-mainnet.mts`): RPC plans that refuse a 4 MB
body accept the ~0.7 MB compressed one.

## Verify a hybrid account

`scripts/verify-hybrid.mts` checks a vault's claims against the chain. It sends nothing and spends
nothing: it reads state, calls views and simulates transactions.

```sh
cd contracts && scarb build && cd ..          # optional: also compare the source build with the pins (Scarb 2.22.0)
PQ_NETWORK=SN_MAIN RPC_URL=<mainnet RPC> npm run verify:hybrid -- <address>            # anyone
PQ_NETWORK=SN_MAIN RPC_URL=<mainnet RPC> npm run verify:hybrid -- <address> --words    # owner
```

Anyone can check: the account runs the pinned class, the classes are declared and match a build of
this repo, a Falcon-512 key is registered, and forged signatures are rejected. With `--words`
(read without echo, never sent), the owner also checks that the stored keys come from their words,
that ECDSA + Falcon is accepted, and that ECDSA alone, Falcon alone, or either key mismatched is
rejected, as a signature check and as a simulated transaction. Options: `--index N`, `--profile`.
Not covered: contract bugs outside these cases (that needs an audit), bridges, Ethereum settlement.

## Run it

```sh
git clone --recurse-submodules https://github.com/frennadev/PQ-Consumer-wallet.git
# (or, in an existing clone: git submodule update --init)
npm install
npm test                 # kit + extension unit tests (offline)
npm run build            # -> packages/extension/dist
npm run test:contracts   # Cairo: rollback + fuzz tests (needs scarb 2.22.0 and snforge 0.65.0)
npm run test:independent # gate 6: Python + Falcon reference C reproduce every vector, plus 60 random
npm run test:lean        # Lean 4 tx-decoder proofs (needs elan / Lean 4.14.0; no sorry)
LIVE=1 npx vitest run --root packages/kit test/sepolia.live.test.ts   # read-only Sepolia checks
# gates 2 and 3 as real transactions on a local devnet forked from Sepolia (starknet-devnet 0.10.1):
#   starknet-devnet --seed 0 --port 5050 --fork-network <your Sepolia RPC v0_10 URL>
PQ_DEVNET=http://127.0.0.1:5050 npx vitest run --root packages/kit test/devnet.e2e.test.ts
```

Load in Chrome/Brave/Edge: `chrome://extensions` → Developer mode → **Load unpacked** →
`packages/extension/dist`. During development use `npm run watch -w packages/extension`.

An unpacked `dist-mainnet` build gets a different extension id on every machine. The relayer only
accepts `chrome-extension://fpdpncdcckpddippjlpgdiefoojmfchf`, which is the Chrome Web Store id, and
answers `origin is not allowed` to anything else. That check stays. For a local mainnet test, build
with the store's public key so the unpacked folder keeps that id:

```sh
PQ_NETWORK=SN_MAIN PQ_EXTENSION_KEY="<Web Store public key>" npm run build --workspace packages/extension
```

`PQ_EXTENSION_KEY` is the manifest `key` (a public key, not a secret). Leave it unset for a normal
build. Do not loosen the relayer to accept other origins.

### Try the full flow on Sepolia

1. Open the popup → **Create a new vault account** → write down the 24 words → set a password.
2. Send ~5 Sepolia STRK to the shown address (faucet link in the popup) → **Deploy account**.
3. **Upgrade to hybrid** → review → **Upgrade now**. The wallet sends `[upgrade, migrate]` in one
   transaction, reads the stored keys back, and sends a 1-fri hybrid self-transfer before marking
   the account *Hybrid · verified*.
4. Send/receive, connect a dapp (get-starknet discovers `window.starknet_pqvault`), rotate keys
   in Settings.

To migrate an existing Ready/Argent/Braavos/OZ account instead: **I have recovery words** → enter
that wallet's words → **Add account** with its address and wallet type. The wallet refuses words
that don't control the account.

## End-to-end test on Sepolia (real extension, driven by Playwright)

```sh
npm run build
node e2e/run.mjs setup     # fresh profile, create vault through the UI, print address to fund
node e2e/run.mjs flow      # deploy, gate-3 negative sims, upgrade, verify, send, dapp, rotation
node e2e/run.mjs restore   # new profile: restore from the words alone, find account, sign
```

The same flow runs on a devnet fork with `PQ_DEVNET=http://127.0.0.1:5050` in front of each
command (setup mints test STRK instead of the faucet). On devnet only, `node e2e/run.mjs rollback`
also returns the account to classical through the UI and upgrades it again (the rollback class is
not declared on Sepolia yet). `node e2e/emergency.mjs` runs the half-migrated rescue.

Test words are stored in plain text in `e2e/.state.json` (gitignored, testnet only). Screenshots
go to `e2e/.shots/`. `HEADED=1` shows the browser.

## What is built (M1 scope)

- **Kit port** with exact parity to upstream: same keys for all three derivation profiles, same
  Falcon felt layout, same proof hashes (checked against the upstream modules in `kit.test.ts`).
  Stricter than upstream: no exported way to build `upgrade` without `migrate`; guardian
  co-signature requirements are refused instead of passed through; the derived ECDSA key must
  match the on-chain key where the class exposes it; only SHAKE-256 verifiers are allowed.
- **Vault**: words encrypted with scrypt (N=2^16, r=8) + AES-256-GCM in the extension origin's IndexedDB.
  While unlocked the words sit in `chrome.storage.session` (memory only, trusted contexts only) and
  derived keys in service-worker memory. Auto-lock timer (default 15 min) and lock on browser restart.
- **Migration** (spec s5 flow): inspect → plain-words list of dropped protections with explicit
  consent → one transaction → verify stored keys = derived keys → hybrid test transfer.
- **Fees** estimated by simulation **with validation on**, so the Falcon check is counted. The
  confirmed send reuses those resource bounds. Tip is estimated once a minute, with a non-zero floor.
- **Any token**: STRK and ETH are always listed. On each load the wallet asks Voyager for the
  account's full ERC-20 holdings in one request
  (`GET /contracts/{address}/token-balances` on `public-api.voyager.online` for mainnet and
  `public-sepolia-api.voyager.online` for Sepolia), then refreshes those balances with one
  JSON-RPC batch of `balance_of`. A zero balance is hidden unless you added the token. The list
  is capped at 80 other tokens, largest first. A token with no name is shown as "Unknown token",
  and an unverified one is labeled so spam is visible. Set `PQ_VOYAGER_API_KEY` when building
  (Render: dashboard env var on each static site; `render.yaml` leaves it unsynced so the key
  stays out of git). The key is inlined into the bundle. Voyager has no ongoing free tier: the
  first subscription includes a 14-day trial of 30,000 requests, then Basic is 300,000 a month
  at 20 requests a second. This wallet sends one request per refresh and no integrator fee.
  With no key, or if Voyager does not answer, it falls back to the recent-transfer search plus
  tokens added by contract address. Send of any listed token uses the same hybrid signer as STRK.
- **Swaps**: token-to-token through [AVNU's public Swap API](https://docs.avnu.fi/api/swap/get-quotes)
  (v3, mainnet `starknet.api.avnu.fi`, Sepolia `sepolia.api.avnu.fi`). No API key: the public
  tier is 300 requests per 5 minutes, and this wallet does not send `x-api-key`. AVNU's own fee
  is in the quote (`avnuFeesBps`, already taken out of the amount you receive); this wallet adds
  no integrator fee. You set slippage; the review shows price impact, the minimum received, and
  the route. Approve (only if one is needed) and the swap are one hybrid-signed transaction.
  The wallet refuses the quote unless a simulation spends only the token you are selling and
  receives at least that minimum. Nothing in a quote or a build is a transaction by itself.
- **New accounts**: OZ account deployed with the ECDSA key, then migrated in place (the upstream-tested
  path; `HybridMigratableAccount` has no `__validate_deploy__`).
- **Restore**: from the words alone, *Find accounts created by this wallet* rediscovers vault
  accounts. Imported hybrid accounts scan key indices 0–9 to find the current pair after rotations.
- **Key rotation** to the next derivation index, with on-chain proofs, then read back and verified.
- **Wallet API** for dapps: `wallet_requestAccounts`, `wallet_getPermissions`,
  `wallet_requestChainId`, `wallet_switchStarknetChain` (Sepolia only),
  `wallet_addInvokeTransaction`, `wallet_signTypedData` (SNIP-12: 62 felts for a hybrid account,
  [r, s] for a classic one), events `accountsChanged`. Deployed accounts are exposed to sites, hybrid
  or classic; origins come from Chrome, not the page.
- **The upgrade is optional**: a classic (not upgraded) account sends, swaps, connects and signs
  like in its own wallet, with its ECDSA key ([r, s]). Before every classic quote and signature the
  account is read from every provider: the class must be on the allowlist (OpenZeppelin, Ready /
  Argent X 0.3.0–0.5.0, Xverse, OKX, Braavos 1.0.0–1.2.0; `packages/kit/src/classic.ts`) and its only
  signer the key from the words. Argent accounts with a guardian, several owners or a non-STARK
  owner, Braavos accounts with a hardware/passkey signer or multisig, and unknown classes are
  refused with a plain reason. OKX accounts get no message signatures (their own check rejects them).
- **Pinned classes only**: account and verifier class hashes come from `release/testnet-v1.json`
  (test asserts equality). Accounts on unpinned classes are flagged or refused.
- **Checked right before signing**: every quote and every signature re-reads the account's class,
  keys and verifier from every configured RPC provider (two must answer and agree) and refuses if
  they do not match the words; the send is refused if the class changed since the quote.
- **Half-migrated accounts are an emergency**: an account whose class was replaced but whose keys
  were never registered can be taken with an ECDSA signature alone. The wallet checks every minute,
  locked or not, turns the toolbar badge red, shows a system notification once, shows an emergency
  banner, and registers the user's keys with `migrate` alone (`e2e/emergency.mjs`).
- **Falcon from the reference implementation**: key generation and signing use PQClean's
  constant-time Falcon-512 compiled to WebAssembly (`packages/kit/wasm/`), not JavaScript. Keys are
  byte-identical to the profile's (all vectors, random seeds). Every signature is verified by
  noble's independent verifier before use, and the module's stack is wiped after each call.
- **Return to classical (gate 7, D10)**: Settings → *Return to a classical account*. One
  hybrid-signed transaction `[upgrade(ClassicalRollback), finish_rollback(OZ class)]` clears the
  Falcon key, ECDSA mirror and verifier, then installs the plain OpenZeppelin class on the same key.
  Needs the password again. The wallet reads the chain afterwards before calling it classical. A
  re-upgrade works normally. `REVOKED_VERIFIERS` in `release.ts` flags accounts on a verifier later
  found flawed and points them here.
- **RPC**: three default public providers; each read before signing retries rate limits and
  timeouts, then needs two agreeing providers. Refusals name the provider that did not answer.
- **Vault in IndexedDB**: the encrypted words live in the extension origin's IndexedDB, which web
  pages and content scripts cannot open (they can read `chrome.storage.local`).

## Test gates (spec section 9)

| # | Gate | Status |
| --- | --- | --- |
| 1 | Reproduce upstream `testnet-v1` from a clean checkout | **Pass** (Dec 6, 2026): Scarb 2.18.0, Node 24.4.1. `release_manifest.mjs --check` matches every class hash, compiled hash, artifact sha256 and patch hash; `cairo_tests.mjs contracts` gives 109/109 passed (265 s). |
| 2 | Per-wallet migration on Sepolia | **Pass on a Sepolia fork** (devnet 0.10.1, Dec 7, 2026): OpenZeppelin, Argent 0.3.1/0.4.0/0.5.0, Xverse, OKX and Braavos 1.2.0 deploy, migrate in place with this kit, store the derived keys on the pinned class, send a hybrid transfer and reject ECDSA-only (`kit/test/devnet.e2e.test.ts`). Still to do: the same on Sepolia itself, and from the extension. |
| 3 | Wrong-key / bad-proof migrations revert | **Pass on a Sepolia fork**: a tampered key proof reverts on chain; the account keeps its class and still sends classically (`kit/test/devnet.e2e.test.ts`). |
| 4 | UI cannot build `upgrade` without `migrate` | **Done** (`kit.test.ts`) |
| 5 | Restore on a fresh profile from the words alone | Implemented (discover / index scan). Manual run still to do. |
| 6 | Derivation test vectors, two implementations | **Pass** (Dec 7, 2026): `tools/independent-deriver` (Python stdlib for BIP39/BIP32/grindKey/STARK key/HKDF, PQClean Falcon-512 reference C for the Falcon key, its own NTT + packing) reproduces all 42 key vectors and verifies all 6 signature vectors, and matches the TypeScript kit on random words, indexes and profiles (`npm run test:independent`). Shared input: only the NTT root table, whose algebra it checks. |
| 7 | Rollback to classical | **Pass on a devnet fork**: `contracts/src/rollback.cairo` (pinned `ROLLBACK_CLASS`), snforge tests (storage cleared, SRC6 set, self-only, refuses zero class/missing key, unfinished state stays ECDSA-locked, re-migration works where a naive rollback leaves stale keys), kit devnet e2e (OZ and Argent-origin accounts, forger refused), extension UI round trip (`e2e/run.mjs rollback`). **Not yet declared on Sepolia** (needs a funded account); the wallet says so instead of offering it. |
| 8 | Fees with validation on match the UI | The UI shows the simulated fee with validation on. A tolerance check against receipts is still to do. |
| 9 | Dapp matrix (3 dapps) | Wallet API implemented and unit-tested. Testing against real dapps is still to do. |
| 10 | Paymaster | Not started (needs SRC-9, M2) |
| 11 | Fuzz/negative tests on key/verifier/class paths | **Pass**: `contracts/tests/fuzz.cairo` (snforge fuzzer against the pinned classes: tampered keys/proofs/signatures, wrong lengths, replayed hashes, ECDSA + random Falcon, bootstrap call filter, rotation, verifier switch, self-only entry points; ~600 runs, all refused with state unchanged; mutation-checked), `kit/test/fuzz.test.ts`, `extension/test/fuzz.test.ts` (fast-check). Undeclared verifier classes: devnet e2e (snforge cannot catch that failure). |
| 12 | Lock / auto-lock / passkey on real devices | Lock and auto-lock done. Content scripts cannot read the unlocked words (`node e2e/session-isolation.mjs`). Passkey lock not built yet. |
| 13–14 | Audit, mainnet dry run | Not started |

Live evidence (read-only, `sepolia.live.test.ts`): the public demo account's stored keys equal
the keys derived from its published words. A hybrid self-transfer signed by the **TS signer**
passes `__validate__` in simulation (~46M L2 gas bound, small verifier). An ECDSA-only signature
is rejected with `Account: invalid signature`.

## Docs

- [docs/project-log.md](docs/project-log.md): everything built, deployed, decided and verified so far,
  in order, with open items.
- [docs/contracts-walkthrough.md](docs/contracts-walkthrough.md): storage layout, validation, every
  key-changing entry point, the guarded switch, and what rollback (gate 7) needs.
- [docs/threat-model.md](docs/threat-model.md): assets, attackers, each threat's mitigation and
  status in this repo.

## Decisions used (spec suggestions, not approved)

D1 fork and own · D2 always hybrid · D3 OpenZeppelin SHAKE baseline (`shake-baseline`) for new
migrations · D5 mnemonic only · D6 profile v0.1 as-is (do **not** bump `@noble/post-quantum`
from 0.6.1 without re-running the vectors) · D9 allow with explicit warning, block hardware and
multisig, and block Argent guardians because the wallet can't produce the guardian co-signature.
D4, D7, D8, D10–D14 are open.

## Transaction review decoder proofs

The Solana review screen (extension and Seeker app) shares
`packages/extension/src/shared/solana-decode.ts`. Known layouts (System transfers, SPL /
Token-2022 transfers and approvals, the vault program, ATA creation, Compute Budget, and
recognized swap routes) must consume every instruction data byte exactly once. Anything
unknown, truncated, or with leftover bytes raises a hard warning and needs a specific
confirmation before approve.

Lean 4 proofs in `proofs/tx-decoder/` cover a **narrow core**: exact-width System SOL
transfers and SPL transfer / transfer-checked, including determinism, exact byte consumption
or rejection, and faithfulness of decoded amounts. They do **not** prove the full transaction
wire format, vault CPI nesting, swap execution, UI wiring, or that TypeScript matches Lean
bit-for-bit. Details: [`proofs/tx-decoder/README.md`](proofs/tx-decoder/README.md).
CI: `.github/workflows/lean.yml`. Build locally with `npm run test:lean`.

## Known gaps and risks

- Falcon signing now uses PQClean's constant-time reference in WebAssembly. WebAssembly engines
  do not promise constant-time execution, and no timing measurement has been done; a side-channel
  review is still part of the audit. Testnet only.
- Braavos derivation is unconfirmed. Xverse/OKX derivations are assumed to be Argent's.
- Argent 0.5 and some classes don't expose the owner key, so a wrong mnemonic is only caught when
  the upgrade transaction fails validation (no funds at risk, but a confusing error).
- The public demo account runs an older, unpinned class (`0x7b6d5e…`), so the extension refuses
  to import it. Use a fresh account.
- Default RPCs (zan.top, drpc.org, publicnode) are public and rate-limited; retries cover short
  limits. Set your own in Settings. Existing installs keep their saved RPC list.
- A compromised browser or computer can read the words while unlocked; no software wallet can
  prevent that (threat model K4, assumptions).
- Long operations run in the MV3 service worker. If it is stopped mid-migration, the progress is
  saved and **Finish post-upgrade checks** resumes from the verify step.
