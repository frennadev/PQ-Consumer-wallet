// X Layer on the phone. The account is the same secp256k1 key the extension derives
// from the recovery words, so both apps show the same address. Public RPCs only.
import { ethereumPrivateKey, mnemonicToSeed } from "@pq-vault/kit";
import { checksumAddress, decodeString, decodeUint, isEvmAddress, padAddress, selector } from "../../../extension/src/shared/xlayer-codec";
import { quoteFees, formatOkb, hexToBig } from "../../../extension/src/shared/xlayer-gas";
import {
  OKB_DECIMALS, OKB_NATIVE, OKB_SYMBOL, WOKB, XLAYER_KNOWN_TOKENS, XLAYER_RPCS, knownToken, isOkb,
} from "../../../extension/src/shared/xlayer-net";
import { hideXlayerSpam, priceFromStableQuote } from "../../../extension/src/shared/xlayer-format";
import { LIFI_ROUTES_URL, LIFI_TOKENS_URL, lifiQuoteUrl, lifiRoutesBody, readLifiQuote, readLifiRoutes } from "../../../extension/src/shared/xlayer-lifi";
import {
  SIZE_LAUNCH_FACTORY, decodeLaunchedToken, encodeCurveBuy, encodeCurveSell, encodeGetLaunchedToken, quoteCurveBuy, quoteCurveSell,
} from "../../../extension/src/shared/xlayer-curve";
import { applySlippage, encodeAllowance, encodeApprove, encodeBalanceOf } from "../../../extension/src/shared/xlayer-swap";
import { addressFromPrivateKey, signTransaction } from "../../../extension/src/shared/xlayer-tx";
import { suggestedSlippageBps, swapWarnings } from "../../../extension/src/shared/xlayer-format";

const USDT0 = "0x779Ded0c9e1022225f8E0630b35a9b54bE713736";

export interface XLayerCoin {
  address: string;
  symbol: string;
  name: string;
  decimals: number;
  balance: string;
  native?: boolean;
  usd?: number;
}

export interface XLayerPhoneQuote {
  amountOut: string;
  minOut: string;
  priceImpactPct: string;
  venue: string;
  route: "curve" | "lifi";
  curve?: string;
  needsApprove: boolean;
  spender?: string;
  warnings: { level: "warn" | "block"; text: string }[];
  suggestedSlippageBps: number;
  sellable: boolean;
  tokenOutDecimals: number;
  tokenOutSymbol: string;
}

async function rpc(method: string, params: unknown[] = []): Promise<unknown> {
  let last: unknown;
  for (const url of XLAYER_RPCS) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      const body = await res.json() as { result?: unknown; error?: { message?: string } };
      if (body.error) throw new Error(body.error.message || "RPC error");
      return body.result;
    } catch (error) {
      last = error;
    }
  }
  throw last instanceof Error ? last : new Error("Could not reach X Layer.");
}

async function call(to: string, data: string): Promise<string> {
  const result = await rpc("eth_call", [{ to, data }, "latest"]);
  if (typeof result !== "string") throw new Error("call failed");
  return result;
}

export function xlayerAddressFromMnemonic(mnemonic: string, index = 0): string {
  const seed = mnemonicToSeed(mnemonic);
  try {
    return addressFromPrivateKey(ethereumPrivateKey(seed, index));
  } finally {
    seed.fill(0);
  }
}

async function tokenMeta(address: string): Promise<XLayerCoin> {
  const known = knownToken(address);
  if (known) return { ...known, balance: "0" };
  const [symbolRaw, decimalsRaw, nameRaw] = await Promise.all([
    call(address, selector("symbol()")).catch(() => "0x"),
    call(address, selector("decimals()")).catch(() => "0x"),
    call(address, selector("name()")).catch(() => "0x"),
  ]);
  let decimals = 18;
  try { decimals = Number(decodeUint(decimalsRaw || "0x")); } catch { decimals = 18; }
  return {
    address: checksumAddress(address),
    symbol: decodeString(symbolRaw) || "Coin",
    name: decodeString(nameRaw) || "Coin",
    decimals: Number.isInteger(decimals) && decimals >= 0 && decimals <= 36 ? decimals : 18,
    balance: "0",
  };
}

async function geckoPrices(addresses: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const ids = [...new Set(addresses.filter(isEvmAddress))];
  for (let i = 0; i < ids.length; i += 30) {
    try {
      const res = await fetch(`https://api.geckoterminal.com/api/v2/simple/networks/x-layer/token_price/${ids.slice(i, i + 30).join(",")}`, { headers: { accept: "application/json" } });
      if (!res.ok) continue;
      const body = await res.json() as { data?: { attributes?: { token_prices?: Record<string, string> } } };
      for (const [key, value] of Object.entries(body.data?.attributes?.token_prices ?? {})) {
        const usd = Number(value);
        if (usd > 0) out[key.toLowerCase()] = usd;
      }
    } catch { /* next batch */ }
  }
  try {
    const res = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=okb&vs_currencies=usd");
    if (res.ok) {
      const body = await res.json() as { okb?: { usd?: number } };
      if (body.okb?.usd) out[WOKB.toLowerCase()] = body.okb.usd;
    }
  } catch { /* keep gecko */ }
  return out;
}

async function fallbackPrice(address: string, decimals: number): Promise<number | undefined> {
  try {
    const res = await fetch(`https://api.geckoterminal.com/api/v2/networks/x-layer/tokens/${address}/pools?page=1`, { headers: { accept: "application/json" } });
    if (res.ok) {
      const body = await res.json() as { data?: { attributes?: { base_token_price_usd?: string } }[] };
      const usd = Number(body.data?.[0]?.attributes?.base_token_price_usd);
      if (usd > 0) return usd;
    }
  } catch { /* quote */ }
  const sample = 10n ** BigInt(Math.min(decimals, 18));
  try {
    const res = await fetch(LIFI_ROUTES_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(lifiRoutesBody(address, USDT0, sample.toString(), 300)) });
    if (!res.ok) return undefined;
    const route = readLifiRoutes(await res.json());
    if (!route) return undefined;
    return priceFromStableQuote(sample, decimals, BigInt(route.toAmount), 6, 1) ?? undefined;
  } catch {
    return undefined;
  }
}

export async function loadXLayer(mnemonic: string, hideSpam: boolean): Promise<{ address: string; coins: XLayerCoin[]; hidden: number }> {
  const address = xlayerAddressFromMnemonic(mnemonic);
  const okb = hexToBig(await rpc("eth_getBalance", [address, "latest"])).toString();
  const listed = new Set(XLAYER_KNOWN_TOKENS.map((row) => row.address.toLowerCase()));
  try {
    const res = await fetch(LIFI_TOKENS_URL);
    if (res.ok) {
      const body = await res.json() as { tokens?: Record<string, { address?: string }[]> };
      for (const row of body.tokens?.["196"] ?? []) if (row.address && isEvmAddress(row.address)) listed.add(row.address.toLowerCase());
    }
  } catch { /* known coins still load */ }
  const prices = await geckoPrices([WOKB, USDT0, ...listed]);
  const coins: XLayerCoin[] = [{ address: OKB_NATIVE, symbol: OKB_SYMBOL, name: "OKB", decimals: OKB_DECIMALS, balance: okb, native: true, usd: prices[WOKB.toLowerCase()] }];
  let hidden = 0;
  for (const item of listed) {
    try {
      const meta = await tokenMeta(item);
      const balance = decodeUint(await call(meta.address, encodeBalanceOf(address))).toString();
      if (balance === "0" && !knownToken(meta.address)) continue;
      let usd = prices[meta.address.toLowerCase()];
      if (!usd && balance !== "0") usd = (await fallbackPrice(meta.address, meta.decimals)) ?? usd;
      const row = { ...meta, balance, usd };
      if (hideSpam && hideXlayerSpam({ ...row, verified: !!knownToken(meta.address) })) { hidden += 1; continue; }
      if (balance !== "0" || knownToken(meta.address)) coins.push(row);
    } catch { /* skip */ }
  }
  return { address, coins, hidden };
}

async function curveAmount(tokenIn: string, tokenOut: string, amountIn: bigint, recipient: string): Promise<{ amountOut: bigint; curve: string } | null> {
  const buy = isOkb(tokenIn) && !isOkb(tokenOut);
  const sell = !isOkb(tokenIn) && isOkb(tokenOut);
  if (!buy && !sell) return null;
  const token = buy ? tokenOut : tokenIn;
  const launch = decodeLaunchedToken(await call(SIZE_LAUNCH_FACTORY, encodeGetLaunchedToken(token)).catch(() => "0x"));
  if (!launch?.exists || launch.phase !== 0) return null;
  const curve = checksumAddress(launch.curve);
  const reserves = await call(curve, selector("getReserves()"));
  const feeBps = decodeUint(await call(curve, selector("feeBps()")));
  const taxBps = decodeUint(await call(curve, selector("creatorTaxBps()")));
  if (buy) {
    const sellable = decodeUint(await call(curve, selector("sellableTokens()")));
    const snipe = decodeUint(await call(curve, selector("currentSnipeTaxBps(address)") + padAddress(recipient)).catch(() => "0x" + "0".repeat(64)));
    const quoted = quoteCurveBuy({ quoteIn: amountIn, quoteReserve: decodeUint(reserves, 0), tokenReserve: decodeUint(reserves, 1), feeBps, taxBps, snipeBps: snipe, sellable });
    return quoted.tokensOut > 0n ? { amountOut: quoted.tokensOut, curve } : null;
  }
  const quoted = quoteCurveSell({ tokensIn: amountIn, quoteReserve: decodeUint(reserves, 0), tokenReserve: decodeUint(reserves, 1), feeBps, taxBps });
  return quoted.quoteOut > 0n ? { amountOut: quoted.quoteOut, curve } : null;
}

async function lifiOut(tokenIn: string, tokenOut: string, amountIn: bigint, slippageBps: number): Promise<bigint | null> {
  const res = await fetch(LIFI_ROUTES_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(lifiRoutesBody(tokenIn, tokenOut, amountIn.toString(), slippageBps)) });
  if (!res.ok) return null;
  const route = readLifiRoutes(await res.json());
  return route ? BigInt(route.toAmount) : null;
}

export async function quoteXLayer(mnemonic: string, tokenIn: string, tokenOut: string, amountRaw: string, slippageBps: number): Promise<XLayerPhoneQuote> {
  const amountIn = BigInt(amountRaw);
  if (amountIn <= 0n) throw new Error("Enter an amount.");
  const address = xlayerAddressFromMnemonic(mnemonic);
  const out = isOkb(tokenOut) ? { symbol: OKB_SYMBOL, decimals: 18 } : await tokenMeta(tokenOut);
  const curve = await curveAmount(tokenIn, tokenOut, amountIn, address).catch(() => null);
  const remote = await lifiOut(tokenIn, tokenOut, amountIn, slippageBps).catch(() => null);
  const useCurve = !!curve && (!remote || curve.amountOut >= remote);
  const amountOut = useCurve ? curve!.amountOut : remote;
  if (!amountOut) throw new Error("No X Layer route for this pair.");
  const spotIn = amountIn > 10n ** 15n ? 10n ** 15n : amountIn;
  const spot = useCurve
    ? (await curveAmount(tokenIn, tokenOut, spotIn, address))?.amountOut ?? amountOut
    : (await lifiOut(tokenIn, tokenOut, spotIn, slippageBps).catch(() => null)) ?? amountOut;
  const executed = Number(amountOut) / Number(amountIn);
  const spotRate = Number(spot) / Number(spotIn);
  const impact = spotRate > 0 ? Math.max(0, (1 - executed / spotRate) * 100) : 0;
  const probe = amountOut > 100n ? amountOut / 100n : amountOut;
  const sellBack = useCurve ? true : !!(await lifiOut(tokenOut, tokenIn, probe, Math.max(slippageBps, 300)).catch(() => null));
  const slip = slippageBps || suggestedSlippageBps(impact);
  let needsApprove = false;
  if (!isOkb(tokenIn) && useCurve && curve) {
    const allowance = decodeUint(await call(tokenIn, encodeAllowance(address, curve.curve)).catch(() => "0x" + "0".repeat(64)));
    needsApprove = allowance < amountIn;
  } else if (!isOkb(tokenIn)) {
    needsApprove = true;
  }
  return {
    amountOut: amountOut.toString(),
    minOut: applySlippage(amountOut, slip).toString(),
    priceImpactPct: impact.toFixed(2),
    venue: useCurve ? "Launch curve" : "Best route",
    route: useCurve ? "curve" : "lifi",
    curve: curve?.curve,
    needsApprove,
    spender: useCurve ? curve?.curve : undefined,
    warnings: swapWarnings({ priceImpactPct: impact, sellable: sellBack, curve: useCurve }),
    suggestedSlippageBps: suggestedSlippageBps(impact),
    sellable: sellBack,
    tokenOutDecimals: out.decimals,
    tokenOutSymbol: out.symbol,
  };
}

async function sendTx(mnemonic: string, tx: { to: string; value: bigint; data: string }): Promise<string> {
  const seed = mnemonicToSeed(mnemonic);
  const key = ethereumPrivateKey(seed, 0);
  seed.fill(0);
  const from = addressFromPrivateKey(key);
  const nonce = hexToBig(await rpc("eth_getTransactionCount", [from, "pending"]));
  let estimated = 120_000n;
  try { estimated = hexToBig(await rpc("eth_estimateGas", [{ from, to: tx.to, value: "0x" + tx.value.toString(16), data: tx.data }])); } catch { /* review still needs a fee */ }
  const block = await rpc("eth_getBlockByNumber", ["latest", false]) as { baseFeePerGas?: string } | null;
  const fees = quoteFees({
    estimatedGas: estimated,
    baseFeePerGas: block?.baseFeePerGas ? hexToBig(block.baseFeePerGas) : null,
    priorityFeePerGas: 1n,
    gasPrice: hexToBig(await rpc("eth_gasPrice")),
  });
  const signed = signTransaction({
    nonce,
    to: tx.to,
    value: tx.value,
    data: tx.data,
    gasLimit: fees.gasLimit,
    ...(fees.eip1559 ? { maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas } : { gasPrice: fees.gasPrice }),
  }, key);
  return String(await rpc("eth_sendRawTransaction", [signed.raw]));
}

export async function sendXLayer(mnemonic: string, token: string, to: string, amountRaw: string): Promise<string> {
  if (!isEvmAddress(to)) throw new Error("Enter an X Layer address.");
  const amount = BigInt(amountRaw);
  if (isOkb(token)) return sendTx(mnemonic, { to: checksumAddress(to), value: amount, data: "0x" });
  const { encodeTransfer } = await import("../../../extension/src/shared/xlayer-swap");
  return sendTx(mnemonic, { to: checksumAddress(token), value: 0n, data: encodeTransfer(to, amount) });
}

export async function swapXLayer(mnemonic: string, tokenIn: string, tokenOut: string, amountRaw: string, slippageBps: number, quote: XLayerPhoneQuote): Promise<{ hash: string; approved?: boolean }> {
  const address = xlayerAddressFromMnemonic(mnemonic);
  const amount = BigInt(amountRaw);
  if (quote.needsApprove && quote.route === "curve" && quote.curve) {
    const hash = await sendTx(mnemonic, { to: checksumAddress(tokenIn), value: 0n, data: encodeApprove(quote.curve, amount) });
    return { hash, approved: true };
  }
  if (quote.route === "curve" && quote.curve) {
    if (isOkb(tokenIn)) return { hash: await sendTx(mnemonic, { to: quote.curve, value: amount, data: encodeCurveBuy(amount, BigInt(quote.minOut), address) }) };
    return { hash: await sendTx(mnemonic, { to: quote.curve, value: 0n, data: encodeCurveSell(amount, BigInt(quote.minOut), address) }) };
  }
  const res = await fetch(lifiQuoteUrl(tokenIn, tokenOut, amountRaw, address, slippageBps));
  const built = res.ok ? readLifiQuote(await res.json()) : null;
  if (!built) throw new Error("The route could not be built. Refresh the quote.");
  if (!isOkb(tokenIn)) {
    const allowance = decodeUint(await call(tokenIn, encodeAllowance(address, built.approvalAddress)).catch(() => "0x" + "0".repeat(64)));
    if (allowance < amount) {
      const hash = await sendTx(mnemonic, { to: checksumAddress(tokenIn), value: 0n, data: encodeApprove(built.approvalAddress, amount) });
      return { hash, approved: true };
    }
  }
  return { hash: await sendTx(mnemonic, { to: built.to, value: hexToBig(built.value), data: built.data }) };
}

export async function xlayerFeePreview(mnemonic: string): Promise<string> {
  const address = xlayerAddressFromMnemonic(mnemonic);
  const block = await rpc("eth_getBlockByNumber", ["latest", false]) as { baseFeePerGas?: string } | null;
  const fees = quoteFees({ estimatedGas: 21_000n, baseFeePerGas: block?.baseFeePerGas ? hexToBig(block.baseFeePerGas) : null, priorityFeePerGas: 1n, gasPrice: hexToBig(await rpc("eth_gasPrice")) });
  void address;
  return formatOkb(fees.feeWei);
}

export { OKB_NATIVE };
