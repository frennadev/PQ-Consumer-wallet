# Solana vault: mainnet runbook

The wallet's Solana cluster defaults to mainnet. The vault program is deployed there and is upgradeable. This repository does not send transactions.

## Program

| | |
|---|---|
| Program id | `FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK` |
| Program keypair file | `solana-vault-program.json` (outside git; we hold it) |
| Deployer / upgrade authority | `FELEZByJchYDpUbvedvoiVXYVtfgKtFS3u1FShpyxjAT` |
| Deployer keypair file | `solana-deployer.json` (outside git) |
| Relayer fee payer | `D5661mMz9jxv93g22qDXLiELeCkf57EdgXfyYM2QaGpG` |
| Crate | `solana/vault` (`aether_vault.so`) |
| Built with | Agave 4.5.0 (`cargo-build-sbf` 4.5.0, platform-tools v1.57, SBF Rust 1.95.0) |
| ELF size | 151,904 bytes |
| ELF sha256 | `041fccaf82eab60e68325fcbba3441160141e645553cbf01e013d966b9369a50` |
| Source commit | `fff25d6` |
| Status | On mainnet. Upgradeable. |

The two keypair files stay outside the repo. `solana/deploy/mainnet.sh` refuses to run unless `AETHER_DEPLOY_CONFIRM=mainnet`. It defaults to those filenames, reads `SOLANA_RPC_URL` from the environment, and does not print a secret.

### Deployment

The program is on mainnet. The authority is still the deployer key.

| | |
|---|---|
| Program id | `FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK` |
| Program data account | `9VARpr9Kh6mrJP6ZAB3A4L2eaci4GcnxUdapuN2PTYjs` |
| Deploy transaction | `4JWWaU2QHjrTpozGGBcMzSUN9TPXmuYFsjJA326u5An2CaZkJC4xPAwsU3pr9Lm8pdnzYAFG4abbdHApj7EUF3rf` |
| ELF | 151,904 bytes, sha256 `041fccaf82eab60e68325fcbba3441160141e645553cbf01e013d966b9369a50` |
| Built from | `fff25d6` with Agave 4.5.0 |
| Upgradeable | yes |

### Mainnet deploy

`solana/deploy/mainnet.sh` refuses to run unless `AETHER_DEPLOY_CONFIRM=mainnet`. It does not pass `--final`.

`cargo-build-sbf -- -p aether-vault` fails because the workspace also builds the test probe and the tool then looks for `aether_cpi_probe.so`. Build the vault manifest on its own. The working directory is `solana/`, and the ELF is written to `target/deploy/aether_vault.so`.

The deploy that landed was sent with `--use-rpc`, `--with-compute-unit-price`, and `--max-sign-attempts`. `COMPUTE_UNIT_PRICE` is micro-lamports per compute unit. `MAX_SIGN_ATTEMPTS` defaults to 5, which is also the CLI default.

From the directory that holds the two keypair files:

```bash
solana-keygen pubkey solana-vault-program.json
# FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK

solana-keygen pubkey solana-deployer.json
# FELEZByJchYDpUbvedvoiVXYVtfgKtFS3u1FShpyxjAT

export AETHER_DEPLOY_CONFIRM=mainnet
export SOLANA_RPC_URL='https://your-mainnet-rpc.example'
export PROGRAM_KEYPAIR=solana-vault-program.json
export UPGRADE_AUTHORITY=solana-deployer.json
export COMPUTE_UNIT_PRICE=<micro-lamports>
export MAX_SIGN_ATTEMPTS=5
./solana/deploy/mainnet.sh
```

That script builds with `cargo-build-sbf --manifest-path vault/Cargo.toml` and runs:

```bash
solana program deploy \
  --program-id solana-vault-program.json \
  --upgrade-authority solana-deployer.json \
  --url "$SOLANA_RPC_URL" \
  --use-rpc \
  --with-compute-unit-price "$COMPUTE_UNIT_PRICE" \
  --max-sign-attempts "$MAX_SIGN_ATTEMPTS" \
  target/deploy/aether_vault.so
```

Do not add `--final`.

### Upgrading to a larger binary

The program data account is allocated for this 151,904-byte ELF. An upgrade whose ELF is longer has to grow that account first. `ADDITIONAL_BYTES` is the new length minus 151,904.

```bash
solana program extend FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK "$ADDITIONAL_BYTES" \
  --url "$SOLANA_RPC_URL"
```

Then deploy the new ELF with the same flags as above, still without `--final`. Extending charges rent for the extra bytes. A shorter ELF does not need this step.

### Upgrade authority

The program stays upgradeable. `solana/deploy/mainnet.sh` deploys with `--upgrade-authority` and does not pass `--final`. Do not add `--final`, and do not run `solana program set-upgrade-authority … --final`. An immutable program cannot be closed, so the rent in the program account would be stuck.

After the program is on mainnet, move the authority off the hot key that paid for the deploy, onto a Squads multisig or a hardware wallet:

```bash
solana program set-upgrade-authority FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK \
  --new-upgrade-authority <SQUADS_OR_LEDGER_PUBKEY> \
  --upgrade-authority <CURRENT_AUTHORITY>
```

Keep that authority. It is what closes the program later and returns the rent.

### Closing the program

When the program itself should go away, the upgrade authority closes it and names who receives the rent. This is separate from closing a user's vault.

```bash
solana program close FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK \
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

Pin the same platform-tools (v1.57) the binary was built with. `solana-verify` compares the ELF against the repo at a commit. The deployed ELF was built from `fff25d6`.

### What it costs

Live mainnet rent for this deploy, not the old `(128 + data_len) * 6960` estimate.

| | SOL |
|---|---:|
| Program data, 151,904 bytes | about 0.3916 |
| **Total spent on the deploy** | **0.3928** |

The buffer rent comes back when the buffer closes. What stays on the program is the program-data rent. Closing the program later returns that rent to the recipient named by the upgrade authority. An upgrade that needs `solana program extend` pays rent for the extra bytes at the same live rate.

A vault account is 3,300 bytes. That is the pending Ed25519 key, a prepared Falcon key, a 32-byte hash, and the 32-byte account that paid the rent. Rotation and recovery can be staged without putting an 897-byte key in the same packet as a 666-byte signature. The vault rent below is the old per-byte schedule, not a live mainnet measurement: **23,858,880 lamports (0.02385888 SOL)**. The relayer will not fund an init above twice that (0.04771776 SOL). Close sends that rent back to the stored payer.

### Compute

Measured on the local SVM (Mollusk), one run of the current binary. Falcon verification depends on the signature, so the same instruction moves by about 10,000 CU from one signature to the next.

| Instruction | Compute units |
|---|---:|
| Falcon-512 verify only | 296,064 |
| Vault SOL spend | 304,267 |
| Vault SPL spend | 315,744 |
| Vault CPI spend | 315,573 |

The transaction requests a 1,400,000 CU limit. A swap's compute-budget instructions stay outside the vault. The relayer refuses a limit above 1,400,000 and a priority budget above 0.001 SOL. That cap is abuse protection.

CPI accounts are indexes into the vault instruction, at most 8 inner instructions and 32 accounts each. A direct Jupiter route then fits a 1,232-byte packet when the pool accounts live in an address lookup table. Tag 5 stages a new key with the current Ed25519 signature only. Rotate and set-recovery commit a 32-byte hash of that staged key and need both signatures. Finish recovery promotes the backup key. Its action is the single byte 7. Tag 6 closes the vault. Its action is the single byte 8.

### Falcon signatures

Blueshift's `solana-falcon512` (crate 0.2.1, commit `0ee114f`) rejects the wallet's variable-length compressed signature. The adapter zero-pads it to exactly 666 bytes, header `0x39`, trailing zeros only. The public key (897 bytes, header `0x09`) and the hash are unchanged. The Starknet path still uses the unpadded signature.

### Recovery

`ready_slot == 0` means recovery is not armed. A delay of 0 at slot 0 therefore cannot finish. Tests warp the clock past slot 0.

## 0.3.0 upgrade (not deployed by this repository)

Version 0.3.0 changes the vault program and the relayer. Existing Falcon vaults stay 3300-byte accounts and keep the same instruction layout. Do not deploy this from a laptop without the upgrade authority, and do not pass `--final`.

What changed on chain:

- Pure ML-DSA-44 vaults (scheme byte 2) use prepared-key verify (`solana-ml-dsa` 0.2.0). Tag 7 creates a compact account from the ML-DSA public key only (PDA = `sha256("aetherbase-vault-mldsa-id-v1"||pk)`); tag 8 grows it (+10,240 bytes per call) and writes the 20,544-byte prepared key. There is no vault Ed25519 key on scheme 2. Falcon+Ed25519 hybrids (scheme 1) remain **LEGACY** for existing mainnet vaults. A Mollusk pure ML-DSA SOL move measured about **287,256 CU** (prepared verify alone about **258,630 CU**), under the 400k target.
- Falcon init (tag 0) is unchanged. Falcon account layout (3300 bytes), the PDA, and the upgrade authority are unchanged. Do not pass `--final`.
- Falcon spends signed with `aetherbase-vault-v1` still verify, including an expiry of 0. An extension built before this change can still send SOL and SPL tokens after the upgrade.
- Rebuild and measure the ELF before upgrading. This tree also ships `solana/mldsa44-verifier` (`9VaKDmdDbTSQNwEPhEUoP5X1RE6q1GHx7K1TDUvQZqw8`), a standalone prepared-key verifier for measurement and a future CPI path. The vault verifies in-process with the same crate today.

### Spend message v2

New extension builds sign `aetherbase-vault-v2`. The message is that domain plus sha256 of:

`program id || cluster genesis || vault || tag || nonce || expiry || action`

`CLUSTER_ID` in `solana/vault/src/lib.rs` is the mainnet-beta genesis (`5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`) unless the crate is built with the `devnet` feature. A signature for any other genesis does not verify. A devnet binary uses the Cargo feature instead of editing the constant:

```bash
# From solana/. Default (no feature) stays mainnet.
cargo-build-sbf --manifest-path vault/Cargo.toml --features devnet
```

Devnet genesis is `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG` as bytes `206, 89, 219, 80, 128, 252, 44, 109, 59, 207, 124, 169, 7, 18, 211, 194, 229, 230, 194, 143, 39, 240, 223, 187, 153, 83, 189, 176, 137, 76, 3, 171`.

The wallet reads `getGenesisHash` from the RPC it is using, so the signed cluster has to be the one this binary was built for. Tag 7 (`init_mldsa`) refuses a create whose lamports are below rent for the full 45,260-byte account (`VAULT_LEN_MLDSA_FULL`), even though the account is created compact.

Expiry is a slot. The wallet sets `getSlot + 300` (about two minutes). v2 rejects expiry 0, a slot already in the past, and a deadline more than 300 slots ahead. The nonce check is unchanged and still moves before any CPI.

A generic invoke (action byte 2) must end with 32 bytes: sha256 of the count of inner instructions and, for each one, sha256 of the program id, every account pubkey with its signer/writable flags, and the instruction data. The program checks that hash against the accounts it is about to call, and returns custom error 12 (`E_BIND`) on a mismatch. It does this before the inner call. An action with no hash is also error 12, so a signature collected before this upgrade cannot be replayed with a different program or different accounts. v1 and v2 both require the hash.

This build's sends, swaps, and dApp requests all use v2. They do not succeed on the program that is live until that program is upgraded. Creating a vault does not use v2.

### Relayer create budget

`/v1/relay` refuses an init that is not a real Aetherbase create: tag 0 (LEGACY Falcon) must be 1010 bytes with an Ed25519 init signature and PDA of the Ed25519 identity; tag 7 (pure ML-DSA) must be 1329 bytes with PDA of `sha256("aetherbase-vault-mldsa-id-v1"||pk)`. It also refuses when a limit is spent. Defaults, all overridable:

| Variable | Default | What it stops |
|---|---|---|
| `RELAY_PER_VAULT_PER_MINUTE` | 6 | repeats for one vault |
| `RELAY_PER_IP_PER_MINUTE` | 20 | relays from one address |
| `RELAY_GLOBAL_PER_MINUTE` | 60 | relays on this instance |
| `RELAY_INITS_PER_HOUR` | 3 | new vaults for one Ed25519 identity |
| `RELAY_INITS_PER_IP_PER_HOUR` | 3 | new vaults from one address |
| `RELAY_INIT_LAMPORTS_PER_HOUR` | 1000000000 | rent the relayer will lock in an hour (1 SOL) |
| `RELAY_RPC_PER_IP_PER_MINUTE` | 60 | `/v1/rpc` calls from one address |
| `RELAY_PROTECT_PER_VAULT_PER_HOUR` | 12 | protect transactions for one vault |
| `RELAY_PROTECT_PER_IP_PER_HOUR` | 30 | protect transactions from one address |
| `RELAY_PROTECT_LAMPORTS_PER_VAULT_PER_DAY` | 500000000 | fee plus token-account rent a protect move may spend for one vault in a day (0.5 SOL) |
| `RELAY_PROTECT_LAMPORTS_PER_IP_PER_HOUR` | 200000000 | the same budget from one address in an hour (0.2 SOL) |
| `RELAY_PROTECT_LAMPORTS_PER_HOUR` | 1000000000 | the same budget for the whole process in an hour (1 SOL) |
| `RELAY_PROPOSALS_PER_VAULT_PER_HOUR` | 24 | new shared-vault proposals (tag 11) for one vault |
| `RELAY_PROPOSALS_PER_SIGNER_PER_HOUR` | 24 | new proposals from one member on one vault |
| `RELAY_PROPOSALS_PER_IP_PER_HOUR` | 48 | new proposals from one client address |
| `RELAY_PROPOSALS_GLOBAL_PER_HOUR` | 240 | new proposals across the whole process |

### Shared vault (M-of-N) compatibility

Existing single-signer vaults stay on the 3300-byte layout. Byte 11 was unused and
is zero on every mainnet vault; after upgrade it is the authority mode
(`0` single, `1` shared). Shared vaults add a MultisigConfig PDA (`msig` || vault)
and Proposal PDAs (`proposal` || vault || generation || id). Enabling shared control is opt-in.
Direct spend and close are refused while mode is shared.

Instruction tags **7–8 are reserved for ML-DSA** create/expand. Shared-vault tags
are **9 enable, 10 accept invite, 11 create proposal, 12 approve, 13 execute,
14 cancel**. MultisigConfig and Proposal accounts store `rent_payer`; execute,
cancel, and expiry close the proposal and return that rent to the fee payer that
funded it. Relayer proposal caps are per vault, per signer, per IP, and global.

**Recovery vs M-of-N:** on a shared vault the backup key may still start recovery
(tag 2). During the delay, members cancel with a threshold proposal whose action
is cancel-recovery (action byte 5). Finish recovery (tag 3) runs only after the
delay with no successful cancel; it then closes MultisigConfig and returns the
vault to a single signer. Wallets warn members while recovery is pending. Enabling
shared control is refused while recovery is pending.

**Stale proposals:** the generation is the slot at which shared control was
enabled, and the epoch counts member removals. Both are stored on MultisigConfig
(offsets 5408 and 5416) and copied onto each proposal (1298 and 1306). A removal or
a finished recovery makes every open proposal stale. A stale proposal cannot be
approved or executed. Anyone can close it with the 9-byte form of tag 14, and the
rent goes to its stored `rent_payer`, including after the vault left shared mode or
was closed. Members must propose again after a removal.
Open, approve and cancel sign `sha256(generation u64 || action)`, so a signature made
before a recovery does not work after shared control is enabled again.

**Threshold:** execute needs the larger of the proposal's threshold and the vault's
current one.

**Backup key on a shared vault:** stage the key with tag 5 (signed by the vault's
Ed25519 key), then pass a proposal with action 13 (`13 || delay u64 || staged hash`).
Rotate (action 3) is refused in proposals.

ML-DSA-44 shared members are not in this upgrade.

Do not deploy this ELF to mainnet from this branch without a separate, explicit
mainnet ship plan. Devnet and local validator only for validation. Never deploy
or upgrade the mainnet program id `FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK`
from this work.

The relayer also proxies `getSlot` and `getGenesisHash`, which the wallet needs to build a v2 message. Redeploy the relayer with the program upgrade. A wallet that can sign v2 still cannot land a spend if the relayer is the old one and the RPC proxy rejects those two methods. The wallet can also talk to a full node directly when `PQ_SOLANA_RPC` is unset and a configured URL is present.

```bash
# From solana/, after measuring the new ELF
ADDITIONAL_BYTES=$(($(wc -c < target/deploy/aether_vault.so) - 151904))
# only if ADDITIONAL_BYTES is positive
solana program extend FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK "$ADDITIONAL_BYTES" --url "$SOLANA_RPC_URL"
```

Then deploy with the same command as the first deploy, still without `--final`. Redeploy the relayer after that. It must accept v2 spends, the CPI account hash, token sends that open an associated token account, closing an empty vault token account, import sweeps, `getSignaturesForAddress`, `getTransaction`, `getSlot`, `getGenesisHash`, and `PAYMASTER_API_KEY` if sponsored Starknet deploys should work. On Devnet/local it may sponsor tag 7 + tag 8 ML-DSA creates; a mainnet relayer still refuses tag 7. Leave the fee-payer key out of git. Set `RELAY_INIT_LAMPORTS_PER_HOUR` if 1 SOL of new-vault rent per hour is the wrong cap.

### Before the live checklist

`cargo test --manifest-path solana/vault/Cargo.toml --test vault hybrid_vault_on_local_svm` was run against the SBF build. It passed, and it shows:

- a CPI signature replayed with the marker and the probe swapped returns error 12
- the same signature with a different program in the program slot returns error 12
- a v2 signature whose expiry slot is already past returns error 4
- a v2 signature whose deadline is more than 300 slots ahead returns error 4
- a v2 signature for a different genesis returns error 2
- the original v1 SOL spend, with expiry 0, still succeeds

Do not run those replays against mainnet. Sends from this extension use v2, so they fail on the program that is live today. An older extension can still send SOL after the upgrade.

`mldsa_vault_spends_on_local_svm` creates an ML-DSA vault (tag 7 + tag 8 expand/prepare), spends SOL under 400k CU, measures prepared verify CU, and rejects an invalid signature. Wycheproof and NIST ACVP vectors run in `mldsa_vectors`.

### ML-DSA account layout (no mainnet migration)

No mainnet ML-DSA vaults exist (tag 7 was refused on mainnet). Pure ML-DSA accounts are 24,712 bytes primary (plus optional backup prepared region to 45,260). Falcon vaults stay 3,300 bytes and cannot switch scheme in place. Scheme-2 stage/rotate/recovery are supported on-chain; shared-vault / multisig for scheme 2 is not (enable refuses with `E_SCHEME`).

## Relayer

The relayer is `packages/relayer`. Render runs it as the `aether-relayer` web service in `render.yaml` (plan: starter, health check `GET /health`, bind `0.0.0.0:$PORT`).

Secrets are `sync: false` and are entered in the Render dashboard, not in git:

- `RELAYER_FEE_PAYER` — base58 64-byte secret, or a JSON byte array
- `SOLANA_RPC_URL` — the mainnet HTTPS endpoint
- `VAULT_PROGRAM_ID` — optional; the code defaults to the id above

`/health` returns 200 even when those are missing, so the first deploy can finish before the secrets are saved. `/v1/relay` returns 503 until both the key and the RPC URL are set.

The process pays the network fee and, for a new vault, the rent. It does not charge the user, and it has no treasury. The only charge in the product is the 0.8% Jupiter platform fee on Solana swaps. Sends, staking, dapp calls, and vault actions stay free.

A protect move (imported Phantom or Solflare key into an existing vault) also asks the relayer to pay the network fee and, when the vault has no token account yet, that account's rent. The vault program does not need a new instruction for this: the imported key signs an ordinary transfer, and the relayer is only the fee payer. Redeploy the relayer so it recognizes that transaction. The caps in the table above bound how much rent one wallet, one address, or the process can spend. They are not a charge.

### Hosting the relayer on Render

1. Push `render.yaml` on `main`. In the Render dashboard choose **New → Blueprint**, connect this GitHub repository, and apply the Blueprint. Render creates `aether-relayer` plus the two preview sites.
2. Open the `aether-relayer` service. The health check path is `/health`. The start command is `npm start -w packages/relayer`, which binds `0.0.0.0:$PORT`.
3. Set the secret env vars in the dashboard. They are `sync: false`, so the Blueprint does not store the values.

| Variable | What it is | Example format |
|---|---|---|
| `NODE_VERSION` | Node used to build and run | `24` |
| `SOLANA_CLUSTER` | Cluster name reported by `/health` | `mainnet-beta` |
| `VAULT_PROGRAM_ID` | Program the relayer will sponsor. Leave empty to use the default. | `FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK` |
| `SOLANA_RPC_URL` | HTTPS JSON-RPC the relayer uses to load lookup tables and token accounts | `https://mainnet.helius-rpc.com/?api-key=YOUR_KEY` |
| `RELAYER_FEE_PAYER` | Secret key of the fee payer. The public key must be `D5661mMz9jxv93g22qDXLiELeCkf57EdgXfyYM2QaGpG`. Never commit this value. | a base58 64-byte secret, or a JSON array of 64 bytes such as `[1,2,3]` |
| `AETHER_ALLOW_LEGACY_SWAP_FEES` | When unset, empty, or any value other than `0`, `false`, or `no`, the relayer still sponsors a published 0.3.4 token-to-token swap that pays no fee or pays the fee in the output token. Set `0` after those wallets are gone to require a base-token fee or a SOL hop. | `1` |

4. The preview sites also take these. `PQ_RELAYER_URL` is filled from the relayer's public URL. Set the others in each site's environment before the next build.

| Variable | What it is | Example format |
|---|---|---|
| `PQ_NETWORK` | Which Starknet network the preview builds | `SN_SEPOLIA` or `SN_MAIN` |
| `PQ_RELAYER_URL` | Public origin of `aether-relayer` | `https://aether-relayer.onrender.com` |
| `PQ_SOLANA_RPC` | Public read proxy on the relayer, so the wallet can list every SPL token. The mainnet extension build uses this when the variable is empty. Do not set a keyed node URL: it is inlined into the extension. | `https://aether-relayer.onrender.com/v1/rpc` |
| `PQ_VOYAGER_API_KEY` | Optional Voyager key for Starknet token lists | a single token string |
| `AETHER_SWAP_FEE_WALLET` | Public key that receives the 0.8% swap fee. Empty uses the default below. Set another base58 address to override it. | `BtCX49SwFAYDgwpvfYnaBtDKwFtrzQtZq1VHCRu3NSjG` |

5. Jupiter's Swap API v1 charges the platform fee in the token of `feeAccount`. On an exact-in quote that token may be the input or the output ([Add fees](https://developers.jup.ag/docs/swap/v1/add-fees-to-swap), [swap-instructions](https://developers.jup.ag/docs/api-reference/swap/v1/swap-instructions)). The wallet picks wrapped SOL, then USDC, then USDT, then PYUSD, CASH, JupUSD, and USDG, on whichever side of the pair that token is. When neither side is one of those, a fee-bearing swap goes input → SOL → output and the fee is taken in SOL. The second leg uses Jupiter's token ledger, so it spends only the wrapped SOL the first leg produced. If this transaction opened the wrapped-SOL account, that account is closed at the end and its rent returns to the user. A 0% holder swap does not hop. It reads the token account's owner and derives the associated token account with that program, SPL Token or Token-2022. If the fee account is not on chain, the swap is refused rather than sent with no fee. A failed fee-account read is retried and shown as a retryable error. `AETHER_ALLOW_LEGACY_SWAP_FEES` defaults to allowing published 0.3.4 swaps that pay no fee or pay the fee in the output token.

The default fee wallet is `BtCX49SwFAYDgwpvfYnaBtDKwFtrzQtZq1VHCRu3NSjG`. It already holds the wrapped SOL, USDC, USDT, PYUSD, CASH, JupUSD, and USDG accounts below, and further accounts for other tokens, including Token-2022 tokens such as PUMP. The wallet derives each account from the token and that token's program. SOL and wSOL share the wrapped-SOL account. These are the accounts a base-token swap uses:

| Token | Fee token account |
|---|---|
| SOL / wSOL `So11111111111111111111111111111111111111112` | `BtjezxYtPDFxmEbLBXRxZngLoSjw9rvq5MyEAc1KPcCH` |
| USDC `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` | `9XguCjdcWdeXoqqcjKxgHz3BP1a95wAps8LrxNaRZmqZ` |
| USDT `Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB` | `3NBqN9385VGjsawXw25V9xeSa2b2H1RKjq4641FwHJhf` |
| PYUSD `2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo` | `9VbAG4pwVu8ipnGX6yoaMPZs5kmLMe7nkD99MamaXokT` |
| CASH `CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH` | `7bjoa1HxvapU52Ykb6vZViEohqbhVusBdAZfRr8w23qL` |
| JupUSD `JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD` | `2ZiAQkEhFxnqQpvYsodGajB7NjrnL9EZ8GRJZZgDAGCj` |
| USDG `2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH` | `FLcBrqwiZhdv1C2m8pi1F8KYTDdCVmuKS7cY68DtPeF2` |

Do not run the commands below for this wallet. The accounts already exist, and each command is a transaction. They are only for a different fee wallet.

```bash
spl-token create-account So11111111111111111111111111111111111111112 --owner BtCX49SwFAYDgwpvfYnaBtDKwFtrzQtZq1VHCRu3NSjG --fee-payer solana-deployer.json
spl-token create-account EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v --owner BtCX49SwFAYDgwpvfYnaBtDKwFtrzQtZq1VHCRu3NSjG --fee-payer solana-deployer.json
spl-token create-account Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB --owner BtCX49SwFAYDgwpvfYnaBtDKwFtrzQtZq1VHCRu3NSjG --fee-payer solana-deployer.json
```

If `AETHER_SWAP_FEE_WALLET` is set to a different address, that address needs an associated token account for the token the swap will charge. A missing account refuses the fee-bearing swap. A Token-2022 token needs its account derived with the Token-2022 program.

6. Confirm the service is live. `/health` returns 200 even before the secrets are saved. `/v1/info` returns 503 until the fee payer and RPC URL are set, then 200 with the public fee payer and the program id.

```bash
curl -fsS https://aether-relayer.onrender.com/health
# {"ok":true,"cluster":"mainnet-beta","programId":"FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK","configured":true}

curl -fsS https://aether-relayer.onrender.com/v1/info
# {"feePayer":"D5661mMz9jxv93g22qDXLiELeCkf57EdgXfyYM2QaGpG","programId":"FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK","cluster":"mainnet-beta"}
```

`GET /exposure/:address` is a public read. It does not sign, send, or spend the fee payer. It checks the address, walks `getSignaturesForAddress` back to the oldest signature (at most 10,000, or about eight seconds), and returns that time, the SOL and token balances, Jupiter dollar prices for the listed tokens, and whether the account is owned by the vault program. A result is cached for 60 seconds. Each IP may ask 30 times a minute, and the process 120 times a minute. The node URL stays in `SOLANA_RPC_URL`. The page in `packages/checker` calls this route.

`POST /v1/relay` signs a transaction whose only signer is the fee payer, and whose instructions are the vault program or the compute-budget program. A swap is the exception: the system program will not debit the vault, because the vault account carries data, so the transaction has a second signer. The vault withdraws the swap input plus the rent of each token account that swap creates. Wrapped SOL and the signing key's output account close back to the vault, and any SOL still on that key is transferred back, so the key ends at zero. The vault's own output account is the only rent that stays. Jupiter swaps from the signing key into that account. A leftover sweep is the other two-signer transaction: it returns the signing key's SOL and closes its empty token accounts to the vault. That destination has to be owned by the vault program. The signer count and the 8 MiB loaded-data cap are unchanged. The fee payer is not an account in any of those instructions. The other programs on that transaction are System, Token, Token-2022, the associated-token program, and Jupiter. A v0 transaction may use up to three address lookup tables. The relayer loads those tables from `SOLANA_RPC_URL` and still refuses any other program. Creating a vault does not fit in a legacy transaction: the init instruction is 1,010 bytes and the legacy packet is 1,247 bytes, over the 1,232-byte limit. The extension submits that init as a v1 transaction (SIMD-0385, first byte `0x81`, signatures at the tail, 4,096-byte limit). v1 has no address lookup tables. The compute unit limit and the loaded-accounts data size live in the message config, and the relayer caps those (1,400,000 compute units, 8 MiB of account data, 1,000,000 lamports of priority fee) instead of reading ComputeBudget instructions, which are no-ops on v1. Vault spends are v1 even when the bytes would fit in a legacy packet, because the legacy default of 200,000 compute units cannot verify a Falcon signature. A swap is v1 as well, with every Jupiter account inline, so the 8 MiB limit can load Jupiter's program and the pool program. A close (tag 6) is sponsored only when the rent destination is the fee payer, which is the account that paid the rent, and only when `getTokenAccountsByOwner` shows no remaining token balance. Every token account that still exists must be in the instruction so it can be closed too. A vault is limited to 6 relays a minute, the process to 60 a minute, and one Ed25519 identity to 3 new vaults an hour. Those counters are in memory: a second instance would not share them.

### Starting balance

Put **5 SOL** on the fee payer before announcing the relayer.

- That pays the rent for about 200 vaults (0.024 SOL each) and still leaves operating balance.
- A fee-only transaction is one signature, 5,000 lamports. 5 SOL covers on the order of a million of those.
- Top up when the balance nears 1 SOL. The 5 SOL is operating capital, not a charge.

## Extension

Settings defaults to Solana mainnet. Devnet is a switch in Settings, for testing. The mainnet build inlines `PQ_RELAYER_URL=https://aether-relayer.onrender.com` and `PQ_SOLANA_RPC=https://aether-relayer.onrender.com/v1/rpc`. On Render, both preview sites take the relayer origin from the `aether-relayer` service (`RENDER_EXTERNAL_URL`). A URL saved in Settings replaces the relayer. With neither set, a non-production build can simulate and will not broadcast.

`POST /v1/rpc` forwards only `getAccountInfo`, `getLatestBlockhash`, `getTokenAccountsByOwner`, and `simulateTransaction`. It accepts the extension origin `chrome-extension://fpdpncdcckpddippjlpgdiefoojmfchf` and the two preview site origins. Vault transactions are not sent through it; they still go to `POST /v1/relay`. A batch may contain up to 8 calls. Each IP may make 60 calls a minute. A request body over 32 KiB is refused. `getTokenAccountsByOwner` is allowed, so the full SPL token list loads on mainnet. Devnet reads stay on `https://api.devnet.solana.com` and stay USDC-only. Jupiter quotes use `https://lite-api.jup.ag` and only on mainnet. The node URL is only `SOLANA_RPC_URL` on the relayer. None of the URLs in the extension embed an API key.

Mainnet swaps add `platformFeeBps=80` only when the chosen fee account already exists, and they pass that account as `feeAccount` on `/swap/v1/swap-instructions`. The fee token is wrapped SOL, then USDC, then USDT, then PYUSD, CASH, JupUSD, or USDG when one of those is on either side. Otherwise the swap hops through SOL and the fee is shown in SOL. A Token-2022 fee token also sends `instructionVersion=V2` on the quote. The default wallet is `BtCX49SwFAYDgwpvfYnaBtDKwFtrzQtZq1VHCRu3NSjG`. Setting `AETHER_SWAP_FEE_WALLET` to another base58 address replaces it. The quote card and the review show `Aetherbase fee 0.8%` with the amount in the fee token. The relayer still does not charge.

Rotate, recovery, and close are in Settings, under Solana vault. Stage the new key, then confirm it. The vault address stays the one derived from the original Ed25519 key. Close asks for both signatures and returns the rent to the account that paid it.

## Winding down

1. Announce a withdraw window and the last day users can move funds.
2. During the window, users send SOL out of the vault and send every token out. Leave the vault with exactly its rent, and leave every token account empty.
3. Each user then closes the vault from Settings → Solana vault → Close vault. Both signatures are required. The instruction refuses while the vault holds SOL above rent, or while a passed token account still has a balance. Empty token accounts included in the instruction are closed in the same step. The vault rent, and the rent of those token accounts, goes back to the account that paid at creation. When the relayer paid, that account is the relayer.
4. After the window, stop creating vaults. Sponsor closes until the remaining vaults are gone.
5. The upgrade authority then closes the program to the chosen recipient, as above. Do not close the program while vaults still hold funds.

## Devnet pure ML-DSA deploy and e2e

Deploy a Devnet program (about **1.2 SOL** for program-data rent and fees):

```bash
DEVNET_RPC_URL=https://api.devnet.solana.com \
PAYER_KEYPAIR=$HOME/.config/solana/id.json \
./scripts/devnet-deploy-pure-mldsa.sh
```

That builds with `--features devnet` so `CLUSTER_ID` matches Devnet genesis, deploys, and prints the program id. It does not request an airdrop.

Then run the e2e (vault / config / member rents and fees when `PROGRAM_ID` is set — the script prints the exact lamport budget):

```bash
DEVNET_RPC_URL=https://api.devnet.solana.com \
PAYER_KEYPAIR=$HOME/.config/solana/id.json \
PROGRAM_ID=D4LxXhFwRtM8F8FtcpzzkYbg5Vt7AaYuRBavfZwGWrT3 \
npx tsx scripts/devnet-e2e-pure-mldsa.ts
```

Throwaway signers are fresh random keypairs each run (saved under `/tmp/devnet-e2e-pure-mldsa-run-*.json`). The script refuses to fund a non-system or data-carrying account, simulates before sending, and refunds leftover SOL on throwaways to the payer. If `PROGRAM_ID` is unset it also deploys (budget the extra ~1.2 SOL).

## What this repository does not do

- It does not send a transaction. The mainnet deploy above was run by the owner, outside this tree.
- It does not print or store a keypair.
