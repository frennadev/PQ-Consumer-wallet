# Vault move authorization audit (pure ML-DSA)

Every place a Solana vault move (or equivalent authority-bound action) is authorized, and how pure ML-DSA-44 applies. **Falcon is LEGACY** — retained only so existing mainnet Falcon+Ed25519 hybrid vaults keep working or can move out. New vaults (including recovery/backup keys) use pure ML-DSA only under the Devnet `mldsaHybridVaults` gate. Multisig with pure ML-DSA members is **not** landed; scheme-2 vaults refuse `enable_multisig`.

## On-chain (`solana/vault`)

| Location | What is checked | Status |
|---|---|---|
| `lib.rs` `init` (tag 0) | Ed25519 over init digest; Falcon wire parsed | **LEGACY** — keep for mainnet 3300-byte vaults |
| `lib.rs` `init_mldsa` (tag 7) | ML-DSA pk only; PDA = `sha256("aetherbase-vault-mldsa-id-v1"\|\|pk)` | **Done** — no Ed25519 vault key |
| `lib.rs` `expand_mldsa` (tag 8) | Scheme byte; write primary (and backup) prepared key | **Done** |
| `lib.rs` `spend` (tags 1,2,3,6) | Scheme 1: Ed25519 + Falcon. Scheme 2: ML-DSA sig only | **Done** |
| `lib.rs` `measure` (tag 4) | PQ verify only | Unchanged per scheme |
| `lib.rs` `stage` (tag 5) | Scheme 1: Ed25519 stages Falcon wire. Scheme 2: ML-DSA signs new pk | **Done** |
| `lib.rs` `rotate` / `set_recovery` / recovery | Scheme 2 uses compact + backup prepared | **Done** |
| `lib.rs` `verify_pq` / `verify_ed25519` | Prepared ML-DSA or Falcon; brine Ed25519 | Ed25519 verify kept for **LEGACY Falcon** only |
| `multisig.rs` tags 9–14 | Ed25519 + Falcon per member | **LEGACY Falcon only.** Scheme 2 → `E_SCHEME`. Pure ML-DSA members = follow-up |

Fee payer / relayer Ed25519 remains a Solana transaction signature. It is not vault authority.

## Clients

| Location | Role | Status |
|---|---|---|
| `packages/extension/.../solana.ts` create/spend/stage | Pure ML-DSA create/spend/admin when scheme 2; Falcon LEGACY | Create/spend/stage/recovery wired |
| `packages/extension/.../solana-vault.ts` | Codecs, PDA, domains, scheme detection | Pure headers (1329 / 2437) |
| `packages/extension/.../solana-decode.ts` | Strict review decode | Pure sizes |
| `packages/mobile/.../vault.ts` + `keys.ts` | Seeker create/sign; PDA from ML-DSA id | Wired; scheme persisted on wallet record |
| `packages/mobile/.../vault-admin.ts` | Recovery/rotate for both schemes | Wired |
| `packages/relayer/.../policy.ts` | Sponsors Falcon create; refuses ML-DSA rent; pure tag-7 PDA check | Pure create accepted |
| Shared-vault UI | Falcon member codes + invites | LEGACY; scheme-2 cannot enable sharing yet |

## Feature flag

`mldsaHybridVaults` + `mldsaHybridCreateAllowed(flag, cluster)` — Devnet only. New vaults under the flag are pure ML-DSA (not hybrid). Mainnet stays hidden until program upgrade. Setting key name kept for stored-settings compatibility.

## Program IDs

| Cluster | Program |
|---|---|
| Mainnet (**do not upgrade in this work**) | `FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK` |
| Devnet (PR #63 client setting) | `Dtp5aMiBrnVbAj1HGbV5kRsFBVQq4vvG58kHZqufBU6V` |

## LEGACY that must keep working

- Mainnet Falcon+Ed25519 hybrid vaults (scheme 1, `VAULT_LEN` 3300): spend, close, recovery, rotate, Falcon multisig, move-out.
- Do not change Falcon account layout or spend header.

## Dropped / replaced

- Devnet ML-DSA+Ed25519 hybrid vaults (scheme 2 as shipped in #63): no mainnet instances; replaced by pure ML-DSA scheme 2 (new init/spend layouts). Users on that short-lived hybrid should recreate vaults on the upgraded Devnet program.

## Not in this PR

- Pure ML-DSA multisig members / shared vaults for scheme 2 (`enable_multisig` refuses with `E_SCHEME`).
- Mainnet program upgrade / deploy of `FUJP…`.
