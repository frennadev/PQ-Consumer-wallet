import { describe, expect, it } from "vitest";
import { mnemonicToSeed } from "@pq-vault/kit";
import { ethereumPrivateKey } from "@pq-vault/kit";
import {
  XLAYER_CHAIN_ID, XLAYER_CHAIN_ID_HEX, XLAYER_PQ_FACTORY_MAINNET, XLAYER_PQ_UI_ENABLED, XLAYER_RPCS, XLAYER_SWAP_FEE_RECIPIENT, WOKB,
  feeRecipientReady, isXLayerChainId, parseChainId, xlayerSwapFeeBps,
} from "../src/shared/xlayer-net.js";
import { checksumAddress, decodeString, decodeUint, encodeCall, isEvmAddress, rlpEncode } from "../src/shared/xlayer-codec.js";
import { bufferedGas, quoteFees, formatOkb } from "../src/shared/xlayer-gas.js";
import { addressFromPrivateKey, signTransaction } from "../src/shared/xlayer-tx.js";
import { applySlippage, decodeAmountsOut, encodeApprove, encodeGetAmountsOut, encodeV2Swap, feePlan, inputFeeAmount } from "../src/shared/xlayer-swap.js";
import { addChainResult, switchChainResult } from "../src/shared/xlayer-provider.js";
import { displayedSwapFee } from "../src/shared/solana-swap.js";

const WORDS = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

describe("X Layer chain config", () => {
  it("pins mainnet chain 196 and public RPCs", () => {
    expect(XLAYER_CHAIN_ID).toBe(196);
    expect(XLAYER_CHAIN_ID_HEX).toBe("0xc4");
    expect(parseChainId("0xc4")).toBe(196);
    expect(isXLayerChainId("0xC4")).toBe(true);
    expect(XLAYER_RPCS).toContain("https://rpc.xlayer.tech");
    expect(XLAYER_RPCS).toContain("https://xlayerrpc.okx.com");
    expect(XLAYER_RPCS).toContain("https://xlayer.drpc.org");
    expect(WOKB.toLowerCase()).toBe("0xe538905cf8410324e03a5a23c1c177a474d59b2b");
    expect(XLAYER_PQ_FACTORY_MAINNET).toBe("");
    expect(XLAYER_PQ_UI_ENABLED).toBe(false);
  });

  it("charges no fee while the recipient is unset", () => {
    expect(XLAYER_SWAP_FEE_RECIPIENT).toBe("");
    expect(feeRecipientReady()).toBe(false);
    expect(xlayerSwapFeeBps(80)).toBe(0);
    expect(xlayerSwapFeeBps(50)).toBe(0);
    const plan = feePlan(1_000_000n, 80);
    expect(plan.feeBps).toBe(0);
    expect(plan.feeAmount).toBe(0n);
    expect(plan.swapAmount).toBe(1_000_000n);
    expect(plan.actionsFree).toBe(true);
    expect(displayedSwapFee(true, null)).toEqual({ label: "Aetherbase fee", value: "Free" });
  });

  it("uses the holder tier once a recipient is set", () => {
    const recipient = "0x1111111111111111111111111111111111111111";
    expect(xlayerSwapFeeBps(80, recipient)).toBe(80);
    expect(xlayerSwapFeeBps(50, recipient)).toBe(50);
    expect(xlayerSwapFeeBps(0, recipient)).toBe(0);
    expect(inputFeeAmount(10_000n, 80)).toBe(80n);
    const plan = feePlan(10_000n, 80, recipient);
    expect(plan.feeAmount).toBe(80n);
    expect(plan.swapAmount).toBe(9_920n);
  });
});

describe("gas estimation", () => {
  it("builds an EIP-1559 quote from a base fee", () => {
    const quote = quoteFees({ estimatedGas: 21_000n, baseFeePerGas: 20_000_000n, priorityFeePerGas: 1n });
    expect(quote.eip1559).toBe(true);
    expect(quote.gasLimit).toBe(bufferedGas(21_000n));
    expect(quote.maxFeePerGas).toBe(40_000_001n);
    expect(quote.feeWei).toBe(quote.gasLimit * quote.maxFeePerGas);
    expect(formatOkb(10n ** 18n)).toBe("1");
  });

  it("falls back to a legacy gas price", () => {
    const quote = quoteFees({ estimatedGas: 50_000n, gasPrice: 30_000_000n });
    expect(quote.eip1559).toBe(false);
    expect(quote.gasPrice).toBe(30_000_000n);
    expect(quote.feeWei).toBe(quote.gasLimit * 30_000_000n);
  });
});

describe("token balance parsing", () => {
  it("reads a uint256 balance and a string symbol", () => {
    expect(decodeUint("0x0000000000000000000000000000000000000000000000000de0b6b3a7640000")).toBe(10n ** 18n);
    const symbol = "0x" + "20".padStart(64, "0") + "4".padStart(64, "0") + Buffer.from("WOKB").toString("hex").padEnd(64, "0");
    expect(decodeString(symbol)).toBe("WOKB");
    expect(isEvmAddress(WOKB)).toBe(true);
    expect(checksumAddress(WOKB.toLowerCase())).toBe(checksumAddress(WOKB));
  });
});

describe("swap quote and approve flow", () => {
  it("encodes a V2 quote, slippage, and an approval", () => {
    const data = encodeGetAmountsOut(10n ** 18n, [WOKB, "0x779Ded0c9e1022225f8E0630b35a9b54bE713736"]);
    expect(data.startsWith("0xd06ca61f")).toBe(true);
    const amounts = decodeAmountsOut("0x" + "20".padStart(64, "0") + "2".padStart(64, "0") + (10n ** 18n).toString(16).padStart(64, "0") + (87_000_000n).toString(16).padStart(64, "0"));
    expect(amounts).toEqual([10n ** 18n, 87_000_000n]);
    expect(applySlippage(10_000n, 50)).toBe(9_950n);
    const approve = encodeApprove("0x182a927119d56008d921126764bf884221b10f59", 123n);
    expect(approve.startsWith("0x095ea7b3")).toBe(true);
    const swap = encodeV2Swap({
      amountIn: 10n ** 18n,
      minOut: 1n,
      path: [WOKB, "0x779Ded0c9e1022225f8E0630b35a9b54bE713736"],
      to: "0x1111111111111111111111111111111111111111",
      deadline: 1_800_000_000n,
      nativeIn: true,
      nativeOut: false,
    });
    expect(swap.startsWith(encodeCall("swapExactETHForTokens(uint256,address[],address,uint256)", []).slice(0, 10))).toBe(true);
  });
});

describe("provider chain switching", () => {
  it("accepts chain 196 and refuses another chain", () => {
    expect(switchChainResult("0xc4")).toEqual({ ok: true, chainId: "0xc4" });
    expect(switchChainResult(196).ok).toBe(true);
    const refused = switchChainResult("0x1");
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.code).toBe(4902);
    expect(addChainResult({ chainId: "0xc4" }).ok).toBe(true);
    expect(addChainResult({ chainId: "0x2105" }).ok).toBe(false);
  });
});

describe("signing", () => {
  it("derives a stable X Layer address and signs a transfer", () => {
    const seed = mnemonicToSeed(WORDS);
    const key = ethereumPrivateKey(seed, 0);
    const address = addressFromPrivateKey(key);
    expect(address).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(addressFromPrivateKey(ethereumPrivateKey(seed, 0))).toBe(address);
    const signed = signTransaction({
      nonce: 0n,
      to: address,
      value: 1n,
      data: "0x",
      gasLimit: 21_000n,
      maxFeePerGas: 30_000_000n,
      maxPriorityFeePerGas: 1n,
    }, key);
    expect(signed.raw.startsWith("0x02")).toBe(true);
    expect(signed.hash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(signed.from).toBe(address);
    expect(rlpEncode(new Uint8Array()).length).toBeGreaterThan(0);
  });
});
