import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { classifyPq, explorerUrl, mergeActivity } from "../src/shared/activity.js";
import { vectorMigrateGuarantee } from "../src/shared/vector-review.js";

const vectorUi = readFileSync(resolve(__dirname, "../src/ui/vector.tsx"), "utf8");
const mainnetUi = readFileSync(resolve(__dirname, "../src/ui/multichain.tsx"), "utf8");
const approve = readFileSync(resolve(__dirname, "../src/ui/approve.tsx"), "utf8");
const card = readFileSync(resolve(__dirname, "../src/ui/sign-preview.tsx"), "utf8");

describe("Vector one-tap migrate UX", () => {
  it("offers Upgrade to ML-DSA-44 and shows the same-address guarantee on confirm", () => {
    expect(vectorUi).toContain("Upgrade to ML-DSA-44");
    expect(vectorUi).toContain("vectorMigratePrepare");
    expect(vectorUi).toContain("vectorMigrateSend");
    expect(vectorUi).toContain("Address before");
    expect(vectorUi).toContain("Address after");
    expect(vectorUi).toContain("Verifier before");
    expect(vectorUi).toContain("Verifier after");
    expect(vectorUi).toContain("SolanaSignCard");
    expect(vectorUi).toContain("The Solana address and balances stay the same");
    expect(vectorUi).not.toContain("Rotate key to ML-DSA-44");
  });

  it("keeps the mainnet home on the Falcon vault", () => {
    expect(mainnetUi).toContain("Creating a vault here is not available yet");
    expect(mainnetUi).toContain("Older vaults that already exist can still move and close");
    expect(mainnetUi).not.toContain("ML-DSA-44 is not offered");
    expect(mainnetUi).not.toContain("Upgrade to ML-DSA-44");
    expect(mainnetUi).toContain('state.settings.solanaCluster === "vector"');
  });

  it("records the migrate with a Vector · ML-DSA-44 badge and a Devnet explorer link", () => {
    const row = mergeActivity([[{
      id: "VecUpgradeSig",
      chain: "solana",
      cluster: "vector",
      time: Date.now(),
      status: "confirmed",
      action: "Vector Migrate",
      summary: "Ed25519 to ML-DSA-44",
      local: true,
      schemeHint: "mldsa",
      signedByAccount: true,
    }]])[0]!;
    expect(classifyPq(row)).toEqual({ badge: "Vector · ML-DSA-44", scheme: "Vector · ML-DSA-44" });
    expect(row.badge).toBe("Vector · ML-DSA-44");
    expect(row.explorerUrl).toBe(explorerUrl({ id: "VecUpgradeSig", chain: "solana", cluster: "vector" }));
    expect(row.explorerUrl).toContain("cluster=devnet");
  });

  it("states that the address before equals the address after", () => {
    const facts = vectorMigrateGuarantee("VecAddr111", "SysAddr111");
    expect(facts.addressBefore).toBe(facts.addressAfter);
    expect(facts.verifierBefore).toBe("Ed25519");
    expect(facts.verifierAfter).toBe("ML-DSA-44");
    expect(facts.sameAddress).toBe(true);
  });
});

describe("pre-sign expiry and decoding chrome", () => {
  it("always shows expiry and decoded instructions on the Rabby-style card", () => {
    expect(card).toContain("Expires");
    expect(card).toContain("Decoded instructions");
    expect(card).toContain("Does not expire");
    expect(approve).toContain("SolanaSignCard");
  });
});
