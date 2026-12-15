---
name: AetherBase Wallet
description: Post-quantum upgrade wallet for Starknet; each account is a patch of polar night, its protection the light in it.
colors:
  aurora-green: "#5cf2b0"
  aurora-violet: "#9b7bff"
  aurora-rose: "#ff6fb5"
  ember-amber: "#ffb86b"
  night-a: "#0e1738"
  night-b: "#17224d"
  star-frost: "#eaf0ff"
  sky-text: "#c9d3f5"
  sky-address: "#a9b5e0"
  chip-glass: "rgb(8 12 32 / 0.62)"
  chip-frost: "#dbe3ff"
  chip-mint: "#bff8e0"
  chip-blush: "#ffc2de"
  ground: "#0b0c0e"
  surface: "#141518"
  raised: "#1c1e22"
  raised-hover: "#24262b"
  line: "#22242a"
  line-strong: "#3a3d45"
  text: "#f2f3f5"
  muted: "#9ea3aa"
  subtle: "#8a8f97"
  primary-bg: "#f2f3f5"
  primary-text: "#0b0c0e"
  primary-hover: "#ffffff"
  success: "#7cf5c1"
  success-soft: "rgb(92 242 176 / 0.1)"
  warning: "#ffc98a"
  warning-soft: "rgb(255 184 107 / 0.1)"
  danger: "#ff98b8"
  danger-soft: "rgb(255 111 181 / 0.1)"
  focus: "#c4b3ff"
  ground-light: "#f2f3f5"
  surface-light: "#ffffff"
  raised-light: "#e7e8eb"
  raised-hover-light: "#dcdee2"
  line-light: "#dcdee2"
  line-strong-light: "#c8cbd0"
  text-light: "#0b0c0e"
  muted-light: "#5e636a"
  subtle-light: "#63686f"
  primary-bg-light: "#141518"
  primary-text-light: "#f2f3f5"
  primary-hover-light: "#000000"
  success-light: "#0b6e49"
  warning-light: "#8a4f00"
  danger-light: "#b0204f"
  focus-light: "#5b3fd6"
typography:
  display:
    fontFamily: "Manrope Variable, Manrope, ui-sans-serif, system-ui, sans-serif"
    fontSize: "44px"
    fontWeight: 800
    lineHeight: 1.05
    letterSpacing: "-0.035em"
  headline:
    fontFamily: "Manrope Variable, Manrope, ui-sans-serif, system-ui, sans-serif"
    fontSize: "32px"
    fontWeight: 800
    lineHeight: 1.1
    letterSpacing: "-0.035em"
  amount:
    fontFamily: "Manrope Variable, Manrope, ui-sans-serif, system-ui, sans-serif"
    fontSize: "36px"
    fontWeight: 800
    lineHeight: 1.1
    letterSpacing: "-0.03em"
  title:
    fontFamily: "Manrope Variable, Manrope, ui-sans-serif, system-ui, sans-serif"
    fontSize: "20px"
    fontWeight: 800
    lineHeight: 1.2
    letterSpacing: "-0.02em"
  heading:
    fontFamily: "Manrope Variable, Manrope, ui-sans-serif, system-ui, sans-serif"
    fontSize: "18px"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.015em"
  subheading:
    fontFamily: "Manrope Variable, Manrope, ui-sans-serif, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Manrope Variable, Manrope, ui-sans-serif, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
  button:
    fontFamily: "Manrope Variable, Manrope, ui-sans-serif, system-ui, sans-serif"
    fontSize: "14.5px"
    fontWeight: 700
    lineHeight: 1.2
  label:
    fontFamily: "Manrope Variable, Manrope, ui-sans-serif, system-ui, sans-serif"
    fontSize: "12.5px"
    fontWeight: 700
    lineHeight: 1.3
  chip:
    fontFamily: "Manrope Variable, Manrope, ui-sans-serif, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 700
    lineHeight: 1.5
  mono:
    fontFamily: "IBM Plex Mono, ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: "12px"
    fontWeight: 400
    letterSpacing: "0"
rounded:
  check: "5px"
  focus: "8px"
  sm: "10px"
  icon-tile: "12px"
  md: "14px"
  tile: "18px"
  lg: "20px"
  xl: "24px"
  pill: "999px"
spacing:
  2xs: "4px"
  xs: "6px"
  sm: "8px"
  md: "10px"
  lg: "12px"
  xl: "14px"
  sky: "18px"
components:
  button-primary:
    backgroundColor: "{colors.primary-bg}"
    textColor: "{colors.primary-text}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: "0 18px"
    height: "48px"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
  button-primary-disabled:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.muted}"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.text}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: "0 18px"
    height: "48px"
  button-ghost-hover:
    backgroundColor: "{colors.raised}"
  button-danger:
    backgroundColor: "transparent"
    textColor: "{colors.danger}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: "0 18px"
    height: "48px"
  button-danger-hover:
    backgroundColor: "{colors.danger-soft}"
  button-small:
    rounded: "{rounded.pill}"
    padding: "0 12px"
    height: "32px"
  icon-button:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.muted}"
    rounded: "{rounded.pill}"
    size: "36px"
  icon-button-hover:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.text}"
  action-tile:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.label}"
    rounded: "{rounded.tile}"
    size: "52px"
  action-tile-primary:
    backgroundColor: "{colors.primary-bg}"
    textColor: "{colors.primary-text}"
  account-pill:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.pill}"
    padding: "0 12px 0 7px"
    height: "38px"
  sky-plate:
    backgroundColor: "{colors.night-b}"
    textColor: "{colors.star-frost}"
    rounded: "{rounded.xl}"
    padding: "18px 20px"
    height: "212px"
  status-chip:
    backgroundColor: "{colors.chip-glass}"
    textColor: "{colors.chip-frost}"
    typography: "{typography.chip}"
    rounded: "{rounded.pill}"
    padding: "5px 11px 5px 9px"
  status-chip-two:
    textColor: "{colors.chip-mint}"
  status-chip-broken:
    textColor: "{colors.chip-blush}"
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.lg}"
    padding: "14px"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "11px 14px"
    height: "48px"
  badge:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.muted}"
    rounded: "{rounded.pill}"
    padding: "3px 10px"
  notice-error:
    backgroundColor: "{colors.danger-soft}"
    textColor: "{colors.danger}"
    rounded: "{rounded.md}"
    padding: "11px 13px"
---

# Design System: AetherBase Wallet

## Overview

**Creative North Star: "Polar Night Aurora"**

Each account is a patch of polar night sky, and its protection is the light in it: one aurora ribbon for the ECDSA signature, a second for Falcon-512. A holder reads their security by counting ribbons, not by reading cryptography. The sky plate is the only place the world turns on colour; everything around it is the calm, greyscale chrome of the AetherBase vault, so the aurora reads as a signal and not as decoration.

The direction contract specified an ink-blue night ground (#0B1026) with stepped night surfaces and a "polar dawn" light theme. At the user's request the build replaced that: the ground, surfaces, lines and text are the AetherBase vault greys (sampled from the vault's own `tokens.css` and logo), and light mode uses the vault's light greys. The night survives only inside the sky plate and the account sky dots. The build is the authority; this file records the build.

The popup is dense and single-column (380px wide), quiet at rest and tactile under the finger: heavy Manrope numerals, soft concentric radii, tonal surfaces with no borders on cards, and short press-scale feedback. Motion is slow where it is atmosphere (ribbons drift over 14 to 17 seconds) and quick where it is response (120 to 260ms).

**Key Characteristics:**
- One colour zone: the night-sky plate with green, violet and rose aurora; vault greys everywhere else.
- Ribbons are the status signal: none, one, two, dashed, broken rose.
- Each account owns its night hue, picked from its address and stable across sessions.
- Frost-white primary actions on dark, graphite on light; never an aurora fill.
- Flat tonal layering (ground, surface, raised); a single shadow on the account tray.
- Manrope everywhere people read; IBM Plex Mono only for machine strings.
- Dark by default; light follows `prefers-color-scheme`; the sky stays night in both.

## Colors

A greyscale vault frame around a single plate of night, where the only saturated colour in the product lives.

### Primary
- **Aurora Green** (aurora-green): the first light. The ECDSA ribbon's glow, the first light bar in every status indicator, the completed migration step, the copied-state tick on the sky, and the green half of the success medallion and sky-dot avatars.

### Secondary
- **Aurora Violet** (aurora-violet): the second light. The Falcon ribbon, the second light bar (solid when verified, dashed while checks run), the selected-account ring and tick in the account tray, the active migration step's spinner, and the base for the focus and selection tints.

### Tertiary
- **Aurora Rose** (aurora-rose): the broken light. The second ribbon and bar turn rose and torn when keys are not registered; rose also tints the danger-soft fills and the mainnet risk footnote dot.
- **Ember Amber** (ember-amber): one job only, the 6px dot before the "Experimental · unaudited" footnote on testnet builds.

### Night (sky plate only)
- **Night pair** (night-a to night-b, top to bottom): the default sky gradient. Each account replaces it with one of five pairs chosen by hashing its address (`NIGHTS` in `src/ui/components.tsx`): #0E1738/#17224D, #0A1C31/#103452, #160F34/#26194E, #0F1530/#1E2547, #0B1A2B/#15304A.
- **Star Frost** (star-frost): text on the sky, stars, and the copy button's hover state.
- **Sky Text / Sky Address** (sky-text, sky-address): secondary text and the short address on the sky (7.5:1 or better on every night pair).
- **Chip Glass** (chip-glass) with **Chip Frost / Mint / Blush**: the status chip's dark glass and its text tint per state (one, two, broken).

### Neutral (AetherBase vault greys)
- **Vault Black** (ground): the popup ground in dark mode; also the QR code's dark modules.
- **Graphite** (surface): cards, asset list, inputs, tiles, account pill, icon buttons.
- **Raised Graphite** (raised, raised-hover): hover fills, badges, the next-step icon tile, disabled primary buttons, skeleton base.
- **Hairline / Strong Line** (line, line-strong): row dividers, input strokes, ghost-button borders, scrollbar thumb.
- **Frost** (text), **Ash** (muted), **Smoke** (subtle): text in three steps. Muted carries secondary copy; subtle carries hints, placeholders and the footnote.
- **Light theme**: the same roles mapped to the vault's light greys (ground-light, surface-light, raised-light and the rest). Status colours darken to keep AA on the light ground.
- **Subtle text contrast:** subtle-light (#63686f) measures 5.06:1 on the light ground, 5.61:1 on white and 4.58:1 on raised; it was darkened from the vault's #6b7078 (4.49:1 on the ground) to clear WCAG AA for the footnote, hints and placeholders.

### Named Rules
**The Aurora Stays in the Sky Rule.** Aurora green, violet and rose appear only in the sky plate, the sky-dot avatars, the light bars, success moments (the result medallion, completed steps, copied ticks), and as small state markers (selected account, active step, focus tint). Never as a button fill, surface, card tint or body-text colour.

**The Vault Greys Rule.** Every neutral is a vault grey. No tinted neutrals, no blue-black grounds outside the sky.

**The Frost Primary Rule.** The primary action is the text colour inverted: frost on vault black in dark mode, graphite with frost text in light mode.

## Typography

**Display Font:** Manrope Variable (with Manrope, ui-sans-serif, system-ui)
**Body Font:** Manrope Variable
**Label/Mono Font:** IBM Plex Mono, weights 400 and 500 (with ui-monospace, SFMono-Regular, Menlo)

Both are bundled locally through `src/ui/fonts.css` (`@fontsource-variable/manrope`, `@fontsource/ibm-plex-mono`); nothing loads from the network.

**Character:** A friendly geometric grotesque pushed to weight 800 with tight negative tracking for money, so balances feel solid and immediate; a plain technical mono for the strings people compare character by character.

### Hierarchy
- **Display** (800, 44px, 1.05, -0.035em): the balance on the home sky, with an 18px/700 unit beside it.
- **Headline** (800, 32px, 1.1, -0.035em): the welcome title on the sky; the second word is dimmed.
- **Amount** (800, 36px, 1.1, -0.03em): the send amount input and the review summary amount. Result titles use 24px/800.
- **Title** (800, 20px, 1.2, -0.02em): titles on the short sky plate.
- **Heading** (700, 18px, 1.2, -0.015em): screen titles in the header. Subheading (700, 15px) names cards, groups and the next step.
- **Body** (400, 14px, 1.5): running text; ledes in muted. Small text is 12.5px or 13px.
- **Label** (700, 12.5px): tile labels, disclosure summaries; field labels are 13px/600 in muted. Chips are 12px/700; badges 11.5px/700. No uppercase labels anywhere.
- **Mono** (400, 12px): addresses, recovery words, call entrypoints, typed-data and raw error details. Calls use 13px/500.

### Named Rules
**The One Family Rule.** Manrope sets everything a person reads, including amounts, which use tabular numerals rather than mono. Plex Mono is reserved for machine strings (addresses, recovery words, entrypoints, raw data). The direction contract put amounts in mono; the build did not, and the build is the rule.

**The Heavy Money Rule.** Any amount at 24px or above is weight 800 with negative tracking between -0.02em and -0.035em.

## Layout

A single 380px column (min-height 580px) with 12px outer padding and a 12px vertical gap between blocks. Inner rhythm steps through 4, 6, 8, 10, 12 and 14px; stacks default to 10px, tight stacks to 8px. The home screen reads top to bottom: a 40px top bar (account pill left, round settings and lock buttons right), the 212px sky plate, a row of three action tiles, the asset list, then the experimental footnote pushed to the bottom with `margin-top: auto`. Paired decisions (Reject / Connect) sit in a two-column grid with an 8px gap; in the approval window that bar sticks to the bottom over a fade to the ground. The account tray is a bottom sheet capped at 80% height. No breakpoints: the surface is a fixed-width popup and a fixed approval window.

Screen entry is directional: forward screens slide in 16px from the right, going home slides in from the left, first-load rises 10px; children stagger by 25ms. Reduced motion zeroes the shift and collapses durations to 1ms.

## Elevation & Depth

Flat by default. Depth comes from three tonal steps (ground, surface, raised); cards carry no border and no shadow. Separation inside a card is a 1px hairline. The sky plate is the only element with internal depth, from its gradient, blurred ribbons and stars.

### Shadow Vocabulary
- **Tray lift** (`box-shadow: 0 -16px 40px rgb(0 0 0 / 0.35)`): the account tray sheet only, over a dark scrim.
- **Inset rings** (`inset 0 0 0 1px ...`, not lift): the sky dot's 12%-frost rim, the selected account's 1.5px violet ring, the danger group's and alert card's tinted ring, and the completed step's ground-coloured gap.

### Named Rules
**The Tonal Steps Rule.** Raise a surface by moving it one grey step lighter (dark) or to white (light), never by adding a drop shadow. The tray is the single exception.

## Shapes

Soft, concentric rounding that grows with the size of the container: 5px checkboxes, 10px recovery-word cells, 12px icon tiles, 14px buttons, inputs and notices, 18px action tiles, 20px cards, 24px sky plates and the tray's top corners. Pills (999px) are reserved for small or floating controls: icon buttons, the account pill, chips, badges, small buttons, the segmented control. Avatars, token marks and the success medallion are circles. Focus rings are a 2px outline with 2px offset and an 8px radius.

## Components

### Buttons
Solid, weighty and quick to answer a press.
- **Shape:** gently rounded (rounded.md), 48px tall, 18px side padding, 14.5px/700 text, optional 18px leading icon with an 8px gap.
- **Primary:** frost on vault black in dark mode, graphite on light (button-primary). Disabled primary drops to raised grey with muted text at full opacity rather than fading.
- **Hover / Focus / Active:** hover lightens primary to pure white (black in light) and gives ghost and danger a raised or danger-soft fill; press scales to 0.98 over 120ms; focus is the 2px focus-colour ring. Busy buttons swap their label for a 16px spinner.
- **Ghost:** transparent with a 1px strong-line border. **Danger:** transparent, danger text, border at 55% danger. **Small:** a 32px pill at 12.5px/600, used for copy and disconnect.
- **Done state:** after copying, text and border turn success for 1.2 seconds.

### Action Tiles
A row of up to three 52px icon squares (rounded.tile) with a 12.5px/700 label beneath. The primary tile (Send, on any deployed account) inverts to the primary fill; the rest are surface. Press scales the square to 0.92. External destinations carry a small external-link icon after the label.

### Chips and Badges
- **Status chip:** sits on the sky; dark glass pill with two light bars and the plain status line ("Hybrid · ECDSA + Falcon"). Text tints frost, mint (verified) or blush (broken). Never wraps.
- **Light bars:** two 14×3px bars, 3px apart. Off bars are 22% frost; first bar green; second bar violet, violet-dashed (pending) or rose-dashed (broken). Used in the chip, the approval window's signer line, and the next-step tile.
- **Badge:** a raised-grey pill, 11.5px/700 muted text, for network and small facts.

### Cards / Containers
- **Corner Style:** rounded.lg (20px); the receive plate uses 24px.
- **Background:** surface; settings inputs inside a card drop to the ground colour.
- **Shadow Strategy:** none (see Elevation & Depth).
- **Border:** none; list rows divide with a 1px hairline. The danger group is transparent with a 35%-danger inset ring.
- **Internal Padding:** 14px; fee box 12px 14px; summary 22px 16px 16px.

### Inputs / Fields
- **Style:** surface fill, 1px hairline stroke, rounded.md, 48px tall, 11px 14px padding. Hover strengthens the stroke. Labels sit above at 13px/600 muted; hints below at 12px subtle.
- **Focus:** the stroke disappears and a 2px focus-colour outline takes its place at 1px offset.
- **Amount input:** borderless and transparent, 36px/800 centred, 76px tall; its label and hint centre with it.
- **Checkbox:** 18px, 5px radius, 1.5px strong-line border; checked fills with the primary colour and a masked tick.
- **Segmented control:** a surface pill track with 4px padding; the selected half takes the primary fill.

### Navigation
A 40px header: back arrow (36px round icon button) or brand mark, a single-line 18px title that truncates, and right-side actions. On home, the top bar holds the account pill (sky dot, name, chevron) and round settings and lock buttons. The account tray is a bottom sheet of rows (surface, rounded.md, 10px 12px padding) with a 32px sky dot each; the selected row gets the violet inset ring and a violet tick.

### Notices
Error, warning, success and neutral notices share rounded.md, 11px 13px padding and 13px/1.45 text, each in its own status colour on its soft tint (neutral uses surface with muted text). Action buttons inside notices stretch full width. Raw technical detail collapses under a "Details" disclosure in 11px mono.

### The Sky Plate (signature)
A 212px (home) or 156px-minimum (short) plate, 24px radius, filled with the account's night gradient. An SVG layer behind the content draws eight faint stars and up to two aurora ribbons, each a 26 to 34px blurred glow under a 1.2px frost line.
- **Count the ribbons:** none means not deployed; one green ribbon means classical (ECDSA only); green plus violet means hybrid and verified; a dashed, faint violet second ribbon that flows means checks pending; a torn rose second ribbon means keys not registered.
- **Motion:** ribbons fade in over 700ms, then drift sideways (14s and 17s, alternating, eased). When an upgrade verifies, the second line draws itself in once over 1.6s. Reduced motion stops the drift and the dash flow and makes the draw-in instant.
- **Content:** status chip top-left; balance at display size with its unit; short mono address with a round 26px glass copy button.
- **Sky dot:** a circle of the account's night with a green and a violet glow, used as the account's avatar at 20 to 32px.
- **Theme:** the plate sets its own dark colour scheme and stays night in the light theme.

### Footnote
There is no standing experimental/unaudited footer (removed at the owner's request). The risk is stated once, where it matters: the "I understand" checkbox before an upgrade.

Welcome and unlock are night screens: the sky fills the window edge to edge and fades into the ground, the mark, title and line sit centred on it, and the actions sit on the ground below. They stay dark in the light theme. Home keeps the sky as a card, because there it is the account itself.

### Iconography and imagery
Icons are Lucide shapes (ISC licence) inlined in `src/ui/icons.tsx`: 24px viewBox, 2px round stroke in `currentColor`, rendered at 13 to 20px (18px default), always decorative alongside visible text or an aria-label. The approval window shows the requesting site's first letter on a raised 40px tile instead of its favicon, because site icons are untrusted. The only raster files are the AetherBase brand assets, copied byte-for-byte from the vault repo (`startnet/vault`): `static/brand/mark.png` from `vault/public/brand/mark.png`, and `static/icons/{16,32,48,128}.png` from `vault/extension/icons/icon-{16,32,48,128}.png`. In light mode the mark is inverted with a CSS filter. The sky, ribbons, stars, avatars and QR code are drawn in code. Token logos are the only other rasters, all 250px squares bundled so the popup never fetches them. `static/tokens/strk.png` and `static/tokens/eth.png` are the CoinGecko token images (coin-images.coingecko.com, coins 26433 and 279). `static/tokens/sol.png` is the Solana Foundation logomark (solana.org/branding, Logomark SVG) centered on a transparent square without stretching. `static/tokens/usdc.png` is Circle's USDC Token logo from the press-room brand kit (circle.com/pressroom, Download USDC logos, file Token Logo/USDC Token.png). `static/tokens/usdt.png` is Tether's logo formatted for circular displays (tether.to/en/media, logoCircle.png). STRK, USDC, and USDT fill the disc. The Solana logomark sits centered inside it. The transparent ETH diamond sits at 70% on a light `#eceef2` disc so it reads on both themes.

## Do's and Don'ts

### Do:
- **Do** signal account protection with the ribbon count and the matching light bars; every account surface that states protection uses the same five states.
- **Do** pick an account's night with `nightOf(address)` wherever the account is pictured, so the same account always has the same sky.
- **Do** keep primary actions frost-on-black (dark) and graphite-on-light (light), 48px tall, rounded.md.
- **Do** set amounts in Manrope 800 with tabular numerals, and addresses, recovery words and entrypoints in IBM Plex Mono.
- **Do** keep technical detail (call lists, fee limit, tip, felt counts) behind a "Details" disclosure.
- **Do** respect reduced motion: no drift, no dash flow, instant draw-in, no entry shift.
- **Do** keep the visible button and label text and the class hooks guarded by `test/ui-contract.test.ts` (for example "Upgrade to hybrid", "Sign and send", "Reject", `class="field"`, `class="label"`, `class="fee"`, `<ol class="words"`, `<ol class="calls"`, `class="error`). The browser e2e suites drive the UI through them; change the test and the e2e suites together, or not at all.

### Don't:
- **Don't** use aurora green, violet or rose as a button fill, card tint, surface or body-text colour.
- **Don't** let the sky plate turn light in the light theme.
- **Don't** draw the second ribbon in except at the moment an upgrade or key registration verifies.
- **Don't** let the wallet go monochrome: the user rejected the earlier black-and-white look, and the sky plate is the colour.
- **Don't** add drop shadows to cards or controls; the tray sheet is the only lifted surface.
- **Don't** add raster imagery or remote fonts; brand rasters come from the vault repo, token logos from `static/tokens/`, and everything else is drawn in code.
- **Don't** show balances, prices, histories or claims the backend does not provide.

## Action cards and history

- **Action cards** (`Tiles` in `popup.tsx`) sit right under the sky and always put the account's next step first: Deploy (undeployed), Upgrade (classical), Register keys (emergency) or Send (hybrid), then Receive and History. Cards share the row equally: three stand as icon over label (84px tall); one or two lie flat with a short hint (64px), so a short row never looks sparse. The next step is the frost primary card; an unavailable step stays in place, dimmed, with a hint saying why ("Add STRK first"), and the card that unblocks it takes the primary fill.
- **History** comes from the chain (`src/background/history.ts`): STRK and ETH `Transfer` events out of the account, any token's `Transfer` into it, grouped by transaction. The account's own transactions are found through their STRK fee transfer; their receipts (read once, kept) add every token they moved, the exact fee and whether they reverted, so swaps show both sides. Labels come from notes the wallet keeps when it sends ("Hybrid upgrade", "Approved on app.ekubo.org") or from the calls themselves. Rows (`src/ui/activity.tsx`): the token logo with a small direction badge, the title (Sent, Received, Swapped, or what the call did) with a Pending / Reverted / Failed badge, counterparty or pair or site with the time, and the signed amount with USD underneath. Tapping a row opens its details: status and reason, exact amounts, counterparty and transaction hash with copy buttons, fee, and the Voyager link. Pending lines are asked about every few seconds until they land. Zero-value transfers are hidden; tokens nobody lists are marked Unverified.
- **Send** (`src/ui/send.tsx`): amount (with USD and a Max that leaves the STRK fee limit behind), recipient (recent recipients from the wallet's own sends; Ethereum addresses and token contracts are refused, the account's own address and undeployed addresses are warned about), then a review with the fee. The post-upgrade test transfer is reviewed the same way and sent once.
