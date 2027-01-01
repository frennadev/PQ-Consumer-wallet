# Vault move authorization audit (pure ML-DSA work)

Every place a Solana vault move (or equivalent authority-bound action) is authorized today, and how pure ML-DSA changes it.

## On-chain (`solana/vault`)

| Location | What is checked | Scheme today | Pure ML-DSA plan |
|---|---|---|---|
| `lib.rs` `init` (tag 0) | Ed25519 over init digest; Falcon wire parsed | Falcon hybrid create | **Legacy only** — keep for mainnet 3300-byte vaults |
| `lib.rs` `init_mldsa` (tag 7) | Ed25519 over init digest; ML-DSA pk stored | ML-DSA+Ed25519 hybrid create | **Replace**: pk-only init; PDA = `sha256("aetherbase-vault-mldsa-id-v1"\|\|pk)`; no Ed25519 vault key |
| `lib.rs` `expand_mldsa` (tag 8) | Scheme byte; write prepared key | Hybrid prepare | Keep; also prepare backup region when backup pk set |
| `lib.rs` `spend` (tags 1,2,3,6) | Ed25519 **and** PQ over same message | Both hybrids | Falcon: unchanged legacy. ML-DSA: **ML-DSA sig only** (no Ed25519 in ix) |
| `lib.rs` `measure` (tag 4) | PQ verify only | Both | Unchanged per scheme |
| `lib.rs` `stage` (tag 5) | Ed25519 stages Falcon wire | Falcon only | Falcon legacy; add ML-DSA stage (ML-DSA sig + new pk) |
| `lib.rs` `rotate` / `set_recovery` / recovery | Both sigs via spend; Falcon-only guards | Falcon only | Enable pure ML-DSA backup/rotate using compact + backup prepared |
| `lib.rs` `verify_pq` / `verify_ed25519` | Falcon or prepared ML-DSA; brine Ed25519 | — | Ed25519 verify kept for legacy Falcon path only |
| `multisig.rs` tags 9–14 | Ed25519 + Falcon per member | Falcon vaults | Falcon legacy; pure ML-DSA members for scheme-2 vaults |

Fee payer / relayer Ed25519 remains a Solana transaction signature. It is not vault authority.

## Clients

| Location | Role |
|---|---|
| `packages/extension/src/background/solana.ts` `signBoth` / `createVault` / spend compilers | Builds hybrid headers; ML-DSA create gated by `mldsaHybridVaults` + devnet |
| `packages/extension/src/shared/solana-vault.ts` | Codecs, PDA, domains, scheme detection |
| `packages/extension/src/shared/solana-decode.ts` | Strict review decode of vault ixs |
| `packages/mobile/src/chain/vault.ts` + `crypto/keys.ts` | Seeker create/sign (mirrors extension) |
| `packages/mobile/src/chain/vault-admin.ts` | Recovery/rotate; currently refuses ML-DSA admin |
| `packages/relayer/src/policy.ts` | Sponsors Falcon create; refuses ML-DSA rent; parses spend headers with Ed25519+PQ lengths |
| `packages/relayer/src/holder.ts` | Holder path spend header lengths |
| Shared-vault UI (extension popup / mobile settings) | Falcon member codes + invites |

## Feature flag

`mldsaHybridVaults` + `mldsaHybridCreateAllowed(flag, cluster)` — devnet only. Rename/repurpose copy to “extra-strong” / pure ML-DSA; keep mainnet hidden until program upgrade.

## Program IDs

| Cluster | Program |
|---|---|
| Mainnet (do not upgrade in this work) | `FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK` |
| Devnet (PR #63 client setting) | `Dtp5aMiBrnVbAj1HGbV5kRsFBVQq4vvG58kHZqufBU6V` |

## Legacy that must keep working

- Mainnet Falcon+Ed25519 hybrid vaults (scheme 1, `VAULT_LEN` 3300): create already on chain; spend, close, recovery, rotate, Falcon multisig.
- Do not change Falcon account layout or spend header.

## Dropped / replaced

- Devnet ML-DSA+Ed25519 hybrid vaults (scheme 2 as shipped in #63): no mainnet instances; replaced by pure ML-DSA scheme 2 (new init/spend layouts). Users on that short-lived hybrid should recreate vaults on the upgraded devnet program.
