# Aetherbase mobile (v1)

Android-first React Native wallet for Solana, X Layer (EVM) and Starknet. It reuses the v0.3.5 Chrome extension's shared Solana vault codec, Falcon-512 kit, Jupiter quote path, `$AETHER` holder tiers, and `https://aether-relayer.onrender.com`.

## What is here

- Create or import a wallet. Secrets are password-wrapped and stored in Expo SecureStore (Android Keystore).
- Home, Market, Send, Receive, Swap, Activity, Explore, Settings.
- One set of recovery words opens all three networks. X Layer and Starknet run the extension's own engine (`packages/extension/src/background`) through a small `chrome.storage` stand-in in `src/host.ts`; `src/chain/side.ts` is the app's way in. See "Networks" below.
- Solana vault spends are Ed25519 + Falcon-512 and go through the relayer.
- Imported Phantom/Solflare keys stay Ed25519 and pay their own network fee.
- Swap fees follow the live extension: under 0.1% of `$AETHER` supply is 0.8% with 20 sponsored vault transactions a day; 0.1%+ is 0.5% and unlimited; 0.5%+ is free and unlimited. Fees are charged only in SOL, USDC, USDT, PYUSD, CASH, JupUSD, or USDG. A fee-bearing swap between two other tokens hops through SOL in one transaction.
- Mobile Wallet Adapter 2.0 (`solana-wallet://`) and Seed Vault detection live in `src/seeker`. Seeker and Saga report ready; emulators and standard Android degrade cleanly.

## Networks

| | Solana | X Layer | Starknet |
| --- | --- | --- | --- |
| Address | vault | standard EVM (`m/44'/60'/0'/0/0`) | same as the extension's |
| Signing | Ed25519 + Falcon-512 | one key; the quantum account has no mainnet factory yet | STARK key + Falcon-512, once protected |
| Ready to use | at once | at once | after it is switched on, which costs a little STRK |
| Swaps | Jupiter | the extension's X Layer venues | AVNU |

- Wallets imported from a single private key stay Solana only.
- X Layer and Starknet are hidden while the app is on Solana's test network.
- X Layer's public nodes cannot search by address, so Activity lists what this phone sent there, not what arrived.
- Market lists X Layer and Starknet coins from GeckoTerminal, CoinGecko and AVNU, leaving out coins with little to trade against. Explore is Solana only.
- X Layer is the only EVM network. The address is a standard EVM one, but coins sent to it on Ethereum or elsewhere are not shown.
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
