# Chrome Web Store listing (mainnet build)

Package: `node scripts/package-extension.mjs` builds `packages/extension/dist-mainnet` and writes
`store/out/aetherbase-<version>.zip` plus its SHA-256. Version 0.3.2.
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

AetherBase is a post-quantum wallet for Solana and Starknet. It adds a second, quantum-resistant signature (Falcon-512, a scheme selected by NIST) next to the usual one, so forging the usual signature alone is not enough to move your funds.

FEES
- Solana swaps: AetherBase charges a fee of 0.8% of the swap. It is paid to AetherBase's own wallet, BtCX49SwFAYDgwpvfYnaBtDKwFtrzQtZq1VHCRu3NSjG, as part of the swap. This covers swaps you make in the wallet and swaps you make on jup.ag while connected with AetherBase.
- The fee is lower if your wallet holds $AETHER: 0.5% from 0.1% of the supply, 0.25% from 0.5%, and no fee from 1%.
- The wallet shows the fee before you approve a swap.
- Solana network fees: AetherBase pays them on vault transactions, up to 20 a day, with no limit from 0.1% of the $AETHER supply.
- Starknet: AetherBase adds no fee. You pay the Starknet network fee, and AVNU takes its own fee on swaps, which is shown in the quote.
- Sending and receiving: AetherBase charges nothing.

SOLANA
- Creates a vault that needs two signatures, Ed25519 and Falcon-512, for every transaction. The vault is a new address, so you move funds into it.
- Sends SOL and tokens, and swaps through Jupiter.
- Connects to Solana apps. Before you sign, the wallet simulates the transaction and shows what you send and receive.

STARKNET
- Upgrades the account you already have. Your address stays the same and your funds stay where they are. After the upgrade, transactions need your ECDSA signature and a Falcon-512 signature.
- Restores accounts from 24 recovery words. Accounts made by Ready (Argent), Braavos, OKX, Xverse or OpenZeppelin-style wallets from the same words can be added by their address.
- Shows your tokens, sends them, and swaps through AVNU. Each swap is simulated first, and nothing is signed unless only the token you sell leaves and at least the minimum arrives.
- Connects to Starknet apps. Every request opens in the wallet's own window with what you send, what you receive, any allowance, and the network fee.
- Rotates keys, and can return an account to a classical one.

What it does not do: it protects how your account or vault authorizes transactions. It does not change bridges, other wallets, or the security of other contracts.

Good to know: hybrid Starknet transactions cost more gas than ordinary ones. Keep your 24 words offline, because anyone with them controls your accounts. Your keys never leave your device.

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
- Host permission `api.geckoterminal.com`: price charts for Solana tokens.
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
