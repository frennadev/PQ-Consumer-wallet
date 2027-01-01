# Transaction decoder proofs (Lean 4)

Formal model of a **narrow slice** of Aetherbase’s client-side Solana instruction
decoder. The TypeScript source of truth is
`packages/extension/src/shared/solana-decode.ts`.

## What is proven

For the modeled layouts only:

| Claim | Theorem |
| --- | --- |
| Decoding is deterministic | `decodeSystem_deterministic`, `decodeToken_deterministic` |
| A successful System SOL transfer consumed exactly 12 bytes | `decodeSystem_transfer_exact` |
| A successful SPL transfer consumed exactly 9 bytes | `decodeToken_transfer_exact` |
| A successful SPL transfer-checked consumed exactly 10 bytes | `decodeToken_transferChecked_exact` |
| Non-exact opcode-2 / opcode-3 buffers are rejected as truncated or leftover | `decodeSystem_rejects_nonexact`, `decodeToken_rejects_nonexact_transfer` |
| A successful System transfer’s lamports equal the u64 at offset 4 | `decodeSystem_amount` |
| A successful SPL transfer’s amount equals the u64 at offset 1 | `decodeToken_amount` |
| A successful checked transfer also reports the decimals byte at offset 9 | `decodeToken_checked_fields` |
| The shared exact-width gate accepts iff `size = need` | `exactWidth_ok_iff` |

There are **no `sorry`s**. Build with `../../scripts/build-lean.sh` or
`lake build` in this directory (Lean 4.14.0, no Mathlib).

## What is not proven

Honest gaps. Do not read the theorems as a proof of the whole wallet.

- The full Solana transaction / message wire format (legacy, v0, v1, v2).
- Account-key tables, address lookup tables, or fee-payer identity.
- Vault program headers, Falcon / ML-DSA signature blobs, or CPI nesting.
- Vector passthrough, verifiers, ATA, Compute Budget, or swap engines.
- That the TypeScript implementation is bisimilar to this Lean model
  (no mechanized refinement or extraction check yet).
- That a “Token swap” label matches on-chain execution, prices, or routes.
- Signature verification, simulation, or balance-change arithmetic.
- That the review UI always surfaces every warning (UI wiring is tested in
  Vitest, not Lean).

## Relationship to the TypeScript decoder

The Lean functions `decodeSystem` / `decodeToken` mirror the exact-width rules
the TypeScript decoder uses for those opcodes: wrong length → `partial` or
`trailing`; other opcodes → `unknown`; success only when every byte is read
once. Broader programs in the wallet still go through TypeScript and must show
a hard confirmation when decoding is incomplete.

## Build

```sh
# from the repo root
./scripts/build-lean.sh

# or
cd proofs/tx-decoder && lake build
```
