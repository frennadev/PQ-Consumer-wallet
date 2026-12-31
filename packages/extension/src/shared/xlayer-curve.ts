// size.fun bonding-curve quotes and calldata. The curve prices the trade; this file does not call the chain.
import { encodeCall, pad32, padAddress, selector } from "./xlayer-codec.js";

export const SIZE_LAUNCH_FACTORY = "0xfdfCaaF9e744D2C43365a710628469bCAf365491";
const BPS = 10_000n;

export interface CurveBuyQuote {
  tokensOut: bigint;
  fee: bigint;
  tax: bigint;
  snipeTax: bigint;
  partialFill: boolean;
}

export interface CurveSellQuote {
  quoteOut: bigint;
  fee: bigint;
  tax: bigint;
}

/** Buy quote matching the curve: fees come off the OKB first, then constant product. */
export function quoteCurveBuy(input: {
  quoteIn: bigint;
  quoteReserve: bigint;
  tokenReserve: bigint;
  feeBps: bigint;
  taxBps: bigint;
  snipeBps: bigint;
  sellable: bigint;
}): CurveBuyQuote {
  const fee = (input.quoteIn * input.feeBps) / BPS;
  const tax = (input.quoteIn * input.taxBps) / BPS;
  const snipeTax = (input.quoteIn * input.snipeBps) / BPS;
  const net = input.quoteIn - fee - tax - snipeTax;
  if (net <= 0n || input.quoteReserve <= 0n || input.tokenReserve <= 0n) {
    return { tokensOut: 0n, fee, tax, snipeTax, partialFill: false };
  }
  let tokensOut = (net * input.tokenReserve) / (input.quoteReserve + net);
  const partialFill = tokensOut > input.sellable;
  if (partialFill) tokensOut = input.sellable;
  return { tokensOut, fee, tax, snipeTax, partialFill };
}

/** Sell quote: constant product, then fees come off the OKB output. */
export function quoteCurveSell(input: {
  tokensIn: bigint;
  quoteReserve: bigint;
  tokenReserve: bigint;
  feeBps: bigint;
  taxBps: bigint;
}): CurveSellQuote {
  if (input.tokensIn <= 0n || input.quoteReserve <= 0n || input.tokenReserve <= 0n) {
    return { quoteOut: 0n, fee: 0n, tax: 0n };
  }
  const gross = (input.tokensIn * input.quoteReserve) / (input.tokenReserve + input.tokensIn);
  const fee = (gross * input.feeBps) / BPS;
  const tax = (gross * input.taxBps) / BPS;
  const quoteOut = gross - fee - tax;
  return { quoteOut: quoteOut > 0n ? quoteOut : 0n, fee, tax };
}

export function encodeCurveBuy(quoteIn: bigint, minTokensOut: bigint, recipient: string): string {
  return encodeCall("buy(uint256,uint256,address)", [pad32(quoteIn), pad32(minTokensOut), padAddress(recipient)]);
}

export function encodeCurveSell(tokensIn: bigint, minQuoteOut: bigint, recipient: string): string {
  return encodeCall("sell(uint256,uint256,address)", [pad32(tokensIn), pad32(minQuoteOut), padAddress(recipient)]);
}

export function encodeGetLaunchedToken(token: string): string {
  return selector("getLaunchedToken(address)") + padAddress(token);
}

/** getLaunchedToken returns a static struct. Word 1 is the curve, word 10 is the phase, word 14 is exists. */
export function decodeLaunchedToken(data: string): { exists: boolean; phase: number; curve: string; creatorTaxBps: number } | null {
  const raw = data.startsWith("0x") ? data.slice(2) : data;
  if (raw.length < 15 * 64) return null;
  const word = (i: number) => raw.slice(i * 64, i * 64 + 64);
  const exists = BigInt("0x" + word(14)) !== 0n;
  if (!exists) return { exists: false, phase: 0, curve: "", creatorTaxBps: 0 };
  return {
    exists: true,
    phase: Number(BigInt("0x" + word(10))),
    curve: "0x" + word(1).slice(24),
    creatorTaxBps: Number(BigInt("0x" + word(8))),
  };
}

export function taxBpsOf(fee: bigint, tax: bigint, basis: bigint): number {
  if (basis <= 0n) return 0;
  return Number(((fee + tax) * 10_000n) / basis);
}
