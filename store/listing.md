# Chrome Web Store listing (mainnet build)

Package: `node scripts/package-extension.mjs` builds `packages/extension/dist-mainnet` and writes
`store/out/aetherbase-<version>.zip` plus its SHA-256. Version 0.3.6.
Solana mainnet reads go through `https://aether-relayer.onrender.com/v1/rpc`. The node URL
stays on the relayer and is not in the package. Images: save popup screenshots from
the real mainnet extension in `store/shots/` (home.png, approve.png, connect.png, upgrade.png,
settings.png; any subset), then `node scripts/store-images.mjs` writes `store/out/images/`.
Upload in the Chrome Web Store developer dashboard: https://chrome.google.com/webstore/devconsole

## Store listing tab

**Name** (from the manifest): AetherBase

**Summary** (manifest description, max 132 characters):
Post-quantum wallet for Solana and Starknet. Adds a quantum-resistant second signature. Solana swaps carry a fee of up to 0.8%.

**Category:** Productivity → Tools (there is no finance category for extensions)

**Language:** English

**Description:**

AetherBase is a self-custodial post-quantum crypto wallet for Solana and Starknet.

Key features:
- Solana post-quantum vaults secured by hybrid Ed25519 + Falcon-512 signatures, with SOL and SPL token sends, built-in swaps, and dApp connections. A vault is a new address that you move funds into.
- Import an existing Solana wallet from its private key or 12 or 24 recovery words and keep its address. An imported wallet is not post-quantum and pays its own Solana network fees. You can move its funds into a vault at any time.
- Starknet accounts with hybrid ECDSA + Falcon-512 signing. An existing account can be upgraded and keeps its address.
- Unified Solana and Starknet portfolio balance on the home screen.
- Bridge USDC between Starknet and Solana with Layerswap, and SOL with Hyperlane. The review shows the route fee, Hyperlane gas, and the network fee before you sign. Starknet to Solana Hyperlane gas is currently about 10–11 STRK.
- X Layer accounts can hold, send, receive, and swap OKB and tokens.
- Pre-sign preview for Solana dApp transactions, showing simulated SOL and token balance changes before you approve. If a request cannot be simulated, the wallet tells you.
- Optional Solana test network modes for trying ML-DSA-44 signatures with test SOL.

Fees and sponsorship:
- Solana swaps include an AetherBase fee of 0.8%, paid to the AetherBase fee wallet (BtCX49SwFAYDgwpvfYnaBtDKwFtrzQtZq1VHCRu3NSjG). It drops to 0.5% if your wallet holds at least 0.1% of the $AETHER supply. From 0.5% of the $AETHER supply there is no AetherBase fee.
- The fee applies to swaps made in the wallet and to swaps made on jup.ag while AetherBase is connected. In the wallet, the quote shows the fee percentage and amount. On jup.ag, the approval window shows the fee percentage. Both appear before you sign.
- AetherBase adds no fee to Starknet swaps. AVNU, which runs them, takes its own fee, and it is shown in the quote.
- AetherBase charges no fee to send or receive.
- The AetherBase relayer pays the Solana network fee on vault transactions: 20 a day as standard, unlimited if you hold at least 0.1% of the $AETHER supply. Starknet network fees, and Solana rent for new token accounts, apply where needed.

Your keys never leave your device. Keep your 24 recovery words offline, because anyone with them controls your funds.

**Note to reviewer** (paste on resubmission):

We updated the store description and the extension's summary to disclose the AetherBase swap fee: up to 0.8% on Solana swaps, reduced to as low as 0% by $AETHER holdings, paid to the AetherBase fee wallet. The fee applies to swaps made in the wallet and to swaps made on jup.ag while AetherBase is connected. The wallet's quote screen shows the fee percentage and amount, and the approval window for jup.ag swaps now shows the fee percentage, both before the user signs. We also removed "Same address, same funds, nothing to move", because Solana uses a new vault address.

**Screenshots:** `store/out/images/screenshot-*.png` (1280×800).
**Small promo tile:** `store/out/images/promo-small.png` (440×280).
**Icon:** 128×128 is in the package (`icons/128.png`).

## Privacy practices tab

**Single purpose:** A crypto wallet for Solana and Starknet that adds a post-quantum
(Falcon-512) signature to the user's accounts and signs transactions with them.

**Permission justifications:**
- `storage`: keeps the encrypted wallet, settings, account list and connected sites on the device.
- `alarms`: auto-lock timer, and the periodic check for accounts that need urgent action.
- `favicon`: shows a connected or requesting site's icon from Chrome's own cache, next to its address.
- `activeTab`: when the user opens the wallet, shows whether the site in the current tab is connected.
- `notifications`: tells the user when an account needs urgent action (keys not registered after an upgrade).
- Host permissions (`starknet-mainnet.g.alchemy.com`, `starknet-rpc.publicnode.com`, `api.zan.top`): the default Starknet RPC providers used to read the chain and send transactions.
- Host permission `aether-relayer.onrender.com`: Solana account reads, the token list, blockhash and simulation go to `/v1/rpc`. Vault transactions go to `/v1/relay`. The node URL stays on the server.
- Host permission `lite-api.jup.ag`: Jupiter's swap API. Solana swap quotes, token names and prices.
- Host permission `api.geckoterminal.com`: price charts for Solana tokens, and X Layer token prices.
- Host permission `api.coingecko.com`: the OKB dollar price on X Layer.
- Host permission `li.quest`: X Layer swap routes for coins the wallet's own pool quotes do not cover. No API key is sent.
- Host permissions (`rpc.xlayer.tech`, `xlayerrpc.okx.com`, `xlayer.drpc.org`): the default X Layer RPC providers used to read the chain and send transactions.
- Host permission `testrpc.xlayer.tech`: X Layer testnet. Store builds stay on X Layer mainnet (chain 196) and do not use this host unless a local test build sets the testnet flag.
- Host permission `api.layerswap.io`: Layerswap quotes and USDC bridge deposits between Starknet and Solana. Hyperlane SOL quotes read the live warp contracts through the Starknet and Solana RPC hosts already listed.
- Host permission `solana-rpc.publicnode.com`: backup for reading Solana activity when the relayer does not answer.
- Host permission `api.devnet.solana.com`: Solana's Devnet test network. Only used when the user switches the Solana network to Devnet or to the Vector test mode, which runs on Devnet.
- Host permission `edgenet.solana.com`: Solana's Edgenet test network. Only used when the user switches the Solana network to Edgenet, to read balances, request test SOL and send ML-DSA-44 test transfers.
- Network request without a host permission: `starknet.impulse.avnu.fi` (AVNU's public token
  API, CORS-enabled) for logos and USD prices of tokens the account holds. Only the token's
  contract address is sent. Token logos are images only, never scripts.
- Network request without a host permission: `starknet.api.avnu.fi` (AVNU's public swap API,
  CORS-enabled), only when the user asks for a swap: returns a quote and the calls to sign. The
  wallet checks those calls and simulates them before showing them to the user. The same host's
  token list answers token searches; only the search text is sent.
- Content scripts on `https://*/*` and localhost: make the wallet available to Solana and Starknet
  websites (Wallet Standard and `window.starknet_*`). On jup.ag and Raydium they also answer some of the
  site's own transaction requests, because a vault needs them built differently. On jup.ag the rebuilt
  swap carries the AetherBase fee described in the listing. Every signature goes through the wallet's
  own approval window.

**Remote code:** No. All code is in the package; the Falcon WebAssembly module is bundled and
its SHA-256 is pinned in the source.

**Data usage** (check these boxes):
- Collected: *Website content*: no. *Personally identifiable information*: no.
  *Financial and payment information*: **yes**. Account addresses and the transactions the user
  signs go to the RPC providers and our relayer, and a swap sends the account address, tokens and
  amount to AVNU (Starknet) or Jupiter (Solana), only to do what the user asked.
  *Authentication information*: the recovery words and password are handled **only locally**
  (encrypted on the device, never transmitted). Declare "Authentication information" if the
  form treats locally handled credentials as handled data; it is not transmitted.
- Certify: not sold to third parties; not used or transferred for purposes unrelated to the
  single purpose; not used for creditworthiness or lending.

**Privacy policy URL:** https://www.aetherbase.xyz/privacy (same text as `store/privacy-policy.md`).

## Distribution tab

Visibility: **Public** to launch, or **Unlisted** (only people with the link) for a quiet first round.

Store item ID: fpdpncdcckpddippjlpgdiefoojmfchf
