import { describe, expect, it } from "vitest";
import { decodeLaunchedToken, encodeCurveBuy, quoteCurveBuy, quoteCurveSell } from "../src/shared/xlayer-curve.js";
import { formatXlayerPrice, formatXlayerValue, hideXlayerSpam, priceFromStableQuote, suggestedSlippageBps, swapWarnings } from "../src/shared/xlayer-format.js";
import { lifiQuoteUrl, lifiRoutesBody, readLifiQuote, readLifiRoutes } from "../src/shared/xlayer-lifi.js";
import { encodeV2Swap, v2Paths } from "../src/shared/xlayer-swap.js";
import { WOKB } from "../src/shared/xlayer-net.js";
import { selector } from "../src/shared/xlayer-codec.js";

describe("tiny X Layer prices", () => {
  it("keeps a sub-cent unit price readable", () => {
    expect(formatXlayerPrice(0.0000184)).toBe("$0.0000184");
    expect(formatXlayerPrice(0.0000184)).not.toBe("$0.00");
    expect(formatXlayerPrice(91.5)).toBe("$91.50");
    expect(formatXlayerValue(0.004)).toBe("< $0.01");
    expect(formatXlayerValue(12.3)).toBe("$12.30");
  });
});

describe("spam and warnings", () => {
  it("hides an unpriced unknown coin and keeps a priced meme", () => {
    expect(hideXlayerSpam({ symbol: "SCAM", balance: "1000", decimals: 18 })).toBe(true);
    expect(hideXlayerSpam({ symbol: "MEME", balance: (10n ** 24n).toString(), decimals: 18, usd: 0.0000184 })).toBe(false);
    expect(hideXlayerSpam({ symbol: "OKB", native: true, balance: "1", decimals: 18 })).toBe(false);
    expect(hideXlayerSpam({ symbol: "DUST", watched: true, balance: "1", decimals: 18 })).toBe(false);
  });

  it("widens slippage for a thin pool and warns when a sale does not quote", () => {
    expect(suggestedSlippageBps(0.2, 100_000)).toBe(50);
    expect(suggestedSlippageBps(4, 10_000)).toBe(300);
    expect(suggestedSlippageBps(1, 1_000)).toBe(500);
    const warnings = swapWarnings({ priceImpactPct: 6.2, sellable: false, taxBps: 500, curve: true });
    expect(warnings.some((row) => row.level === "block")).toBe(true);
    expect(warnings.some((row) => row.text.includes("5% tax"))).toBe(true);
    expect(warnings.some((row) => row.text.includes("launch curve"))).toBe(true);
  });

  it("prices a coin from a stable quote", () => {
    const price = priceFromStableQuote(10n ** 18n, 18, 2_000_000n, 6, 1);
    expect(price).toBe(2);
  });
});

describe("routing helpers", () => {
  it("adds WOKB and USDT0 hops and a fee-on-transfer swap", () => {
    const meme = "0x1ec639bd0da5b45b63f2939fc9b9bf3c36aa98bb";
    const paths = v2Paths(meme, "0x1E4a5963aBFD975d8c9021ce480b42188849D41d");
    expect(paths.some((path) => path.length === 3 && path[1]!.toLowerCase() === WOKB.toLowerCase())).toBe(true);
    const data = encodeV2Swap({
      amountIn: 1n,
      minOut: 1n,
      path: [WOKB, meme],
      to: "0x1111111111111111111111111111111111111111",
      deadline: 1n,
      nativeIn: false,
      nativeOut: true,
      feeOnTransfer: true,
    });
    expect(data.startsWith(selector("swapExactTokensForETHSupportingFeeOnTransferTokens(uint256,uint256,address[],address,uint256)"))).toBe(true);
  });

  it("quotes a curve buy and sell and reads a launch record", () => {
    const buy = quoteCurveBuy({
      quoteIn: 10n ** 18n,
      quoteReserve: 30n * 10n ** 18n,
      tokenReserve: 1_000_000_000n * 10n ** 18n,
      feeBps: 100n,
      taxBps: 0n,
      snipeBps: 0n,
      sellable: 800_000_000n * 10n ** 18n,
    });
    expect(buy.tokensOut > 0n).toBe(true);
    const sell = quoteCurveSell({
      tokensIn: buy.tokensOut,
      quoteReserve: 30n * 10n ** 18n,
      tokenReserve: 1_000_000_000n * 10n ** 18n,
      feeBps: 100n,
      taxBps: 0n,
    });
    expect(sell.quoteOut > 0n).toBe(true);
    expect(encodeCurveBuy(1n, 1n, "0x1111111111111111111111111111111111111111").startsWith(selector("buy(uint256,uint256,address)"))).toBe(true);
    const word = (n: bigint | string) => (typeof n === "bigint" ? n.toString(16) : n.replace(/^0x/, "")).padStart(64, "0");
    const raw = "0x" + [
      word("7497b5d166893624684fcc566bd682e3d5d00def"),
      word("1ed02f9222e1038212bf7a57e13256ec867c88a0"),
      word(0n), word(0n), word(0n), word(0n), word(0n), word(0n), word(250n), word(0n), word(0n), word(0n), word(0n), word(0n), word(1n),
    ].join("");
    const launch = decodeLaunchedToken(raw);
    expect(launch?.exists).toBe(true);
    expect(launch?.phase).toBe(0);
    expect(launch?.curve.toLowerCase()).toBe("0x1ed02f9222e1038212bf7a57e13256ec867c88a0");
    expect(launch?.creatorTaxBps).toBe(250);
  });

  it("reads an aggregator route and a built quote", () => {
    expect(readLifiRoutes({ routes: [{ toAmount: "42", steps: [{ tool: "okx" }] }] })).toEqual({ toAmount: "42", tool: "okx" });
    expect(readLifiRoutes({ routes: [] })).toBeNull();
    const quote = readLifiQuote({
      tool: "okx",
      estimate: { toAmount: "9", toAmountMin: "8", approvalAddress: "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE" },
      transactionRequest: { to: "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE", data: "0x736eac0b", value: "0x1" },
    });
    expect(quote?.toAmountMin).toBe("8");
    expect(lifiRoutesBody("OKB", WOKB, "1", 50).fromTokenAddress).toBe("0x0000000000000000000000000000000000000000");
    expect(lifiQuoteUrl("OKB", WOKB, "1", "0x1111111111111111111111111111111111111111", 100)).toContain("chain".slice(0, 0) + "fromChain=196");
  });
});
