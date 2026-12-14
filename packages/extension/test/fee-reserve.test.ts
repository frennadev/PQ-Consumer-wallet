import { describe, expect, it } from "vitest";
import { keepForFee } from "../src/shared/fee-reserve.js";

describe("fee reserve", () => {
  it("keeps 10% over the fee limit", () => {
    expect(keepForFee(0n)).toBe(0n);
    expect(keepForFee(-1n)).toBe(0n);
    expect(keepForFee(1000n)).toBe(1100n);
    // The review figure from a classic swap: 0.445584 STRK, plus 10%, is 0.4901424.
    expect(keepForFee(445_584_000_000_000_000n)).toBe(490_142_400_000_000_000n);
  });
});