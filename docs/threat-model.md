# Threat model v0.1

For: the PQ Vault dev team, auditors, and whoever approves public wording (D13). Status: draft.
Each threat has a mitigation and where it lives in this repo, or is marked OPEN. "To check" means
the mitigation may exist but nobody has confirmed it in the code yet.

## 1. What we protect, and what we do not

**In scope:** who can authorize transactions from a user's Starknet account. After migration, a
transaction needs a STARK-curve ECDSA signature AND a Falcon-512 signature over the same hash.

**Not protected, ever, by this product** (must appear in user-facing claims, D13):

- Bridges, Ethereum L1 settlement, Starknet's own proof system and data availability.
- Tokens and contracts the funds pass through, and other accounts the user holds.
- Dapps that check signatures themselves against the ECDSA key only (they would accept an
  ECDSA-only forgery; see `contracts-walkthrough.md` section 4).
- Funds in the account before migration completes.

## 2. Assets

| Asset | Where | Worst outcome |
|-------|-------|---------------|
| 24 words | Vault (scrypt + AES-GCM) in the extension origin's IndexedDB; in `chrome.storage.session` while unlocked; user's paper backup | Full, permanent loss of every account |
| Imported Solana Ed25519 secret | Same vault blob as the words, encrypted under the wallet password; in `chrome.storage.session` only while unlocked; user's own backup of the key or the original words | Spend of that imported address. The key is ordinary Ed25519, not post-quantum |
| Falcon secret key, ECDSA private key | Derived in service-worker memory while unlocked | Same |
| Password | Typed by the user; never stored | Unlocks the vault if the disk copy is taken |
| Pinned class hashes | `packages/kit/src/release.ts` | Wallet installs a hostile verifier or class |
| Release signing / store publishing keys | Ops | Malicious update to every user |

## 3. Attackers

- **A1 Quantum adversary:** can forge STARK-curve ECDSA for any public key. The reason this product
  exists.
- **A2 Malicious dapp / web page:** talks to the injected provider (`window.starknet_pqvault`).
- **A3 Malware or a person with access to the device**, locked or unlocked.
- **A4 Hostile or compromised RPC provider.**
- **A5 Supply chain:** npm dependency, build pipeline, extension store account.
- **A6 Side-channel observer:** timing or power of Falcon signing.
- **A7 Ourselves:** a bug in our contracts, kit, or derivation; a broken release.

## 4. Threats and mitigations

### On chain

| # | Threat | Mitigation | Status |
|---|--------|-----------|--------|
| C1 | A1 forges ECDSA on a migrated account | Every tx needs Falcon too (D2 = always hybrid) | upstream contracts; devnet e2e shows ECDSA-only rejected for every wallet class |
| C2 | A1 forges ECDSA on an account **before** migration | None possible; only migrating early helps. Say so to users | product wording |
| C3 | A1 front-runs the bootstrap fallback (class replaced, keys not registered: ECDSA-only `migrate` accepted) | Kit never builds `upgrade` without registration (gate 4). The wallet detects the state on refresh and on import (`isBootstrapExposed`), shows an emergency banner, and registers the owner's keys with `migrate` alone (`rescueMigrationCalls`). Signing anything else is refused in that state | done (`wallet.test.ts`; devnet e2e shows both the takeover and the rescue; `e2e/emergency.mjs` runs the badge, banner and rescue in the real extension). A background check every minute and on browser start turns the toolbar badge red and shows a system notification once, locked or not. Limit: nobody can rescue an account that stores no ECDSA key |
| C4 | Migration to keys the owner does not hold | `migrate` requires a hybrid proof by the new keys; reverts otherwise | upstream; gate 3 passes on devnet |
| C5 | Rotation or verifier switch locks the account | Write-then-verify, reverts on failure; guard for switches | upstream, tested |
| C6 | Hostile or buggy verifier class installed | Only pinned SHAKE verifiers (`KNOWN_VERIFIERS`, `release.ts`); Poseidon never; D3 baseline default | done |
| C7 | `upgrade` installs an arbitrary class | Self-only + hybrid signature. Kit builds `upgrade` only to the pinned migratable class; dapps cannot call the account (E1) | done |
| C8 | Migration drops Argent guardians, Braavos limits, session keys, outside execution | Inspector lists drops; kit refuses without consent; guardians, hardware signers and multisig refused (D9) | done |
| C9 | Rollback leaves stale keys and verifier in storage | `ClassicalRollback` clears the Falcon key, ECDSA mirror and verifier, sets SRC6, then installs the OZ class, in the same hybrid-signed transaction (walkthrough section 7) | done on devnet (snforge, kit e2e, extension UI). Class not yet declared on Sepolia |
| C14 | A pinned verifier turns out flawed (D10) | Unsound (accepts forged Falcon): ECDSA still required, so no worse than classical; `REVOKED_VERIFIERS` warns the user to switch verifier or return to classical. Incomplete (rejects valid signatures): nothing can recover the account, rollback included, because every transaction needs the verifier; prevented only by the write-then-verify checks at migration, the post-upgrade test transfer, and pinning audited verifiers | revocation list and rollback done; audit is the real control |
| C10 | Verifier soundness bug | Upstream differential tests vs reference; audit with PQ crypto coverage | audit |
| C11 | Proofs not bound to account or chain id | Appears harmless (self-only entry points) | auditor to confirm |
| C12 | Validate gas limit exceeded, account unusable | One Falcon check in validate; measure on current limits | measure |
| C13 | Falcon scheme change (Round 3 vs FN-DSA) strands keys | Rotation + verifier upgrade path | OPEN: migration plan |

### Keys and the vault

| # | Threat | Mitigation | Status |
|---|--------|-----------|--------|
| K1 | Disk copy of the vault (A3, locked) brute-forced | scrypt N=2^16, r=8 (about 64 MiB); password at least 8 characters | done. OPEN: benchmark on low-end hardware; strength meter |
| K2 | Attacker edits the stored KDF parameters | Changing them changes the derived key, so decryption fails; re-encryption always uses fresh default parameters, never the stored ones | done (by construction) |
| K3 | Secrets written to disk or logs | Only ciphertext on disk; words and imported Solana secrets in session storage while unlocked; imported secrets never go to `chrome.storage.local`, logs, dApp messages, activity records, or analytics; the extension has no console logging at all | done (`hygiene.test.ts` fails if a `console.` call is added; `solana-import-account.test.ts` checks the imported secret stays out of local storage and public state). Crash reports not checked |
| K4 | Device access while unlocked (A3) | Auto-lock (default 15 min), lock on browser restart, `revealWords` needs the password again | done |
| K5 | Session storage read by a content script | `chrome.storage.session` default access level (trusted contexts only) | done (`e2e/session-isolation.mjs`, real extension in Chromium). Content scripts CAN read `chrome.storage.local` and Chrome has no access level for it, so the encrypted vault now lives in the extension origin's IndexedDB, which pages and content scripts cannot open. Older vaults move over on first read (`store.test.ts`; `e2e/emergency.mjs` checks the real extension) |
| K6 | Falcon signing leaks the key via timing (A6) | Keygen and signing use PQClean's Falcon-512 (integer-emulated floating point, designed constant-time) compiled to WebAssembly; every signature is verified by noble before use (fault leaks); the module's stack is wiped after each call | done (`kit/test/wasm.test.ts`; full extension e2e on devnet). Remaining: WebAssembly gives no constant-time guarantee and no timing measurement was made; include in the audit |
| K7 | Derivation changes and backups stop restoring (A7) | Published vectors (`packages/kit/test/fixtures/vectors-v0.1.json`, 42 key + 6 signature vectors); a second implementation (Python + Falcon reference C) reproduces them and matches the kit on random input | done (gate 6, `npm run test:independent`). Do not change the PQClean commit or `@noble/post-quantum` without re-running both |
| K8 | Braavos users' words do not give their key | Derivation unconfirmed against real Braavos wallets | OPEN |
| K9 | JS strings with secrets stay in memory | Unavoidable for words, password, and the base64 form of an imported secret while unlocked | accepted limit |
| K10 | Imported Ed25519 key spent by a quantum adversary, or kept after the account is removed | The account is labelled not post-quantum. Move to a vault is a new address. Removing the account deletes the secret from the vault after a password check. Reset clears the vault. A wallet started from a private key has no invented recovery words | done (`solana-import-account.test.ts`) |

### Extension, dapps, network

| # | Threat | Mitigation | Status |
|---|--------|-----------|--------|
| E1 | Dapp gets a signature for something the user did not approve (A2), including a self-call that rotates the Falcon key (its proof needs only the current ECDSA key, which A1 can forge) | `policy.ts`: dapps can never call the account itself or the guard, in any spelling, checked at request time and again before the quote; addresses outside [1, 2^251) are refused (no aliasing modulo the field). Every other request needs approval in the wallet's own window | done (`dapp.test.ts`, `extension/test/fuzz.test.ts`) |
| E2 | Dapp spoofs origin or account | Origin from Chrome's port sender; UI RPC only from extension pages; only the selected deployed account (hybrid, or classic since the upgrade became optional) is exposed | done |
| E3 | Blind signing of typed data that is really a transaction or permit | Decode SNIP-12, warn on outside-execution and approval types | OPEN (matters once SRC-9 exists) |
| E4 | RPC lies about class hash, keys, balances or fees (A4) | RPC failover; fees simulated with validation on. Right before every quote and every signature (`checkBeforeSigning`): pinned class, registered keys equal to the derived keys, pinned verifier; the send is refused if the class changed since the quote | done (`wallet.test.ts`). Every configured provider is asked (three by default, each retried on rate limits and timeouts); with two or more, at least two must answer and all must agree, or nothing is signed (fails closed). Two providers run by the same party, or both lying the same way, still pass |
| E4b | Classic (not upgraded) account signed with ECDSA alone where that is not safe or not enough: unknown class, Argent guardian (2FA), several owners, Braavos hardware/passkey signer or multisig, key changed in another wallet, account upgraded or bootstrap-exposed meanwhile | Before every classic quote and signature, `readClassicSigner` is read from every provider (`readAgreed`): the class must be on the kit's allowlist (`CLASSIC_CLASSES`: OpenZeppelin, Argent 0.3.0/0.3.1/0.4.0/0.5.0, Xverse, OKX, Braavos 1.0.0/1.2.0), its only signer must be the key derived from the words, with no guardian, co-owner, strong signer or multisig (`classicRefusal`). A pinned hybrid class gets an ECDSA signature only for the C3 rescue (`migrate` alone, while exposed). OKX gets no message signatures (its own `is_valid_signature` rejects [r, s]). Dapps still cannot make the account call itself (E1). Signatures are [r, s], as each wallet signs | done (`classic.test.ts`, `wallet.test.ts`; kit devnet e2e signs a transfer and typed data per class and refuses guarded Argent/Xverse/OKX accounts; extension devnet e2e sends, connects and signs with a classic account). Classic accounts are not quantum-safe: the upgrade stays offered |
| E5 | Malicious extension update (A5) | Separate publishing keys, two-person release, reproducible builds | OPEN |
| E6 | Compromised npm dependency (A5) | Crypto deps pinned exactly; small dependency set | partial: dev deps use ranges (`playwright ^1.49.1`) |
| E7 | Remote code in the extension | MV3; CSP `script-src 'self'; object-src 'none'` | done |

## 5. Assumptions

- The browser and OS are not compromised while the wallet is unlocked.
- Users keep their 24 words offline. A wallet started from imported recovery words keeps those words in the same encrypted vault. A wallet started from an imported Solana key has no recovery words of its own; the user keeps that key.
- Pinned classes match the audited source (`release.ts` is tested against the upstream manifest).

## 6. Review

Revisit at each milestone exit and whenever a contract entry point, the derivation, or the storage
model changes. Auditors get this file with the audit pack.
