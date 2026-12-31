// LI.FI quotes for X Layer. The public API needs no key. Parsing stays here; the caller fetches.
import { OKB_NATIVE, isOkb } from "./xlayer-net.js";

export const LIFI_QUOTE_URL = "https://li.quest/v1/quote";
export const LIFI_ROUTES_URL = "https://li.quest/v1/advanced/routes";
export const LIFI_TOKENS_URL = "https://li.quest/v1/tokens?chains=196";

export function lifiToken(address: string): string {
  return isOkb(address) ? OKB_NATIVE : address;
}

export interface LifiRouteQuote {
  toAmount: string;
  toAmountMin: string;
  tool: string;
  approvalAddress: string;
  to: string;
  data: string;
  value: string;
  gasLimit: string;
}

export function readLifiRoutes(body: unknown): { toAmount: string; tool: string } | null {
  if (!body || typeof body !== "object") return null;
  const routes = (body as { routes?: { toAmount?: string; steps?: { tool?: string }[] }[] }).routes;
  const best = routes?.[0];
  if (!best?.toAmount || !/^\d+$/.test(best.toAmount) || best.toAmount === "0") return null;
  const tool = best.steps?.map((step) => step.tool).filter(Boolean).join(" · ") || "route";
  return { toAmount: best.toAmount, tool };
}

export function readLifiQuote(body: unknown): LifiRouteQuote | null {
  if (!body || typeof body !== "object") return null;
  const row = body as {
    tool?: string;
    estimate?: { toAmount?: string; toAmountMin?: string; approvalAddress?: string };
    transactionRequest?: { to?: string; data?: string; value?: string; gasLimit?: string };
  };
  const toAmount = row.estimate?.toAmount;
  const tx = row.transactionRequest;
  if (!toAmount || !/^\d+$/.test(toAmount) || toAmount === "0") return null;
  if (!tx?.to || !tx.data || tx.data === "0x") return null;
  return {
    toAmount,
    toAmountMin: row.estimate?.toAmountMin && /^\d+$/.test(row.estimate.toAmountMin) ? row.estimate.toAmountMin : toAmount,
    tool: row.tool || "route",
    approvalAddress: row.estimate?.approvalAddress || tx.to,
    to: tx.to,
    data: tx.data,
    value: tx.value || "0x0",
    gasLimit: tx.gasLimit || "0x0",
  };
}

export function lifiRoutesBody(tokenIn: string, tokenOut: string, amountIn: string, slippageBps: number) {
  return {
    fromChainId: 196,
    toChainId: 196,
    fromTokenAddress: lifiToken(tokenIn),
    toTokenAddress: lifiToken(tokenOut),
    fromAmount: amountIn,
    options: { slippage: slippageBps / 10_000, order: "RECOMMENDED" },
  };
}

export function lifiQuoteUrl(tokenIn: string, tokenOut: string, amountIn: string, fromAddress: string, slippageBps: number): string {
  const q = new URLSearchParams({
    fromChain: "196",
    toChain: "196",
    fromToken: lifiToken(tokenIn),
    toToken: lifiToken(tokenOut),
    fromAmount: amountIn,
    fromAddress,
    slippage: String(slippageBps / 10_000),
  });
  return `${LIFI_QUOTE_URL}?${q.toString()}`;
}
