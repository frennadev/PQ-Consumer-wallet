# Fiat on-ramp, session keys, mobile

Status: research and design, Dec 11, 2026. No code changed. Nobody was contacted. Web sources were
accessed 2026-12-11 unless another date is given. "API GET" means a read-only request to a
provider's public, keyless list endpoint.

## Summary

- **On-ramp: start with Ramp Network.**
  - It is the only provider found that sells all three Starknet assets: STRK, ETH and native USDC.
  - It works as a plain hosted link with a public key and no URL signing, so no backend is
    needed. The wallet opens it in a new tab, and nothing remote runs in the extension.
  - MoonPay is a second option: STRK only, not in the US or Canada, and it needs a backend to sign
    URLs that carry the address.
- **Session keys: not now.**
  - Every Starknet session-key design uses plain STARK ECDSA session keys. During a session the
    account is not post-quantum.
  - Sessions also need either SNIP-9 (class v2) or custom `__validate__` logic, and the draft
    session SNIP rejects signatures that are not 2 or 4 felts.
  - Revisit after class v2 and the audit.
- **Mobile: plan for a React Native app later.**
  - It would reuse the TypeScript kit and wrap the same PQClean Falcon C code as a native module.
  - Chrome on Android still has no extensions.
  - Prerequisites: a legal entity with an Apple organization account, a Play developer account,
    and the audit.

## 1. Fiat on-ramp

### Providers

| Provider | STRK | ETH (Starknet) | USDC (Starknet) | Integration | Backend needed? | Source |
| --- | --- | --- | --- | --- | --- | --- |
| **Ramp Network** | Yes | Yes | Yes (native `0x0330…35fb`) | Hosted page: `https://app.ramp.network?hostApiKey=…&hostAppName=…&enabledCryptoAssets=…`. The API key in the URL is public ("completely safe", Ramp docs). | **No** | API GET https://api.ramp.network/api/host-api/assets (`STARKNET_STRK`, `STARKNET_ETH`, `STARKNET_USDC`, all enabled; prices updated 2026-12-10); https://docs.rampnetwork.com/web/quick-start-hosted |
| MoonPay | Yes (`strk_strk`) | No | No | Hosted URL with a publishable key. **A signature (HMAC with the secret key) is mandatory when the URL carries a wallet address.** | Yes, to prefill the address | API GET https://api.moonpay.com/v3/currencies (`notAllowedCountries: ["CA","US"]` for STRK); https://dev.moonpay.com/docs/on-ramp-enhance-security-using-signed-urls |
| Transak | Not in its public list | — | — | Query-parameter URLs were retired. The widget URL must be created server-side; it is single-use and lasts 5 minutes. | Yes | API GET of the public crypto list (140 assets, no Starknet); https://docs.transak.com/guides/migration-to-api-based-transak-widget-url. Braavos lists Transak, so it may be partner-specific (unconfirmed). |
| Banxa | Historically ETH on Starknet; STRK and USDC unconfirmed | | | Referral URL on a partner subdomain (`coinType`, `blockchain`, `walletAddress`) | No for basic links | https://docs.banxa.com/products/hosted-checkout/docs/referral-integration/supported-parameters; Braavos guide 2023-07 |
| Alchemy Pay | Unconfirmed | Unconfirmed | Yes (reported 2026-02-04) | Partner docs | Unconfirmed | https://www.cryptowisser.com/news/usdc-on-starknet-is-now-live-on-alchemy-pays-on-ramp/ |
| Onramper (aggregator) | Through its providers | | | URL signed server-side (Ed25519) when sensitive parameters are present | Yes | https://docs.onramper.com/docs/widget-sign-a-url-v2 |
| Coinbase Onramp | Probably not on Starknet | | | Session token created server-side (required since 2025-07-31) | Yes | https://docs.cdp.coinbase.com/onramp-&-offramp/secure-init-migration |
| Stripe, Mercuryo | **No Starknet** | | | | | https://docs.stripe.com/stablecoins/availability; API GET https://api.mercuryo.io/v1.6/lib/currencies |

What the other Starknet wallets use:
- Argent X (now Ready X): Ramp, Banxa and Topper
  (https://argent.xyz/learn/how-to-fund-your-argent-x-starknet-wallet, older page).
- Braavos: Banxa, Transak and Ramp (https://braavos.app/deposit-crypto/, undated).

### Fees, KYC and countries

| | Ramp | MoonPay |
| --- | --- | --- |
| Fees | 0.99%–3.9%, minimum €2.49 (from the asset API) | 4.5% by card, minimum $3.99 / €3.99 (https://support.moonpay.com/customers/docs/moonpay-fees) |
| Limits | €6 to €15,000 per purchase | $20 minimum (partner FAQ) |
| KYC | ID above €250 outside the US, and always in the US; source of funds above €20,000 (https://support.ramp.network/en/articles/441-what-are-the-kyc-limit-requirements-on-ramp-network) | Handled by MoonPay |
| Countries | **Not Nigeria.** UK and EU fine. Not in these US states: LA, MN, NV, NJ, NY, PA, VT, WA (https://support.rampnetwork.com/en/articles/433-what-countries-do-you-support) | STRK not in the US or Canada. Nigeria unclear: the API says buying is allowed, but MoonPay said service ended 2024-06-21 |
| Business sign-up | Form on the API-keys page, or partner@ramp.network | Self-serve dashboard, then KYB (minutes to days) |

The provider runs KYC on its own site. We never see or store identity documents.

### Recommendation and engineering steps

**Ramp first, as a link opened in a new tab.**

1. Add a "Buy" button on the home screen and the receive screen. Mainnet build only; on Sepolia show
   the faucet.
2. Build the URL in the service worker:
   - `hostApiKey` (public, in the build config)
   - `hostAppName=AetherBase`
   - `enabledCryptoAssets=STARKNET_STRK,STARKNET_USDC,STARKNET_ETH`
   - `defaultAsset=STARKNET_STRK`
   - the selected account's address, using Ramp's current parameter name (check it against
     https://docs.ramp.network/configuration at build time, since `userAddress` and `swapAsset` are
     deprecated)
3. Open it with `chrome.tabs.create({ url })`.
   - No new permission, host permission or CSP change is needed: the page runs outside the
     extension.
   - Do **not** iframe it, even though Chrome's policy allows iframes. A tab keeps review simple
     and our no-remote-code rule intact.
4. Before opening, show one screen:
   - "You'll buy on Ramp's website. Ramp checks your ID and charges a fee."
   - The receive address, with a copy button.
   - "Buy STRK first: you need STRK to pay fees. Paying fees in USDC needs the account update
     (coming)." See `gasless.md`.
5. Watch the balance as today: the 15 s refresh picks the funds up.
6. Privacy:
   - Update `store/privacy-policy.md` and the listing's data-use answers: the account address goes
     to Ramp when the user clicks Buy.
   - If we take a referral fee, Chrome's affiliate policy requires disclosure in the listing and the
     UI, and a user action before each affiliate link
     (https://developer.chrome.com/docs/webstore/program-policies/policies).

Effort: 1–2 days, after the API key arrives.

**MoonPay second (optional).**
- Add it only if a backend exists for other reasons (sponsored gas, `gasless.md`). It would sign
  URLs.
- Without a backend, MoonPay opens with no address, and the user must paste it. That leads to
  mistakes; do not ship it that way.

## 2. Session keys

### How they work on Starknet

| Design | How | Needs SNIP-9? | Session key type |
| --- | --- | --- | --- |
| Argent / Ready (argent-contracts-starknet `docs/sessions.md`, repo pushed 2025-11-07) | The owner **and guardian** sign an off-chain SNIP-12 session (expiry, Merkle root of allowed calls, session key). Transactions carry a `'session-token'` prefix. Checked in `__validate__` **and** in outside execution. Works only on accounts with a guardian. | No (works in `__validate__` too) | STARK ECDSA |
| Cartridge Controller (controller-cairo `docs/sessions.md`, 2026-02-10) | Argent's design plus on-chain `register_session`; policies cover calls and typed data | Used with its own `execute_from_outside_v3` | STARK ECDSA |
| Braavos (blog 2024-11-27, braavos-account-cairo `src/sessions/`) | `session_execute(_v2)`; gas-sponsored sessions; spending and gas limits; revocation | Sponsored mode is SNIP-9 style | STARK ECDSA |
| Draft session SNIP (SNIPs `snip-x.md`, merged 2026-03-03; PR #180 to number it SNIP-41, open since 2026-11-11) | The owner registers keys **on chain** (`add_or_update_session_key`, `revoke_session_key`). Blocks admin selectors and self-calls. Requires SNIP-5, 6, 9, 12. | Yes | STARK ECDSA, 4-felt signature. **"Signature lengths other than 2 or 4 MUST be rejected"**, which our 62-felt owner signature breaks |
| OpenZeppelin | SRC9 only; no session component found | — | — |

### What this means for us

- **Security.** A session key is a plain ECDSA key. A quantum attacker who forges it can do
  anything the session allows until it expires. For a post-quantum wallet that is a visible
  downgrade. Limit sessions to:
  - short expiry (hours);
  - an allowlist of contracts and selectors;
  - spending caps;
  - never self-calls or the guard.
- **Alternative.** A *Falcon* session key gives no gas saving, because Falcon is the expensive
  part. It only helps UX by not prompting for each action.
- **What the contract would need.** This means class v3, or v2 if decided before the audit:
  1. A `'session-token'` branch in `__validate__` and `is_valid_signature`. Owner signatures keep
     the 62-felt path.
  2. On-chain registration through an owner-signed self-call, so Falcon is paid once, not per
     transaction.
  3. Storage for keys, expiry, allowed calls and caps, plus revocation.
  4. Refusal of admin selectors and self-calls.
  5. An SRC-5 ID.
  6. SNIP-9 V2 if sessions should be sponsored.
- **What the extension would need.**
  - Session creation and revocation screens.
  - A list of active sessions.
  - Dapp API support. Starknet dapps use `@argent/x-sessions`, which is Argent-specific; the
    session SNIP is not final.

**Recommendation: do not build session keys now.** Wait for:
1. class v2 and the audit;
2. a final session SNIP that allows non-2/4-felt owner signatures. Comment on PR #180 then,
   through a founder.
3. dapps asking for it.

If the founders want sessions before then, scope them to one use case (for example a game) with
hard caps.

## 3. Mobile

### Options

| Option | Status (sources) | Fit |
| --- | --- | --- |
| Chrome for Android with our extension | No official extension support. A desktop-style Android build exists (Android Authority, 2025-06); still "not officially enabled" (2026-02). Kiwi Browser shut down in 2025. | Not possible |
| Edge for Android | Curated extension list only (v134, 2025-03) | Not possible for us |
| Safari Web Extension (iOS) | Shipped inside an App Store app, with app review (https://developer.apple.com/safari/extensions/submission). Wallets do this (Solana Mobile proof of concept). | Possible later. Reuses much of the extension code; Safari-only. |
| **React Native app** with an in-app dapp browser that injects `window.starknet_*` | How Ready X and Braavos mobile work. Starknetkit deep-links to them (`ready://`; `https://link.braavos.app/dapp/<host>`). | **Recommended path** |
| WalletConnect / Reown, `starknet` namespace | Methods `starknet_requestAddInvokeTransaction` and `starknet_signTypedData`. Reown: "still under review" (https://docs.reown.com/advanced/multichain/rpc-reference/starknet-rpc). Starknetkit 3.4.3 has it only in its Ready connector. | Add later; dapps would need a connector for us |
| Web preview (Render) | Exists, but runs keys in a normal web page (`docs/project-log.md`) | Not for real funds |

### React Native: what it takes

- **Kit.** `packages/kit` is browser-safe TypeScript (no Node built-ins), so most of it runs as is.
  starknet.js runs on React Native.
- **Falcon.** Do not rely on WebAssembly in Hermes: support is reported but unconfirmed, and React
  Native 0.84 made Hermes V1 the default on 2026-02-11. Instead, wrap the **same pinned PQClean
  `falcon-512/clean` C code** in a JSI/Nitro native module. Then:
  - run the existing vectors (`packages/kit/test/fixtures/vectors-v0.1.json`) and the independent
    deriver on device builds;
  - measure keygen and signing time on a low-end phone.
- **Key storage.**
  - iOS Secure Enclave and Android StrongBox only do P-256, AES and similar; they cannot hold
    STARK or Falcon keys.
  - Store the seed encrypted with an AES key that lives in the Keychain or Keystore, behind
    biometrics, and derive keys in memory per signature
    (https://developer.android.com/privacy-and-security/keystore).
- **Dapps.** In-app browser with an injected provider, plus the same approval screens and policy
  (`policy.ts`, `checkBeforeSigning`).
- **On-ramp.** Open Ramp in the system browser or Custom Tabs / SFSafariViewController, not a
  WebView. Coinbase says its widget does not work in WebViews; Ramp likely behaves the same.
- **Store rules.**
  - Apple 3.1.5(i): wallet apps must come from developers "enrolled as an organization"
    (https://developer.apple.com/app-store/review/guidelines/).
  - Google Play's "Cryptocurrency Exchanges and Software Wallets" policy (change log 2026-10)
    needs a Financial Features declaration. Non-custodial wallets can declare themselves as such
    and were said to be out of scope of the licence rule (2025-08)
    (https://support.google.com/googleplay/android-developer/answer/16329703).

Effort, rough: 6–10 weeks for a first app (onboarding, import, upgrade, send, receive, dapp browser),
plus a separate audit of the mobile key storage.

**Recommendation:** start mobile after the extension audit and class v2. In the meantime, do the
prerequisites that take calendar time: the legal entity, D-U-N-S, the Apple organization account
and the Play account.

## 4. What needs the founders

| Item | Type |
| --- | --- |
| Ramp partner sign-up (KYB of the company) to get a `hostApiKey`; decide on a referral fee and its disclosure | Accounts, legal, money (income) |
| Approve the privacy policy change (address sent to Ramp on Buy) | Legal |
| MoonPay only if a backend exists; KYB at dashboard.moonpay.com | Accounts, legal |
| Session keys: confirm "not now", or pick one use case with caps | Decision |
| Mobile: legal entity, D-U-N-S, Apple Developer organization account ($99/year), Google Play developer account, Play Financial Features declaration | Accounts, legal, money |
| Mobile timing (after the audit is recommended) and budget for its own security review | Decision, money |
