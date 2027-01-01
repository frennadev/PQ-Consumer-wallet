import { describe, expect, it } from "vitest";
import { SCHEME_MLDSA, VAULT_LEN, VAULT_LEN_MLDSA } from "../../extension/src/shared/solana-vault";
import { resolveVaultScheme } from "../src/chain/scheme";

function mldsaAccount(): Uint8Array {
  const data = new Uint8Array(VAULT_LEN_MLDSA);
  data.set(new TextEncoder().encode("AETHRVT1"));
  data[9] = SCHEME_MLDSA;
  return data;
}

function falconAccount(): Uint8Array {
  const data = new Uint8Array(VAULT_LEN);
  data.set(new TextEncoder().encode("AETHRVT1"));
  data[9] = 1;
  return data;
}

describe("resolveVaultScheme", () => {
  it("reads scheme 2 from the chain when the wallet record has no scheme", () => {
    expect(resolveVaultScheme(undefined, null, mldsaAccount())).toBe("mldsa");
  });

  it("prefers an on-chain pure vault over a Falcon PDA when the record has no scheme", () => {
    expect(resolveVaultScheme(undefined, falconAccount(), mldsaAccount())).toBe("mldsa");
  });

  it("reads a pure vault by size when the scheme byte is missing", () => {
    const sized = mldsaAccount();
    sized[9] = 0;
    expect(resolveVaultScheme(undefined, null, sized)).toBe("mldsa");
    const compact = new Uint8Array(4164);
    compact.set(new TextEncoder().encode("AETHRVT1"));
    expect(resolveVaultScheme(undefined, null, compact)).toBe("mldsa");
  });

  it("reads a Falcon or legacy account from the chain when the record has no scheme", () => {
    expect(resolveVaultScheme(undefined, falconAccount(), null)).toBe("falcon");
    expect(resolveVaultScheme(undefined, new Uint8Array(VAULT_LEN), null)).toBe("falcon");
  });

  it("lets an explicit wallet record win over either chain account", () => {
    expect(resolveVaultScheme("falcon", falconAccount(), mldsaAccount())).toBe("falcon");
    expect(resolveVaultScheme("mldsa", falconAccount(), null)).toBe("mldsa");
  });

  it("stays Falcon when the record and both accounts are missing", () => {
    expect(resolveVaultScheme(undefined, null, null)).toBe("falcon");
  });
});
