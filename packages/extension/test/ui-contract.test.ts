// The browser e2e suites (e2e/*.mjs) drive the popup and approval window by visible text and a few
// class names. They need a funded account to run, so a redesign could break them silently. This
// test fails fast instead: every hook they rely on must still exist in the UI source.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ui = ["popup.tsx", "approve.tsx", "components.tsx", "send.tsx", "activity.tsx", "swap.tsx", "stake.tsx"].map((f) => readFileSync(resolve(__dirname, "../src/ui", f), "utf8")).join("\n")
  + readFileSync(resolve(__dirname, "../src/shared/signing-policy.ts"), "utf8");
const e2e = ["run.mjs", "emergency.mjs"].map((f) => readFileSync(resolve(__dirname, "../../../e2e", f), "utf8")).join("\n");

const texts = [
  // buttons
  "Create a new vault account", "Import wallet", "Continue", "Check", "Create wallet", "Unlock", "Deploy account",
  "Upgrade to hybrid", "Review upgrade", "Upgrade now", "Done", "Send", "Next", "Review",
  "Sign with ECDSA + Falcon and send", "Upgrade first", "Send with ECDSA only", "Swap with ECDSA only",
  "Approve with ECDSA only", "Sign with ECDSA only", "Review rotation", "Rotate now", "Register my keys now",
  "Review key registration", "Register keys now", "Remove Falcon from this account",
  "Review return to classical", "Return to classical now", "Connect", "Sign and send", "Reject",
  'aria-label="Settings"',
  // labels and messages
  "I wrote these words down", 'label="To"', 'label="Amount"', "I understand this",
  "no longer be quantum-safe", "Upgraded and verified", "Keys registered and verified", "Not deployed",
  "Rotated:", "is a classical account again", "View on Voyager", "Review test transfer", "Send test transfer",
  // classic (not upgraded) accounts
  "Classic · ECDSA", "Protect this account against quantum computers", "Optional",
  "Checking the account and estimating the fee", "Reset to defaults", "for the fee limit",
];

const classes = [/<ol class="words"/, /class="field"/, /class="label"/, /class="fee"/, /<ol class="calls"/, /class="error/];

describe("UI contract with the e2e suites", () => {
  it.each(texts)("keeps %s", (t) => expect(ui).toContain(t));
  it.each(classes.map((r) => [r.source, r] as const))("keeps %s", (_, r) => expect(ui).toMatch(r));
  it("the send flow in e2e goes through the Next step", () => expect(e2e).toMatch(/click\(popup, "Next"\)/));
});
