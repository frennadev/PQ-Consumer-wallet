// Token metadata decoding and which balances the wallet shows. No network.
import { byteArray, shortString } from "starknet";
import { describe, expect, it } from "vitest";
import { cleanTokenText, decodeCairoString, parseDecimals, visibleHeld } from "../src/background/tokens.js";

const feltsOf = (s: string): string[] => {
  const b = byteArray.byteArrayFromString(s);
  return [String(b.data.length), ...b.data.map(String), String(b.pending_word), String(b.pending_word_len)];
};

describe("ERC-20 strings and decimals", () => {
  it("reads a short-string symbol", () => {
    expect(decodeCairoString([shortString.encodeShortString("USDC")])).toBe("USDC");
  });

  it("reads a ByteArray name", () => {
    expect(decodeCairoString(feltsOf("USD Coin"))).toBe("USD Coin");
  });

  it("refuses a truncated ByteArray", () => {
    expect(() => decodeCairoString(["0x2", "0x1"])).toThrow(/bad byte array/);
  });

  it("accepts decimals in range and refuses the rest", () => {
    expect(parseDecimals(["0x12"])).toBe(18);
    expect(parseDecimals(["6"])).toBe(6);
    expect(() => parseDecimals(["37"])).toThrow(/unusual/);
    expect(() => parseDecimals(["-1"])).toThrow(/unusual/);
    expect(() => parseDecimals([])).toThrow(/no decimals/);
  });

  it("keeps printable text only", () => {
    expect(cleanTokenText(" USDC\u0000 ", 12)).toBe("USDC");
    expect(cleanTokenText("abcdefghijklmno", 4)).toBe("abcd");
  });
});

describe("which token balances are shown", () => {
  const row = (token: string, balance: string | null, watched = false) => ({ token, balance, watched });

  it("shows a discovered token only when the balance is positive", () => {
    expect(visibleHeld([row("0x1", "0"), row("0x2", "5"), row("0x3", null)]).map((r) => r.token)).toEqual(["0x2"]);
  });

  it("shows a token the user added even at zero, and hides a failed read that was not added", () => {
    expect(visibleHeld([row("0x1", "0", true), row("0x2", null, true), row("0x3", null)]).map((r) => r.token)).toEqual(["0x1", "0x2"]);
  });

  it("ignores a balance that is not a number", () => {
    expect(visibleHeld([row("0x1", "nope")])).toEqual([]);
  });
});
