#!/usr/bin/env bash
# Close the upgradeable vault program and send its rent to a chosen recipient.
# The upgrade authority must still exist. This script does not pass --final.
# It does nothing unless AETHER_CLOSE_CONFIRM=close. It never prints a key.
set -euo pipefail

if [[ "${AETHER_CLOSE_CONFIRM:-}" != "close" ]]; then
  echo "Refusing to close the program. Set AETHER_CLOSE_CONFIRM=close only when winding it down." >&2
  exit 1
fi

: "${PROGRAM_ID:?program id}"
: "${UPGRADE_AUTHORITY:?upgrade authority keypair path}"
: "${RECIPIENT:?pubkey that receives the program rent}"
: "${SOLANA_RPC_URL:?cluster RPC URL}"

export PATH="${HOME}/.local/share/solana/install/active_release/bin:${PATH}"

echo "Closing ${PROGRAM_ID}. Rent goes to the recipient. The authority key is not printed."
solana program close "$PROGRAM_ID" \
  --recipient "$RECIPIENT" \
  --authority "$UPGRADE_AUTHORITY" \
  --bypass-warning \
  --url "$SOLANA_RPC_URL"

echo "Program closed. The id can no longer be called, and the rent is on the recipient."
