import { describe, it, expect } from "vitest";
import { looksIncompleteAddress, padAddress, parseSendAmount } from "../src/shared/input.js";

const ok = (s: string, d = 18) => { const r = parseSendAmount(s, d, "USDC"); if (!r.ok) throw new Error(r.error); return r.wei; };
const err = (s: string, d = 18) => { const r = parseSendAmount(s, d, "USDC"); if (r.ok) throw new Error(`parsed ${s}`); return r.error; };

describe("send amounts", () => {
  it("reads plain decimals with a dot or a lone comma", () => {
    expect(ok("1.5", 6)).toBe(1_500_000n);
    expect(ok("1,5", 6)).toBe(1_500_000n);
    expect(ok(".5", 6)).toBe(500_000n);
    expect(ok(" 42 ", 0)).toBe(42n);
  });
  it("with both separators, the first is the thousands separator", () => {
    expect(ok("1,234.5", 2)).toBe(123_450n);
    expect(ok("1.234,5", 2)).toBe(123_450n);
    expect(ok("1,234,567.25", 2)).toBe(123_456_725n);
    expect(err("1,23.5")).toMatch(/not clear/);
    expect(err("1.2,3.4")).toMatch(/not clear/);
  });
  it("a lone comma before exactly three digits is ambiguous: asks for a dot", () => {
    expect(err("1,234")).toMatch(/Use a dot for decimals/);
    expect(ok("1,234,567", 0)).toBe(1_234_567n);
  });
  it("refuses exponents, signs and junk", () => {
    expect(err("1e18")).toMatch(/e notation/);
    expect(err("-1")).toMatch(/positive/);
    expect(err("+1")).toMatch(/positive/);
    expect(err("12abc")).toMatch(/digits/);
    expect(err("")).toMatch(/Enter an amount/);
    expect(err(".")).toMatch(/Enter an amount/);
  });
  it("says how many decimals the token allows", () => {
    expect(err("1.1234567", 6)).toBe("USDC allows at most 6 decimals.");
    expect(err("1.5", 0)).toBe("USDC only allows whole numbers.");
  });
});

describe("addresses", () => {
  it("pads to 0x + 64 hex digits", () => {
    expect(padAddress("0x717bb53016d25bd2b449659e0185b5fc3444196758db3ddcaa3cd40f667324d")).toBe("0x0717bb53016d25bd2b449659e0185b5fc3444196758db3ddcaa3cd40f667324d");
    expect(padAddress("0x1")).toHaveLength(66);
  });
  it("flags a cut-off address", () => {
    expect(looksIncompleteAddress("0x1234")).toBe(true);
    expect(looksIncompleteAddress("0x717bb53016d25bd2b449659e0185b5fc3444196758db3ddcaa3cd40f667324d")).toBe(false);
  });
});
