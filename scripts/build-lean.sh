#!/usr/bin/env bash
# Build the Lean 4 transaction-decoder proofs. Fails if lake reports sorry or errors.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PROOFS="$ROOT/proofs/tx-decoder"

if ! command -v lake >/dev/null 2>&1; then
  if [[ -x "$HOME/.elan/bin/lake" ]]; then
    export PATH="$HOME/.elan/bin:$PATH"
  else
    echo "lake not found. Install elan (https://github.com/leanprover/elan) and Lean 4.14.0." >&2
    exit 1
  fi
fi

cd "$PROOFS"
echo "Building Lean proofs in $PROOFS"
lake build

# Guardrail: no sorry in sources (lake already rejects unfinished goals; this catches leftovers).
if grep -RIn --include='*.lean' -E '\bsorry\b' . --exclude-dir=.lake; then
  echo "error: sorry found in Lean sources" >&2
  exit 1
fi

echo "Lean proofs OK (no sorry)."
