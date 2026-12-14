# Solana vault: mainnet runbook

The wallet's Solana cluster defaults to mainnet. Nothing in this repository has been deployed there, and no mainnet transaction has been sent. Deploy only after a separate go-ahead.

## Program

| | |
|---|---|
| Program id | `9jt4q4X3mqF7tF9sWzDwJh72kX1yQ8Bn39NTycZJ3rhk` |
| Crate | `solana/vault` (`aether_vault.so`) |
| Built with | cargo-build-sbf 4.5.0, platform-tools v1.57, SBF Rust 1.95.0 |
| ELF size (this build) | 145,464 bytes |
| Status | Not deployed. The same id is intended on devnet and mainnet. |

The program keypair stays outside the repo. `solana/deploy/mainnet.sh` refuses to run unless `AETHER_DEPLOY_CONFIRM=mainnet`. It reads `PROGRAM_KEYPAIR`, `UPGRADE_AUTHORITY`, and `SOLANA_RPC_URL` from the environment and does not print the secret.

### Upgrade authority

Deploy with an authority you can retire. After the program is on mainnet, set the upgrade authority to a Squads multisig or a hardware wallet:

```bash
solana program set-upgrade-authority 9jt4q4X3mqF7tF9sWzDwJh72kX1yQ8Bn39NTycZJ3rhk \
  --new-upgrade-authority <SQUADS_OR_LEDGER_PUBKEY> \
  --upgrade-authority <CURRENT_AUTHORITY>
```

Do not leave the authority on the hot key that paid for the deploy. To freeze upgrades later, `solana program set-upgrade-authority … --final`. That cannot be undone.

### Verifiable build

The published binary should match a build anyone can repeat. With Docker:

```bash
solana-verify build --library-name aether_vault -- -- -p aether-vault
```

Pin the same platform-tools (v1.57) the binary was built with. `solana-verify` compares the ELF against the repo at a commit. Record that commit next to the program id when the deploy actually happens.

### What it costs

Rent follows the current formula `(128 + data_len) * 6960` lamports. The upgradeable program-data account is the ELF plus 45 bytes.

| Account | Bytes | Lamports | SOL |
|---|---:|---:|---:|
| Program data (145,464 + 45) | 145,509 | 1,013,633,520 | 1.01363352 |
| Program account | 36 | 1,141,440 | 0.00114144 |
| **Net, after the buffer is closed** | | **1,014,774,960** | **1.01477496** |

The deploy also opens a buffer of the same size as the program data. That rent comes back when the buffer closes, so the deployer wallet needs about **2.02840848 SOL** plus a few signature fees (5,000 lamports each). Keep a little over **2.03 SOL** in the deployer. The program then holds about **1.015 SOL**, which is returned if the program is closed.

A vault account is 2,180 bytes: **16,063,680 lamports (0.01606368 SOL)**. The relayer will not fund an init above twice that (0.03212736 SOL).

### Compute

Measured on the local SVM (Mollusk), one run of the current binary. Falcon verification depends on the signature, so the same instruction moves by about 10,000 CU from one signature to the next.

| Instruction | Compute units |
|---|---:|
| Falcon-512 verify only | 296,385 |
| Vault SOL spend | 303,431 |
| Vault SPL spend | 314,812 |
| Vault CPI spend | 314,604 |

The transaction requests a 1,400,000 CU limit. A simple SOL spend fits in a legacy transaction. Rotate, set-recovery, and finish-recovery carry a 897-byte Falcon key plus a 666-byte signature and need a versioned transaction; a legacy packet is 1,232 bytes.

### Falcon signatures

Blueshift's `solana-falcon512` (crate 0.2.1, commit `0ee114f`) rejects the wallet's variable-length compressed signature. The adapter zero-pads it to exactly 666 bytes, header `0x39`, trailing zeros only. The public key (897 bytes, header `0x09`) and the hash are unchanged. The Starknet path still uses the unpadded signature.

### Recovery

`ready_slot == 0` means recovery is not armed. A delay of 0 at slot 0 therefore cannot finish. Tests warp the clock past slot 0.

## Relayer

The relayer is `packages/relayer`. Render runs it as the `aether-relayer` web service in `render.yaml` (plan: starter, health check `GET /health`, bind `0.0.0.0:$PORT`).

Secrets are `sync: false` and are entered in the Render dashboard, not in git:

- `RELAYER_FEE_PAYER` — base58 64-byte secret, or a JSON byte array
- `SOLANA_RPC_URL` — the mainnet HTTPS endpoint
- `VAULT_PROGRAM_ID` — optional; the code defaults to the id above

`/health` returns 200 even when those are missing, so the first deploy can finish before the secrets are saved. `/v1/relay` returns 503 until both the key and the RPC URL are set.

The process pays the network fee and, for a new vault, the rent. It does not charge the user, and it has no treasury. Whether it should charge is still an open decision.

It only signs a transaction whose instructions are the vault program or the compute-budget program, whose only signer is the fee payer, and which does not use address lookup tables. A vault is limited to 6 relays a minute, the process to 60 a minute, and one Ed25519 identity to 3 new vaults an hour. Those counters are in memory: a second instance would not share them.

### Starting balance

Put **5 SOL** on the fee payer before announcing the relayer.

- That pays the rent for about 300 vaults (0.016 SOL each) and still leaves fee budget.
- A fee-only transaction is one signature, 5,000 lamports. 5 SOL covers on the order of a million of those.
- Top up when the balance nears 1 SOL. The 5 SOL is operating capital, not a charge.

## Extension

Settings defaults to Solana mainnet. Devnet is a switch in Settings, for testing. The relayer URL is empty until someone pastes the deployed service. With it empty, the wallet can simulate and will not broadcast.

Reads use `https://solana-rpc.publicnode.com` on mainnet. The cluster's own `api.mainnet-beta.solana.com` returns 403 when the request comes from a browser or the extension, so it is not the default. Devnet reads use `https://api.devnet.solana.com`. Jupiter quotes use `https://lite-api.jup.ag` and only on mainnet. None of these URLs embed an API key.

## What this run did not do

- No `solana program deploy` on mainnet or devnet.
- No transaction sent to mainnet.
- No airdrop, and no key with a balance was created for a live cluster.
