// The Add account screen is what the account switcher opens. These hooks are the create-account
// flow and the import form that was already there. The browser e2e suite clicks the empty-home
// wording ("Create a new vault account") and the onboarding wording ("Create wallet"), so
// those strings have to stay too.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const popup = readFileSync(resolve(__dirname, "../src/ui/popup.tsx"), "utf8");

function sourceOf(name: string): string {
  const start = popup.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`missing function ${name}`);
  const next = popup.indexOf("\nfunction ", start + 1);
  return popup.slice(start, next < 0 ? undefined : next);
}

describe("Add account screen", () => {
  const src = sourceOf("AddAccount");

  it("keeps the import form and still sends it to importAccount", () => {
    expect(src).toContain("Account address");
    expect(src).toContain("Which wallet created it?");
    expect(src).toContain("Name (optional)");
    expect(src).toContain("Check and add");
    expect(src).toContain('rpc("importAccount"');
    expect(src).toContain('value={profile}');
    // The wallet-type choices sit just above the component and are what the select renders.
    expect(popup).toContain("Ready / Argent X");
    expect(popup).toContain("Braavos");
    expect(popup).toContain("OpenZeppelin / created by this wallet");
  });

  it("creates the next account from these words and can look for more", () => {
    expect(src).toContain("Create new account");
    expect(src).toContain('rpc("createAccount")');
    expect(src).toContain("Find more accounts");
    expect(src).toContain('rpc<{ id: string }[]>("discover")');
    expect(src).toContain('rpc("select"');
    expect(src).toContain("not deployed");
    expect(src).toContain("rename it in Settings");
    // A failed create stays on this screen; success returns home, where the new account is selected.
    expect(src).toContain("await rpc(\"createAccount\"); onBack()");
  });

  it("leaves onboarding and the empty home on their existing buttons", () => {
    const home = sourceOf("Home");
    const onboard = sourceOf("Onboarding");
    expect(home).toContain("Create a new vault account");
    expect(home).toContain('rpc("createAccount")');
    expect(home).toContain('rpc<unknown[]>("discover")');
    expect(onboard).toContain("Create wallet");
    expect(onboard).toContain("Import wallet");
    expect(onboard).not.toContain("Find more accounts");
    expect(sourceOf("AccountTray")).toContain("Add account");
    expect(sourceOf("AccountSettings")).toContain('rpc("rename"');
  });
});
