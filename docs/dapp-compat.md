# Dapp compatibility

How AetherBase works with the Starknet dapps people use, what was fixed in the extension, and
what dapp teams need to change. Re-run the live discovery check with `node e2e/dapp-listing.mjs`
after `npm run build:mainnet -w packages/extension`.

## Live matrix (2026-12-11)

Setup: AetherBase 0.1.4 mainnet build (`dist-mainnet`, branch `feat/dapp-compat`), loaded unpacked
in Playwright 1.49.1 Chromium 131 (headless, persistent profile). A throwaway wallet was created
through the wallet's own UI from words the wallet generated. The words stayed in memory and were
never written down. The account has no funds and is not deployed.

Connecting needs a hybrid account, and an unfunded account cannot be upgraded. So after checking
that the real (undeployed) state opens the connect approval with Connect disabled, the test
profile marked the account `hybrid` in its local storage. This changed nothing on chain and was
done only in the test profile. Every signing request was rejected. Nothing was signed or sent.

| Dapp | Listed in connect dialog | Connect approval opens | Dapp shows address after approving | Read-only works | Transaction reaches our approval | Result |
|------|------|------|------|------|------|------|
| Ekubo (ekubo.org) | Yes, "AetherBase · Installed" | Yes | Yes (`0x0538…6144`) | Yes: balance 0 shown, quotes load | Yes, see note 1; rejected (code 113) | Works |
| Vesu (vesu.xyz) | Yes | Yes | Yes; reconnects silently after a reload | Yes: portfolio 0 | Invoke and typed-data sign: yes, see note 1; both rejected | Works |
| Endur (app.endur.fi) | Yes, first in the list | Yes | Yes | Yes: staking balances 0 | Yes, see note 1; rejected | Works. Private mode is refused: Endur allows only Ready, Xverse and Bramble (dapp allowlist) |
| AVNU (app.avnu.fi) | Not checked | – | – | – | – | **Not checked.** The site answers 403 "This request was blocked" to the automated browser. We did not try to get around the block. Needs a manual check in a normal browser |
| Paradex (app.paradex.trade) | **No**: Log in → More → Starknet wallet shows a fixed list (Ready, Braavos, Keplr, Xverse, Ready mobile) | – | – | – | – | Blocked by the dapp: fixed wallet list, see guidance |
| Nostra (app.nostra.finance) | – | – | – | – | – | Site offline: "Nostra remains paused" since 2026-09 |
| JediSwap (app.jediswap.xyz, jediswap.xyz) | – | – | – | – | – | Site gone: the domain does not resolve |

Note 1: with no balance, the dapps' own Swap, Stake and Borrow buttons stay disabled ("Insufficient
ETH balance"). So the transaction step was driven from the dapp's own page, through the same
connected provider the dapp uses: `wallet_addInvokeTransaction` for `STRK.approve(self, 0)`, and
on Vesu also `wallet_signTypedData` with a SNIP-12 message. Each time the approval window opened
for the right site and account. "Sign and send" stayed disabled because fee estimation fails for
an undeployed account. Reject returned code 113 to the page. A fully dapp-initiated transaction
needs a funded hybrid account, and that was not done (no mainnet transactions).

Also observed:
- Ekubo, Vesu and Endur already listed AetherBase with the `origin/main` build, so their discovery
  path does not depend on the fixes below. Each shows AetherBase once (no duplicate entry from the
  new Wallet Standard registration).
- Locking the wallet sends `accountsChanged([])`. Endur drops the address. Vesu keeps showing it
  until reload. That is a small Vesu-side issue: its next request prompts to unlock anyway.
- Endur's Disconnect does not call the wallet, so the site's permission stays until it is removed
  in AetherBase. Expected per the spec.

Screenshots (downscaled) are in `docs/dapp-compat/`: `ekubo-04-wallet-list.jpg`,
`ekubo-05-connect-approval.jpg`, `ekubo-06-connected.jpg`, `ekubo-08-invoke-approval.jpg`,
`vesu-02-wallet-list.jpg`, `vesu-04-connected.jpg`, `vesu-05-invoke-approval.jpg`,
`vesu-06-sign-approval.jpg`, `endur-02-wallet-list.jpg`, `endur-04-connected.jpg`,
`endur-05-private-mode.jpg`, `endur-07-invoke-approval.jpg`, `paradex-06-starknet-wallets.jpg`,
`avnu-01-landing.jpg`, `nostra-01-landing.jpg`. In headless Chromium the approval window opens at
page size, not at the 400 px popup size.

## Discovery: libraries checked

| Library | How it finds wallets | AetherBase before | After this branch | Checked by |
|---------|----------------------|-------------------|-------------------|------------|
| get-starknet-core v4 (4.0.8), used by starknetkit | scans `window.starknet*` for `id, name, version, icon, request, on, off` | found | found | `test/provider.test.ts` (real library) |
| starknetkit 3.4.3 | shows only the connectors the dapp passes (default: Ready, Braavos, …); an installed wallet appears only if the dapp adds `new InjectedConnector({ options: { id: "pqvault" } })` | dapp-dependent | dapp-dependent | source read |
| @starknet-react/core 5.0.3 `useInjectedConnectors` | scans `window.starknet*` and requires the legacy members `isConnected, provider, enable, isPreauthorized` too | **not listed** | listed | `test/provider.test.ts` (key list copied from 5.0.3) |
| @starknet-react/core `injected({ id: "pqvault" })` | reads `window.starknet_pqvault`, then uses the request API | works | works | source read |
| get-starknet v5+ / get-starknet-core 6.1.0 discovery | Wallet Standard (`wallet-standard:app-ready` / `register-wallet`), plus a wrapper around injected wallets; when two share a name, the wallet's own Standard registration wins | via wrapper only | own Standard registration | `test/provider.test.ts` (`isStarknetWallet` from wallet-standard 6.0.6) |
| starknet.js 10.8 `WalletAccount` (injected) and `WalletAccountV5` (Wallet Standard) | `wallet_requestAccounts`, `wallet_addInvokeTransaction` with `{calls:[{contract_address, entry_point, calldata}]}`, `wallet_signTypedData`, events | V5: wrapper only | both | `test/provider.test.ts` |

## Fixes in the extension (branch `feat/dapp-compat`)

- `src/inpage.ts`
  - **Wallet Standard registration.** Name `AetherBase` (`AetherBase (Sepolia)` on the Sepolia
    build), the same name as the injected object, so get-starknet removes the duplicate. Version
    `1.0.0`, the AetherBase icon, `chains: ["starknet:<this build's chain id>"]` only, `accounts`
    (address, chain, empty public key: the hybrid key is not one curve point), and the features
    `standard:connect` (`silent` maps to `silent_mode`), `standard:disconnect` (forgets the account
    on this page, as other Starknet wallets do), `standard:events` (`change`), and
    `starknet:walletApi` (`id: "pqvault"`, `walletVersion`, `request`). It registers both ways:
    for apps already listening, and for apps that load later.
  - **Legacy members**: `enable()`, `isPreauthorized()`, `isConnected`, `selectedAddress`,
    `chainId`, plus `provider` and `account` (both left undefined).
    starknet-react's `useInjectedConnectors` does not list a wallet that lacks any of them. They
    only wrap the request API. We do not expose a starknet.js `Account`, because that would mean
    shipping starknet.js into every page.
  - `version` reports the real extension version (it said `0.1.0`). A malformed request is
    refused with code 114.
  - One account state per page feeds both the injected events and the Standard `change` events.
    An `accountsChanged` event does not connect a page that never connected.
- `src/background/dapp.ts`
  - `wallet_switchStarknetChain` accepts the chain id as hex, decimal or short string (`SN_MAIN`).
    Anything else gets `UNLISTED_NETWORK` (112). Before, a short string gave an unknown error (163).
  - `wallet_disconnect` (not in the SNIP spec; starknetkit sends it on disconnect) withdraws the
    site's permission and sends `accountsChanged([])` to the site.
- Account gating (which accounts may connect or sign) did not change.

Provider API as it stands, against starknet-types 0.10.4 (`wallet-api/methods.d.ts`):
`wallet_requestAccounts` (with `silent_mode`), `wallet_getPermissions`, `wallet_requestChainId`,
`wallet_switchStarknetChain` (this build's chain only), `wallet_addInvokeTransaction`,
`wallet_signTypedData` (refused for another chain), `wallet_deploymentData` (115, already
deployed), `wallet_supportedSpecs` (`0.8`, `0.9`, `0.10`), `wallet_supportedWalletApi` (`0.8`).
`wallet_watchAsset` and `wallet_addStarknetChain` return `false`. Not supported (163):
`wallet_addDeclareTransaction` and the `wallet_strk20*` privacy methods. `api_version` is
accepted and not checked. Events: `accountsChanged` (selection, lock and unlock, disconnect).
`networkChanged` is never sent, because each build serves one network.

## Hybrid-account risks for dapps

From `upstream/contracts/src/migratable.cairo` and `docs/contracts-walkthrough.md`. None of these
was observed live, because nothing was signed.

1. **Signatures are 62 felts**: `[ecdsa_r, ecdsa_s, falcon x60]`. Code that keeps only `r, s`, or
   that checks the length is 2, rejects them or cuts them down.
2. **No `get_public_key` / `getPublicKey`.** The ECDSA key is at `get_ecdsa_public_key()`. Off-chain
   checks that read `get_public_key` and verify ECDSA themselves will fail. That is the safe way
   to fail: such a check would also accept an ECDSA-only forgery.
3. **Typed data must be verified on chain** with `is_valid_signature(hash, signature)` (SNIP-6;
   starknet.js `verifyMessageInStarknet` does this). It returns `VALID` only when the account is
   registered and both the ECDSA and the Falcon part verify. An account that is not deployed, or
   is in the bootstrap state, returns 0.
4. **No SNIP-9 outside execution** (`execute_from_outside_v2`). Gasless or sponsored flows (AVNU
   paymaster, starknet.js `executePaymasterTransaction`, starknet-react paymaster mode), session
   keys and relayed intents cannot run on a hybrid account. The user can sign the
   `OutsideExecution` message, but the relayer's call will revert. Dapps should fall back to a
   normal invoke when `supports_interface(SRC9 id)` is false.
5. **Higher validation cost.** Falcon verification adds L2 gas to every transaction. Dapps that
   compute fees themselves with a 2-felt dummy signature will quote too low. The wallet estimates
   its own fee, so this only affects fee estimates the dapp displays.
6. **No DEPLOY_ACCOUNT for the hybrid class.** Dapps that offer to deploy the user's account
   (`wallet_deploymentData`) get 115 (already deployed). AetherBase accounts are deployed as
   OpenZeppelin accounts and upgraded in place.

## Guidance for dapp teams

- **List installed wallets dynamically.** Use get-starknet v5+ (Wallet Standard) or
  starknet-react `useInjectedConnectors`. With starknetkit, or with a fixed connector list, add
  `new InjectedConnector({ options: { id: "pqvault" } })` (starknetkit) or `injected({ id: "pqvault" })`
  (starknet-react). The injected object is `window.starknet_pqvault`. The Wallet Standard name is
  `AetherBase`. The Sepolia test build uses id `pqvault_sepolia` (`window.starknet_pqvault_sepolia`,
  name `AetherBase (Sepolia)`), so it can be installed next to the mainnet build. Applies to: **Paradex** (Starknet wallet list), and **Endur** private mode, which
  allowlists wallets by id (AetherBase does not implement `wallet_strk20*` yet, so it is
  correctly excluded there today).
- **Verify signatures with `is_valid_signature`** on the account, never by reading
  `get_public_key` and checking ECDSA off chain. Send the whole signature array.
- **Do not assume `signature.length === 2`.** Pass the array through unchanged.
- **Gasless and paymaster flows:** check SNIP-9 support (`supports_interface`) before offering
  them, and fall back to a normal `wallet_addInvokeTransaction`.
- **On `accountsChanged([])`** (wallet locked or site disconnected), clear the shown address
  (Vesu keeps it until reload).
- `window.starknet_pqvault.isHybridPostQuantum === true` marks a hybrid post-quantum wallet, if a
  dapp wants to show it.

## Not verified

- AVNU: blocked to the automated browser (403). Needs a manual check.
- A transaction started by a dapp's own button, and any signature verified by a dapp. Both need a
  funded, upgraded mainnet account, and this check sent no mainnet transactions.
- Mobile and in-app browsers, Firefox, and starknetkit's modal with an explicit `pqvault`
  connector (no live dapp found that adds it).
- Starknet-react `useInjectedConnectors` on a live site: covered only by the unit test.
