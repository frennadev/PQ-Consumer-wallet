// Gate 11 (extension side): property-based fuzzing of what a dapp can get signed (threat model E1)
// and of the encrypted vault.
import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { GUARD_INSTANCE } from "@pq-vault/kit";
import { assertDappCallsAllowed, CallRefusedError } from "../src/background/policy.js";
import { encryptVault, decryptVault, WrongPasswordError } from "../src/background/vault.js";

const P = 2n ** 251n + 17n * 2n ** 192n + 1n;
const ACCOUNT = 0x2e0ab5a790f6a73616e4422a040e8ea848ac02e6a4ccce8f504b3b60040abcbn;
const GUARD = BigInt(GUARD_INSTANCE);
const address = fc.bigInt({ min: 1n, max: 2n ** 251n - 1n });

/** Ways to write the same number that BigInt() accepts. */
const spellings = (x: bigint) =>
  fc.constantFrom(
    "0x" + x.toString(16),
    "0x" + x.toString(16).toUpperCase(),
    "0X" + x.toString(16),
    "0x" + x.toString(16).padStart(64, "0"),
    x.toString(10),
    " 0x" + x.toString(16) + " ",
  );
const call = (to: string, entrypoint = "transfer") => ({ contractAddress: to, entrypoint });

describe("dapp policy: no call may reach the account itself or the guard", () => {
  it("refuses the account in any spelling, anywhere in the call list", () => {
    fc.assert(fc.property(
      fc.array(address.filter((a) => a !== ACCOUNT && a !== GUARD), { maxLength: 4 }),
      fc.nat(4), spellings(ACCOUNT), fc.string(),
      (others, at, self, entrypoint) => {
        const calls = others.map((a) => call("0x" + a.toString(16)));
        calls.splice(Math.min(at, calls.length), 0, call(self, entrypoint));
        expect(() => assertDappCallsAllowed(calls, "0x" + ACCOUNT.toString(16))).toThrow(CallRefusedError);
      }), { numRuns: 500 });
  });

  it("refuses the guard in any spelling", () => {
    fc.assert(fc.property(spellings(GUARD), (g) => {
      expect(() => assertDappCallsAllowed([call(g)], "0x" + ACCOUNT.toString(16))).toThrow(/guard/);
    }));
  });

  it("refuses addresses outside the contract address range (would alias modulo the field)", () => {
    fc.assert(fc.property(fc.oneof(
      fc.constant(ACCOUNT + P), fc.constant(ACCOUNT + 2n * P), fc.constant(GUARD + P),
      fc.bigInt({ min: 2n ** 251n, max: 2n ** 300n }), fc.constant(0n),
    ), (x) => {
      expect(() => assertDappCallsAllowed([call("0x" + x.toString(16))], "0x" + ACCOUNT.toString(16))).toThrow(CallRefusedError);
    }), { numRuns: 300 });
  });

  it("refuses anything that is not a number", () => {
    fc.assert(fc.property(fc.string().filter((s) => { try { BigInt(s); return false; } catch { return true; } }), (s) => {
      expect(() => assertDappCallsAllowed([call(s)], "0x" + ACCOUNT.toString(16))).toThrow(CallRefusedError);
    }), { numRuns: 300 });
  });

  it("lets ordinary calls through to the approval window", () => {
    fc.assert(fc.property(fc.array(address.filter((a) => a !== ACCOUNT && a !== GUARD), { minLength: 1, maxLength: 5 }), (to) => {
      expect(() => assertDappCallsAllowed(to.map((a) => call("0x" + a.toString(16))), "0x" + ACCOUNT.toString(16))).not.toThrow();
    }), { numRuns: 300 });
  });
});

describe("vault: tampering is always detected", () => {
  // Low scrypt cost: the property is about AES-GCM, not the KDF.
  const fast = { N: 2 ** 10, r: 8, p: 1 };
  const words = "abandon ".repeat(23) + "art";

  it("any changed byte of the ciphertext, IV or salt fails like a wrong password", async () => {
    const blob = await encryptVault("correct horse battery", { mnemonic: words }, fast);
    await fc.assert(fc.asyncProperty(
      fc.constantFrom("ct", "iv", "salt"), fc.nat(), fc.integer({ min: 1, max: 255 }),
      async (field, pos, x) => {
        const hex = field === "salt" ? blob.kdf.salt : blob[field as "ct" | "iv"];
        const bytes = Buffer.from(hex, "hex");
        bytes[pos % bytes.length]! ^= x;
        const bad = field === "salt" ? { ...blob, kdf: { ...blob.kdf, salt: bytes.toString("hex") } } : { ...blob, [field]: bytes.toString("hex") };
        await expect(decryptVault("correct horse battery", bad)).rejects.toThrow(WrongPasswordError);
      }), { numRuns: 60 });
  });

  it("any other password fails", async () => {
    const blob = await encryptVault("correct horse battery", { mnemonic: words }, fast);
    await fc.assert(fc.asyncProperty(fc.string({ minLength: 1, maxLength: 40 }).filter((p) => p.normalize("NFKC") !== "correct horse battery"), async (pw) => {
      await expect(decryptVault(pw, blob)).rejects.toThrow(WrongPasswordError);
    }), { numRuns: 40 });
  });

  it("changed KDF parameters fail (they change the key)", async () => {
    const blob = await encryptVault("correct horse battery", { mnemonic: words }, fast);
    await fc.assert(fc.asyncProperty(fc.constantFrom({ N: 2 ** 11, r: 8, p: 1 }, { N: 2 ** 10, r: 4, p: 1 }, { N: 2 ** 10, r: 8, p: 2 }), async (k) => {
      await expect(decryptVault("correct horse battery", { ...blob, kdf: { ...blob.kdf, ...k } })).rejects.toThrow(WrongPasswordError);
    }), { numRuns: 3 });
  });
});
