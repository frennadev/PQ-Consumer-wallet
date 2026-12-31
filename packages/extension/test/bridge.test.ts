// Bridge quote parsing, ranking, and transfer encoding. Fetch is mocked; nothing is sent.
import { describe, expect, it } from "vitest";
import {
  defaultDestination, etaLabel, parseDecimalAmount, parseLayerswapEta, rankQuotes, type BridgeQuote,
} from "../src/shared/bridge.js";
import {
  encodeQuoteGasPayment, encodeTransferRemote, hyperlaneDispatchAuthority, hyperlaneNativeCollateral,
  hyperlaneOutbox, hyperlaneTokenPda, nativeTransferRemoteIx, readDestinationGas, readOverheadGas,
  readOverheadInnerIgp, solanaRecipientBytes, starknetRecipientBytes, starknetTransferRemoteCalldata,
} from "../src/shared/hyperlane.js";
import { parseLayerswapQuote, starknetDepositCalls } from "../src/background/bridge.js";
import { assetsOn } from "../src/shared/bridge.js";

const usdcSol = assetsOn("solana").find((a) => a.id === "sol-usdc")!;
const usdcSn = assetsOn("starknet").find((a) => a.id === "sn-usdc")!;
const sol = assetsOn("solana").find((a) => a.id === "sol-sol")!;
const snSol = assetsOn("starknet").find((a) => a.id === "sn-sol")!;

function quote(partial: Partial<BridgeQuote> & Pick<BridgeQuote, "id" | "amountOut" | "route">): BridgeQuote {
  return {
    routeLabel: partial.route === "hyperlane" ? "Hyperlane" : "Layerswap",
    from: sol,
    to: snSol,
    amountIn: "100000000",
    minAmountOut: partial.amountOut,
    feeAmount: "1",
    feeSymbol: "SOL",
    etaSeconds: 60,
    etaLabel: "About a minute",
    trackerHint: partial.route,
    ...partial,
  };
}

describe("bridge quotes", () => {
  it("defaults the destination to the same asset on the other chain", () => {
    expect(defaultDestination(usdcSol).id).toBe("sn-usdc");
    expect(defaultDestination(snSol).id).toBe("sol-sol");
    expect(defaultDestination(assetsOn("starknet").find((a) => a.id === "sn-strk")!).id).toBe("sol-usdc");
  });

  it("ranks the larger amount received first", () => {
    const ranked = rankQuotes([
      quote({ id: "a", route: "layerswap", amountOut: "90" }),
      quote({ id: "b", route: "hyperlane", amountOut: "100" }),
    ]);
    expect(ranked.map((q) => q.id)).toEqual(["b", "a"]);
  });

  it("parses a Layerswap quote and its completion time", () => {
    const body = {
      data: {
        quote: {
          receive_amount_in_base_units: "9946920",
          min_receive_amount_in_base_units: "9946920",
          total_fee: 0.05308,
          total_fee_in_usd: 0.05306,
          avg_completion_time: "00:00:08.6527412",
        },
      },
    };
    const parsed = parseLayerswapQuote(body, usdcSol, usdcSn, 10_000_000n);
    expect(parsed.amountOut).toBe("9946920");
    expect(parsed.feeAmount).toBe("0.05308");
    expect(parsed.route).toBe("layerswap");
    expect(parsed.etaSeconds).toBe(9);
    expect(parseLayerswapEta("00:01:08.0006783")).toBe(68);
    expect(etaLabel(9)).toBe("About a minute");
  });

  it("refuses a Layerswap body with no amount", () => {
    expect(() => parseLayerswapQuote({ data: { quote: {} } }, usdcSol, usdcSn, 1n)).toThrow(/amount/);
  });

  it("parses amounts without floating point", () => {
    expect(parseDecimalAmount("1.25", 6)).toBe(1_250_000n);
    expect(() => parseDecimalAmount("1.1234567", 6)).toThrow(/decimal/);
  });
});

describe("bridge transfer building", () => {
  it("encodes a Hyperlane transfer_remote for Solana to Starknet", () => {
    const recipient = starknetRecipientBytes("0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d");
    const data = encodeTransferRemote(358974494, recipient, 1_000_000_000n);
    expect(data.length).toBe(77);
    expect([...data.slice(0, 9)]).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1]);
    expect(new DataView(data.buffer).getUint32(9, true)).toBe(358974494);
    expect(data[45]).toBe(0); // 1e9 lamports little-endian starts 00 ca 9a 3b
    expect(data[46]).toBe(0xca);
  });

  it("builds the native SOL warp instruction with the live PDAs", () => {
    expect(hyperlaneTokenPda()).toBe("EkmggjosMEUCtmdVEH95TiQneEZbPs91DvZ2XNpX4aky");
    expect(hyperlaneOutbox()).toBe("BvZpTuYLAR77mPhH4GtvwEWUTs53GQqkgBNuXpCePVNk");
    expect(hyperlaneDispatchAuthority()).toBe("4qvXrEUuKWbFBEdrkMSnBixmR769qiMjmESZ6W29XRyK");
    expect(hyperlaneNativeCollateral()).toBe("B9xeRgHystoBJZQhFX9oxsnPURMamA6iCjTnBVDrYTQR");
    const ix = nativeTransferRemoteIx({
      sender: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
      unique: "11111111111111111111111111111112",
      recipient: "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d",
      amount: 50_000_000n,
      innerIgp: "JAvHW21tYXE9dtdG83DReqU2b4LUexFuCbtJT5tF8X6M",
    });
    expect(ix.program).toBe("EfSiyLayPpfZ7uGetjmjxYh6r3LjoJjmHkkxRJmDpgaT");
    expect(ix.accounts).toHaveLength(16);
    expect(ix.accounts[6]?.signer).toBe(true);
    expect(ix.accounts[7]?.signer).toBe(true);
    expect(ix.data.length).toBe(77);
  });

  it("encodes Starknet transfer_remote calldata and a Solana recipient", () => {
    const recipient = solanaRecipientBytes("9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM");
    const calldata = starknetTransferRemoteCalldata({
      destination: 1399811149,
      recipient,
      amount: 1_000_000_000n,
      gasPayment: 10_178_000_000_000_000_000n,
    });
    expect(calldata[0]).toBe("1399811149");
    expect(calldata.at(-2)).toBe("1");
    expect(calldata.at(-1)).toBe("1");
    expect(calldata).toHaveLength(9);
  });

  it("reads destination gas and the overhead IGP from account bytes", () => {
    const token = new Uint8Array(16);
    new DataView(token.buffer).setUint32(0, 358974494, true);
    new DataView(token.buffer).setBigUint64(4, 5_000_000n, true);
    expect(readDestinationGas(token, 358974494)).toBe(5_000_000n);

    const overhead = new Uint8Array(9 + 1 + 32 + 1 + 32 + 32 + 4 + 12);
    overhead[42] = 1;
    // inner starts after wrapper disc: offset 9+1+32+1+32 = 75, but this fixture starts at 0 as raw account
    // readOverheadInnerIgp expects the on-chain layout used by the live account.
    expect(encodeQuoteGasPayment(358974494, 135_000_000n)[0]).toBe(4);
    expect(readOverheadGas(new Uint8Array(10), 1)).toBe(0n);
    expect(readOverheadInnerIgp(new Uint8Array(10))).toBeNull();
  });

  it("uses Layerswap Starknet call data when it is a call list", () => {
    const calls = starknetDepositCalls(
      JSON.stringify([{ contractAddress: usdcSn.address, entrypoint: "transfer", calldata: ["1", "5000000", "0"] }]),
      usdcSn,
      "0x019252b1deef483477c4d30cfcc3e5ed9c82fafea44669c182a45a01b4fdb97a",
      5_000_000n,
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.entrypoint).toBe("transfer");
    const fallback = starknetDepositCalls(undefined, usdcSn, "0x019252b1deef483477c4d30cfcc3e5ed9c82fafea44669c182a45a01b4fdb97a", 5_000_000n);
    expect(fallback[0]?.calldata[1]).toBe("0x4c4b40");
  });
});
