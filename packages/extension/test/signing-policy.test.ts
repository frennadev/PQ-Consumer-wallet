import { describe, expect, it } from "vitest";
import {
  CONNECT_CLASSICAL, ECDSA_ACK_REQUIRED, ECDSA_WARNING, HOLD_APPROVE, HOLD_SEND, HOLD_STAKE, JUST_UPGRADED, JUST_UPGRADED_REOPEN,
  REGISTER_FIRST, UPGRADE_FIRST, UPGRADE_HOLD, ecdsaOnlyLabel, signingGate, upgradeInFlight, upgradedDuringReview, type TxVerb,
} from "../src/shared/signing-policy.js";

const classical = { status: "classical" as const };
const hybrid = { status: "hybrid" as const };

describe("signingGate", () => {
  it.each([
    ["undeployed", { status: "undeployed" as const }, "undeployed"],
    ["undeployed wins over emergency", { status: "undeployed" as const, emergency: "x", cannotSign: "y", upgrade: "in-flight" as const }, "undeployed"],
    ["emergency over hybrid", { status: "hybrid" as const, emergency: "Keys are exposed" }, "register-keys"],
    ["cannot-sign over classical", { ...classical, cannotSign: "This wallet cannot sign for this account: guardian." }, "cannot-sign"],
    ["hybrid", hybrid, "hybrid"],
    ["hybrid wins over an in-flight flag", { ...hybrid, upgrade: "in-flight" as const }, "hybrid"],
    ["hold while upgrading", { ...classical, upgrade: "in-flight" as const }, "hold-upgrading"],
    ["classical warns", classical, "ecdsa-warn"],
  ] as const)("%s", (_name, account, kind) => {
    expect(signingGate(account).kind).toBe(kind);
  });

  it("cannot-sign keeps the existing message", () => {
    const why = "This wallet cannot sign for this account: guardian.";
    const gate = signingGate({ ...classical, cannotSign: why });
    expect(gate).toEqual({ kind: "cannot-sign", why });
  });
});

describe("upgradeInFlight", () => {
  const id = "a1";
  it("is set on step 1 or 2 with no error", () => {
    expect(upgradeInFlight(id, { accountId: id, step: 1 })).toBe("in-flight");
    expect(upgradeInFlight(id, { accountId: id, step: 2 })).toBe("in-flight");
  });
  it("is set when a txHash exists and verification failed", () => {
    expect(upgradeInFlight(id, { accountId: id, step: 1, txHash: "0xabc", error: "could not read keys" })).toBe("in-flight");
    expect(upgradeInFlight(id, { accountId: id, step: 2, txHash: "0xabc", error: "verify failed" })).toBe("in-flight");
  });
  it("is not set when the upgrade failed before a transaction was sent", () => {
    expect(upgradeInFlight(id, { accountId: id, step: 1, error: "not enough STRK" })).toBeUndefined();
  });
  it("is not set for another account, a finished upgrade, or no progress", () => {
    expect(upgradeInFlight(id, { accountId: "other", step: 1 })).toBeUndefined();
    expect(upgradeInFlight(id, { accountId: id, step: 3 })).toBeUndefined();
    expect(upgradeInFlight(id, { accountId: id, step: 4 })).toBeUndefined();
    expect(upgradeInFlight(id, null)).toBeUndefined();
    expect(upgradeInFlight(id, undefined)).toBeUndefined();
  });
});

describe("copy", () => {
  const verbs: TxVerb[] = ["send", "swap", "stake", "approve", "sign"];

  it("every warning says not quantum-safe and names ECDSA only", () => {
    for (const verb of verbs) {
      expect(ECDSA_WARNING[verb]).toMatch(/not quantum-safe/);
      expect(ECDSA_WARNING[verb]).toMatch(/ECDSA only/);
      expect(ECDSA_WARNING[verb]).not.toMatch(/\u2014/);
    }
  });

  it("dapp warnings say upgrading closes the request", () => {
    expect(ECDSA_WARNING.approve).toMatch(/Upgrading closes this request/);
    expect(ECDSA_WARNING.sign).toMatch(/Upgrading closes this request/);
    expect(ECDSA_WARNING.send).not.toMatch(/closes this request/);
  });

  it("ecdsaOnlyLabel for every verb and for stake CTAs", () => {
    expect(ecdsaOnlyLabel("send")).toBe("Send with ECDSA only");
    expect(ecdsaOnlyLabel("swap")).toBe("Swap with ECDSA only");
    expect(ecdsaOnlyLabel("stake")).toBe("Stake with ECDSA only");
    expect(ecdsaOnlyLabel("approve")).toBe("Approve with ECDSA only");
    expect(ecdsaOnlyLabel("sign")).toBe("Sign with ECDSA only");
    expect(ecdsaOnlyLabel("stake", "Sign and claim")).toBe("Claim with ECDSA only");
    expect(ecdsaOnlyLabel("stake", "Sign and cancel unstaking")).toBe("Cancel unstaking with ECDSA only");
    expect(ecdsaOnlyLabel("stake", "Sign and stake")).toBe("Stake with ECDSA only");
  });

  it("the shared labels stay exact", () => {
    expect(UPGRADE_FIRST).toBe("Upgrade first");
    expect(ECDSA_ACK_REQUIRED).toBe("Choose Upgrade first, or confirm ECDSA only.");
    expect(UPGRADE_HOLD).toMatch(/still finishing/);
    expect(JUST_UPGRADED).toBe("This account was just upgraded. Review again to sign with ECDSA and Falcon.");
    expect(JUST_UPGRADED_REOPEN).toMatch(/Close this screen and open the wallet again/);
    expect(HOLD_SEND).toMatch(/You can send once it is done/);
    expect(HOLD_STAKE).toMatch(/once it is done/);
    expect(HOLD_APPROVE).toMatch(/Reject this request/);
    expect(REGISTER_FIRST).toMatch(/Register keys now/);
    expect(CONNECT_CLASSICAL).toMatch(/not upgraded yet/);
    expect(upgradedDuringReview(JUST_UPGRADED)).toBe(true);
    expect(upgradedDuringReview("refusing to sign: this account is upgraded to hybrid, so it needs ECDSA and Falcon signatures.")).toBe(true);
    expect(upgradedDuringReview("Not enough STRK")).toBe(false);
  });
});
