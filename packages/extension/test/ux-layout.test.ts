// Layout and copy for the Glass lattice home, swap, review, and Activity screens.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ui = readFileSync(resolve(__dirname, "../src/ui/multichain.tsx"), "utf8");
const activity = readFileSync(resolve(__dirname, "../src/ui/activity-feed.tsx"), "utf8");
const popup = readFileSync(resolve(__dirname, "../src/ui/popup.tsx"), "utf8");
const approve = readFileSync(resolve(__dirname, "../src/ui/approve.tsx"), "utf8");
const polish = readFileSync(resolve(__dirname, "../static/tokens-polish.css"), "utf8");
const styles = readFileSync(resolve(__dirname, "../static/styles.css"), "utf8");

describe("pre-vault swap and empty SOL wording", () => {
  it("shows the same Create vault prompt as Send before the vault exists", () => {
    const swap = ui.slice(ui.indexOf("export function SolanaSwap"));
    expect(swap).toContain("Turn on protection");
    expect(swap).toContain("Create vault");
    expect(swap).toContain("Swapping happens from your vault");
    expect(swap.indexOf("if (missing)")).toBeGreaterThan(-1);
    expect(swap.indexOf("if (missing)")).toBeLessThan(swap.indexOf('class="swap-screen"'));
  });

  it("uses the empty-balance swap message instead of the rent reserve line", () => {
    expect(ui).toContain("swapShortMessage(pay, payBalance, payToken.symbol)");
    expect(ui).not.toContain("Not enough SOL. Keep a little in the vault for network rent.");
  });

  it("keeps token search in the sheet and a compact unverified label under the token button", () => {
    expect(ui).toContain('placeholder="Search token or paste address"');
    expect(ui).toContain("No tokens found");
    expect(ui).toContain("⚠ Unverified");
    expect(ui).toContain("Unverified token, check the address before you swap.");
    expect(ui).toContain('class="swp__pick"');
    expect(ui).not.toContain('class="swp__unverified">Unverified token');
    expect(styles).toContain(".swp__pick");
    expect(styles).not.toContain("padding-bottom: 128px");
    expect(styles).not.toContain(".swp__ca {");
    expect(ui).not.toContain("Paste CA");
  });
});

describe("vault review cost, padding, and confirm tense", () => {
  it("keeps Rent on the review card above Details", () => {
    expect(ui).toContain('const TECH_LINES = new Set(["Scheme", "Signatures", "Nonce", "Program", "Accounts"])');
    expect(ui).not.toContain('"Rent", "Nonce"');
    const preview = ui.slice(ui.indexOf("export function TxPreview"));
    const rentVisible = preview.indexOf("rest.filter((line) => !TECH_LINES.has(line.label))");
    const details = preview.indexOf('<More summary="Details">');
    expect(rentVisible).toBeGreaterThan(-1);
    expect(details).toBeGreaterThan(rentVisible);
  });

  it("pads the review screen so the pinned footer cannot cover Nonce", () => {
    expect(ui).toContain('class="review-screen"');
    expect(polish).toContain("main.review-screen");
    expect(polish).toContain("padding-bottom: 96px");
  });

  it("uses present tense on the confirm subtitle", () => {
    expect(ui).toContain("Signs with both of your keys");
    expect(ui).toContain("Signs with your usual key");
    expect(ui).not.toContain("Signed with both of your keys");
    expect(ui).not.toContain("Signed with your usual key");
  });
});

describe("home address, tabs, and Activity chrome", () => {
  it("shows the truncated address and copy button on All, Solana, and Starknet", () => {
    expect(ui).toContain("address={addr ? (");
    expect(ui).toContain("<Copy text={addr} bare />");
    expect(ui).not.toContain('addr && view === "starknet"');
  });

  it("hides the Starknet account card on the Solana tab", () => {
    expect(ui).toContain('{view === "all" && accountPanel}');
    expect(ui).toContain('{view === "starknet" && accountPanel}');
    expect(ui).not.toContain('{view !== "starknet" && accountPanel}');
  });

  it("sizes Starknet action tiles to the buttons that are actually shown", () => {
    expect(ui).toContain("tiles--${starknetTileCount}");
    expect(ui).toContain("starknetTileCount");
  });

  it("keeps the Activity back header and drops the duplicate Home | Activity tabs", () => {
    const screen = activity.slice(activity.indexOf("export function ActivityScreen"));
    expect(screen).toContain('<Header title="Activity" onBack={onBack} />');
    expect(screen).not.toContain("PopupTabs");
  });
});

describe("untouched welcome and security copy", () => {
  it("keeps the welcome, lock, and Solana connect wording", () => {
    expect(popup).toContain("Safe from<em>tomorrow.</em>");
    expect(popup).toContain("even a quantum computer can't get in.");
    expect(popup).toContain("Locked<em>for safety.</em>");
    expect(approve).toContain("can never move money without both of your keys signing here");
  });
});

describe("enable free transactions Settings row", () => {
  it("keeps the row behind showEnableFreeTx while MIGRATE_TO_V2 is off", async () => {
    const kit = await import("@pq-vault/kit");
    expect(kit.MIGRATE_TO_V2).toBe(false);
    expect(popup).toContain("showEnableFreeTx");
    expect(popup).toContain("{showEnableFreeTx && (");
    expect(popup).toContain("Enable free transactions");
    expect(popup).toContain("One-time account update");
    expect(popup).toContain("Updates your account so Aetherbase can cover network fees on future transfers");
    expect(popup).toContain("Account updated");
    expect(popup).not.toContain("Upgrade account (V2)");
    expect(popup).not.toContain("SNIP-9");
    expect(popup).not.toContain("outside execution");
    // The offer is not rendered unconditionally next to Rotate keys.
    const rotate = popup.indexOf("Rotate keys");
    const freeTx = popup.indexOf("Enable free transactions");
    const gate = popup.indexOf("{showEnableFreeTx && (");
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(freeTx);
    expect(rotate).toBeGreaterThan(-1);
  });
});
