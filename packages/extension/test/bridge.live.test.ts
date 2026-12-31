// Live read-only quotes. Skipped unless LIVE=1. Spends nothing.
import { describe, expect, it } from "vitest";
import { quoteBridge } from "../src/background/bridge.js";

const live = process.env.LIVE === "1";
const starknet = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const solana = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";

describe.skipIf(!live)("live bridge quotes", () => {
  it("quotes USDC both ways and SOL both ways", async () => {
    const usdcOut = await quoteBridge({ fromId: "sol-usdc", toId: "sn-usdc", amount: "10", starknetAddress: starknet, solanaAddress: solana });
    const usdcBack = await quoteBridge({ fromId: "sn-usdc", toId: "sol-usdc", amount: "10", starknetAddress: starknet, solanaAddress: solana });
    const solOut = await quoteBridge({ fromId: "sol-sol", toId: "sn-sol", amount: "0.05", starknetAddress: starknet, solanaAddress: solana });
    const solBack = await quoteBridge({ fromId: "sn-sol", toId: "sol-sol", amount: "0.05", starknetAddress: starknet, solanaAddress: solana });
    for (const row of [usdcOut, usdcBack, solOut, solBack]) {
      expect(row.quotes.length).toBeGreaterThan(0);
      expect(BigInt(row.quotes[0]!.amountOut)).toBeGreaterThan(0n);
    }
    expect(solOut.quotes.some((q) => q.route === "hyperlane")).toBe(true);
    expect(solBack.quotes.some((q) => q.route === "hyperlane")).toBe(true);
    expect(usdcOut.quotes.some((q) => q.route === "layerswap")).toBe(true);
  }, 60_000);
});
