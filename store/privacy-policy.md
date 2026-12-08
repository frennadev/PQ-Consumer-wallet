# AetherBase privacy policy

Last updated: December 8, 2026

AetherBase is a browser extension wallet for Starknet. It has no servers and no accounts with us.
We (the developers) receive no data from it.

## What stays on your device

- **Your 24 recovery words and the keys derived from them.** They are encrypted with your
  password (scrypt + AES-GCM) and stored in the extension's own IndexedDB. They are never sent
  anywhere. While the wallet is unlocked, the decrypted words are held in the extension's
  session storage, which the browser clears when it closes.
- **Your settings, account list and the websites you allowed to connect.** Stored in the
  extension's local storage.

## What leaves your device, and to whom

- **Starknet RPC providers.** To show balances and send transactions the extension sends
  requests to Starknet RPC providers: by default `api.zan.top` and `starknet-rpc.publicnode.com`,
  or the providers you set in Settings. These requests contain your account addresses, the
  transactions you sign and their signatures (all of which are public on Starknet anyway), and
  your IP address. The providers' own privacy policies apply to them. About once a minute, even
  while the wallet is locked or closed, the extension also asks them about each of your accounts
  (a safety check that warns you if an upgraded account ever needs its keys registered).
- **Token logos and prices (mainnet).** For tokens other than STRK and ETH that your account
  holds, the extension asks AVNU's public token API (`starknet.impulse.avnu.fi`) for the token's
  logo and USD price. The request contains only the token's contract address and your IP
  address, never your account address. Logos are then loaded from the image address that API gives (often the token's own website), which sees your IP address.
  STRK and ETH prices are read on-chain from the Pragma oracle through the RPC providers.
- **Websites you connect.** A website you approve can see your account address and request
  signatures. Every transaction or message to sign is shown to you in the wallet's own window
  first, and nothing is signed without your approval.
- **Links you click.** Links to the Voyager block explorer open in a normal browser tab.

## What we do not do

No analytics, no telemetry, no advertising, no tracking, no crash reports, no sale or transfer
of data to anyone. The extension does not read the pages you visit; its content script only
makes the wallet available to websites that ask for a Starknet wallet.

## Notifications

The extension can show a system notification when one of your accounts needs urgent action (an
upgraded account whose keys are not registered). It is generated locally.

## Contact

Questions: open an issue at https://github.com/frennadev/PQ-Consumer-wallet/issues.
