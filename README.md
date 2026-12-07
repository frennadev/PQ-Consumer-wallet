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

## Run it

```sh
git clone --recurse-submodules https://github.com/frennadev/PQ-Consumer-wallet.git
# (or, in an existing clone: git submodule update --init)
npm install
npm test                 # kit + extension unit tests (offline)
npm run build            # -> packages/extension/dist
LIVE=1 npx vitest run --root packages/kit test/sepolia.live.test.ts   # read-only Sepolia checks
# gates 2 and 3 as real transactions on a local devnet forked from Sepolia (starknet-devnet 0.10.1):
#   starknet-devnet --seed 0 --port 5050 --fork-network <your Sepolia RPC v0_10 URL>
PQ_DEVNET=http://127.0.0.1:5050 npx vitest run --root packages/kit test/devnet.e2e.test.ts
```

Load in Chrome/Brave/Edge: `chrome://extensions` → Developer mode → **Load unpacked** →
`packages/extension/dist`. During development use `npm run watch -w packages/extension`.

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
- **New accounts**: OZ account deployed with the ECDSA key, then migrated in place (the upstream-tested
  path; `HybridMigratableAccount` has no `__validate_deploy__`).
- **Restore**: from the words alone, *Find accounts created by this wallet* rediscovers vault
  accounts. Imported hybrid accounts scan key indices 0–9 to find the current pair after rotations.
- **Key rotation** to the next derivation index, with on-chain proofs, then read back and verified.
- **Wallet API** for dapps: `wallet_requestAccounts`, `wallet_getPermissions`,
  `wallet_requestChainId`, `wallet_switchStarknetChain` (Sepolia only),
  `wallet_addInvokeTransaction`, `wallet_signTypedData` (SNIP-12, 62-felt signature), events
  `accountsChanged`. Only hybrid accounts are exposed to sites; origins come from Chrome, not the page.
- **Pinned classes only**: account and verifier class hashes come from `release/testnet-v1.json`
  (test asserts equality). Accounts on unpinned classes are flagged or refused.
- **Checked right before signing**: every quote and every signature re-reads the account's class,
  keys and verifier from every configured RPC provider (two must answer and agree) and refuses if
  they do not match the words; the send is refused if the class changed since the quote.
- **Half-migrated accounts are an emergency**: an account whose class was replaced but whose keys
  were never registered can be taken with an ECDSA signature alone. The wallet checks every 30
  minutes, turns the toolbar badge red, shows an emergency banner, and registers the user's keys
  with `migrate` alone (`e2e/emergency.mjs` runs this in the real extension against a devnet fork).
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
| 6 | Derivation test vectors, two implementations | **Partly**: vectors published (`kit/test/fixtures/vectors-v0.1.json`, generated from upstream, reproduced by this kit). A second independent implementation is still open. |
| 7 | Rollback to classical | Not started (M2, D10) |
| 8 | Fees with validation on match the UI | The UI shows the simulated fee with validation on. A tolerance check against receipts is still to do. |
| 9 | Dapp matrix (3 dapps) | Wallet API implemented and unit-tested. Testing against real dapps is still to do. |
| 10 | Paymaster | Not started (needs SRC-9, M2) |
| 11 | Fuzz/negative tests on key/verifier/class paths | Negative unit tests only |
| 12 | Lock / auto-lock / passkey on real devices | Lock and auto-lock done. Content scripts cannot read the unlocked words (`node e2e/session-isolation.mjs`). Passkey lock not built yet. |
| 13–14 | Audit, mainnet dry run | Not started |

Live evidence (read-only, `sepolia.live.test.ts`): the public demo account's stored keys equal
the keys derived from its published words. A hybrid self-transfer signed by the **TS signer**
passes `__validate__` in simulation (~46M L2 gas bound, small verifier). An ECDSA-only signature
is rejected with `Account: invalid signature`.

## Docs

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

## Known gaps and risks

- Falcon signing is pure-JS noble, not reviewed for side channels (spec s6). Testnet only.
- Braavos derivation is unconfirmed. Xverse/OKX derivations are assumed to be Argent's.
- Argent 0.5 and some classes don't expose the owner key, so a wrong mnemonic is only caught when
  the upgrade transaction fails validation (no funds at risk, but a confusing error).
- The public demo account runs an older, unpinned class (`0x7b6d5e…`), so the extension refuses
  to import it. Use a fresh account.
- Default RPCs (zan.top, drpc.org) are public and rate-limited. Set your own in Settings.
- Long operations run in the MV3 service worker. If it is stopped mid-migration, the progress is
  saved and **Finish post-upgrade checks** resumes from the verify step.
