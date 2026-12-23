import { describe, expect, it } from "vitest";
import { assembleActivityFeed, type ActivitySourceItem } from "../src/shared/activity.js";
import { WSOL } from "../src/shared/solana-net.js";
import {
  displayedSwapFee, jupiterQuotePath, quoteFeeBreakdown, swapReviewModel,
} from "../src/shared/solana-swap.js";
import { payMintChoices, swapFlowError } from "../src/shared/solana-ux.js";
import {
  HOLDER_COPY, WALLET_ACTIONS, actionsCompletelyFree, chargeForAction, freeHoldText,
} from "../../relayer/src/tiers.js";

const ONE = 1_000_000n;
const SUPPLY = 1_000_000_000n * ONE;
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const AETHER = "8bQ7KEn57YakeQbqU1R3BELCi2W7NcLoUQpgc6aopump";

describe("free actions above 0.5% of $AETHER", () => {
  const below = SUPPLY * 49n / 10_000n;
  const exact = SUPPLY * 50n / 10_000n;
  const above = SUPPLY * 5001n / 1_000_000n;

  it("treats 0.49% and exact 0.50% as not free, and 0.5001% as free on every action", () => {
    expect(actionsCompletelyFree(below, SUPPLY)).toBe(false);
    expect(actionsCompletelyFree(exact, SUPPLY)).toBe(false);
    expect(actionsCompletelyFree(above, SUPPLY)).toBe(true);
    expect(actionsCompletelyFree(above, 0n)).toBe(false);
    for (const action of WALLET_ACTIONS) {
      expect(chargeForAction(action, below, SUPPLY)).toMatchObject({ waived: false, action });
      expect(chargeForAction(action, exact, SUPPLY)).toMatchObject({ waived: false, action });
      expect(chargeForAction(action, above, SUPPLY)).toEqual({
        action,
        aetherbaseFeeBps: 0,
        dailySponsored: null,
        waived: true,
      });
    }
    expect(chargeForAction("swap", below, SUPPLY).aetherbaseFeeBps).toBe(50);
    expect(chargeForAction("swap", exact, SUPPLY).aetherbaseFeeBps).toBe(25);
    expect(chargeForAction("send", exact, SUPPLY).dailySponsored).toBeNull();
    expect(chargeForAction("vault", below, SUPPLY).waived).toBe(false);
    expect(chargeForAction("starknet", exact, SUPPLY).waived).toBe(false);
    expect(freeHoldText(0n)).toBe(HOLDER_COPY.supplyFallback);
  });
});

describe("Jupiter swap quote, fee, preview, and errors", () => {
  it("quotes a zero platform fee for a free holder and a priced fee otherwise", () => {
    const path = jupiterQuotePath(WSOL, USDC, "1000000000", 0);
    expect(path).toContain("platformFeeBps=0");
    expect(path).toContain("slippageBps=50");
    expect(jupiterQuotePath(WSOL, USDC, "1000000000", null)).not.toContain("platformFee");

    const free = quoteFeeBreakdown({
      actionsFree: true,
      bps: 0,
      amountRaw: "0",
      decimals: 6,
      symbol: "USDC",
      priceImpactPct: "0.001",
      route: "BisonFi",
      slippageBps: 50,
      inAmount: "1000000000",
      outAmount: "150000000",
    });
    expect(free.feeLabel).toBe(HOLDER_COPY.freeFee);
    expect(free.feeValue).toBe("FREE");
    expect(free.platformFeeBps).toBe(0);
    expect(free.route).toBe("BisonFi");
    expect(free.inAmount).toBe("1000000000");
    expect(free.outAmount).toBe("150000000");

    const priced = quoteFeeBreakdown({
      actionsFree: false,
      bps: 80,
      amountRaw: "800000",
      decimals: 6,
      symbol: "USDC",
      priceImpactPct: "0.02",
      route: "Jupiter",
      slippageBps: 100,
      inAmount: "1000000",
      outAmount: "990000",
    });
    expect(priced.feeLabel).toBe("Aetherbase fee 0.8%");
    expect(priced.feeValue).toBe("0.8 USDC");
    expect(priced.platformFeeBps).toBe(80);
    expect(priced.slippage).toBe("1%");
    expect(displayedSwapFee(false, null)).toBeNull();
  });

  it("feeds the pre-sign card the fee, the chain note, balance changes, and warnings", () => {
    const free = swapReviewModel({
      actionsFree: true,
      fee: { label: "Aetherbase fee 0.8%", value: "0.8 USDC" },
      relayer: true,
      changes: [{ direction: "out" }, { direction: "in" }],
      warnings: [{ text: "Price impact is high." }],
    });
    expect(free).toEqual({
      feeLabel: HOLDER_COPY.freeFee,
      feeValue: "FREE",
      chainNote: HOLDER_COPY.relayerPays,
      balanceChanges: 2,
      warnings: 1,
    });
    const plain = swapReviewModel({
      actionsFree: false,
      fee: { label: "Aetherbase fee 0.8%", value: "0.8 USDC" },
      relayer: false,
      changes: [],
      warnings: [],
    });
    expect(plain.feeLabel).toBe("Aetherbase fee 0.8%");
    expect(plain.feeValue).toBe("0.8 USDC");
    expect(plain.chainNote).toBe(HOLDER_COPY.chainFee);
    expect(plain.balanceChanges).toBe(0);
  });

  it("names quote, RPC, slippage, and balance failures on their own", () => {
    expect(swapFlowError("Jupiter did not return a quote")).toBe("Jupiter did not return a quote. Try again in a moment.");
    expect(swapFlowError("Jupiter did not return a route for this pair.")).toBe("Jupiter did not return a route for this pair.");
    expect(swapFlowError("The relayer took too long. RPC timeout")).toBe("The network did not answer. Try again.");
    expect(swapFlowError("This quote expired")).toBe("The price moved past your slippage. Refresh the quote and try again.");
    expect(swapFlowError("Not enough SOL. Max leaves the vault account its rent.")).toBe("Not enough SOL. Max leaves the vault account its rent.");
    expect(swapFlowError("Use at most 6 decimal places.")).toBe("Use at most 6 decimal places.");
    expect(swapFlowError("this route needs more than 8 instructions")).toBe("this route needs more than 8 instructions");
    expect(swapFlowError("")).toBe("The swap could not be prepared. Try again.");
  });

  it("offers SOL, USDC, $AETHER, held tokens, and a custom mint", () => {
    const choices = payMintChoices(USDC, [
      { mint: USDC, symbol: "USDC", decimals: 6 },
      { mint: "MintHeld1111111111111111111111111111111111", symbol: "HELD", decimals: 9 },
    ], [
      { mint: "MintCustom11111111111111111111111111111111", symbol: "CUST", decimals: 8 },
    ]);
    expect(choices.map((row) => row.symbol)).toEqual(["SOL", "USDC", "USDT", "$AETHER", "HELD", "CUST"]);
    expect(choices.find((row) => row.symbol === "$AETHER")?.mint).toBe(AETHER);
  });

  it("records a completed swap with a PQ badge and an explorer link", () => {
    const row: ActivitySourceItem = {
      id: "SwapSig111",
      chain: "solana",
      cluster: "mainnet-beta",
      time: 1_700_000_000_000,
      status: "confirmed",
      action: "Swap",
      summary: "1 SOL → 150 USDC",
      local: true,
      vaultVerified: true,
      schemeHint: "falcon",
      signedByAccount: true,
    };
    const feed = assembleActivityFeed({ local: [row], solana: [], starknet: [], now: 1_700_000_060_000 });
    expect(feed.items).toHaveLength(1);
    expect(feed.items[0]).toMatchObject({
      action: "Swap",
      badge: "Falcon-512",
      explorerUrl: "https://solscan.io/tx/SwapSig111",
      summary: "1 SOL → 150 USDC",
    });
  });
});
