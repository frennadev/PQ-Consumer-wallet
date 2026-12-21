# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Existing Starknet holders (accounts created in Ready / Argent X, Braavos, or similar) who want to protect that account against future quantum attacks without moving funds. They open the wallet to import their account once, upgrade it once, and then do everyday things: check the balance, send, receive, and approve requests from sites. Many are complete beginners: assume they have never used a crypto wallet, do not know what recovery words, networks or signatures are, and will follow the biggest button on screen. Every screen must be usable without reading the fine print; the cryptography stays one tap away.

## Product Purpose

AetherBase is a Chromium (MV3) extension wallet that upgrades a Starknet account in place, at the same address with the same funds, so every transaction needs two signatures: the usual ECDSA one and a post-quantum Falcon-512 one, both derived from one set of recovery words. Success: a holder upgrades in one sitting without fear, then uses the wallet daily as easily as any mainstream wallet.

## Positioning

An account upgrade, not a new wallet: the same address and holdings gain post-quantum signing, verified on chain, and can be returned to a classical account in one transaction.

## Operating Context

- 380×600 extension popup, plus a separate approval window for site requests (connect, sign, send).
- A web preview runs the same popup in a browser tab (`npm run web -w packages/extension`), Sepolia test words only.
- Builds for Sepolia (`dist`) and Starknet mainnet (`dist-mainnet`). Mainnet holds real funds.
- Browser e2e suites in `e2e/` drive the UI by visible text and a few class names; `test/ui-contract.test.ts` guards those hooks.

## Capabilities and Constraints

- Onboarding: restore from 12/24 recovery words or create a new vault account (24 words, short word check), then set a password.
- Accounts: import by address and source wallet; find accounts this wallet created; create; deploy (needs STRK for gas).
- Upgrade to hybrid (migrate), emergency key registration for half-migrated accounts, post-upgrade checks, key rotation, return to classical.
- Send STRK/ETH, receive, connected sites, auto-lock, RPC URLs, reveal recovery words, remove wallet.
- Only STRK and ETH balances; no fiat prices, no activity history, no swaps in the backend. Do not show data the backend does not provide.
- Technical detail (call lists, fee limit, tip, felt counts, ECDSA/Falcon naming) moves behind a "Details" disclosure on main screens; nothing is removed.
- Wallet logic and RPC calls are out of scope for UI work.

## Brand Commitments

- Name **AetherBase** and the wave mark (`static/brand/mark.png`, icons in `static/icons/`) are kept.
- Dark only (2026-12-19). The look matches the AetherBase site's "Glass lattice" direction (`startnet/vault`): near-black canvas, graphite cards with hairlines, one violet accent, Mona Sans headings, photoreal clear-glass art blended on black. Glass renders need a black ground, so there is no light theme.
- The user earlier rejected a plain black-and-white look as boring; the violet light and the glass art are what keep this one alive. Do not remove them.

## Evidence on Hand

- Real product facts only: experimental, unaudited, live on Starknet mainnet. No audits, users, testimonials, prices or partnerships exist; do not invent them.

## Product Principles

1. One upgrade, then everyday ease: the security work happens once; daily use must feel as light as a mainstream wallet.
2. Outcomes first, mechanics on request: say what will happen to the user's money in plain words; keep the cryptography one tap away.
3. Never trade safety for speed on real funds: risk confirmations and the experimental status stay, presented calmly.
4. Show only what is true: no invented balances, prices, histories or claims.

## Accessibility & Inclusion

Keyboard-operable throughout, visible focus, reduced-motion respected, text contrast at WCAG AA.
