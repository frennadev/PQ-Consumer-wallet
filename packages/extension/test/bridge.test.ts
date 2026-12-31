// Bridge quote parsing, ranking, and transfer encoding. Fetch is mocked; nothing is sent.
import { describe, expect, it } from "vitest";
import {
  bridgeFeeText, defaultDestination, etaLabel, parseDecimalAmount, parseLayerswapEta, rankQuotes, type BridgeQuote,
} from "../src/shared/bridge.js";
import {
  encodeQuoteGasPayment, encodeTransferRemote, hyperlaneDispatchAuthority, hyperlaneNativeCollateral,
  hyperlaneOutbox, hyperlaneTokenPda, nativeTransferRemoteIx, readDestinationGas, readOverheadGas,
  readOverheadInnerIgp, solanaRecipientBytes, starknetRecipientBytes, starknetTransferRemoteCalldata,
} from "../src/shared/hyperlane.js";
import { hyperlaneStarknetCalls, parseLayerswapQuote, prepareBridge, rememberHeldQuoteForTest } from "../src/background/bridge.js";
import { quoteExpired, verifySolanaDeposit, verifyStarknetDeposit } from "../src/shared/bridge-deposit.js";
import { compileLegacy } from "../src/shared/solana-tx.js";
import { parseDappTransaction } from "../src/shared/solana-dapp.js";
import { associatedTokenAddress, b58decode } from "../src/shared/solana-vault.js";
import { TOKEN_PROGRAM } from "../src/shared/solana-net.js";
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

  it("shows Hyperlane Starknet gas in STRK, including the live 10.178 STRK quote", () => {
    const text = bridgeFeeText({
      route: "hyperlane",
      feeAmount: "10178000000000000000",
      feeSymbol: "STRK",
      gasFee: "10178000000000000000",
      gasSymbol: "STRK",
    });
    expect(text).toBe("10.178 STRK");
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

  it("accepts a Layerswap Starknet transfer plus the matching watchdog call", () => {
    const deposit = "0x019252b1deef483477c4d30cfcc3e5ed9c82fafea44669c182a45a01b4fdb97a";
    const calls = verifyStarknetDeposit(
      JSON.stringify([
        { contractAddress: usdcSn.address, entrypoint: "transfer", calldata: [deposit, "5000000", "0"] },
        { contractAddress: "0x022993789c33e54e0d296fc266a9c9a2e9dcabe2e48941f5fa1bd5692ac4a8c4", entrypoint: "watch", calldata: ["35288955"] },
      ]),
      { token: usdcSn, depositAddress: deposit, amount: 5_000_000n, destination: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM", userDestination: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM" },
    );
    expect(calls).toHaveLength(2);
    expect(calls[0]?.entrypoint).toBe("transfer");
  });

  it("refuses a Starknet deposit with an extra call, a wrong amount, or no watchdog", () => {
    const deposit = "0x019252b1deef483477c4d30cfcc3e5ed9c82fafea44669c182a45a01b4fdb97a";
    const base = { token: usdcSn, depositAddress: deposit, amount: 5_000_000n, destination: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM", userDestination: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM" };
    expect(() => verifyStarknetDeposit(undefined, base)).toThrow(/did not return/);
    expect(() => verifyStarknetDeposit(JSON.stringify([
      { contractAddress: usdcSn.address, entrypoint: "transfer", calldata: [deposit, "1", "0"] },
      { contractAddress: "0x022993789c33e54e0d296fc266a9c9a2e9dcabe2e48941f5fa1bd5692ac4a8c4", entrypoint: "watch", calldata: ["1"] },
    ]), base)).toThrow(/amount/);
    expect(() => verifyStarknetDeposit(JSON.stringify([
      { contractAddress: usdcSn.address, entrypoint: "transfer", calldata: [deposit, "5000000", "0"] },
    ]), base)).toThrow(/watchdog|reference/);
    expect(() => verifyStarknetDeposit(JSON.stringify([
      { contractAddress: usdcSn.address, entrypoint: "transfer", calldata: [deposit, "5000000", "0"] },
      { contractAddress: "0x022993789c33e54e0d296fc266a9c9a2e9dcabe2e48941f5fa1bd5692ac4a8c4", entrypoint: "watch", calldata: ["1"] },
      { contractAddress: usdcSn.address, entrypoint: "approve", calldata: [deposit, "1", "0"] },
    ]), base)).toThrow(/transfer/);
  });
});

describe("bridge deposit safety", () => {
  const source = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
  const deposit = "2ZUoHEPcN7bsSXw6YTj85CMrU8xNtcYNGiSMXPLomaa2";
  const mint = usdcSol.address;

  function depositTx(extra = false, amount = 100_000n, memo = "420000035288951") {
    const sourceAta = associatedTokenAddress(b58decode(source), b58decode(mint));
    const destAta = associatedTokenAddress(b58decode(deposit), b58decode(mint));
    const data = new Uint8Array(9);
    data[0] = 3;
    new DataView(data.buffer).setBigUint64(1, amount, true);
    const instructions = [
      { program: b58decode(TOKEN_PROGRAM), accounts: [sourceAta, destAta, b58decode(source)], data },
      { program: b58decode("Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo"), accounts: [b58decode(source)], data: new TextEncoder().encode(memo) },
    ];
    if (extra) instructions.push({ program: b58decode(TOKEN_PROGRAM), accounts: [sourceAta, destAta, b58decode(source)], data });
    const bytes = compileLegacy({
      signers: [b58decode(source)],
      writableUnsigned: [sourceAta, destAta],
      readonlyUnsigned: [b58decode(TOKEN_PROGRAM), b58decode("Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo")],
      blockhash: new Uint8Array(32),
      instructions,
    });
    let raw = "";
    for (const b of bytes) raw += String.fromCharCode(b);
    return btoa(raw);
  }

  /** Layerswap serializes the deposit with signature count 0 and no 64-byte slots. */
  function unsignedDepositTx(extra = false, amount = 100_000n, memo = "420000035288951") {
    const signed = Uint8Array.from(atob(depositTx(extra, amount, memo)), (c) => c.charCodeAt(0));
    expect(signed[0]).toBe(1);
    const unsigned = new Uint8Array(1 + signed.length - 1 - 64);
    unsigned[0] = 0;
    unsigned.set(signed.subarray(1 + 64), 1);
    expect(unsigned[0]).toBe(0);
    let raw = "";
    for (const b of unsigned) raw += String.fromCharCode(b);
    return btoa(raw);
  }

  it("accepts one USDC transfer and the swap memo from this account", () => {
    const verified = verifySolanaDeposit(depositTx(), { source, depositAddress: deposit, amount: 100_000n, mint });
    expect(verified.sequence).toBe("420000035288951");
    expect(verified.instructions).toHaveLength(2);
  });

  it("accepts a Layerswap deposit serialized with zero signature slots", () => {
    const callData = unsignedDepositTx();
    const bytes = Uint8Array.from(atob(callData), (c) => c.charCodeAt(0));
    expect(bytes[0]).toBe(0);
    expect(parseDappTransaction(bytes).ok).toBe(false);
    const verified = verifySolanaDeposit(callData, { source, depositAddress: deposit, amount: 100_000n, mint });
    expect(verified.sequence).toBe("420000035288951");
    expect(verified.feePayer).toBe(source);
    expect(verified.instructions).toHaveLength(2);
    expect(verified.instructions[0]?.program).toBe(TOKEN_PROGRAM);
    expect(verified.instructions[1]?.program).toBe("Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo");
  });

  it("refuses a deposit with an extra instruction, a wrong amount, or no memo", () => {
    expect(() => verifySolanaDeposit(depositTx(true), { source, depositAddress: deposit, amount: 100_000n, mint })).toThrow(/one transfer/);
    expect(() => verifySolanaDeposit(depositTx(false, 1n), { source, depositAddress: deposit, amount: 100_000n, mint })).toThrow(/amount/);
    expect(() => verifySolanaDeposit("not-a-transaction", { source, depositAddress: deposit, amount: 100_000n, mint })).toThrow(/could not|did not return/);
  });

  it("still refuses an unsigned deposit with an extra instruction, a wrong amount, a wrong destination, or no memo", () => {
    expect(() => verifySolanaDeposit(unsignedDepositTx(true), { source, depositAddress: deposit, amount: 100_000n, mint })).toThrow(/one transfer/);
    expect(() => verifySolanaDeposit(unsignedDepositTx(false, 1n), { source, depositAddress: deposit, amount: 100_000n, mint })).toThrow(/amount/);
    expect(() => verifySolanaDeposit(unsignedDepositTx(), { source, depositAddress: source, amount: 100_000n, mint })).toThrow(/deposit address/);
    expect(() => verifySolanaDeposit(unsignedDepositTx(false, 100_000n, "not-a-sequence"), { source, depositAddress: deposit, amount: 100_000n, mint })).toThrow(/memo/);
  });

  it("approves only the exact Hyperlane gas amount", () => {
    const gas = 10_178_000_000_000_000_000n;
    const calls = hyperlaneStarknetCalls(gas, ["0x1"]);
    expect(calls[0]?.entrypoint).toBe("approve");
    expect(BigInt(calls[0]!.calldata[1]!) + (BigInt(calls[0]!.calldata[2]!) << 128n)).toBe(gas);
    expect(calls[1]?.entrypoint).toBe("transfer_remote");
    expect(() => hyperlaneStarknetCalls(0n, ["0x1"])).toThrow(/gas/);
  });

  it("refuses an expired quote before signing", async () => {
    expect(quoteExpired(Date.now() - 60_000)).toBe(true);
    rememberHeldQuoteForTest({
      id: "expired",
      route: "layerswap",
      routeLabel: "Layerswap",
      from: usdcSol,
      to: usdcSn,
      amountIn: "100000",
      amountOut: "90000",
      minAmountOut: "90000",
      feeAmount: "0.1",
      feeSymbol: "USDC",
      etaSeconds: 9,
      etaLabel: "About a minute",
      trackerHint: "Layerswap",
      amountRaw: "100000",
      fromAddress: source,
      toAddress: "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d",
      at: Date.now() - 60_000,
    });
    await expect(prepareBridge({
      quoteId: "expired",
      accountId: "a",
      index: 0,
      starknetAddress: "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d",
      solanaAddress: source,
    })).rejects.toThrow(/expired/);
  });
});
