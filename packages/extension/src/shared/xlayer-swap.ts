// X Layer swap quotes, fee split, and approve/swap calldata. Pure: the background does the RPC.
import { feeLineLabel } from "../../../relayer/src/tiers.js";
import { displayedSwapFee } from "./solana-swap.js";
import { checksumAddress, encodeCall, pad32, padAddress, selector } from "./xlayer-codec.js";
import {
  OKB_NATIVE, V3_FEES, WOKB, XLAYER_SWAP_FEE_RECIPIENT, XLAYER_VENUES, feeRecipientReady, isOkb, xlayerSwapFeeBps,
  type XLayerVenue,
} from "./xlayer-net.js";

export interface SwapQuote {
  venueId: string;
  venue: string;
  kind: "v2" | "v3";
  router: string;
  path: string[];
  feeTier?: number;
  amountIn: string;
  amountOut: string;
  minOut: string;
  priceImpactPct: string;
  feeBps: number;
  feeAmount: string;
  feeRecipient: string;
  actionsFree: boolean;
  holderTier?: string;
  needsApprove: boolean;
  allowance: string;
  /** Calldata route: a local router, a launch curve, or the aggregator transaction. */
  route?: "router" | "curve" | "lifi";
  curve?: string;
  spender?: string;
  txTo?: string;
  txData?: string;
  txValue?: string;
  warnings?: { level: "warn" | "block"; text: string }[];
  suggestedSlippageBps?: number;
  sellable?: boolean;
  taxBps?: number;
  tokenInDecimals?: number;
  tokenOutDecimals?: number;
  tokenInSymbol?: string;
  tokenOutSymbol?: string;
}

export function swapToken(address: string): string {
  return isOkb(address) ? WOKB : checksumAddress(address);
}

export function applySlippage(amountOut: bigint, slippageBps: number): bigint {
  if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > 5_000) throw new Error("Slippage must be between 0.01% and 50%.");
  return amountOut * BigInt(10_000 - slippageBps) / 10_000n;
}

/** Input-side fee in the token being sold. */
export function inputFeeAmount(amountIn: bigint, bps: number): bigint {
  if (bps <= 0) return 0n;
  return amountIn * BigInt(bps) / 10_000n;
}

export function feePlan(amountIn: bigint, tierBps: number, recipient = XLAYER_SWAP_FEE_RECIPIENT): {
  feeBps: number;
  feeAmount: bigint;
  swapAmount: bigint;
  actionsFree: boolean;
  recipient: string;
} {
  const feeBps = xlayerSwapFeeBps(tierBps, recipient);
  const feeAmount = inputFeeAmount(amountIn, feeBps);
  return {
    feeBps,
    feeAmount,
    swapAmount: amountIn - feeAmount,
    actionsFree: feeBps === 0,
    recipient: feeRecipientReady(recipient) ? checksumAddress(recipient) : "",
  };
}

export function xlayerFeeLine(actionsFree: boolean, feeAmount: string, decimals: number, symbol: string, bps: number) {
  return displayedSwapFee(actionsFree, actionsFree ? null : { amount: feeAmount, decimals, symbol, bps });
}

export function feeLabel(bps: number): string {
  return feeLineLabel(bps);
}

export function priceImpactPct(amountIn: bigint, amountOut: bigint, spotIn: bigint, spotOut: bigint): string {
  if (amountIn <= 0n || spotIn <= 0n || spotOut <= 0n || amountOut <= 0n) return "0";
  // impact = 1 - (out/in) / (spotOut/spotIn)
  const executed = Number(amountOut) / Number(amountIn);
  const spot = Number(spotOut) / Number(spotIn);
  if (!Number.isFinite(executed) || !Number.isFinite(spot) || spot <= 0) return "0";
  const impact = Math.max(0, (1 - executed / spot) * 100);
  return impact.toFixed(2);
}

const USDT0 = "0x779Ded0c9e1022225f8E0630b35a9b54bE713736";

export function v2Paths(tokenIn: string, tokenOut: string): string[][] {
  const a = swapToken(tokenIn);
  const b = swapToken(tokenOut);
  if (a.toLowerCase() === b.toLowerCase()) return [];
  const paths = [[a, b]];
  const mid = (hop: string) => {
    if (a.toLowerCase() === hop.toLowerCase() || b.toLowerCase() === hop.toLowerCase()) return;
    paths.push([a, hop, b]);
  };
  mid(WOKB);
  mid(USDT0);
  return paths;
}

export function encodeGetAmountsOut(amountIn: bigint, path: string[]): string {
  const body = path.map(padAddress).join("");
  return selector("getAmountsOut(uint256,address[])") + pad32(amountIn) + pad32(64n) + pad32(BigInt(path.length)) + body;
}

export function decodeAmountsOut(data: string): bigint[] {
  const raw = data.startsWith("0x") ? data.slice(2) : data;
  if (raw.length < 128) throw new Error("short quote");
  const len = Number(BigInt("0x" + raw.slice(64, 128)));
  const out: bigint[] = [];
  for (let i = 0; i < len; i++) out.push(BigInt("0x" + raw.slice(128 + i * 64, 192 + i * 64)));
  return out;
}

export function encodeQuoteExactInputSingle(tokenIn: string, tokenOut: string, amountIn: bigint, fee: number): string {
  return encodeCall("quoteExactInputSingle((address,address,uint256,uint24,uint160))", [
    padAddress(swapToken(tokenIn)),
    padAddress(swapToken(tokenOut)),
    pad32(amountIn),
    pad32(fee),
    pad32(0n),
  ]);
}

export function encodeApprove(spender: string, amount: bigint): string {
  return encodeCall("approve(address,uint256)", [padAddress(spender), pad32(amount)]);
}

export function encodeAllowance(owner: string, spender: string): string {
  return encodeCall("allowance(address,address)", [padAddress(owner), padAddress(spender)]);
}

export function encodeTransfer(to: string, amount: bigint): string {
  return encodeCall("transfer(address,uint256)", [padAddress(to), pad32(amount)]);
}

export function encodeBalanceOf(owner: string): string {
  return encodeCall("balanceOf(address)", [padAddress(owner)]);
}

function encodeAddressArray(path: string[]): string {
  return pad32(BigInt(path.length)) + path.map(padAddress).join("");
}

export function encodeV2Swap(args: {
  amountIn: bigint;
  minOut: bigint;
  path: string[];
  to: string;
  deadline: bigint;
  nativeIn: boolean;
  nativeOut: boolean;
  /** Fee-on-transfer coins need the supporting swap, which checks the balance that actually arrived. */
  feeOnTransfer?: boolean;
}): string {
  const method = args.nativeIn
    ? (args.feeOnTransfer ? "swapExactETHForTokensSupportingFeeOnTransferTokens(uint256,address[],address,uint256)" : "swapExactETHForTokens(uint256,address[],address,uint256)")
    : args.nativeOut
      ? (args.feeOnTransfer ? "swapExactTokensForETHSupportingFeeOnTransferTokens(uint256,uint256,address[],address,uint256)" : "swapExactTokensForETH(uint256,uint256,address[],address,uint256)")
      : (args.feeOnTransfer ? "swapExactTokensForTokensSupportingFeeOnTransferTokens(uint256,uint256,address[],address,uint256)" : "swapExactTokensForTokens(uint256,uint256,address[],address,uint256)");
  if (args.nativeIn) {
    return selector(method) + pad32(args.minOut) + pad32(128n) + padAddress(args.to) + pad32(args.deadline) + encodeAddressArray(args.path);
  }
  return selector(method) + pad32(args.amountIn) + pad32(args.minOut) + pad32(160n) + padAddress(args.to) + pad32(args.deadline) + encodeAddressArray(args.path);
}

export function encodeV3ExactInputSingle(args: {
  tokenIn: string;
  tokenOut: string;
  fee: number;
  recipient: string;
  amountIn: bigint;
  minOut: bigint;
}): string {
  // SwapRouter02 exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))
  return encodeCall("exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))", [
    padAddress(args.tokenIn),
    padAddress(args.tokenOut),
    pad32(args.fee),
    padAddress(args.recipient),
    pad32(args.amountIn),
    pad32(args.minOut),
    pad32(0n),
  ]);
}

export function venueById(id: string): XLayerVenue | undefined {
  return XLAYER_VENUES.find((venue) => venue.id === id);
}

export { V3_FEES, OKB_NATIVE };
