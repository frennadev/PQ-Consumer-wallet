# Chrome Web Store listing (mainnet build)

Package: `node scripts/package-extension.mjs` builds `packages/extension/dist-mainnet` and writes
`store/out/aetherbase-<version>.zip` plus its SHA-256. Version 0.2.0 is the launch build.
Solana mainnet reads go through `https://aether-relayer.onrender.com/v1/rpc`. The node URL
stays on the relayer and is not in the package. Images: save popup screenshots from
the real mainnet extension in `store/shots/` (home.png, approve.png, connect.png, upgrade.png,
settings.png; any subset), then `node scripts/store-images.mjs` writes `store/out/images/`.
Upload in the Chrome Web Store developer dashboard: https://chrome.google.com/webstore/devconsole

## Store listing tab

**Name** (from the manifest): AetherBase

**Summary** (manifest description, max 132 characters):
The post-quantum wallet for Starknet. Protect your crypto from quantum computers. Same address, same funds, nothing to move.

**Category:** Productivity → Tools (there is no finance category for extensions)

**Language:** English

**Description:**

The post-quantum wallet for Starknet. Your account, upgraded.

Protect your crypto against tomorrow's quantum computers. AetherBase upgrades the Starknet account you already have: same address, same funds, nothing to move. After the upgrade, every transaction needs two signatures: your usual Starknet ECDSA signature and a Falcon-512 signature, a post-quantum scheme selected by NIST. Even a quantum computer that can forge ECDSA cannot move your funds.

What it does:
- Creates or restores a wallet from 24 recovery words and finds the accounts it created. Accounts made by Ready (Argent), Braavos, OKX, Xverse or OpenZeppelin-style wallets from the same words can be added by their address (the wallet checks the words control them).
- Upgrades an account in place, checks the keys stored on chain against your words, and sends a test transfer before calling it done.
- Shows all your tokens with logos and USD values, and sends any of them.
- Finds any Starknet token by name, symbol or address, memes included, and flags tokens that are not verified.
- Swaps tokens in the wallet through AVNU. The trade is simulated first, and nothing is signed unless only the token you sell leaves and at least the minimum arrives.
- Connects to Starknet apps. Every request opens in the wallet's own window and shows what you send, what you receive, any allowance, and the fee.
- Rotates keys, rescues an interrupted upgrade, and can return an account to a classical one.
- Reads the chain from two RPC providers and refuses to sign if they disagree.

What it does not do: it protects how your account authorizes transactions. It does not change bridges, Ethereum settlement, other wallets, or the security of other contracts.

Good to know: hybrid transactions cost more gas than ordinary ones. Keep your 24 words offline: anyone with them controls your accounts. Your keys never leave your device.

**Screenshots:** `store/out/images/screenshot-*.png` (1280×800).
**Small promo tile:** `store/out/images/promo-small.png` (440×280).
**Icon:** 128×128 is in the package (`icons/128.png`).

## Privacy practices tab

**Single purpose:** A Starknet wallet that upgrades accounts to hybrid ECDSA + Falcon-512
(post-quantum) signing and signs transactions with them.

**Permission justifications:**
- `storage`: keeps the encrypted wallet, settings, account list and connected sites on the device.
- `alarms`: auto-lock timer, and the periodic check for accounts that need urgent action.
- `favicon`: shows a connected or requesting site's icon from Chrome's own cache, next to its address.
- `activeTab`: when the user opens the wallet, shows whether the site in the current tab is connected.
- `notifications`: tells the user when an account needs urgent action (keys not registered after an upgrade).
- Host permissions (`starknet-mainnet.g.alchemy.com`, `starknet-rpc.publicnode.com`, `api.zan.top`): the default Starknet RPC providers used to read the chain and send transactions.
- Host permission `aether-relayer.onrender.com`: Solana account reads, the token list, blockhash and simulation go to `/v1/rpc`. Vault transactions go to `/v1/relay`. The node URL stays on the server.
- Network request without a host permission: `starknet.impulse.avnu.fi` (AVNU's public token
  API, CORS-enabled) for logos and USD prices of tokens the account holds. Only the token's
  contract address is sent. Token logos are images only, never scripts.
- Network request without a host permission: `starknet.api.avnu.fi` (AVNU's public swap API,
  CORS-enabled), only when the user asks for a swap: returns a quote and the calls to sign. The
  wallet checks those calls and simulates them before showing them to the user. The same host's
  token list answers token searches; only the search text is sent.
- Content scripts on `https://*/*` and localhost: make the wallet available to Starknet websites
  (the standard `window.starknet_*` provider). They do not read or change page content; every
  request goes to the wallet's own approval window.

**Remote code:** No. All code is in the package; the Falcon WebAssembly module is bundled and
its SHA-256 is pinned in the source.

**Data usage** (check these boxes):
- Collected: *Website content*: no. *Personally identifiable information*: no.
  *Financial and payment information*: **yes**. Account addresses and the transactions the user
  signs go to the RPC providers, and a swap sends the account address, tokens and amount to
  AVNU, only to do what the user asked.
  *Authentication information*: the recovery words and password are handled **only locally**
  (encrypted on the device, never transmitted). Declare "Authentication information" if the
  form treats locally handled credentials as handled data; it is not transmitted.
- Certify: not sold to third parties; not used or transferred for purposes unrelated to the
  single purpose; not used for creditworthiness or lending.

**Privacy policy URL:** https://www.aetherbase.xyz/privacy (same text as `store/privacy-policy.md`).

## Distribution tab

Visibility: **Public** to launch, or **Unlisted** (only people with the link) for a quiet first round.

Store item ID: fpdpncdcckpddippjlpgdiefoojmfchf
