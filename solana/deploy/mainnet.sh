#!/usr/bin/env bash
# Deploy the vault program to Solana mainnet. This script does nothing unless
# the owner has set AETHER_DEPLOY_CONFIRM=mainnet in the environment of this
# process. Do not point it at a key that holds more SOL than the deploy needs.
#
# It never prints a keypair. Paths come from the environment, not from the repo.
set -euo pipefail

if [[ "${AETHER_DEPLOY_CONFIRM:-}" != "mainnet" ]]; then
  echo "Refusing to deploy. Set AETHER_DEPLOY_CONFIRM=mainnet only after the owner has approved a mainnet deploy." >&2
  exit 1
fi

# Default filenames. Keep both files outside git. The program pubkey is
# FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK and the deployer pubkey is
# FELEZByJchYDpUbvedvoiVXYVtfgKtFS3u1FShpyxjAT.
PROGRAM_KEYPAIR="${PROGRAM_KEYPAIR:-solana-vault-program.json}"
UPGRADE_AUTHORITY="${UPGRADE_AUTHORITY:-solana-deployer.json}"
: "${SOLANA_RPC_URL:?mainnet RPC URL}"
if [[ ! -f "$PROGRAM_KEYPAIR" || ! -f "$UPGRADE_AUTHORITY" ]]; then
  echo "Need solana-vault-program.json and solana-deployer.json (or PROGRAM_KEYPAIR and UPGRADE_AUTHORITY)." >&2
  exit 1
fi

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT/solana"

export PATH="${HOME}/.local/share/solana/install/active_release/bin:${PATH}"

solana config set --url "$SOLANA_RPC_URL" >/dev/null
echo "Building aether-vault with the installed platform tools."
# `cargo-build-sbf -- -p aether-vault` still expects aether_cpi_probe.so from the
# workspace and fails. Building the vault manifest on its own does not.
cargo-build-sbf --manifest-path vault/Cargo.toml

# The landed deploy used these. COMPUTE_UNIT_PRICE is micro-lamports per compute
# unit. MAX_SIGN_ATTEMPTS defaults to the CLI's own 5.
: "${COMPUTE_UNIT_PRICE:?micro-lamports for --with-compute-unit-price}"
MAX_SIGN_ATTEMPTS="${MAX_SIGN_ATTEMPTS:-5}"

echo "Deploying program id from the keypair file. The secret is not printed."
# Stays upgradeable. Do not add --final. An immutable program cannot be closed,
# and the rent in the program account cannot be reclaimed.
# A larger ELF needs `solana program extend` first. See solana/RUNBOOK.md.
solana program deploy \
  --program-id "$PROGRAM_KEYPAIR" \
  --upgrade-authority "$UPGRADE_AUTHORITY" \
  --url "$SOLANA_RPC_URL" \
  --use-rpc \
  --with-compute-unit-price "$COMPUTE_UNIT_PRICE" \
  --max-sign-attempts "$MAX_SIGN_ATTEMPTS" \
  target/deploy/aether_vault.so

echo "Deploy submitted. The upgrade authority is kept. Move it to a Squads multisig or a hardware wallet before announcing the program id."
echo "Do not run set-upgrade-authority --final. Close later with solana/deploy/close-program.sh."
