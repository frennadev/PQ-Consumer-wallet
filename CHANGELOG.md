# Changelog

## 0.3.6

- Bridge moves USDC between Starknet and Solana with Layerswap, and SOL with Hyperlane, in both directions. The review shows the route fee, Hyperlane gas, and the network fee before you sign. Starknet to Solana Hyperlane gas is currently about 10–11 STRK. Quotes expire, Hyperlane approves only the quoted STRK gas, and Activity shows Delivered when the destination chain has the funds.
- X Layer is a wallet network: hold, send, receive, and swap OKB and tokens. Post-quantum X Layer accounts stay off in this store build until the mainnet factory is deployed.

## 0.3.5

- Wallets holding at least 0.5% of the $AETHER supply pay no Aetherbase fee on Solana swaps.
- The Aetherbase swap fee is now charged in SOL, USDC, USDT, or another supported stablecoin. Swaps between two other tokens go through SOL and charge the fee in SOL.

## 0.3.4

- Solana Swap has a new token picker. Open a token button to search by name, or paste a token address in the search box inside the dropdown.
- Quick-pick chips choose SOL, USDC, USDT, or $AETHER. Your tokens shows each balance and its USD value.
- Search can also show tokens from Jupiter. A token that is not on the known list is marked Unverified. Hover or tap that label to read: Unverified token, check the address before you swap.
- The old token address field under Advanced is removed.

## 0.3.3

- The wallet has a new Glass Lattice look. Home, Send, Swap, vault review, and Activity are easier to read, and Swap asks you to turn on protection first when the vault is not created yet.
- On Solana Edgenet you can move a wallet to ML-DSA-44 in one step. Activity and explorer links follow those test-network transactions.
- On the Vector prototype on Devnet you can upgrade an account to ML-DSA-44 and keep the same address. The review screen shows when a request expires, and it warns if a transaction does not expire.
- Solana swaps open from the home screen. The quote shows the Aetherbase fee. Holding $AETHER can lower that fee, and a large enough hold can waive it.
- You can import an existing Solana wallet by private key or by 12 or 24 recovery words and keep using the original address. The account is labelled Ed25519 and not post-quantum. You can later move the funds into a post-quantum vault at a new address.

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
