---
version: 1
slug: "src-ui-popup-tsx"
primary_target: "src/ui/popup.tsx"
related_targets: ["src/ui/approve.tsx"]
---

# Wallet popup (all screens)

Scope: the extension popup (onboarding, unlock, home, send, receive, upgrade, settings) and the approval window. Mode: Operate.
Audience and job: existing Starknet holders; upgrade once, then check balance, send, receive and approve sites in seconds.
Constraints: e2e hooks guarded by test/ui-contract.test.ts; technical detail behind "Details"; experimental status and risk checkboxes stay, calmly.

## Direction contract

THESIS: Each account is a patch of polar night sky and its protection is the light in it: one ribbon of aurora for ECDSA, a second for Falcon. Refuses the category default of a black screen with a purple accent and a grid of round buttons.

OWN-WORLD: Ink-blue night ground (#0B1026) with stepped night surfaces, frost-white type, aurora green #5CF2B0 / violet #9B7BFF / rose #FF6FB5 confined to the sky plate and success moments; frost-white primary buttons; Manrope throughout, Plex Mono only for addresses and amounts in data rows. Each account owns its own sky hue pair. Light theme is polar dawn around a sky plate that stays night.

STORY: The holder sees at a glance which account they are in, how much it holds and whether it is protected (count the ribbons), then acts in one tap. Upgrading visibly adds the second light.

FIRST VIEWPORT: Top bar: account pill (its sky dot) left, settings and lock right. Sky plate 212px tall, 24px radius: protection chip top-left, balance 44px with unit, short address with copy. Three 52px rounded action tiles (Send primary, Receive, next step or More). Asset rows below. Experimental line as a quiet footnote. No scrolling on a hybrid account.

FORM: Polar Night Aurora, own list position 3 of 7 (assigned). seed:5b902b8ac76df59a. Signature move: ribbons as status, solid = verified, dashed = pending, one = classical, none = not deployed, broken rose = keys not registered; the second ribbon draws in when an upgrade verifies.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
