# Solana vault: mainnet runbook

The wallet's Solana cluster defaults to mainnet. Nothing in this repository has been deployed there, and no mainnet transaction has been sent. Deploy only after a separate go-ahead.

## Program

| | |
|---|---|
| Program id | `9jt4q4X3mqF7tF9sWzDwJh72kX1yQ8Bn39NTycZJ3rhk` |
| Crate | `solana/vault` (`aether_vault.so`) |
| Built with | cargo-build-sbf 4.5.0, platform-tools v1.57, SBF Rust 1.95.0 |
| ELF size (this build) | 151,904 bytes |
| Status | Not deployed. The same id is intended on devnet and mainnet. |

The program keypair stays outside the repo. `solana/deploy/mainnet.sh` refuses to run unless `AETHER_DEPLOY_CONFIRM=mainnet`. It reads `PROGRAM_KEYPAIR`, `UPGRADE_AUTHORITY`, and `SOLANA_RPC_URL` from the environment and does not print the secret.

### Upgrade authority

The program stays upgradeable. `solana/deploy/mainnet.sh` deploys with `--upgrade-authority` and does not pass `--final`. Do not add `--final`, and do not run `solana program set-upgrade-authority … --final`. An immutable program cannot be closed, so the rent in the program account would be stuck.

After the program is on mainnet, move the authority off the hot key that paid for the deploy, onto a Squads multisig or a hardware wallet:

```bash
solana program set-upgrade-authority 9jt4q4X3mqF7tF9sWzDwJh72kX1yQ8Bn39NTycZJ3rhk \
  --new-upgrade-authority <SQUADS_OR_LEDGER_PUBKEY> \
  --upgrade-authority <CURRENT_AUTHORITY>
```

Keep that authority. It is what closes the program later and returns the rent.

### Closing the program

When the program itself should go away, the upgrade authority closes it and names who receives the rent. This is separate from closing a user's vault.

```bash
solana program close 9jt4q4X3mqF7tF9sWzDwJh72kX1yQ8Bn39NTycZJ3rhk \
  --recipient <RECIPIENT_PUBKEY> \
  --authority <UPGRADE_AUTHORITY_KEYPAIR> \
  --bypass-warning \
  --url "$SOLANA_RPC_URL"
```

`solana/deploy/close-program.sh` runs that command. It refuses unless `AETHER_CLOSE_CONFIRM=close`, and it reads `PROGRAM_ID`, `UPGRADE_AUTHORITY`, `RECIPIENT`, and `SOLANA_RPC_URL` from the environment. It does not print the authority key. The program-data rent and the program-account rent go to `RECIPIENT`. The program id can no longer be called.

Do this only after users have withdrawn and closed their vaults. A closed program cannot move funds that are still inside a vault.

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
| Program data (151,904 + 45) | 151,949 | 1,058,455,920 | 1.05845592 |
| Program account | 36 | 1,141,440 | 0.00114144 |
| **Net, after the buffer is closed** | | **1,059,597,360** | **1.05959736** |

The deploy also opens a buffer of the same size as the program data. That rent comes back when the buffer closes, so the deployer wallet needs about **2.11805328 SOL** plus a few signature costs (5,000 lamports each). Keep a little over **2.12 SOL** in the deployer. The program then holds about **1.060 SOL**, which comes back to the recipient when the upgrade authority closes the program.

A vault account is 3,300 bytes. That is the pending Ed25519 key, a prepared Falcon key, a 32-byte hash, and the 32-byte account that paid the rent. Rotation and recovery can be staged without putting an 897-byte key in the same packet as a 666-byte signature. Rent is **23,858,880 lamports (0.02385888 SOL)**. The relayer will not fund an init above twice that (0.04771776 SOL). Close sends that rent back to the stored payer.

### Compute

Measured on the local SVM (Mollusk), one run of the current binary. Falcon verification depends on the signature, so the same instruction moves by about 10,000 CU from one signature to the next.

| Instruction | Compute units |
|---|---:|
| Falcon-512 verify only | 296,117 |
| Vault SOL spend | 314,702 |
| Vault SPL spend | 305,885 |
| Vault CPI spend | 315,638 |

The transaction requests a 1,400,000 CU limit. A swap's compute-budget instructions stay outside the vault. The relayer refuses a limit above 1,400,000 and a priority budget above 0.001 SOL. That cap is abuse protection.

CPI accounts are indexes into the vault instruction, at most 8 inner instructions and 32 accounts each. A direct Jupiter route then fits a 1,232-byte packet when the pool accounts live in an address lookup table. Tag 5 stages a new key with the current Ed25519 signature only. Rotate and set-recovery commit a 32-byte hash of that staged key and need both signatures. Finish recovery promotes the backup key. Its action is the single byte 7. Tag 6 closes the vault. Its action is the single byte 8.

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

It only signs a transaction whose instructions are the vault program or the compute-budget program, and whose only signer is the fee payer. A versioned transaction may use up to three address lookup tables. The relayer loads those tables from `SOLANA_RPC_URL` and still refuses any program other than the vault and the compute budget. A close (tag 6) is sponsored only when the rent destination is the fee payer, which is the account that paid the rent, and only when `getTokenAccountsByOwner` shows no remaining token balance. Every token account that still exists must be in the instruction so it can be closed too. A vault is limited to 6 relays a minute, the process to 60 a minute, and one Ed25519 identity to 3 new vaults an hour. Those counters are in memory: a second instance would not share them.

### Starting balance

Put **5 SOL** on the fee payer before announcing the relayer.

- That pays the rent for about 200 vaults (0.024 SOL each) and still leaves operating balance.
- A fee-only transaction is one signature, 5,000 lamports. 5 SOL covers on the order of a million of those.
- Top up when the balance nears 1 SOL. The 5 SOL is operating capital, not a charge.

## Extension

Settings defaults to Solana mainnet. Devnet is a switch in Settings, for testing. `PQ_RELAYER_URL` is inlined at build time. On Render, both preview sites take it from the `aether-relayer` service (`RENDER_EXTERNAL_URL`). A URL saved in Settings replaces it. With neither set, the wallet can simulate and will not broadcast.

Reads use `https://solana-rpc.publicnode.com` on mainnet when `PQ_SOLANA_RPC` is empty, and then the token list is USDC only, because that public RPC blocks `getTokenAccountsByOwner`. Set `PQ_SOLANA_RPC` to an https full node (Helius or similar) to list every SPL token. The value is a build env var and is not committed. Devnet reads use `https://api.devnet.solana.com`. Jupiter quotes use `https://lite-api.jup.ag` and only on mainnet, so a swap is compiled and signed here and checked on the local SVM. It is not sent. None of these default URLs embed an API key.

Rotate, recovery, and close are in Settings, under Solana vault. Stage the new key, then confirm it. The vault address stays the one derived from the original Ed25519 key. Close asks for both signatures and returns the rent to the account that paid it.

## Winding down

1. Announce a withdraw window and the last day users can move funds.
2. During the window, users send SOL out of the vault and send every token out. Leave the vault with exactly its rent, and leave every token account empty.
3. Each user then closes the vault from Settings → Solana vault → Close vault. Both signatures are required. The instruction refuses while the vault holds SOL above rent, or while a passed token account still has a balance. Empty token accounts included in the instruction are closed in the same step. The vault rent, and the rent of those token accounts, goes back to the account that paid at creation. When the relayer paid, that account is the relayer.
4. After the window, stop creating vaults. Sponsor closes until the remaining vaults are gone.
5. The upgrade authority then closes the program to the chosen recipient, as above. Do not close the program while vaults still hold funds.

## What this run did not do

- No `solana program deploy` on mainnet or devnet.
- No transaction sent to mainnet.
- No airdrop, and no key with a balance was created for a live cluster.
