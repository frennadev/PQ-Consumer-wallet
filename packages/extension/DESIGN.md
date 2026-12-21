---
name: AetherBase Wallet
description: Post-quantum upgrade wallet for Starknet and Solana; a sealed glass vault whose protection is the violet light inside it.
colors:
  ground: "#0b0c0e"
  surface: "#141518"
  raised: "#1c1e22"
  raised-hover: "#24262b"
  line: "#26282e"
  line-strong: "#3a3d45"
  text: "#f2f3f5"
  soft: "#c9cbd1"
  muted: "#a5a8b0"
  subtle: "#8d9099"
  primary-bg: "#f2f3f5"
  primary-text: "#111216"
  primary-hover: "#ffffff"
  violet: "#9b7bff"
  violet-soft: "rgb(155 123 255 / 0.12)"
  violet-line: "rgb(155 123 255 / 0.45)"
  focus: "#c4b3ff"
  success: "#86e8bd"
  success-soft: "rgb(134 232 189 / 0.1)"
  warning: "#ffc98a"
  warning-soft: "rgb(255 201 138 / 0.1)"
  danger: "#ff9bb3"
  danger-soft: "rgb(255 155 179 / 0.1)"
  tray-scrim: "rgb(5 6 8 / 0.72)"
typography:
  balance:
    fontFamily: "Mona Sans Variable, Mona Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "42px"
    fontWeight: 660
    lineHeight: 1.04
    letterSpacing: "-0.04em"
    fontFeature: "lnum, pnum; zero 0, tnum 0, ss01 0"
    fontVariation: "wdth 110"
  amount:
    fontFamily: "Mona Sans Variable, Mona Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "38px"
    fontWeight: 660
    lineHeight: 1.08
    letterSpacing: "-0.04em"
    fontFeature: "lnum, pnum; zero 0, tnum 0, ss01 0"
    fontVariation: "wdth 110"
  display:
    fontFamily: "Mona Sans Variable, Mona Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "32px"
    fontWeight: 640
    lineHeight: 1.04
    letterSpacing: "-0.035em"
    fontVariation: "wdth 112"
  display-compact:
    fontFamily: "Mona Sans Variable, Mona Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "30px"
    fontWeight: 640
    lineHeight: 1.04
    letterSpacing: "-0.035em"
    fontVariation: "wdth 112"
  result-title:
    fontFamily: "Mona Sans Variable, Mona Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "26px"
    fontWeight: 640
    lineHeight: 1.08
    letterSpacing: "-0.03em"
    fontVariation: "wdth 110"
  panel-title:
    fontFamily: "Mona Sans Variable, Mona Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "21px"
    fontWeight: 640
    lineHeight: 1.12
    letterSpacing: "-0.025em"
    fontVariation: "wdth 108"
  headline:
    fontFamily: "Mona Sans Variable, Mona Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "19px"
    fontWeight: 640
    lineHeight: 1.2
    letterSpacing: "-0.02em"
    fontVariation: "wdth 106"
  title:
    fontFamily: "Mona Sans Variable, Mona Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 620
    lineHeight: 1.3
    letterSpacing: "-0.01em"
    fontVariation: "wdth 104"
  button:
    fontFamily: "Manrope Variable, Manrope, ui-sans-serif, system-ui, sans-serif"
    fontSize: "14.5px"
    fontWeight: 700
    lineHeight: 1.2
  body:
    fontFamily: "Manrope Variable, Manrope, ui-sans-serif, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
  row:
    fontFamily: "Manrope Variable, Manrope, ui-sans-serif, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 700
    lineHeight: 1.4
  label:
    fontFamily: "Manrope Variable, Manrope, ui-sans-serif, system-ui, sans-serif"
    fontSize: "12.5px"
    fontWeight: 700
    lineHeight: 1.4
  small:
    fontFamily: "Manrope Variable, Manrope, ui-sans-serif, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 600
    lineHeight: 1.4
  caption:
    fontFamily: "Manrope Variable, Manrope, ui-sans-serif, system-ui, sans-serif"
    fontSize: "11.5px"
    fontWeight: 700
    lineHeight: 1.35
  tag:
    fontFamily: "IBM Plex Mono, ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: "11.5px"
    fontWeight: 500
    letterSpacing: "0.08em"
  mono:
    fontFamily: "IBM Plex Mono, ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: "12px"
    fontWeight: 400
    letterSpacing: "0"
  mono-micro:
    fontFamily: "IBM Plex Mono, ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: "10.5px"
    fontWeight: 500
    letterSpacing: "0.06em"
rounded:
  sm: "6px"
  md: "8px"
  lg: "14px"
  xl: "16px"
  round: "50%"
spacing:
  sp-1: "4px"
  sp-1h: "6px"
  sp-2: "8px"
  sp-2h: "10px"
  sp-3: "12px"
  sp-3h: "14px"
  sp-4: "16px"
  sp-5: "20px"
  sp-6: "24px"
  control: "48px"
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
    textColor: "{colors.primary-text}"
  button-primary-disabled:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.muted}"
  button-secondary:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.text}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: "0 18px"
    height: "48px"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.text}"
    rounded: "{rounded.md}"
    padding: "0 18px"
    height: "48px"
  button-ghost-hover:
    backgroundColor: "{colors.raised}"
  button-danger:
    backgroundColor: "transparent"
    textColor: "{colors.danger}"
    rounded: "{rounded.md}"
    height: "48px"
  button-small:
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    padding: "0 12px"
    height: "34px"
  action-tile:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.row}"
    rounded: "{rounded.lg}"
    padding: "12px 6px 10px"
    height: "78px"
  action-tile-primary:
    backgroundColor: "{colors.primary-bg}"
    textColor: "{colors.primary-text}"
  action-tile-hover:
    backgroundColor: "{colors.raised}"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.lg}"
    padding: "14px"
  vault-panel:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.xl}"
    padding: "18px 18px 16px"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "11px 14px"
    height: "48px"
  status-chip:
    textColor: "{colors.text}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    padding: "6px 10px 6px 8px"
  status-chip-protected:
    textColor: "{colors.focus}"
  badge:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.muted}"
    typography: "{typography.caption}"
    rounded: "{rounded.sm}"
    padding: "3px 8px"
  account-button:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.md}"
    padding: "0 12px 0 8px"
    height: "38px"
  icon-button:
    textColor: "{colors.muted}"
    rounded: "{rounded.md}"
    size: "36px"
  settings-row:
    textColor: "{colors.text}"
    padding: "10px 14px"
    height: "60px"
  signature-chip:
    textColor: "{colors.muted}"
    typography: "{typography.small}"
    rounded: "{rounded.md}"
    padding: "6px 10px"
  signature-chip-quantum-signed:
    textColor: "{colors.focus}"
---

# Design System: AetherBase Wallet

## Overview

**Creative North Star: "Glass lattice"**

The wallet is a sealed glass vault on a near-black night, and its protection is the violet light inside it. It is the same world as the AetherBase site (startnet/vault, `website-v2.css`): near-black canvas, graphite cards drawn with hairlines rather than shadows, frost type, one violet accent, wide heavy Mona Sans for headings and money, and photoreal clear-glass renders that sit in the canvas as if lit from inside it. Every signature is a glass disc: clear for the usual key, violet for the quantum-safe key; both lit means protected.

Density is calm for a 380 by 600 popup: one number, one status line, four big buttons, one list. Each flow asks one question per screen and ends on a glass picture with a two-line title. Cryptography is present but folded: the plain outcome sits on top in Manrope, the exact scheme sits under it in small mono or behind a "Details" disclosure. Dark only: the glass renders need a black ground, so there is no light theme.

The world rejects the category default of a crowded dashboard (stacked tabs, network pills, charts, explanations everywhere) and the user rejected a plain black-and-white look as boring; the violet light and the glass art are what keep this one alive.

**Key Characteristics:**
- Near-black #0B0C0E canvas, graphite cards with 1px inset hairlines, no drop shadows on content.
- One accent, violet, reserved for the quantum-safe signature, focus, selection and the second line of display titles.
- White primary action: the next step is always the white button.
- Mona Sans (width axis 104 to 112%, weights 620 to 660) for headings and money; Manrope for everything read; IBM Plex Mono for addresses, words and small labels.
- Photoreal glass rasters on black, faded into the canvas with a radial mask; never CSS-drawn glass.
- 8px corners on anything pressed, 14 to 16px on surfaces.

## Colors

A graphite night with frost type and a single violet light; status colours are pale and always paired with words.

### Primary
- **Vault Violet** (`violet`): the quantum-safe key. The lit violet disc, the "Quantum key" signature chip border, the selected underline on the balance strip, the step bar, the second line of a display title, link hover underlines, the active stepper ring. Never a fill on a large surface.
- **Lavender Focus** (`focus`): keyboard focus rings (2px solid, 2px offset), the text of a protected status chip and a signed quantum chip, the copied state, the input caret.
- **Violet Haze** (`violet-soft`) and **Violet Hairline** (`violet-line`): tinted notice backgrounds (settings notes, mainnet badge) and the 1px ring on protected chips, the selected account row and result badges.

### Neutral
- **Night Ground** (`ground`): the canvas, the sheet background, the backdrop every glass render was made on. Also the inner field colour inside settings panels.
- **Graphite** (`surface`): cards, lists, the vault panel, tiles, inputs.
- **Raised Graphite** (`raised`) and **Raised Hover** (`raised-hover`): hover fills, icon wells inside tiles and rows, secondary buttons, badges.
- **Hairline** (`line`) and **Strong Hairline** (`line-strong`): 1px card outlines and row dividers; the strong one for inputs, ghost buttons, chips and hover rings.
- **Frost** (`text`): primary text; also the primary button fill (`primary-bg`), with **Ink** (`primary-text`) on it and pure white (`primary-hover`) on hover.
- **Soft** (`soft`): ledes, field labels and secondary paragraph text. **Muted** (`muted`): row subtitles, units, quiet controls. **Subtle** (`subtle`): mono tags, hints, placeholders, scheme text under a status.

### Status
- **Mint** (`success`), **Apricot** (`warning`), **Blush** (`danger`), each with a 10% soft fill: received amounts, simulation results, error and warning boxes, danger rows and badges. Pale on purpose so they read on graphite without shouting.

### Named Rules
**The One Light Rule.** Violet means the second, quantum-safe signature (or focus and selection). If a violet element does not point at protection, focus, selection or the display title's second line, it should be frost or muted instead.

**The Words-Too Rule.** Every status also says itself in words. A colour or a lit disc is never the only carrier of meaning.

## Typography

**Display Font:** Mona Sans Variable, width and weight axes (with ui-sans-serif, system-ui)
**Body Font:** Manrope Variable (with ui-sans-serif, system-ui, Segoe UI)
**Label/Mono Font:** IBM Plex Mono 400 and 500 (with ui-monospace, SFMono-Regular, Menlo)

**Character:** Mona Sans stretched wide (104 to 112%) and set heavy with tight tracking gives headings and balances the site's engineered weight; Manrope carries every sentence a beginner reads; Plex Mono marks the machine parts (addresses, recovery words, scheme names, spec labels). All three are bundled locally in `fonts.css`; nothing loads from the network.

### Hierarchy
The ramp below is the set of sizes actually shipped in `styles.css` and `tokens-polish.css`. New work picks from it.

- **Balance** (660, 42px, 1.04, wdth 110%): the home total. Fit steps when long: 34px and 28px (portfolio panel: 40 / 33 / 27px). Unit beside it in Manrope 700 at 17px, muted.
- **Amount** (660, 38px, 1.08, wdth 110%): send summary and amount input. Unit at 18px muted. Compact summary 22px.
- **Display** (640, 32px, 1.04, wdth 112%, -0.035em, balanced): two-line screen titles; the second line is an `em` in violet. 30px on welcome and centred setup heads (display-compact).
- **Result title** (640, 26px, 1.08, wdth 110%): the two-line title under a result picture.
- **Panel title** (640, 21px, 1.12, wdth 108%): a title inside the vault panel.
- **Headline** (640, 19px, 1.2, wdth 106%): `h1` in the top bar of inner screens. Brand wordmark 16px (15px on welcome).
- **Title** (620, 15px, 1.3, wdth 104%): `h2`, card titles, row amounts, origin names (15px Manrope 700 for `strong` in cards).
- **Button** (Manrope 700, 14.5px, 1.2): full-height buttons.
- **Body** (Manrope, 14px, 1.5; ledes 1.6): paragraphs and ledes in `soft`. 13.5px for unlock and secondary ledes.
- **Row** (Manrope 700, 13px, 1.4): the workhorse: tile labels, list text, notices, preview rows, field labels (650), link buttons.
- **Label** (Manrope 700, 12.5px, 1.4): small buttons, status chips, disclosure summaries, detail rows, `.small` text.
- **Small** (Manrope 500 to 600, 12px, 1.4): row subtitles, hints, captions, fee fiat values; mono at 12px for addresses and code.
- **Caption** (Manrope 700, 11.5px, 1.35): badges, chain chips, tile hints, button sub-lines.
- **Tag** (Plex Mono 500, 11.5px, 0.08em, uppercase, `subtle`): labels for numbers and groups: "TOTAL BALANCE", "YOUR COINS", settings section names.
- **Mono micro** (Plex Mono, 10.5 to 11px): balance-strip labels (0.06em uppercase), the scheme text inside a status chip (400, no case change), the lattice hint, the fine print line (11px, 0.02em).

### Named Rules
**The Proportional Hero Rule.** Big money in Mona Sans uses proportional lining figures with a plain zero (slashed zero, tabular and ss01 turned off) (`lining-nums proportional-nums; "zero" 0, "tnum" 0, "ss01" 0`); tabular Mona Sans reads as code. Small numbers in rows, previews, strip values and activity amounts stay `tabular-nums` so columns align.

**The Label-Not-Kicker Rule.** Mono uppercase is for naming a number or a group (the site's spec-strip device). It never sits above a display title or a headline as a kicker or eyebrow.

**The Wide Heading Rule.** Every Mona Sans use sets `font-stretch` (104 to 112%) and negative tracking; the face is never used at its default width or for body copy.

## Layout

A single 380px column (popup `body` min-height 580px; the approval window fills its height). `main` pads 12px 14px 16px and stacks children with a 12px gap; settings use an 18px gap between groups. Spacing runs on a 4px base with the half-steps the build uses: 4, 6, 8, 10, 12, 14, 16, 20, 24px. Controls are 48px tall; small buttons 34px; icon buttons 36px; settings rows 60px; asset rows 56px; activity rows 58 to 62px.

Home order: top bar (account button left; icon buttons right), vault panel with balance and protection, a row of four equal action tiles (Send is white), "Your coins", then a quiet "More" group. No second tab bar. The All / Solana / Starknet breakdown lives inside the vault panel as a spec strip that bleeds to the panel edges and doubles as the list filter.

Flows: one question per screen; the next step is the white button at the bottom. Review and approval screens pin their action bar to the bottom with a gradient from transparent to `ground` (30%), cancel at 1fr and confirm at 1.75fr. The account switcher is a bottom sheet over a 72% scrim with a 16px top radius.

Entrances: children of `main` rise 14px over 320ms (`ease-out`), staggered 40ms apart up to 160ms; forward navigation slides in from the right, back from the left. The home balance rises over 600ms. Reduced motion zeroes the shift distance.

## Elevation & Depth

Flat and tonal. Depth comes from three greys (ground, surface, raised), 1px inset hairlines (`box-shadow: inset 0 0 0 1px` with `line`), and the glass art, not from cast shadows. The vault panel adds a faint cool light in its top-right corner (a 9% blue-violet radial over graphite) where the discs sit. The only cast shadow is the account sheet lifting off the page.

### Shadow Vocabulary
- **Hairline** (`inset 0 0 0 1px var(--line)`): every card, list, tile, chip outline. Strong variant with `line-strong` on hover and for inputs.
- **Selected ring** (`inset 0 0 0 1px var(--line-strong)`; violet variant `inset 0 0 0 1.5px var(--violet-line)`): selected segment, selected account.
- **Cutout ring** (`0 0 0 2px var(--surface)`): seats a small chain or direction badge on a token mark.
- **Sheet lift** (`inset 0 1px 0 var(--line-strong), 0 -24px 48px -12px rgb(0 0 0 / 0.7)`): the bottom sheet only.

### Named Rules
**The Hairline-Not-Shadow Rule.** Content surfaces are outlined, never lifted. A new card gets the inset hairline, not a drop shadow.

**The Black Ground Rule.** Glass art is a photoreal raster rendered on flat #0B0C0E and faded into the canvas with a radial mask (`radial-gradient(closest-side, #000 62%, transparent 100%)`; 74% for the soft variant; 80% for the discs). The `lighten` blend on the wrapper is a helper, not the mechanism: the entrance animation isolates each section, so only the mask reliably hides a raster's square. Glass is never drawn with CSS gradients, blurs or borders. Every shipping raster in `static/art` carries a `.webp.json` provenance sidecar (generation prompt, or "copied unchanged from the site").

## Shapes

Two radii carry the system: 8px on everything you press (buttons, chips, inputs, account button, icon buttons, signature chips) and 14px on surfaces (cards, lists, tiles, previews), with 16px on the vault panel, the receive plate and the sheet top. 6px is for small inner pieces (badges, copy buttons, the reveal toggle, chain-switch segments). Circles only for discs, token marks, avatars and stepper dots. No pills: the site has none, and the `--r-pill` token resolves to 8px. Row dividers are 1px `line` borders; the balance strip separates its cells with 1px inset verticals and marks selection with a 2px violet underline.

## Components

### Buttons
Solid and quiet: one white button per screen, everything else graphite or outlined.
- **Shape:** 8px corners, 48px tall, 0 18px padding, Manrope 700 14.5px.
- **Primary:** frost fill, ink text; hover goes pure white and lifts 1px; disabled turns raised graphite with muted text (not a fade).
- **Secondary:** raised graphite fill, frost text. **Ghost:** transparent with a strong hairline; hover fills raised. **Danger:** transparent, blush text and 55% blush border; hover fills danger-soft.
- **Press:** scale 0.98 over 140ms. **Small:** 34px, 12.5px 650. Two-line buttons (welcome, review actions) stack a 12px or 11.5px sub-line at 72% opacity.

### Action tiles
- Four equal tiles, 78px tall, 14px corners, graphite with hairline; icon in a 36px raised well over a 13px label. Send is the primary tile (frost fill, ink). Hover raises 1px with a strong hairline; press scales 0.97. With one or two tiles they lie flat as rows with a hint.

### Vault panel (signature component)
- Graphite card, 16px corners, hairline, the cool corner light, the disc pair in the top-right (168px). Holds the status chip, the mono "TOTAL BALANCE" tag, the balance, and on the portfolio home the spec strip: three cells, mono uppercase label over a 13.5px tabular value, violet underline on the selected cell.

### Disc pair and light bars
- **Disc pair:** two glass rasters, clear left and violet right (violet uses `screen`). States: none (both 16% grey), one (violet greyed), two (both lit), pending (violet breathes 2.4s), broken (violet hue-shifted), fresh (violet slides in and joins over 1100ms on the swap curve).
- **Light bars:** the same status at 11px as two overlapping CSS dots for chips and lists (the only CSS-drawn discs, deliberately tiny).

### Status chip
- 8px corners, strong hairline on translucent ground, 12.5px 700: light bars, then the plain outcome ("Quantum-safe", "Standard", "Not active yet", "Action needed"), then the exact scheme in 10.5px mono `subtle` ("Hybrid · ECDSA + Falcon", "Classic · ECDSA", "Not deployed"). Protected uses the violet hairline and lavender text; broken uses blush. The chip may wrap inside a row so the scheme stays visible.

### Cards / Containers
- **Corner Style:** 14px (16px for vault panel and receive plate).
- **Background:** graphite; nested cards inside a card go raised.
- **Shadow Strategy:** inset hairline only (see Elevation).
- **Internal Padding:** 14px; lists pad 2px 14px and divide rows with 1px hairlines. Optional invitations (the quantum upgrade on a classic account) use a dashed hairline on transparent.

### Inputs / Fields
- **Style:** graphite fill, strong hairline, 8px corners, 48px, 11px 14px padding; labels 13px 650 `soft` above, hints 12px `subtle` below. Mono inputs for addresses and words; textareas in mono 12.5px.
- **Focus:** 2px lavender outline, 1px offset, border goes transparent. Amount inputs are borderless, centred, Mona Sans 38px; the Solana amount card shows a 2px inset lavender ring on focus-within.
- **Error:** inline 12px 600 blush line with an alert icon under the field.
- **Checkbox:** 18px, 5px corners; checked fills frost with an ink tick. **Segmented:** ground track, strong hairline, selected segment frost with ink text.

### Navigation
- Top bar 40px: account button (glass bead avatar, name, chevron; 38px, 8px corners, graphite with hairline) left; 36px icon buttons right, muted until hover. Inner screens: back button and a 19px headline. Settings are grouped lists of 60px rows (34px raised icon well, 14px title, 12px muted subtitle, chevron), mono uppercase group names, panels opening in place.

### Signing lattice (signature component)
- An interactive canvas of 64 glass-cube sprites (`art/cube.webp`) tinted cool blue. On welcome it hosts tap-to-strike and hold-to-charge; in review and approval a 168px version strikes when the user confirms. Two signature chips sit under it (8px corners, hairline, 12px 700 muted): "Your key" lights first (subtle ring, frost text), then "Quantum key" (violet ring, lavender text); checkmarks grow in. Reduced motion shows a static lattice and the final chip state.

### Result
- A 176px glass picture per outcome (sent prism, swap, stake; the shell for failure; a breathing empty sphere for waiting), masked into the canvas, with a small ringed icon badge at its base so the outcome is never only in the picture, then a two-line 26px result title and a full-width button.

### Disclosure
- "Details" and "More" are native `details` with a 12.5px 700 muted summary and a chevron that turns 180deg over 180ms. Technical rows (fee limit, calls, felt counts, scheme names, raw errors) live inside.

## Do's and Don'ts

### Do:
- **Do** lead every screen with the outcome in plain Manrope words and put the cryptography under it in small mono or inside "Details" / "More".
- **Do** keep the e2e-guarded strings exactly as shipped ("Not deployed", "Upgrade to hybrid") even where a friendlier label sits beside them.
- **Do** end every flow on a glass picture, a two-line title and one white button.
- **Do** use violet only for the quantum-safe signature, focus, selection and the display title's second line.
- **Do** outline surfaces with the 1px inset hairline and separate rows with 1px `line` borders.
- **Do** use 8px corners on pressed things and 14px (16px for the vault panel) on surfaces.
- **Do** add new art as a photoreal raster on flat #0B0C0E with a `.webp.json` provenance sidecar, shown through the radial edge mask.
- **Do** set hero money in Mona Sans with proportional lining figures and row numbers in tabular figures.
- **Do** honour reduced motion: zero the shift, show final states, keep every word visible.

### Don't:
- **Don't** draw glass with CSS (gradients, blur, borders imitating a disc or pane); the 11px light bars are the only CSS-drawn discs.
- **Don't** rely on `mix-blend-mode: lighten` alone to hide a raster's black square; the radial mask is required.
- **Don't** add a light theme; the glass renders need the black ground.
- **Don't** use pills or 999px radii; the site has none.
- **Don't** put a mono uppercase kicker or eyebrow above a heading.
- **Don't** add a second tab bar or network pills to home; the spec strip inside the vault panel is the only network filter.
- **Don't** lift content with drop shadows; only the bottom sheet casts one.
- **Don't** let a colour or a lit disc carry status alone; say it in words.
- **Don't** remove the violet light or the glass art to make the wallet look plain.
