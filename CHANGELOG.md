# Changelog

## Unreleased

- Import an existing Solana wallet by private key or by 12 or 24 recovery words, and keep using the original address. The account is labelled Ed25519 and not post-quantum. The secret is stored only in the encrypted vault, unlocked into session memory, and wiped on lock. Words the user typed are kept as the wallet backup. A wallet started from a private key has no recovery words unless the user later creates them to open a vault.
- Imported accounts send SOL and tokens, swap through Jupiter with the existing $AETHER holder tiers, and sign dApp messages and transactions with the imported Ed25519 key. They pay their own network fees. They are not routed through the vault relayer.
- One tap moves an imported account into a post-quantum vault at a new address, without asking for the key again. The earlier one-time Phantom or Solflare move still keeps the key in memory only and does not save it.
- Imported swaps and dApp transactions load address lookup tables before the preview and the signature. A request with more than one transaction is refused. A locked wallet says it is locked.

## 0.3.0

Solana is the primary chain in this release. Starknet accounts can be deployed and upgraded without STRK when a paymaster is configured. Nothing here is deployed to mainnet by this change.

- Solana Wallet Standard: connect, disconnect, signMessage, signTransaction, signAllTransactions, and signAndSendTransaction. dApp spends are wrapped through the hybrid vault (both signatures, relayer fee). Lookup tables, a foreign fee payer, an extra signer, and oversized transactions are refused with a specific message. See `docs/solana-dapp.md`.
- Swaps are any Jupiter pair, including Token-2022, not only SOL to USDC. Sends cover any token the vault holds and open the recipient's token account when it is missing. A mint can be added by address.
- Phantom and Solflare import. The seed or private key stays in memory for the sweep and is wiped. It is not saved and not logged. Empty token accounts are closed. The result links to Solscan.
- After that import, Protect with post-quantum moves the whole SOL balance and every SPL token into the vault. The imported key signs only the transfers. The relayer pays the network fee and any new vault token account. Not now leaves a reminder on the home screen. The key is wiped either way.
- Reviews simulate the transaction and list balance changes, programs, and risk flags (unknown program, large outflow, owner or authority change, unlimited approve). Vault history is read from the chain, not only from transactions this wallet sent.
- Starknet deploy and the pre-hybrid upgrade can be sponsored through a SNIP-29 paymaster (AVNU by default). `PAYMASTER_API_KEY` and optional `PAYMASTER_URL` live on the relayer. The key is not in the extension.
- ML-DSA-44 is not offered. A verify was measured at 3,061,188 compute units, above Solana's 1,400,000 limit, so the program rejects tag 7 and the create screen only offers Falcon-512.
- Portfolio: dollar totals where a price is available, a 24h change when Jupiter returns one, a one-day chart on token pages, and an NFT row for zero-decimal tokens.

The Solana program and the relayer must be upgraded before sponsored paymaster deploys, token-account creation, full chain history through the relayer proxy, and any spend from this build work on mainnet. See `solana/RUNBOOK.md`.

Spends from this build use message version 2. The signature covers the program id, the cluster genesis, a slot expiry about two minutes out, and, for a generic invoke, a hash of the target program, every account pubkey with its signer and writable flags, and the instruction data. The program still accepts a version-1 signature, so a Falcon vault can spend SOL or an SPL token from an extension built before this change. A generic invoke with no account hash is rejected. The relayer caps vault-create rent per IP, per key, and per hour (`RELAY_INIT_LAMPORTS_PER_HOUR`, default 1 SOL) and refuses an init that is not a real vault create. The upgrade authority is unchanged.
