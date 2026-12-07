# Audit request: PQ Vault (Starknet hybrid ECDSA + Falcon-512 wallet)

For security firms quoting an audit. Everything below is in
https://github.com/frennadev/PQ-Consumer-wallet (public), commit to be fixed at engagement.

## What it is

A browser-extension wallet that upgrades an existing Starknet account **in place** (same address)
to a class that requires two signatures per transaction: STARK-curve ECDSA and Falcon-512. The
Falcon signature is checked on chain by a verifier class the account library-calls. Contracts
are live on Starknet mainnet (see [`release/mainnet.json`](../release/mainnet.json)); the
extension is not yet published.

## Scope, by priority

| # | Component | Path | Size | Notes |
|---|---|---|---|---|
| 1 | Migratable hybrid account | `upstream/contracts/src/migratable.cairo`, `utils/` | ~1,100 lines Cairo (with 2, 3) | Upgrade-in-place, key registration proof, bootstrap window, rotation, verifier switch, SRC-6/SRC-5 |
| 2 | Hybrid verifier glue | `upstream/contracts/src/hybrid.cairo` | (in 1) | ECDSA + Falcon split of the signature, hash-to-point choice |
| 3 | Verifier switch guard | `upstream/contracts/src/guard.cairo` | (in 1) | Stateless; checks the current tx still validates after a switch |
| 4 | Falcon-512 verifier (OpenZeppelin cairo-pq-verifiers) | `upstream/vendor/cairo-pq-verifiers/crates/falcon_512`, `ntt` | ~15,800 lines (much generated) | The default verifier (`HybridShakeAccount`). Soundness and completeness both matter: an incomplete verifier locks accounts permanently |
| 5 | Provably Fast "small" patch | `upstream/vendor/provably-fast/falcon-512/` + `small-*.patch` | ~20,300 lines (generated) | Optional faster verifier, declared but not selected by the wallet |
| 6 | Rollback helper | `contracts/src/rollback.cairo` | 235 lines Cairo | Clears PQ storage and installs the OpenZeppelin class in one hybrid-signed tx |
| 7 | Key derivation and signing (TypeScript) | `packages/kit/src/` | ~900 lines | BIP-39/32 per wallet profile, HKDF to Falcon seed, migration/rotation/rescue/rollback call builders, chain readers |
| 8 | Falcon in WebAssembly | `packages/kit/wasm/` (PQClean `falcon-512/clean`, pinned commit) | 67 lines glue + PQClean | Build reproducibility, constant-time behaviour in WebAssembly, memory wiping |
| 9 | Extension | `packages/extension/src/` | ~2,200 lines TS/TSX | Vault (scrypt + AES-GCM in IndexedDB), session handling, dapp API and approval window, RPC agreement and chain-id checks, emergency detection |

Suggested split: contracts (1–6) as one engagement; wallet (7–9) as a second, possibly by a
firm with browser-extension experience.

## Questions we most want answered

1. Can anyone other than the key holder register, rotate or replace keys, the verifier or the
   class of an account, including during the bootstrap window (upgraded, keys not yet registered)?
2. Is the Falcon-512 verifier sound (no forgeries) and complete (accepts every valid signature
   produced by the reference signer)? Completeness failures are unrecoverable for users.
3. Is the registration/rotation proof bound to the account, chain and nonce (no replay)?
4. Does rollback leave any state that a later upgrade could misuse?
5. Can a website get anything signed without the approval window, or get a self-call or guard
   call through (policy in `background/policy.ts`)?
6. Do the derived keys match each wallet profile (Argent, Braavos, OKX, Xverse, OZ) and is the
   Falcon seed derivation sound?
7. Is the WebAssembly Falcon signer free of practical timing leaks in Chrome?

## Material for the auditors

- Threat model: [`docs/threat-model.md`](threat-model.md). Contract walkthrough:
  [`docs/contracts-walkthrough.md`](contracts-walkthrough.md).
- Tests: `npm test` (unit, property-based), `npm run test:contracts` (snforge incl. fuzzing),
  upstream `scarb test` (109), devnet e2e (`packages/kit/test/devnet.e2e.test.ts`), browser
  e2e (`e2e/`), independent key derivation (`npm run test:independent`).
- Toolchain: Scarb/Cairo 2.22.0 (Sierra 1.10.0), snforge 0.65.0, starknet.js 10.8.0,
  @noble/post-quantum 0.6.1, PQClean commit `0586a824`. Upstream contracts commit
  `b92ee9cb798388fbe0cc3cffdecbfe5f8d9e68f7`.
- Mainnet class hashes: [`packages/kit/src/release.ts`](../packages/kit/src/release.ts).

## Deliverables we expect

Findings with severity, a fix review round, and a public report we can link from the store
listing and README.
