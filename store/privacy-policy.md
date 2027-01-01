# AetherBase privacy policy

Last updated: January 1, 2027

AetherBase is a non-custodial browser extension wallet for Solana and Starknet. There are no accounts
with us, and your keys never reach us. We run one server, the relayer, which some features send
requests to. What it receives is listed below.

## What stays on your device

- **Your 24 recovery words and the keys derived from them.** They are encrypted with your
  password (scrypt + AES-GCM) and stored in the extension's own IndexedDB. They are never sent
  anywhere. While the wallet is unlocked, the decrypted words are held in the extension's
  session storage, which the browser clears when it closes.
- **Your settings, account list and the websites you allowed to connect.** Stored in the
  extension's local storage.

## What our relayer receives

The relayer (`aether-relayer.onrender.com`) is our own server, hosted on Render. It receives your IP
address with every request, as any server does, and holds it in memory to limit how often it can be
called.

- **Solana.** On Solana mainnet the extension reads balances and activity, looks up .sol names and
  sends transactions through the relayer. These requests contain your Solana addresses and the
  transactions you sign, all of which are public on Solana anyway. The relayer passes them to a
  Solana RPC provider and pays the network fee on vault transactions. If it does not answer, your
  activity is read from a public Solana RPC host instead.
- **Starknet.** On Starknet mainnet the extension reads balances and activity and sends
  transactions through the relayer (`/starknet/rpc`). These requests contain your Starknet
  addresses and the transactions you sign, all of which are public on Starknet anyway. The
  relayer passes them to a Starknet RPC provider. The provider URL and API key stay on the
  server. You can add another Starknet RPC URL in Settings.
- **$AETHER holder tiers.** Your swap fee, and how many Solana network fees the relayer pays for you
  each day, depend on how much $AETHER your wallet holds. To show the relayer which accounts are yours,
  each of your Solana addresses (up to 32: your vaults, the keys that control them, and an imported
  wallet while the extension is unlocked) signs a short message that expires after 10 minutes. The
  extension sends these addresses and signatures to the relayer when it shows your tier, when it quotes
  a swap and with each vault transaction. The relayer then reads their $AETHER balances from the chain.
  This tells the relayer that those addresses belong to one wallet. The signatures cannot move funds.
- **Sponsored Starknet transactions.** If you choose to have a Starknet network fee paid for you, the
  transaction goes through the relayer to AVNU's paymaster (`starknet.paymaster.avnu.fi`).
- **The key check on our website.** When you check an address at `aetherbase.xyz/checker`, that address
  is sent to the relayer. It reads the chain through a Solana RPC provider, gets token names and
  prices from Jupiter, and holds the result in memory so that a repeat check within a minute is
  quick. The address is also in the page's link, so anyone you share the link with can see it.

The relayer has no database and writes nothing to disk. Rate limits, recent key-check results and a
count of each address's sponsored transactions today are held in memory only, and are gone when it
restarts. The count starts again every day at 00:00 UTC. It never receives your recovery words,
password or keys. You can set a different relayer in the extension's settings.

## What else leaves your device, and to whom

- **Starknet RPC.** On mainnet, balances and transactions go through our relayer by default (see
  above). If you add other Starknet RPC URLs in Settings, the extension also sends requests to
  those hosts. These requests contain your account addresses, the transactions you sign and their
  signatures (all of which are public on Starknet anyway), and your IP address. About once a
  minute, even while the wallet is locked or closed, the extension also asks about each of your
  accounts (a safety check that warns you if an upgraded account ever needs its keys registered).
- **Token holdings.** To list the tokens an account holds, the wallet can ask Voyager
  (`public-api.voyager.online` on mainnet, `public-sepolia-api.voyager.online` on Sepolia) for that
  account's token balances. The request contains the account address and an API key, and Voyager
  sees your IP address. The balances shown are then read from the RPC providers, not from Voyager.
  When that request is unavailable, the wallet looks through recent transfers on the RPC
  providers instead.
- **Token logos and prices (mainnet).** For tokens other than STRK and ETH that your account
  holds, the extension asks AVNU's public token API (`starknet.impulse.avnu.fi`) for the token's
  logo and USD price. The request contains only the token's contract address and your IP
  address, never your account address. Logos are then loaded from the image address that API gives (often the token's own website), which sees your IP address.
  STRK and ETH prices are read on-chain from the Pragma oracle through the RPC providers.
- **Swaps.** A swap asks AVNU's public swap API (`starknet.api.avnu.fi` on mainnet,
  `sepolia.api.avnu.fi` on Sepolia) for a quote and for the calls to sign. The request contains
  the tokens, the amount, your account address and your IP address. No API key is sent, and this
  wallet adds no integrator fee. The signed transaction then goes to the RPC providers, like any
  other send.
- **Finding tokens (mainnet).** When you search for a token to buy, the wallet asks AVNU's public
  token list (`starknet.api.avnu.fi`) for matches. The request contains only what you typed and
  your IP address, never your account address. The token you pick is then read from its own
  contract through the RPC providers.
- **Solana swaps, prices and charts.** The extension asks Jupiter (`lite-api.jup.ag`) for swap quotes,
  token names and prices. A swap request contains the tokens, the amount, your Solana address and your
  IP address; a price request contains only token addresses and your IP address. Price charts come from
  GeckoTerminal (`api.geckoterminal.com`), which sees the token's address and your IP address.
- **Solana test networks.** If you switch Solana to Devnet or Edgenet, the extension talks to Solana's
  own test nodes (`api.devnet.solana.com`, `edgenet.solana.com`) directly, not through the relayer, to
  read your test balance and history, ask for test SOL and send test transfers. These requests contain
  your test address and your IP address.
- **Websites you connect.** A website you approve can see the account you chose to share and can
  request signatures. Every transaction or message to sign is shown to you in the wallet's own window
  first, and nothing is signed without your approval.
- **Links you click.** Links to block explorers (Voyager, Solana Explorer, Solscan) open in a
  normal browser tab.

## What we do not do

No analytics, no telemetry, no advertising, no tracking, no crash reports, no sale or transfer
of data to anyone. The extension does not collect anything from the pages you visit. Its page
script makes the wallet available to websites that ask for a Solana or Starknet wallet, and answers a
few of a site's own transaction requests that a vault needs handled differently, for example on
Jupiter and Raydium.

## Notifications

The extension can show a system notification when one of your accounts needs urgent action (an
upgraded account whose keys are not registered). It is generated locally.

## Contact

Questions: message us on X at https://x.com/Aether_base.
