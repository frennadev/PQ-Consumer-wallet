# Solana dApp Store listing: Aetherbase (Android)

Everything to paste into the Publisher Portal (https://publish.solanamobile.com), plus what is still open.

## App details

| Field | Value |
| --- | --- |
| Package name | `com.aetherbase.wallet` (must match the APK exactly, cannot change later) |
| App name (max 25) | Aetherbase |
| Short description (max 50) | Quantum-safe wallet: two keys sign every spend |
| Category | Finance / Wallet |
| Developer website | https://www.aetherbase.xyz |
| Privacy policy | https://www.aetherbase.xyz/privacy (needs a section for the phone app, see "Open items") |
| Terms of service | https://www.aetherbase.xyz/terms (page does not exist yet, see "Open items") |
| App icon | `icon-512.png` (512 x 512, no transparency) |
| Banner | `banner-1200x600.png` (1200 x 600) |
| Screenshots | 4 to 8, portrait 9:16, all the same size, at least 1080 px wide, max 3 MB each (see "Open items") |

## Long description

Aetherbase is a Solana wallet built for the day quantum computers can break today's signatures.

Your Solana money sits in a vault that needs two signatures to move: a normal Ed25519 key and a Falcon-512 post-quantum key. One key on its own can never spend, so a future attacker who breaks Ed25519 still cannot take your coins.

- Hold, send, receive and swap SOL and Solana tokens. Swaps route through Jupiter.
- The Aetherbase relayer pays the network fee for vault transactions: 20 a day, or unlimited for $AETHER holders.
- The same recovery words also open Ethereum, Base, X Layer and Starknet.
- Move USDC and SOL between Solana and Starknet with the built-in bridge.
- Check every transaction before you sign: what leaves, what arrives, and the fee.
- Browse Solana apps in the built-in browser. Sites on Aetherbase's list are marked, and every connection and signature asks you first.
- Fingerprint unlock, auto-lock, and screenshots blocked wherever your recovery words or key are shown.

Aetherbase never sees your keys. They are encrypted with your password and kept in Android's secure storage on this phone. Forget the password and you can erase the app and restore from your 24 recovery words.

Swap fee: 0.8% on Solana swaps, 0.5% for wallets holding at least 0.1% of the $AETHER supply, and no fee from 0.5%. The fee is shown before you sign.

## What's New (first release)

First release of Aetherbase for Android: a two-key, quantum-safe Solana vault, plus Ethereum, Base, X Layer and Starknet from the same recovery words.

## Testing notes for the reviewer

- Create a new wallet, or import one from 12 or 24 recovery words.
- Sending or swapping from the Solana vault needs a one-time vault setup, which the app walks you through. The relayer pays its network fee.
- Mobile Wallet Adapter is not in this release. Sites connect through the in-app browser (Explore tab).
- "Forgot password?" on the unlock screen erases all app data from the phone.

## Open items before submitting

1. **Release signing key.** The store refuses the debug key, and every later update must use the same key. Make it once, back it up (keystore file and both passwords) somewhere safe outside the repo, and point `~/.gradle/gradle.properties` at it (see `packages/mobile/plugins/release-signing.js`). Then rebuild with `./gradlew app:assembleRelease` and check with `apksigner verify --print-certs`.
2. **Privacy policy.** https://www.aetherbase.xyz/privacy covers only the Chrome extension. Add the phone app: the camera is used only to scan QR codes, biometrics stay on the phone, secrets stay in Android secure storage, the app talks to the relayer, public RPC nodes and price services (Jupiter, CoinGecko, GeckoTerminal, AVNU, Layerswap, Hyperlane), and there is no analytics or tracking.
3. **Terms of service.** https://www.aetherbase.xyz/terms returns 404. The portal checks every link, so this must be live first.
4. **Screenshots.** Take 4 to 8 on a funded test wallet, for example Home, Send review, Swap, Receive and Activity. The recovery-words screen blocks screenshots on purpose, so it cannot be one of them. Use the emulator or a phone at 1080 x 2400 or similar; all must be the same size.
5. **Publisher account.** Sign up on the portal, finish KYC/KYB, and connect a publisher wallet that holds a little SOL. Use a wallet made only for publishing and keep it safe: losing it blocks future updates. Saving the app details mints the App NFT; each release is recorded on chain.
6. **versionCode.** `app.json` has versionCode 1. Raise it for every update.

Review takes about 3 to 4 business days for a new app (1 to 2 for updates). Results come from publishersupport@dappstore.solanamobile.com.
