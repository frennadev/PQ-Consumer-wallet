import { describe, expect, it } from "vitest";
import { keepForFee, swapFeeLimit } from "../src/shared/fee-reserve.js";

describe("swap fee reserve", () => {
  it("keeps 10% over the fee limit", () => {
    expect(keepForFee(0n)).toBe(0n);
    expect(keepForFee(-1n)).toBe(0n);
    expect(keepForFee(1000n)).toBe(1100n);
  });

  it("a hybrid Max no longer holds three transfers", () => {
    // A hybrid transfer's fee limit is already most of the cost. Three times it was about 9.3 STRK
    // while the swap review showed about 2.35. starknet.js pads amount and price by 3/2, so the
    // limit is 9/4 of the likely fee of that same simulation.
    const transferLimit = 2_821_000_000_000_000_000n;
    const transferLikely = (transferLimit * 4n) / 9n;
    const reviewLikely = 2_350_000_000_000_000_000n;
    const oldReserve = keepForFee(transferLimit * 3n);
    expect(oldReserve).toBeGreaterThan(9_000_000_000_000_000_000n);
    const limit = swapFeeLimit(transferLimit, transferLikely, reviewLikely, 0n);
    const reserve = keepForFee(limit);
    expect(reserve).toBeLessThan(oldReserve);
    const enforced = (reviewLikely * transferLimit) / transferLikely;
    expect(reserve).toBe(keepForFee(enforced));
    expect(reserve).toBeGreaterThan(reviewLikely);
  });

  it("a classic Max holds enough for the swap, not only for a cheap transfer", () => {
    // Three times a cheap classical transfer was about 0.245 STRK, under the review's 0.329.
    const transferLimit = 74_300_000_000_000_000n;
    const transferLikely = (transferLimit * 4n) / 9n;
    const reviewLikely = 329_100_000_000_000_000n;
    const oldReserve = keepForFee(transferLimit * 3n);
    expect(oldReserve).toBeLessThan(250_000_000_000_000_000n);
    expect(oldReserve).toBeLessThan(reviewLikely);
    const enforced = (reviewLikely * transferLimit) / transferLikely;
    const reserve = keepForFee(swapFeeLimit(transferLimit, transferLikely, reviewLikely, 0n));
    expect(reserve).toBe(keepForFee(enforced));
    expect(reserve).toBeGreaterThan(reviewLikely);
  });

  it("uses the last simulated swap when that limit is the highest", () => {
    const known = 5_000_000_000_000_000_000n;
    expect(swapFeeLimit(100n, 40n, 50n, known)).toBe(known);
    expect(keepForFee(swapFeeLimit(100n, 40n, 50n, known))).toBe((known * 11n) / 10n);
  });

  it("ignores a zero gas estimate and a zero likely fee", () => {
    expect(swapFeeLimit(100n, 40n, 0n, 0n)).toBe(100n);
    expect(swapFeeLimit(100n, 0n, 50n, 0n)).toBe(100n);
    expect(swapFeeLimit(0n, 0n, 50n, 0n)).toBe(0n);
  });
});
