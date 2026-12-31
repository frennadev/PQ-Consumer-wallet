# Aetherbase mobile design

The same world as the extension. Colours, type families and the glass lattice come from
[the extension's DESIGN.md](../extension/DESIGN.md); this file covers only what is different on a phone.
Tokens live in `src/theme.ts`.

## The idea

Two glass discs. The clear one is your key, the violet one is the quantum key.

- On Home they show the wallet's protection. They part as you pull to refresh and meet again when it is done.
- To sign, you slide your key onto the quantum key. Ordinary wallets have one key, so only one disc lights.
- Violet means the quantum key, focus or selection. It is never decoration.

The lattice of glass cubes is the lock: it assembles as the password is typed and shatters when it is wrong.

## Finding things

- Four tabs, always in the dock: Home, Market, Explore, Activity.
- The orb beside them opens Send, Receive, Swap and Scan from any tab.
- Everything else is a sheet over where you were. Closing it returns you there.
- Anything with side-by-side pages can be swiped: the four tabs, Activity, Market, Explore, and the networks in Receive. Use `Pager`. An inner pager hands the swipe to the tabs at its last page.
- A row that scrolls sideways inside a page uses `SideScroll`, so dragging it never turns the page.
- One main button per screen, at the bottom, full width, frost white.

## Networks

- The person has one wallet. Every network shares one balance and one coin list; the row of networks on Home only narrows it.
- A coin that is not on Solana always carries a small network badge on its mark. In the list of all networks every coin does, so two USDCs can be told apart.
- Never ask someone to choose a network in order to send. The coin decides, and an address from another network is stopped in plain words.
- Networks that share an address share one page in Receive, which names all of them. Three identical addresses would look like a choice.
- An EVM address does not say which network it is for. Start from the most valuable coin that can go there, and name the network before and on the review.
- A network that cannot be reached says so and keeps its last known coins. It never shows as empty.
- Starknet has two steps, one at a time: switch it on, then protect it.

## Rules

- **Words.** Plain and few. "Coin", not "token". No protocol names in anything a person has to read to act.
- **Never a false zero.** An unknown balance is a placeholder, then the coin amount, then "—". It is never $0.00.
- **Sheets.** A drag closes a sheet from its head, or from its list only if the list was already at the top.
- **Targets.** 48dp or more. Keypad keys drop to 42dp tall, but stay wide, on phones under 660dp of usable height.
- **Type.** Choose a role from `type`; do not set sizes by hand. Layouts hold at 1.3x system text.
- **Motion.** On the UI thread, and still at rest: an idle screen draws no frames.
- **Animations off.** Wrap every `entering`, `exiting` and `layout` in `moves()`. Without it Reanimated can leave the view invisible.
- **Shared values.** Read them directly in `useDerivedValue`. Reanimated does not follow ones read inside a helper function.
- **Images.** Android cannot draw `.ico`. App icons are bundled in `assets/apps`.
