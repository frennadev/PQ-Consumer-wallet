---
version: 1
slug: "src-ui-popup-tsx"
primary_target: "src/ui/popup.tsx"
related_targets: ["src/ui/approve.tsx"]
---

# Wallet popup (all screens)

Scope: the extension popup (onboarding, unlock, home, send, receive, swap, activity, upgrade, settings) and the approval window. Mode: Operate.
Audience and job: complete beginners first. They must be able to open the wallet, see how much they hold and whether it is protected, then send, receive or swap without reading any cryptography. Experienced holders still reach every advanced feature (networks, vault keys, upgrade, rotation) one tap away under More.
Constraints: e2e hooks guarded by test/ui-contract.test.ts; technical detail behind "Details"; experimental status and risk checkboxes stay, calmly; no feature removed; wallet logic and RPC out of scope.
Brand source: the AetherBase site's "Glass lattice" direction (startnet/vault, src/styles/website-v2.css, docs/ART-DIRECTION.md), pinned by the user (2026-12-19): "look exactly like the site".

## Direction contract

THESIS: Your wallet is a sealed glass vault and its protection is the violet light inside it. Each signature is a glass disc: clear for your usual key, violet for the quantum-safe key; both lit means protected. Refuses the category default of a crowded dashboard of stacked tabs, network pills, charts and explanations.

OWN-WORLD: Near-black #0B0C0E canvas, graphite #141518 cards with #26282E hairline borders, raised #1C1E22, frost #F2F3F5 text, muted #A5A8B0, one violet #9B7BFF accent with #C4B3FF focus. Mona Sans wide and heavy for headings with the second line in violet; Manrope for body; IBM Plex Mono uppercase eyebrows and addresses. White primary buttons with 8px corners, 14px cards. Photoreal clear-glass renders on black (lattice cubes, discs, vault crystal, panes) blended into the canvas. Dark only, like the site.

STORY: A beginner opens the wallet, reads one number and one line ("Protected" with both discs lit), and taps one of four big buttons. Every flow asks one question per screen; the next step is always the white button at the bottom; every success ends on a glass picture and a two-line title.

FIRST VIEWPORT: Top bar: account button left (glass dot, name, chevron), settings and lock right. Balance panel (14px card, hairline): mono eyebrow TOTAL BALANCE, 40px Mona Sans balance, protection line with the two disc renders at right. Row of four equal action buttons (Send white, Receive, Swap, Activity). "Your coins" list. A quiet "More" row for networks, vault and advanced. No second tab bar. The All / Solana / Starknet breakdown stays inside the balance panel as the site's spec strip (mono labels, value below, violet underline on the selected one) because it is also the filter; no other network pills on home.

FORM: Glass lattice, pinned by the user from the AetherBase site. seed: none (pinned by user, roll skipped). Signature interaction: the signing strike. Confirming a transaction drops lightning on a small glass lattice; the "Your key" chip lights first, then "Quantum key". The welcome screen hosts the interactive lattice (tap to strike, hold to charge). Motion: 600ms rise entrances, 180ms press, glass turns on hover; reduced motion shows final states.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
