import { describe, it, expect } from "vitest";
import { encryptVault, decryptVault, WrongPasswordError } from "../src/background/vault.js";
import { formatUnits, parseUnits, isAddress } from "../src/shared/format.js";

// Light KDF params keep the test fast; production uses KDF_DEFAULT (N = 2^16).
const FAST = { N: 2 ** 10, r: 8, p: 1 };
const WORDS = "clip west volume icon sibling act dirt easily magnet fuel rigid robust lunar pause deer crisp reunion slogan wrist choice wisdom scene blossom salt";

describe("vault encryption", () => {
  it("round-trips the words", async () => {
    const blob = await encryptVault("correct horse", { mnemonic: WORDS }, FAST);
    expect(blob.ct).not.toContain("clip");
    expect(JSON.stringify(blob)).not.toContain(WORDS.split(" ")[0] + " ");
    expect((await decryptVault("correct horse", blob)).mnemonic).toBe(WORDS);
  });

  it("rejects a wrong password and tampering", async () => {
    const blob = await encryptVault("correct horse", { mnemonic: WORDS }, FAST);
    await expect(decryptVault("wrong horse!", blob)).rejects.toBeInstanceOf(WrongPasswordError);
    const flipped = { ...blob, ct: (blob.ct[0] === "a" ? "b" : "a") + blob.ct.slice(1) };
    await expect(decryptVault("correct horse", flipped)).rejects.toBeInstanceOf(WrongPasswordError);
  });

  it("uses a fresh salt and iv each time", async () => {
    const a = await encryptVault("correct horse", { mnemonic: WORDS }, FAST);
    const b = await encryptVault("correct horse", { mnemonic: WORDS }, FAST);
    expect(a.kdf.salt).not.toBe(b.kdf.salt);
    expect(a.iv).not.toBe(b.iv);
  });

  it("refuses short passwords", async () => {
    await expect(encryptVault("short", { mnemonic: WORDS }, FAST)).rejects.toThrow(/at least/);
  });

  it("opens a vault that stores imported secrets next to optional words", async () => {
    const blob = await encryptVault("correct horse", { imported: { acc: { scheme: "ed25519", secret: "AQID" } } }, FAST);
    expect(blob.ct).not.toContain("AQID");
    const opened = await decryptVault("correct horse", blob);
    expect(opened.mnemonic).toBeUndefined();
    expect(opened.imported?.acc.secret).toBe("AQID");
  });
});

describe("amount formatting", () => {
  it("parses and formats", () => {
    expect(parseUnits("1.5")).toBe(1500000000000000000n);
    expect(parseUnits("0.000000000000000001")).toBe(1n);
    expect(() => parseUnits("1e5")).toThrow();
    expect(() => parseUnits("-1")).toThrow();
    expect(formatUnits(1500000000000000000n)).toBe("1.5");
    expect(formatUnits(1n)).toBe("<0.000001");
    expect(formatUnits(0n)).toBe("0");
  });
  it("validates addresses", () => {
    expect(isAddress("0x343e3df576edca452f2cc6ac5247fc38a3641912f545e25468e3b7e7de1c0db")).toBe(true);
    expect(isAddress("0x0")).toBe(false);
    expect(isAddress("0x" + "f".repeat(64))).toBe(false);
    expect(isAddress("hello")).toBe(false);
  });
});
