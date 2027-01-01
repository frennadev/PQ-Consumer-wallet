# Aetherbase mobile (v1)

Android-first React Native wallet for Solana, three EVM networks (Ethereum, Base, X Layer) and Starknet. It reuses the v0.3.5 Chrome extension's shared Solana vault codec, Falcon-512 kit, Jupiter quote path, `$AETHER` holder tiers, and `https://aether-relayer.onrender.com`.

## What is here

- Create or import a wallet. Secrets are password-wrapped and stored in Expo SecureStore (Android Keystore).
- Home, Market, Send, Receive, Swap, Activity, Explore, Settings.
- One set of recovery words opens every network. X Layer and Starknet run the extension's own engine (`packages/extension/src/background`) through a small `chrome.storage` stand-in in `src/host.ts`; `src/chain/side.ts` is the app's way in. See "Networks" below.
- Solana vault spends are Ed25519 + Falcon-512 and go through the relayer.
- Imported Phantom/Solflare keys stay Ed25519 and pay their own network fee.
- Swap fees follow the live extension: under 0.1% of `$AETHER` supply is 0.8% with 20 sponsored vault transactions a day; 0.1%+ is 0.5% and unlimited; 0.5%+ is free and unlimited. Fees are charged only in SOL, USDC, USDT, PYUSD, CASH, JupUSD, or USDG. A fee-bearing swap between two other tokens hops through SOL in one transaction.
- `src/seeker` only detects Seeker and Saga hardware. Mobile Wallet Adapter and Seed Vault are not wired up yet: the app does not register for `solana-wallet://` links, and Settings does not offer either. Sites connect through the in-app browser (Explore).
- Recovery words, private keys and the import field block screenshots and screen recording (`src/ui/NoScreenshots.tsx`). Android backups are off.
- "Forgot password?" on the unlock screen erases every wallet and all app data from the phone (`src/storage/erase.ts`). It is also how someone deletes their data, which the dApp Store policy asks for.
- The browser loads only https pages, never other apps' links or local files, and marks sites that are not on the curated list.

## Networks

|  | Solana | Ethereum and Base | X Layer | Starknet |
| --- | --- | --- | --- | --- |
| Address | vault | standard EVM, the same one | standard EVM (`m/44'/60'/0'/0/0`) | same as the extension's |
| Signing | Ed25519 + Falcon-512 | one key | one key; the quantum account has no mainnet factory yet | STARK key + Falcon-512, once protected |
| Ready to use | at once | at once | at once | after it is switched on, which costs a little STRK |
| Swaps | Jupiter | Uniswap V3 | the extension's X Layer venues | AVNU |

- Wallets imported from a single private key stay Solana only.
- Every network but Solana is hidden while the app is on Solana's test network.
- Public EVM nodes cannot search by address, so Activity lists what this phone sent on Ethereum, Base and X Layer, not what arrived.
- Market lists the other networks' coins from CoinGecko, GeckoTerminal and AVNU, leaving out coins with little to trade against. Explore is Solana only.
- Ethereum, Base and X Layer share one standard EVM address (`m/44'/60'/0'/0/n`). Coins sent to it on any other EVM network are not shown.
- Ethereum and Base live in `src/chain/evm.ts`, with their nodes, contracts and coins in `evm-coins.ts`. Swaps go through Uniswap V3 only: straight across, through ETH, through USDC, or both, whichever pays most. Approvals are for the exact amount.
- The EVM fee on the review is the most the transaction can cost, Base's charge for space on Ethereum included. If gas has risen past it, the app asks for a new review instead of charging more.
- To add another EVM network, start with `EVM`, `EVM_COINS` and `NETWORKS`; the type checker points to most of the rest.
- Hermes has no WebAssembly. `metro.config.js` points the kit's Falcon at `src/crypto/falcon.ts`, which falls back to `@noble/post-quantum`.
- The seed is handed to the engine in memory on unlock and wiped on lock. It is never written by it.

## Develop

```sh
npm install
npm test -w packages/mobile
npm run typecheck -w packages/mobile
npm run lint -w packages/mobile
npm run bundle -w packages/mobile
```

## Release APK (Solana dApp Store)

The store refuses debug builds and debug-signed APKs. Release builds use the Aetherbase upload key when `~/.gradle/gradle.properties` on the build machine names it (see `plugins/release-signing.js`). Without it they fall back to the debug key, which is fine for sideloading only.

```sh
cd packages/mobile
npx expo prebuild --platform android
cd android
./gradlew app:assembleRelease
apksigner verify --print-certs app/build/outputs/apk/release/app-release.apk
```

Raise `versionCode` in `app.json` for every store update, and sign every update with the same key. The listing kit is in `store/seeker/`.

## Debug APK

This Cloud VM has no Android SDK. Build the APK on a machine with Android Studio / SDK 35:

```sh
cd packages/mobile
npx expo prebuild --platform android
cd android
./gradlew assembleDebug
```

The APK is `packages/mobile/android/app/build/outputs/apk/debug/app-debug.apk`. Sideload it onto the Android 15 emulator:

```sh
adb install -r packages/mobile/android/app/build/outputs/apk/debug/app-debug.apk
```

Or run `npx expo run:android` from `packages/mobile` with an emulator already open.

`expo start` rewrites `tsconfig.json`. Set `EXPO_NO_TYPESCRIPT_SETUP=1` to leave it alone.

How the app should look and move is in [DESIGN.md](DESIGN.md).
