# Vault move authorization audit (pure ML-DSA)

Every place a Solana vault move (or equivalent authority-bound action) is authorized, and how pure ML-DSA-44 applies. **Falcon is LEGACY** — retained only so existing mainnet Falcon+Ed25519 vaults keep working or can move out. New vaults on Devnet are pure ML-DSA by default (no opt-in). Tag 0 create is refused. Scheme-2 shared vaults use `mprep` prepared-key accounts. The owner (signer 0) signs create, approve, and cancel with the vault prepared key.

## On-chain (`solana/vault`)

| Location | What is checked | Status |
|---|---|---|
| `lib.rs` `init` (tag 0) | Refused (`E_SCHEME`) | **Done** — new Falcon creates cannot land |
| `lib.rs` `init_mldsa` (tag 7) | ML-DSA pk only; PDA = `sha256("aetherbase-vault-mldsa-id-v1"\|\|pk)` | **Done** — no Ed25519 vault key |
| `lib.rs` `expand_mldsa` (tag 8) | Scheme byte; write primary (and backup) prepared key | **Done** |
| `lib.rs` `spend` (tags 1,2,3,6) | Scheme 1: Ed25519 + Falcon. Scheme 2: ML-DSA sig only | **Done** |
| `lib.rs` `measure` (tag 4) | PQ verify only | Unchanged per scheme |
| `lib.rs` `stage` (tag 5) | Scheme 1: Ed25519 stages Falcon wire. Scheme 2: ML-DSA signs new pk | **Done** |
| `lib.rs` `rotate` / `set_recovery` / recovery | Scheme 2 uses compact + backup prepared | **Done** |
| `lib.rs` `finish_recovery` (tag 3) | Promotes backup, then shrinks a scheme-2 vault to 24,712 bytes | **Done** |
| `lib.rs` `verify_pq` / `verify_ed25519` | Prepared ML-DSA or Falcon; brine Ed25519 | Ed25519 verify kept for **LEGACY Falcon** only |
| `multisig.rs` / `multisig_mldsa.rs` tags 9–14 | Scheme 1: Ed25519 + Falcon. Scheme 2: ML-DSA via vault prepared key (owner) or `mprep` (other members) | **Done** for scheme 2 enable, join, propose, approve, execute, cancel |
| Invite / remove on scheme 2 | Invite body `12 \|\| sha256(pk)[32]`. Remove `11 \|\| sha256(pk)[32]`, which bumps `epoch_ml` | Matches shared-vault clients |
| Owner cancel on scheme 2 | Signed cancel by signer 0 verifies the vault prepared key | Accounts: vault, msig, proposal, rent payer |
| `CLUSTER_ID` | Bound into v2 spend and multisig digests | Feature `devnet` bakes Devnet genesis; default is mainnet genesis |

Fee payer / relayer Ed25519 remains a Solana transaction signature. It is not vault authority.

## Clients

| Location | Role | Status |
|---|---|---|
| `packages/extension/.../solana.ts` create/spend/stage | Pure ML-DSA create/spend/admin when scheme 2; Falcon LEGACY | Create/spend/stage/recovery wired |
| `packages/extension/.../solana-vault.ts` | Codecs, PDA, domains, scheme detection, ML invite/remove actions | Pure headers (1329 / 2437) |
| `packages/extension/.../solana-decode.ts` | Strict review decode | Pure sizes; ML invite is 33 bytes |
| `packages/extension/.../shared-vault.ts` | Shared vault txs | Owner approve/cancel: `[vault, msig, proposal]` (cancel adds rent payer). Non-owner adds `mprep` |
| `packages/mobile/.../vault.ts` + `keys.ts` | Seeker create/sign; PDA from ML-DSA id | Wired; scheme persisted on wallet record |
| `packages/mobile/.../Protect.tsx` + `chain/scheme.ts` | Resolve scheme from the wallet record, else check both Falcon and pure ML-DSA vault PDAs on chain (scheme byte, then size) | Missing record never assumes ML-DSA |
| `packages/mobile/.../vault-admin.ts` | Recovery/rotate for both schemes | Wired |
| `packages/relayer/.../policy.ts` | Refuses Falcon create; user pays FULL ML-DSA rent; ML shared headers (2438); owner approve/cancel without `mprep` | Pure create accepted on Devnet |
| Shared-vault UI | Falcon and pure ML-DSA member codes (v2), invites, later invite/remove | Devnet |

## Create and rent

Clients fund **FULL** rent at create (`VAULT_LEN_MLDSA_FULL` = 45,260 bytes, about 0.316 SOL) so recovery can grow the backup prepared key without a later top-up. Tag 7 still creates the compact account. Tag 8 grows the primary prepared key. After `finish_recovery`, a scheme-2 vault shrinks back to 24,712 bytes. The relayer never pays ML-DSA vault rent.

## Feature flag

`mldsaCreateAllowed(flag, cluster)` — Devnet only, no opt-in. New vaults are pure ML-DSA. Mainnet stays hidden until program upgrade. The stored setting name `mldsaHybridVaults` is kept for compatibility and is ignored.

## Program IDs

| Cluster | Program |
|---|---|
| Mainnet (**do not upgrade in this work**) | `FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK` |
| Devnet | Build with `--features devnet` so `CLUSTER_ID` matches Devnet genesis, then deploy via `scripts/devnet-deploy-pure-mldsa.sh` (~1.2 SOL). Pass that id to `scripts/devnet-e2e-pure-mldsa.ts` (fresh random throwaways; no fixed seeds). |

## LEGACY that must keep working

- Mainnet Falcon+Ed25519 vaults (scheme 1, `VAULT_LEN` 3300): spend, close, recovery, rotate, Falcon multisig, move-out.
- Do not change Falcon account layout or spend header.

## Dropped / replaced

- Devnet ML-DSA+Ed25519 hybrid vaults (scheme 2 as shipped in #63): no mainnet instances; replaced by pure ML-DSA scheme 2 (new init/spend layouts). Users on that short-lived hybrid should recreate vaults on the upgraded Devnet program.

## Not in this PR

- Mainnet program upgrade / deploy of `FUJP…`.
