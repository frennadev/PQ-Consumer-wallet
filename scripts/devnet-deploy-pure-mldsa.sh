#!/usr/bin/env bash
# Build the pure ML-DSA vault with Devnet CLUSTER_ID and deploy it to Devnet.
# Does not request an airdrop. Does not touch the mainnet program id FUJP….
#
# Usage (from the repo root):
#
#   DEVNET_RPC_URL=https://api.devnet.solana.com \
#   PAYER_KEYPAIR=$HOME/.config/solana/id.json \
#   ./scripts/devnet-deploy-pure-mldsa.sh
#
# Prints the program id. Program-data rent for the current ELF is about 1.14 SOL;
# budget about 1.2 SOL so fees and the temporary buffer still fit.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RPC="${DEVNET_RPC_URL:-}"
PAYER="${PAYER_KEYPAIR:-}"
SOLANA_BIN="${SOLANA_BIN:-$HOME/.local/share/solana/install/active_release/bin}"
export PATH="${SOLANA_BIN}:${PATH}"

if [[ -z "$RPC" ]]; then
  echo "Set DEVNET_RPC_URL to the Devnet RPC." >&2
  exit 1
fi
if [[ -z "$PAYER" || ! -f "$PAYER" ]]; then
  echo "Set PAYER_KEYPAIR to a JSON keypair path that holds about 1.2 SOL on Devnet." >&2
  exit 1
fi

GENESIS="$(solana genesis-hash --url "$RPC")"
if [[ "$GENESIS" != "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" ]]; then
  echo "RPC genesis is $GENESIS, not Devnet. Refusing to deploy." >&2
  exit 1
fi

NEED_LAMPORTS=1200000000
HAVE="$(solana balance --url "$RPC" --keypair "$PAYER" --lamports | awk '{print $1}')"
if [[ "$HAVE" -lt "$NEED_LAMPORTS" ]]; then
  echo "Payer has ${HAVE} lamports and needs about ${NEED_LAMPORTS} (~1.2 SOL) for program rent and fees. Fund it and run again. This script does not request an airdrop." >&2
  exit 1
fi

echo "Building aether-vault with --features devnet (CLUSTER_ID = Devnet genesis)."
cargo-build-sbf --manifest-path "$ROOT/solana/vault/Cargo.toml" --features devnet
ELF="$ROOT/solana/target/deploy/aether_vault.so"
if [[ ! -f "$ELF" ]]; then
  echo "Built program missing at $ELF" >&2
  exit 1
fi

ELF_BYTES="$(wc -c < "$ELF" | tr -d ' ')"
RENT_LINE="$(solana rent "$ELF_BYTES" --url "$RPC" 2>/dev/null || true)"
echo "ELF size: ${ELF_BYTES} bytes"
if [[ -n "$RENT_LINE" ]]; then
  echo "Program-data rent (approx): $RENT_LINE"
fi
echo "Budget about 1.2 SOL for this deploy (program-data rent ~1.14 SOL plus fees / buffer)."

OUT="$(solana program deploy "$ELF" --url "$RPC" --keypair "$PAYER" --commitment confirmed)"
echo "$OUT"
PROGRAM_ID="$(printf '%s\n' "$OUT" | sed -n 's/.*Program Id:[[:space:]]*//p' | head -n1)"
if [[ -z "$PROGRAM_ID" ]]; then
  echo "Deploy did not print a program id." >&2
  exit 1
fi
if [[ "$PROGRAM_ID" == "FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK" ]]; then
  echo "Refusing the mainnet program id." >&2
  exit 1
fi

echo
echo "Deployed Devnet program: $PROGRAM_ID"
echo "Run the e2e next:"
echo "  DEVNET_RPC_URL=$RPC PAYER_KEYPAIR=$PAYER PROGRAM_ID=$PROGRAM_ID npx tsx scripts/devnet-e2e-pure-mldsa.ts"
