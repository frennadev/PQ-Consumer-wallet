# Contracts walkthrough

For: the PQ Vault dev team and the auditors. Covers `upstream/contracts/src/` (submodule at
`b92ee9c`), as built and tested locally (gate 1). Read it alongside the source; line references
are to that commit.

## 1. The pieces

| Class | File | Role | Declared by |
|-------|------|------|-------------|
| `HybridMigratableAccount` | `migratable.cairo` | The account class every migrated account runs. Thin: owns storage, entry points and the migration/rotation/switch logic; delegates signature checks to a verifier class. | us (pinned in `packages/kit/src/release.ts`) |
| `HybridShakeAccount` | `hybrid.cairo` | Used here as a **verifier** (library-called), SHAKE-256 hash-to-point, OpenZeppelin baseline Falcon code. v1 default. | us |
| `HybridShakeVerifierPfSmall` | `hybrid.cairo` | Verifier with the Provably Fast "small" patch: same signatures and storage, about 45% less L2 gas. Off until audited (D3). | us |
| `HybridPoseidonAccount` | `hybrid.cairo` | Poseidon hash-to-point verifier. Different signature scheme; our signer does not produce it. Never enabled. | – |
| `VerifierSwitchGuard` | `guard.cairo` | Stateless helper for the guarded verifier switch. One instance per network. | us |
| `consumer.cairo` | | Example contract showing how a dapp should check signatures (`is_valid_signature`). Not deployed by us. | – |

## 2. Storage layout of a migrated account

```
Account_public_key               felt252        same name as OpenZeppelin's AccountComponent
ecdsa_public_key                 felt252        mirror read by the verifier
falcon_public_key                Vec<felt252>   29 felts; len == 29 means "registered"
Migratable_verifier_class_hash   ClassHash      verifier the account library-calls
```

- `Account_public_key` is the key `get_ecdsa_public_key()` returns. The **verifier checks ECDSA
  against the mirror `ecdsa_public_key`**, not against `Account_public_key`. This class writes both
  together everywhere (`_migrate`, `_register`, `rotate_ecdsa_public_key`). Any other class that
  writes only one of them (see rollback, section 6) makes them diverge.
- "Registered" is defined purely as `falcon_public_key.len() == 29`
  (`_falcon_registered`, migratable.cairo:350). There is no separate flag.
- The inspector (`packages/kit` `inspectAccount`) refuses to migrate an account where any of
  `ecdsa_public_key`, `falcon_public_key`, `Migratable_verifier_class_hash` is already non-zero.

## 3. Signature format

`[ecdsa_r, ecdsa_s, falcon x60]` = 62 felts, both over the same hash (`verify_hybrid`,
hybrid.cairo:24). ECDSA is checked first; the Falcon part is everything after the first two
felts. Falcon felts: `pack(s2) x29, salt_lo, salt_hi, pack(s2*h) x29` (the hint lets the
verifier skip a polynomial multiplication). Falcon public key: 29 felts, `pack(NTT(h))`.

Our encoder: `packages/kit/src/falcon.ts`, tested against the upstream encoder and the published
vectors (`packages/kit/test/vectors.test.ts`).

## 4. Validation and execution

`__validate__` (migratable.cairo:184):

- **Registered:** library-call the verifier's `is_valid_signature(tx_hash, signature)`. Must
  return `VALIDATED`. Calls are not inspected. Exactly one Falcon check per transaction.
- **Not registered (bootstrap fallback):** accepts an **ECDSA-only** signature checked against
  `Account_public_key`, only if the transaction is exactly one self-call to `migrate`. This is the
  state of an account whose class was replaced without `migrate` in the same transaction. A
  quantum attacker who can forge ECDSA could front-run it and register their own keys
  (`migrate` checks only that the caller holds the keys it registers). **Our kit never produces
  this state** (gate 4). The extension treats an account found in it as an emergency: it tells the
  user and registers their keys with `migrate` alone (`kit.rescueMigrationCalls`).

`__validate_declare__`: registered accounts only, hybrid signature. There is **no
`__validate_deploy__`** on the migratable class: a fresh `HybridMigratableAccount` cannot be
deployed with DEPLOY_ACCOUNT; it has to be deployed through the UDC by another account (or the
"create new account" path deploys an OpenZeppelin account and migrates it). This affects spec
section 3 "create a brand-new hybrid account".

`__execute__`: protocol caller only, transaction version 1 or higher (query versions accepted for
simulation), then plain multicall.

`is_valid_signature(hash, signature)`: 0 if not registered, else the verifier's answer. This is
what SNIP-12 typed-data checks by dapps call. Dapps that check ECDSA themselves against
`get_ecdsa_public_key` would accept an ECDSA-only signature: a dapp-side issue to flag in the
dapp matrix (gate 9).

## 5. Entry points that change keys, verifier or class

All are **self-only** (`_assert_only_self`), so they need a valid hybrid-signed transaction from
the account itself (except the bootstrap `migrate`).

| Entry point | Checks | Effect |
|-------------|--------|--------|
| `migrate(ecdsa, falcon[29], verifier, proof)` | not registered; ecdsa != 0; len 29; verifier != 0; then `proof` = hybrid signature by the NEW keys over `registration_hash(ecdsa, falcon)` verified by the NEW verifier | writes both keys and the verifier |
| `perform_upgrade(class, data)` | Argent 0.4+ callback: same as `migrate` after `replace_class` | |
| `execute_after_upgrade(data)` | Argent 0.3.x callback: same as `migrate` | |
| `rotate_falcon_public_key(falcon[29], proof)` | registered; len 29; proof = hybrid sig (current ECDSA + NEW Falcon) over `rotation_hash(current ecdsa, new falcon)` | overwrites the 29 felts in place |
| `rotate_ecdsa_public_key(ecdsa, proof)` | registered; ecdsa != 0; proof = hybrid sig (NEW ECDSA + current Falcon) over `rotation_hash(new ecdsa, falcon)` | writes `Account_public_key` and the mirror |
| `set_verifier_class_hash(v)` | registered; v != 0; this transaction's own hash and signature must verify through `v`; keys and pointer unchanged afterwards | switches verifier |
| `upgrade(class)` | **only self**. Nothing else is checked | replaces the class |

Proof messages are Poseidon hashes of a domain tag and the keys. They are **not bound to the
account address or chain id**. Replaying a proof only lets someone register keys the proof's
signer holds, on an account the replayer already controls, so it looks harmless. **Auditor to
confirm.**

All "write, then verify, else revert" checks mean a wrong key or an incompatible verifier
reverts the whole transaction instead of locking the account.

## 6. Verifier switch (guard)

Multicall: `[account.set_verifier_class_hash(v), guard.assert_compatible(account, v)]`.

- `__validate__` runs the **old** verifier once.
- `set_verifier_class_hash` itself already re-verifies the transaction signature through `v`
  (during execution), and checks that nothing changed.
- The guard repeats this from outside and checks the keys and pointer it can see.
- So the switch costs one Falcon check in validation and two in execution. The validate gas limit
  only sees one. (Spec risk "two checks don't fit" does not apply to this flow.)
- Both verifiers must accept the same signature, so this only works between SHAKE-256 verifiers.
- The candidate runs as trusted code in the account's storage. Only pinned classes may be used
  (`KNOWN_VERIFIERS` in `packages/kit`).

## 7. Rollback to a classical account (gate 7, D10)

**Implemented** in `contracts/src/rollback.cairo` (`ClassicalRollback`, pinned as `ROLLBACK_CLASS`):
one hybrid-signed transaction `[account.upgrade(ClassicalRollback), account.finish_rollback(OZ class)]`.
`finish_rollback` is self-only, refuses a zero class and an account with no `Account_public_key`,
pops the Falcon key vector to zero (values and length), zeroes `ecdsa_public_key` and
`Migratable_verifier_class_hash`, writes `SRC5_supported_interfaces[SRC6] = true` (Argent- and
Braavos-origin accounts never had it), then replaces the class. If the helper were ever left
installed without `finish_rollback`, it is an ECDSA account on `Account_public_key` (never open).
Tests: `contracts/tests/rollback.cairo`, kit devnet e2e (gate 7), `e2e/run.mjs rollback`.
The problems below are what it solves; the naive path is kept as a test
(`naive_rollback_leaves_stale_keys`).

Background (why the helper exists):

`upgrade(OZ_ACCOUNT_CLASS)` as a hybrid-signed self-call will replace the class. An OpenZeppelin
account reads `Account_public_key`, which holds the current ECDSA key, so the address and funds
stay and the account becomes classical. Problems with doing only that (all handled by the helper):

1. **Leftover storage.** `ecdsa_public_key`, `falcon_public_key` (len 29) and
   `Migratable_verifier_class_hash` stay set. The OZ class ignores them, but:
   - our inspector will report the rolled-back account as "storage already in use" and refuse to
     migrate it again;
   - if the account later upgrades back to `HybridMigratableAccount`, it is **immediately
     registered with the old Falcon key**, and `migrate` reverts (`already registered`).
2. **Mirror divergence.** If the OZ account rotates its key (`set_public_key`), only
   `Account_public_key` changes. Back on the hybrid class, the verifier would check ECDSA against
   the stale mirror.
3. **Which OZ class** to roll back to, pinned in the manifest, and whether it is still a class
   Ready/Braavos users can use with their original wallet.

Decided: the dedicated `ClassicalRollback` class above (item 3: the pinned `OZ_ACCOUNT_CLASS`;
`Account_public_key` is the key the user's original wallet derives). Remaining: declare it on
Sepolia and mainnet.

## 8. Things to add (M2) and where

- **SRC-9 outside execution (D4, needed for gate 10):** new entry points on `HybridMigratableAccount`
  (`execute_from_outside_v2`, `is_valid_outside_execution_nonce`), hash per SNIP-9 v2, signature
  checked with `_verify` (hybrid). Needs its own nonce storage. Adds to the class, so it is a new
  class hash and a new migration target; existing testnet accounts move with `upgrade`.
- **`supports_interface`** must then also report the SRC-9 interface id.
- **Rollback:** see section 7.

## 9. Test inventory (upstream, all passing locally)

`scarb cairo-test`: 109 tests across `tests.cairo`, `tests_migration.cairo` (wallet paths, wrong
key, bad proof), `tests_guard.cairo` (switch matrix), `tests_pf.cairo` (each verifier accepts and
rejects), `tests_wallets.cairo` (real wallet class fixtures), `tests_browser.cairo` (noble
signatures verify on chain), `tests_consumer.cairo`. Gas budgets: `bench/pf04` (snforge).
Falcon differential: `bench/pf03`.

Gates 2 and 3 as real transactions per wallet class: `packages/kit/test/devnet.e2e.test.ts`.

Ours: `contracts/` (snforge): rollback tests (gate 7) and fuzz tests of every key-changing path
(gate 11), signed by the TypeScript kit (`scripts/gen_fixtures.mjs` also checks that the upstream
classes build to the pinned hashes). Still to do: SRC-9 tests.
The bootstrap-fallback front-run is now shown on a devnet fork (`kit/test/devnet.e2e.test.ts`): an ECDSA-only `migrate` registers an attacker's keys, and `rescueMigrationCalls` registers the owner's.
