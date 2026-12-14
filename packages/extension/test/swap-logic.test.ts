// Amount input parsing (shared with Send) and the pure rules behind the swap screen.
import { describe, expect, it } from "vitest";
import { fitDecimals, parseAmountInput, parseUnits } from "../src/shared/format.js";
import {
  fmtScaled, impactBps, impactStillAccepted, isExpiredError, isFreshQuote, isPermanentQuoteError, parseCustomSlippage,
  preparedMismatch, quoteHeaderBusy, quoteRetryMs, rateText, restoreSlippage, swapInputSize,
} from "../src/ui/swap-logic.js";

const ok = (input: string, decimals = 18) => {
  const r = parseAmountInput(input, decimals);
  if (!r.ok) throw new Error(`expected ok for ${input}: ${r.error}`);
  return r.value;
};
const bad = (input: string, decimals = 18) => {
  const r = parseAmountInput(input, decimals);
  if (r.ok) throw new Error(`expected an error for ${input}, got ${r.value}`);
  return r.error;
};

describe("parseAmountInput", () => {
  it("reads plain numbers and partial input", () => {
    expect(ok("")).toBe("");
    expect(ok("1.5")).toBe("1.5");
    expect(ok(".5")).toBe("0.5");
    expect(ok("1.")).toBe("1");
    expect(ok("007")).toBe("7");
    expect(ok(" 2 ")).toBe("2");
    expect(ok("1.234")).toBe("1.234");
  });

  it("reads both separators: the first kind is the thousands one", () => {
    expect(ok("1,234.56")).toBe("1234.56");
    expect(ok("1.234,56")).toBe("1234.56");
    expect(ok("1,234,567.8")).toBe("1234567.8");
    expect(ok("1.234.567,8")).toBe("1234567.8");
    expect(parseUnits(ok("1,234.56"), 18)).toBe(123456n * 10n ** 16n);
  });

  it("reads a lone comma as a decimal point unless it is followed by exactly 3 digits", () => {
    expect(ok("1,5")).toBe("1.5");
    expect(ok("0,05")).toBe("0.05");
    expect(ok("0,234")).toBe("0.234");
    expect(bad("1,234")).toMatch(/1234 or 1\.234/);
    expect(ok("1,234,567")).toBe("1234567");
  });

  it("refuses exponents, signs, letters and broken grouping instead of rewriting them", () => {
    expect(bad("1e-5")).toMatch(/number/);
    expect(bad("1e3")).toMatch(/number/);
    expect(bad("1E3")).toMatch(/number/);
    expect(bad("-3")).toMatch(/number/);
    expect(bad("+3")).toMatch(/number/);
    expect(bad("abc")).toMatch(/number/);
    expect(bad("1.2.3")).toMatch(/decimal point/);
    expect(bad("12,34.5")).toMatch(/separators/);
    expect(bad("1.234,5,6")).toMatch(/separators/);
  });

  it("flags too many decimals and any decimals for a 0-decimal token", () => {
    expect(bad("0.1234567", 6)).toMatch(/At most 6/);
    expect(ok("0.123456", 6)).toBe("0.123456");
    expect(bad("1.5", 0)).toMatch(/no decimal places/);
    expect(ok("12", 0)).toBe("12");
    expect(ok("12.", 0)).toBe("12");
  });

  it("fitDecimals cuts to the new token's decimals", () => {
    expect(fitDecimals("1.23456789", 4)).toBe("1.2345");
    expect(fitDecimals("1.5", 0)).toBe("1");
    expect(fitDecimals("2", 6)).toBe("2");
  });
});

const key = { sellToken: "0x1", buyToken: "0x2", sellAmount: "100", slippage: 0.01 };

describe("swap quote rules", () => {
  it("a quote is fresh only for the same pair, amount and slippage", () => {
    expect(isFreshQuote(key, { ...key, sellToken: "0x0001" })).toBe(true);
    expect(isFreshQuote(key, { ...key, sellAmount: "101" })).toBe(false);
    expect(isFreshQuote(key, { ...key, buyToken: "0x3" })).toBe(false);
    expect(isFreshQuote(key, { ...key, slippage: 0.03 })).toBe(false);
    expect(isFreshQuote(null, key)).toBe(false);
  });

  it("backs off 15/30/60 s after failures and never retries a permanent error", () => {
    expect(quoteRetryMs(1, "The swap service did not answer. Try again.")).toBe(15_000);
    expect(quoteRetryMs(2, "x")).toBe(30_000);
    expect(quoteRetryMs(3, "x")).toBe(60_000);
    expect(quoteRetryMs(4, "x")).toBeNull();
    expect(quoteRetryMs(9, "x")).toBeNull();
    expect(quoteRetryMs(1, "No swap route for this pair on this network. Try another amount or token.")).toBeNull();
    expect(quoteRetryMs(1, "Amount is more than the balance.")).toBeNull();
    expect(quoteRetryMs(1, "Your upgrade is still finishing. Wait for it, then try again.")).toBeNull();
    expect(isPermanentQuoteError("The swap service is rate limited (AVNU 429).")).toBe(false);
    expect(isPermanentQuoteError("Choose Upgrade first, or confirm ECDSA only.")).toBe(true);
    expect(isPermanentQuoteError("this account is upgraded to hybrid")).toBe(true);
  });

  it("shrinks the amount field only after 9, 13 and 17 characters", () => {
    expect(swapInputSize("")).toBe("");
    expect(swapInputSize("123456789")).toBe("");
    expect(swapInputSize("1234567890")).toBe("swap-input--md");
    expect(swapInputSize("1234567890123")).toBe("swap-input--md");
    expect(swapInputSize("12345678901234")).toBe("swap-input--sm");
    expect(swapInputSize("12345678901234567")).toBe("swap-input--sm");
    expect(swapInputSize("123456789012345678")).toBe("swap-input--xs");
    expect(swapInputSize("4444577.900000000000000000")).toBe("swap-input--xs");
  });

  it("price impact falls back to the USD difference", () => {
    expect(impactBps({ priceImpactBps: -40, sellUsd: 100, buyUsd: 50 })).toBe(-40);
    expect(impactBps({ priceImpactBps: null, sellUsd: 100, buyUsd: 90 })).toBeCloseTo(-1000);
    expect(impactBps({ priceImpactBps: null, sellUsd: 0, buyUsd: 90 })).toBeNull();
    expect(impactBps({ priceImpactBps: null })).toBeNull();
  });

  it("an accepted impact needs a new confirmation when the quote gets worse", () => {
    expect(impactStillAccepted(-600, -600)).toBe(true);
    expect(impactStillAccepted(-600, -550)).toBe(true);
    expect(impactStillAccepted(-600, -700)).toBe(false);
    expect(impactStillAccepted(null, -700)).toBe(false);
  });

  it("formats tiny values with significant digits instead of 0", () => {
    expect(fmtScaled(1234n, 18)).toBe("0.000000000000001234");
    expect(fmtScaled(5n * 10n ** 11n, 18)).toBe("0.0000005");
    expect(fmtScaled(15n * 10n ** 17n, 18)).toBe("1.5");
    expect(fmtScaled(0n, 18)).toBe("0");
    expect(fmtScaled(123456789n * 10n ** 14n, 18)).toBe("12,345.67");
  });

  it("rates keep their digits both ways", () => {
    // 1,000,000 MEME (18 dec) for 0.0001 ETH (18 dec)
    const q = { sellAmount: (10n ** 24n).toString(), buyAmount: (10n ** 14n).toString(), sellDecimals: 18, buyDecimals: 18 };
    expect(rateText(q, "MEME", "ETH")).toBe("1 MEME = 0.0000000001 ETH");
    expect(rateText(q, "MEME", "ETH", true)).toBe("1 ETH = 10,000,000,000 MEME");
    // 6-decimal USDC for 18-decimal STRK
    const u = { sellAmount: "1000000", buyAmount: (25n * 10n ** 17n).toString(), sellDecimals: 6, buyDecimals: 18 };
    expect(rateText(u, "USDC", "STRK")).toBe("1 USDC = 2.5 STRK");
  });

  it("refuses a prepared swap that differs from the one shown", () => {
    const shown = { sellToken: "0x1", buyToken: "0x2", sellAmount: "100", minReceived: "90" };
    expect(preparedMismatch(shown, { ...shown })).toBeNull();
    expect(preparedMismatch(shown, { ...shown, sellAmount: "200" })).toMatch(/did not match/);
    expect(preparedMismatch(shown, { ...shown, buyToken: "0x3" })).toMatch(/did not match/);
    expect(preparedMismatch(shown, { ...shown, minReceived: "89" })).toMatch(/lower minimum/);
  });

  it("knows the expired errors from both steps", () => {
    expect(isExpiredError("This quote expired. Get a new one.")).toBe(true);
    expect(isExpiredError("this quote expired: review the transaction again")).toBe(true);
    expect(isExpiredError("Slippage changed. Get a new quote.")).toBe(true);
    expect(isExpiredError("No swap route")).toBe(false);
  });

  it("custom slippage: 0.01-50%, and a remembered value is checked again", () => {
    expect(parseCustomSlippage("")).toEqual({ ok: true, value: null });
    expect(parseCustomSlippage("0.5")).toEqual({ ok: true, value: 0.005 });
    expect(parseCustomSlippage("2,5")).toEqual({ ok: true, value: 0.025 });
    expect(parseCustomSlippage("50")).toEqual({ ok: true, value: 0.5 });
    expect(parseCustomSlippage("0")).toMatchObject({ ok: false, error: "Enter 0.01–50%" });
    expect(parseCustomSlippage("51")).toMatchObject({ ok: false });
    expect(parseCustomSlippage("0.001")).toMatchObject({ ok: false });
    expect(parseCustomSlippage("-1")).toMatchObject({ ok: false });
    expect(restoreSlippage("0.02", 0.01)).toBe(0.02);
    expect(restoreSlippage("0.9", 0.01)).toBe(0.01);
    expect(restoreSlippage(null, 0.01)).toBe(0.01);
    expect(restoreSlippage("junk", 0.01)).toBe(0.01);
  });
});

describe("quote header", () => {
  it("spins only while the first quote is loading", () => {
    expect(quoteHeaderBusy(true, false)).toBe(true);
    expect(quoteHeaderBusy(true, true)).toBe(false);
    expect(quoteHeaderBusy(false, false)).toBe(false);
    expect(quoteHeaderBusy(false, true)).toBe(false);
  });
});
