// X Layer reads, sends, and swaps. Before the upgrade the account is the secp256k1 key
// derived from the recovery words (m/44'/60'/0'/0/index). After the upgrade, funds sit on
// an ML-DSA-65 account and every send, swap, and dapp call is authorized by that key.
import { ethereumPrivateKey } from "@pq-vault/kit";
import { sessionSeed, isUnlocked } from "./wallet.js";
import * as store from "./store.js";
import { holderSwapFeeBps } from "./holder.js";
import { formatUnits } from "../shared/format.js";
import {
  checksumAddress, decodeAddressWord, decodeString, decodeUint, encodeCall, hexOf, isEvmAddress, padAddress, sameAddress, selector,
} from "../shared/xlayer-codec.js";
import { quoteFees, formatOkb, hexToBig, type FeeQuote } from "../shared/xlayer-gas.js";
import {
  OKB_DECIMALS, OKB_NATIVE, OKB_SYMBOL, WOKB, XLAYER_CHAIN_ID, XLAYER_KNOWN_TOKENS, XLAYER_NAME, XLAYER_RPCS, XLAYER_VENUES,
  knownToken, isOkb, xlayerExplorerTx, type XLayerToken,
} from "../shared/xlayer-net.js";
import {
  applySlippage, decodeAmountsOut, encodeAllowance, encodeApprove, encodeBalanceOf, encodeGetAmountsOut, encodeQuoteExactInputSingle,
  encodeTransfer, encodeV2Swap, encodeV3ExactInputSingle, feePlan, priceImpactPct, swapToken, v2Paths, venueById, type SwapQuote,
} from "../shared/xlayer-swap.js";
import { addressFromPrivateKey, personalSign, signTransaction } from "../shared/xlayer-tx.js";
import { V3_FEES, XLAYER_PQ_UI_ENABLED, XLAYER_TESTNET_SWAP, XLAYER_USE_TESTNET } from "../shared/xlayer-net.js";
import {
  SIZE_LAUNCH_FACTORY, decodeLaunchedToken, encodeCurveBuy, encodeCurveSell, encodeGetLaunchedToken, quoteCurveBuy, quoteCurveSell, taxBpsOf,
} from "../shared/xlayer-curve.js";
import { hideXlayerSpam, priceFromStableQuote, suggestedSlippageBps, swapWarnings } from "../shared/xlayer-format.js";
import { LIFI_ROUTES_URL, LIFI_TOKENS_URL, lifiQuoteUrl, lifiRoutesBody, readLifiQuote, readLifiRoutes } from "../shared/xlayer-lifi.js";
import { pqAddress, pqStatus, signAndSubmit, type PqStatus } from "./xlayer-pq.js";
import { pad32, selector as sel } from "../shared/xlayer-codec.js";

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const RPC_TIMEOUT_MS = 15_000;
/** The node understood and said no. Asking another one gives the same answer, only later. */
const ANSWERED = /revert|invalid opcode|execution error|EVM error|insufficient funds|nonce too|already known|underpriced|intrinsic gas/i;
const breaker = new Map<string, { fails: number; until: number }>();

export interface XLayerHolding {
  address: string;
  symbol: string;
  name: string;
  decimals: number;
  balance: string;
  native?: boolean;
  verified?: boolean;
  watched?: boolean;
  usd?: number;
  change24h?: number;
}

export interface XLayerOverview {
  chainId: number;
  label: string;
  address: string;
  eoa?: string;
  okb: string;
  tokens: XLayerHolding[];
  hidden: XLayerHolding[];
  error?: string;
  pq?: PqStatus;
}

export interface XLayerPreview {
  holdId: string;
  chain: string;
  address: string;
  lines: { label: string; value: string }[];
  feeOkb: string;
  explorer?: string;
  /** Swaps only: the quote this transaction was built from, which can differ from the one asked for. */
  quote?: SwapQuote;
}

interface Held {
  accountId: string;
  index: number;
  kind: "send" | "approve" | "swap" | "dapp" | "fee";
  tx: { to: string; value: bigint; data: string };
  /** Sent first when a swap fee is due. */
  before?: { to: string; value: bigint; data: string };
  label: string;
  summary: string;
}

const held = new Map<string, Held>();

function rpcUrls(): string[] {
  return [...XLAYER_RPCS];
}

async function post(url: string, body: unknown): Promise<any> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`RPC ${res.status}`);
  return res.json();
}

export async function xlayerRpc(method: string, params: unknown[] = []): Promise<any> {
  const now = Date.now();
  let last: unknown;
  for (const url of rpcUrls()) {
    const state = breaker.get(url);
    if (state && state.until > now) continue;
    try {
      const body = await post(url, { jsonrpc: "2.0", id: 1, method, params });
      if (body?.error) {
        throw new Error(String(body.error.message || "RPC error"));
      }
      breaker.delete(url);
      return body.result;
    } catch (error) {
      last = error;
      const message = error instanceof Error ? error.message : String(error);
      if (ANSWERED.test(message)) throw error;
      const fails = (breaker.get(url)?.fails ?? 0) + 1;
      breaker.set(url, { fails, until: fails >= 3 ? now + 30_000 : 0 });
    }
  }
  throw last instanceof Error ? last : new Error("Could not reach X Layer.");
}

async function ethCall(to: string, data: string): Promise<string> {
  const result = await xlayerRpc("eth_call", [{ to, data }, "latest"]);
  if (typeof result !== "string") throw new Error("call failed");
  return result;
}

async function withKey<T>(index: number, fn: (privateKey: string, address: string) => Promise<T> | T): Promise<T> {
  if (!(await isUnlocked())) throw new Error("locked");
  const seed = await sessionSeed();
  const privateKey = ethereumPrivateKey(seed, index);
  try {
    return await fn(privateKey, addressFromPrivateKey(privateKey));
  } finally {
    // The hex string cannot be wiped; the seed cache is cleared on lock.
  }
}

export async function xlayerAddress(index: number): Promise<string> {
  const pq = await pqAddress(index).catch(() => null);
  if (pq) return pq;
  return withKey(index, (_key, address) => address);
}

export async function xlayerEoa(index: number): Promise<string> {
  return withKey(index, (_key, address) => address);
}

async function readTokenMeta(address: string): Promise<XLayerToken> {
  const known = knownToken(address);
  if (known) return known;
  const [symbolRaw, decimalsRaw, nameRaw] = await Promise.all([
    ethCall(address, selector("symbol()")).catch(() => "0x"),
    ethCall(address, selector("decimals()")).catch(() => "0x"),
    ethCall(address, selector("name()")).catch(() => "0x"),
  ]);
  let decimals = 18;
  try { decimals = Number(decodeUint(decimalsRaw || "0x")); } catch { decimals = 18; }
  return {
    address: checksumAddress(address),
    symbol: decodeString(symbolRaw) || "Token",
    name: decodeString(nameRaw) || "Token",
    decimals: Number.isInteger(decimals) && decimals >= 0 && decimals <= 36 ? decimals : 18,
  };
}

async function tokenBalance(token: string, owner: string): Promise<bigint> {
  const raw = await ethCall(token, encodeBalanceOf(owner));
  return decodeUint(raw);
}

/** Public X Layer RPCs reject eth_getLogs ranges above 100 blocks. */
async function recentTransferTokens(owner: string): Promise<string[]> {
  const found = new Set<string>();
  const head = hexToBig(await xlayerRpc("eth_blockNumber"));
  const pad = "0x" + padAddress(owner);
  const windows = 20;
  for (let i = 0; i < windows; i++) {
    const end = head - BigInt(i * 100);
    if (end < 0n) break;
    const start = end > 99n ? end - 99n : 0n;
    const range = { fromBlock: "0x" + start.toString(16), toBlock: "0x" + end.toString(16) };
    const [incoming, outgoing] = await Promise.all([
      xlayerRpc("eth_getLogs", [{ ...range, topics: [TRANSFER_TOPIC, null, pad] }]).catch(() => []),
      xlayerRpc("eth_getLogs", [{ ...range, topics: [TRANSFER_TOPIC, pad] }]).catch(() => []),
    ]);
    for (const log of [...(incoming as any[]), ...(outgoing as any[])]) {
      if (typeof log?.address === "string" && isEvmAddress(log.address)) found.add(log.address.toLowerCase());
    }
  }
  return [...found];
}

async function listedTokens(): Promise<string[]> {
  try {
    const res = await fetch(LIFI_TOKENS_URL, { signal: AbortSignal.timeout(12_000) });
    if (!res.ok) return [];
    const body = await res.json() as { tokens?: Record<string, { address?: string }[]> };
    return (body.tokens?.["196"] ?? []).map((row) => row.address ?? "").filter(isEvmAddress);
  } catch {
    return [];
  }
}

async function discoverTokens(owner: string): Promise<string[]> {
  const found = new Set(XLAYER_KNOWN_TOKENS.map((token) => token.address.toLowerCase()));
  const [recent, listed, hot] = await Promise.all([
    recentTransferTokens(owner).catch(() => [] as string[]),
    listedTokens(),
    trending().then((rows) => rows.map((row) => row.address)).catch(() => [] as string[]),
  ]);
  for (const item of [...recent, ...listed, ...hot]) found.add(item.toLowerCase());
  return [...found];
}

async function watchedTokens(accountId: string): Promise<string[]> {
  const all = (await store.getLocal("xlayerWatched")) ?? {};
  return all[accountId] ?? [];
}

export async function addWatchedToken(accountId: string, address: string): Promise<XLayerHolding> {
  if (!isEvmAddress(address)) throw new Error("Enter an X Layer token contract.");
  const meta = await readTokenMeta(address);
  const all = { ...((await store.getLocal("xlayerWatched")) ?? {}) };
  const list = new Set((all[accountId] ?? []).map((item) => item.toLowerCase()));
  list.add(meta.address.toLowerCase());
  all[accountId] = [...list];
  await store.setLocal("xlayerWatched", all);
  return { ...meta, balance: "0", watched: true, verified: !!knownToken(meta.address) };
}

async function geckoPrices(addresses: string[]): Promise<Record<string, { usd: number; change24h?: number }>> {
  const out: Record<string, { usd: number; change24h?: number }> = {};
  const ids = [...new Set(addresses.filter(isEvmAddress).map((item) => item.toLowerCase()))];
  for (let i = 0; i < ids.length; i += 30) {
    const batch = ids.slice(i, i + 30);
    try {
      const res = await fetch(`https://api.geckoterminal.com/api/v2/simple/networks/x-layer/token_price/${batch.join(",")}`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) continue;
      const body = await res.json() as { data?: { attributes?: { token_prices?: Record<string, string> } } };
      for (const [key, value] of Object.entries(body.data?.attributes?.token_prices ?? {})) {
        const usd = Number(value);
        if (Number.isFinite(usd) && usd > 0) out[key.toLowerCase()] = { usd };
      }
    } catch { /* this batch stays blank */ }
  }
  try {
    const res = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=okb&vs_currencies=usd&include_24hr_change=true", { signal: AbortSignal.timeout(12_000) });
    if (res.ok) {
      const body = await res.json() as { okb?: { usd?: number; usd_24h_change?: number } };
      if (body.okb?.usd) out[WOKB.toLowerCase()] = { usd: body.okb.usd, change24h: body.okb.usd_24h_change };
    }
  } catch { /* OKB price stays with GeckoTerminal */ }
  return out;
}

const USDT0 = "0x779Ded0c9e1022225f8E0630b35a9b54bE713736";

/** When GeckoTerminal has no price, quote a small sale into USDT0 and read the pool price. */
async function fallbackPrice(address: string, decimals: number, stableUsd: number): Promise<number | null> {
  try {
    const res = await fetch(`https://api.geckoterminal.com/api/v2/networks/x-layer/tokens/${address}/pools?page=1`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      const body = await res.json() as { data?: { attributes?: { base_token_price_usd?: string }; relationships?: { base_token?: { data?: { id?: string } } } }[] };
      for (const pool of body.data ?? []) {
        const base = pool.relationships?.base_token?.data?.id ?? "";
        const usd = Number(pool.attributes?.base_token_price_usd);
        if (base.toLowerCase().endsWith(address.toLowerCase()) && Number.isFinite(usd) && usd > 0) return usd;
      }
      const first = Number(body.data?.[0]?.attributes?.base_token_price_usd);
      if (Number.isFinite(first) && first > 0) return first;
    }
  } catch { /* try a quote */ }
  const sample = 10n ** BigInt(Math.min(decimals, 18));
  try {
    const res = await fetch(LIFI_ROUTES_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(lifiRoutesBody(address, USDT0, sample.toString(), 300)),
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return null;
    const route = readLifiRoutes(await res.json());
    if (!route) return null;
    return priceFromStableQuote(sample, decimals, BigInt(route.toAmount), 6, stableUsd);
  } catch {
    return null;
  }
}

function hideSpam(row: XLayerHolding): boolean {
  return hideXlayerSpam(row);
}

let overviewInflight: Promise<XLayerOverview> | null = null;
let overviewKey = "";

export async function xlayerOverview(index: number, accountId: string): Promise<XLayerOverview> {
  const key = `${accountId}:${index}`;
  if (overviewInflight && overviewKey === key) return overviewInflight;
  overviewKey = key;
  overviewInflight = readOverview(index, accountId).finally(() => { overviewInflight = null; });
  return overviewInflight;
}

async function readOverview(index: number, accountId: string): Promise<XLayerOverview> {
  try {
    const pq = XLAYER_PQ_UI_ENABLED ? await pqStatus(index).catch(() => undefined) : undefined;
    const address = pq?.active ? pq.account : await xlayerEoa(index);
    const okb = hexToBig(await xlayerRpc("eth_getBalance", [address, "latest"])).toString();
    const watched = new Set((await watchedTokens(accountId)).map((item) => item.toLowerCase()));
    const addresses = await discoverTokens(address);
    for (const item of watched) addresses.push(item);
    const unique = [...new Set(addresses.map((item) => item.toLowerCase()))];
    const prices = await geckoPrices([WOKB, USDT0, ...unique]);
    const stableUsd = prices[USDT0.toLowerCase()]?.usd ?? 1;
    const tokens: XLayerHolding[] = [];
    for (const item of unique) {
      try {
        const meta = await readTokenMeta(item);
        const balance = (await tokenBalance(meta.address, address)).toString();
        if (balance === "0" && !watched.has(meta.address.toLowerCase()) && !knownToken(meta.address)) continue;
        let price = prices[meta.address.toLowerCase()];
        if (!price && balance !== "0") {
          const usd = await fallbackPrice(meta.address, meta.decimals, stableUsd);
          if (usd) price = { usd };
        }
        tokens.push({
          ...meta,
          balance,
          verified: !!knownToken(meta.address),
          watched: watched.has(meta.address.toLowerCase()),
          usd: price?.usd,
          change24h: price?.change24h,
        });
      } catch { /* skip a token the node cannot read */ }
    }
    const visible = tokens.filter((row) => (row.balance !== "0" || row.watched || row.verified) && !hideSpam(row));
    const hidden = tokens.filter((row) => hideSpam(row) && row.balance !== "0");
    const okbPrice = prices[WOKB.toLowerCase()];
    return {
      chainId: XLAYER_CHAIN_ID,
      label: XLAYER_NAME,
      address,
      eoa: pq?.eoa,
      okb,
      pq,
      tokens: [
        { address: OKB_NATIVE, symbol: OKB_SYMBOL, name: "OKB", decimals: OKB_DECIMALS, balance: okb, native: true, verified: true, usd: okbPrice?.usd, change24h: okbPrice?.change24h },
        ...visible.filter((row) => row.balance !== "0" || row.watched),
      ],
      hidden,
    };
  } catch (error) {
    return { chainId: XLAYER_CHAIN_ID, label: XLAYER_NAME, address: "", okb: "0", tokens: [], hidden: [], error: error instanceof Error ? error.message : "Could not reach X Layer." };
  }
}

async function feeFor(from: string, to: string, value: bigint, data: string): Promise<FeeQuote> {
  let estimated = 21_000n;
  try {
    estimated = hexToBig(await xlayerRpc("eth_estimateGas", [{ from, to, value: "0x" + value.toString(16), data }]));
  } catch {
    // An empty account cannot pay, but the review still needs a fee figure.
    estimated = data && data !== "0x" ? 120_000n : 21_000n;
  }
  const block = await xlayerRpc("eth_getBlockByNumber", ["latest", false]);
  const base = block?.baseFeePerGas ? hexToBig(block.baseFeePerGas) : null;
  let priority = 1n;
  try { priority = hexToBig(await xlayerRpc("eth_maxPriorityFeePerGas")); } catch { /* keep 1 wei */ }
  const gasPrice = hexToBig(await xlayerRpc("eth_gasPrice"));
  return quoteFees({ estimatedGas: estimated, baseFeePerGas: base, priorityFeePerGas: priority, gasPrice });
}

function hold(entry: Held): string {
  const holdId = hexOf(crypto.getRandomValues(new Uint8Array(16)));
  held.set(holdId, entry);
  return holdId;
}

/**
 * Runs a held transaction against the latest block without sending it, and returns its fee.
 * Throws when it would revert, so a review never offers something that can only fail.
 */
export async function simulateHeld(holdId: string): Promise<{ feeWei: bigint; value: bigint }> {
  const entry = held.get(holdId);
  if (!entry) throw new Error("This review expired. Go back and try again.");
  const from = await xlayerAddress(entry.index);
  const { to, value, data } = entry.tx;
  await xlayerRpc("eth_call", [{ from, to, value: "0x" + value.toString(16), data }, "latest"]);
  return { feeWei: (await feeFor(from, to, value, data)).feeWei, value };
}

export function dropHeld(holdId: string) {
  held.delete(holdId);
}

export async function prepareSend(index: number, accountId: string, token: string, to: string, amountRaw: string): Promise<XLayerPreview> {
  if (!isEvmAddress(to)) throw new Error("Enter an X Layer address.");
  const amount = BigInt(amountRaw);
  if (amount <= 0n) throw new Error("Enter an amount.");
  return withKey(index, async (_key, eoa) => {
    const address = (await pqAddress(index).catch(() => null)) ?? eoa;
    const native = isOkb(token);
    const meta = native ? { symbol: OKB_SYMBOL, decimals: OKB_DECIMALS, address: OKB_NATIVE, name: "OKB" } : await readTokenMeta(token);
    const data = native ? "0x" : encodeTransfer(to, amount);
    const dest = native ? checksumAddress(to) : meta.address;
    const value = native ? amount : 0n;
    const fees = await feeFor(eoa, dest, value, data);
    const balance = native ? hexToBig(await xlayerRpc("eth_getBalance", [address, "latest"])) : await tokenBalance(meta.address, address);
    const okb = hexToBig(await xlayerRpc("eth_getBalance", [eoa, "latest"]));
    const short = balance < amount || okb < fees.feeWei + (native ? amount : 0n);
    const holdId = hold({
      accountId, index, kind: "send",
      tx: { to: dest, value, data },
      label: "Send",
      summary: `${formatUnits(amount, meta.decimals, 6)} ${meta.symbol}`,
    });
    return {
      holdId,
      chain: XLAYER_NAME,
      address,
      feeOkb: formatOkb(fees.feeWei),
      lines: [
        { label: "You send", value: `${formatUnits(amount, meta.decimals, 6)} ${meta.symbol}` },
        { label: "To", value: checksumAddress(to) },
        { label: "Network fee", value: `${formatOkb(fees.feeWei)} OKB` },
        { label: "Network", value: XLAYER_NAME },
      ],
    };
  });
}

async function bestQuote(tokenIn: string, tokenOut: string, amountIn: bigint): Promise<{ venueId: string; path: string[]; feeTier?: number; amountOut: bigint; spotOut: bigint }> {
  const candidates: { venueId: string; path: string[]; feeTier?: number; amountOut: bigint; spotOut: bigint }[] = [];
  const spotIn = amountIn > 10n ** 15n ? 10n ** 15n : amountIn;
  if (XLAYER_USE_TESTNET && XLAYER_TESTNET_SWAP && isOkb(tokenIn) && !isOkb(tokenOut)) {
    const out = decodeUint(await ethCall(XLAYER_TESTNET_SWAP, sel("quoteOkbToToken(uint256)") + pad32(amountIn)));
    const spot = decodeUint(await ethCall(XLAYER_TESTNET_SWAP, sel("quoteOkbToToken(uint256)") + pad32(spotIn)));
    if (out > 0n) return { venueId: "aether-test", path: [tokenIn, tokenOut], amountOut: out, spotOut: spot };
  }
  // Every venue is asked at once: one after another took over ten seconds.
  const tries: Promise<void>[] = [];
  for (const venue of XLAYER_VENUES) {
    if (venue.kind === "v2") {
      for (const path of v2Paths(tokenIn, tokenOut)) {
        tries.push(Promise.all([
          ethCall(venue.router, encodeGetAmountsOut(amountIn, path)),
          ethCall(venue.router, encodeGetAmountsOut(spotIn, path)),
        ]).then(([full, small]) => {
          const amounts = decodeAmountsOut(full);
          const spot = decodeAmountsOut(small);
          const amountOut = amounts[amounts.length - 1] ?? 0n;
          if (amountOut > 0n) candidates.push({ venueId: venue.id, path, amountOut, spotOut: spot[spot.length - 1] ?? 0n });
        }));
      }
    } else if (venue.quoter) {
      const quoter = venue.quoter;
      for (const fee of V3_FEES) {
        tries.push(Promise.all([
          ethCall(quoter, encodeQuoteExactInputSingle(swapToken(tokenIn), swapToken(tokenOut), amountIn, fee)),
          ethCall(quoter, encodeQuoteExactInputSingle(swapToken(tokenIn), swapToken(tokenOut), spotIn, fee)),
        ]).then(([full, small]) => {
          const amountOut = decodeUint(full);
          if (amountOut > 0n) candidates.push({ venueId: venue.id, path: [swapToken(tokenIn), swapToken(tokenOut)], feeTier: fee, amountOut, spotOut: decodeUint(small) });
        }));
      }
    }
  }
  await Promise.allSettled(tries); // a rejected one is a venue with no route
  candidates.sort((a, b) => (a.amountOut === b.amountOut ? 0 : a.amountOut > b.amountOut ? -1 : 1));
  const best = candidates[0];
  if (!best) throw new Error(`No X Layer route for this pair (${tokenIn} to ${tokenOut}, ${amountIn.toString()}).`);
  return best;
}

async function curveLaunch(token: string): Promise<{ curve: string; phase: number; taxBps: number } | null> {
  if (!isEvmAddress(token) || XLAYER_USE_TESTNET) return null;
  try {
    const raw = await ethCall(SIZE_LAUNCH_FACTORY, encodeGetLaunchedToken(token));
    const row = decodeLaunchedToken(raw);
    if (!row?.exists || !row.curve) return null;
    return { curve: checksumAddress(row.curve), phase: row.phase, taxBps: row.creatorTaxBps };
  } catch {
    return null;
  }
}

async function curveQuote(tokenIn: string, tokenOut: string, amountIn: bigint, recipient: string): Promise<{ amountOut: bigint; spotOut: bigint; curve: string; taxBps: number; partialFill: boolean } | null> {
  const buy = isOkb(tokenIn) && !isOkb(tokenOut);
  const sell = !isOkb(tokenIn) && isOkb(tokenOut);
  if (!buy && !sell) return null;
  const token = buy ? tokenOut : tokenIn;
  const launch = await curveLaunch(token);
  if (!launch || launch.phase !== 0) return null;
  const curve = launch.curve;
  const [reservesRaw, feeRaw, taxRaw, sellableRaw, snipeRaw] = await Promise.all([
    ethCall(curve, selector("getReserves()")),
    ethCall(curve, selector("feeBps()")),
    ethCall(curve, selector("creatorTaxBps()")),
    ethCall(curve, selector("sellableTokens()")),
    ethCall(curve, selector("currentSnipeTaxBps(address)") + padAddress(recipient)).catch(() => "0x" + "0".repeat(64)),
  ]);
  const quoteReserve = decodeUint(reservesRaw, 0);
  const tokenReserve = decodeUint(reservesRaw, 1);
  const feeBps = decodeUint(feeRaw);
  const taxBps = decodeUint(taxRaw);
  if (buy) {
    const quoted = quoteCurveBuy({ quoteIn: amountIn, quoteReserve, tokenReserve, feeBps, taxBps, snipeBps: decodeUint(snipeRaw), sellable: decodeUint(sellableRaw) });
    const spotIn = amountIn > 10n ** 15n ? 10n ** 15n : amountIn;
    const spot = quoteCurveBuy({ quoteIn: spotIn, quoteReserve, tokenReserve, feeBps, taxBps, snipeBps: decodeUint(snipeRaw), sellable: decodeUint(sellableRaw) });
    if (quoted.tokensOut <= 0n) return null;
    return { amountOut: quoted.tokensOut, spotOut: spot.tokensOut, curve, taxBps: taxBpsOf(quoted.fee, quoted.tax + quoted.snipeTax, amountIn), partialFill: quoted.partialFill };
  }
  const quoted = quoteCurveSell({ tokensIn: amountIn, quoteReserve, tokenReserve, feeBps, taxBps });
  const spotIn = amountIn > 10n ** 15n ? 10n ** 15n : amountIn;
  const spot = quoteCurveSell({ tokensIn: spotIn, quoteReserve, tokenReserve, feeBps, taxBps });
  if (quoted.quoteOut <= 0n) return null;
  return { amountOut: quoted.quoteOut, spotOut: spot.quoteOut, curve, taxBps: taxBpsOf(quoted.fee, quoted.tax, quoted.quoteOut + quoted.fee + quoted.tax), partialFill: false };
}

async function lifiAmount(tokenIn: string, tokenOut: string, amountIn: bigint, slippageBps: number): Promise<{ amountOut: bigint; tool: string } | null> {
  if (XLAYER_USE_TESTNET) return null;
  try {
    const res = await fetch(LIFI_ROUTES_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(lifiRoutesBody(tokenIn, tokenOut, amountIn.toString(), slippageBps)),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const route = readLifiRoutes(await res.json());
    if (!route) return null;
    return { amountOut: BigInt(route.toAmount), tool: route.tool };
  } catch {
    return null;
  }
}

async function reverseSellable(tokenIn: string, tokenOut: string, amountOut: bigint, slippageBps: number): Promise<boolean> {
  if (amountOut <= 0n) return false;
  const probe = amountOut > 1_000n ? amountOut / 100n : amountOut;
  if (await curveQuote(tokenOut, tokenIn, probe, OKB_NATIVE)) return true;
  try {
    await bestQuote(tokenOut, tokenIn, probe);
    return true;
  } catch { /* try the aggregator */ }
  return !!(await lifiAmount(tokenOut, tokenIn, probe, Math.max(slippageBps, 300)));
}

export async function quoteSwap(accountId: string, index: number, tokenIn: string, tokenOut: string, amountRaw: string, slippageBps: number): Promise<SwapQuote> {
  const amountIn = BigInt(amountRaw);
  if (amountIn <= 0n) throw new Error("Enter an amount.");
  const tier = await holderSwapFeeBps(null);
  const plan = feePlan(amountIn, tier.bps);
  if (plan.swapAmount <= 0n) throw new Error("Amount is too small after the fee.");
  const address = await xlayerAddress(index).catch(() => OKB_NATIVE);
  const inMeta = isOkb(tokenIn) ? { symbol: OKB_SYMBOL, decimals: OKB_DECIMALS } : await readTokenMeta(tokenIn);
  const outMeta = isOkb(tokenOut) ? { symbol: OKB_SYMBOL, decimals: OKB_DECIMALS } : await readTokenMeta(tokenOut);

  const curve = await curveQuote(tokenIn, tokenOut, plan.swapAmount, address).catch(() => null);
  let local: { venueId: string; path: string[]; feeTier?: number; amountOut: bigint; spotOut: bigint } | null = null;
  try { local = await bestQuote(tokenIn, tokenOut, plan.swapAmount); }
  catch {
    try { local = await bestQuote(tokenIn, tokenOut, plan.swapAmount); } catch { local = null; }
  }
  const remote = await lifiAmount(tokenIn, tokenOut, plan.swapAmount, slippageBps);

  type Pick = { route: "curve" | "router" | "lifi"; amountOut: bigint; spotOut: bigint; venue: string; venueId: string; kind: "v2" | "v3"; router: string; path: string[]; feeTier?: number; curve?: string; taxBps: number; partialFill: boolean };
  const picks: Pick[] = [];
  if (curve) picks.push({ route: "curve", amountOut: curve.amountOut, spotOut: curve.spotOut, venue: "Launch curve", venueId: "size-curve", kind: "v2", router: curve.curve, path: [tokenIn, tokenOut], curve: curve.curve, taxBps: curve.taxBps, partialFill: curve.partialFill });
  if (local) {
    const venue = venueById(local.venueId)!;
    picks.push({ route: "router", amountOut: local.amountOut, spotOut: local.spotOut, venue: venue.name, venueId: venue.id, kind: venue.kind, router: venue.router, path: local.path, feeTier: local.feeTier, taxBps: 0, partialFill: false });
  }
  if (remote) picks.push({ route: "lifi", amountOut: remote.amountOut, spotOut: remote.amountOut, venue: "Best route", venueId: "lifi", kind: "v2", router: "", path: [tokenIn, tokenOut], taxBps: 0, partialFill: false });
  picks.sort((a, b) => (a.amountOut === b.amountOut ? 0 : a.amountOut > b.amountOut ? -1 : 1));
  const best = picks[0];
  if (!best) throw new Error("No X Layer route for this pair.");

  // A V3 quote that spends or pays native OKB is executed by the aggregator, which wraps OKB in the same call.
  let chosen = best;
  if (chosen.route === "router" && chosen.kind === "v3" && (isOkb(tokenIn) || isOkb(tokenOut)) && remote) {
    chosen = { ...chosen, route: "lifi", venue: "Best route", venueId: "lifi", router: "", amountOut: remote.amountOut > chosen.amountOut ? remote.amountOut : chosen.amountOut };
  }

  const spender = chosen.route === "curve" ? chosen.curve! : chosen.route === "lifi" ? "" : chosen.router;
  let allowance = 0n;
  if (!isOkb(tokenIn) && spender) {
    const rawAllowance = await ethCall(swapToken(tokenIn), encodeAllowance(address, spender)).catch(() => "0x");
    allowance = rawAllowance && rawAllowance !== "0x" ? decodeUint(rawAllowance) : 0n;
  }
  const impact = Number(priceImpactPct(plan.swapAmount, chosen.amountOut, plan.swapAmount > 10n ** 15n ? 10n ** 15n : plan.swapAmount, chosen.spotOut || chosen.amountOut));
  const sellable = chosen.route === "curve" ? true : await reverseSellable(tokenIn, tokenOut, chosen.amountOut, slippageBps);
  const slip = slippageBps > 0 ? slippageBps : suggestedSlippageBps(impact);
  const minOut = applySlippage(chosen.amountOut, slip);
  return {
    venueId: chosen.venueId,
    venue: chosen.venue,
    kind: chosen.kind,
    router: chosen.router,
    path: chosen.path,
    feeTier: chosen.feeTier,
    amountIn: amountIn.toString(),
    amountOut: chosen.amountOut.toString(),
    minOut: minOut.toString(),
    priceImpactPct: impact.toFixed(2),
    feeBps: plan.feeBps,
    feeAmount: plan.feeAmount.toString(),
    feeRecipient: plan.recipient,
    actionsFree: plan.actionsFree || tier.actionsFree,
    holderTier: tier.tierShort,
    needsApprove: !isOkb(tokenIn) && (chosen.route === "lifi" || allowance < plan.swapAmount),
    allowance: allowance.toString(),
    route: chosen.route,
    curve: chosen.curve,
    spender,
    warnings: swapWarnings({ priceImpactPct: impact, sellable, taxBps: chosen.taxBps, curve: chosen.route === "curve", partialFill: chosen.partialFill }),
    suggestedSlippageBps: suggestedSlippageBps(impact),
    sellable,
    taxBps: chosen.taxBps,
    tokenInDecimals: inMeta.decimals,
    tokenOutDecimals: outMeta.decimals,
    tokenInSymbol: inMeta.symbol,
    tokenOutSymbol: outMeta.symbol,
  };
}

export async function prepareSwap(index: number, accountId: string, tokenIn: string, tokenOut: string, amountRaw: string, slippageBps: number, quote: SwapQuote): Promise<XLayerPreview> {
  const fresh = await quoteSwap(accountId, index, tokenIn, tokenOut, amountRaw, slippageBps);
  if (fresh.amountOut !== quote.amountOut || fresh.venueId !== quote.venueId) {
    // A moved quote is still usable if the new minimum covers the reviewed minimum.
    if (BigInt(fresh.amountOut) < BigInt(quote.minOut)) throw new Error("The price moved. Refresh the quote.");
  }
  return withKey(index, async (_key, eoa) => {
    const address = (await pqAddress(index).catch(() => null)) ?? eoa;
    const plan = feePlan(BigInt(amountRaw), (await holderSwapFeeBps(null)).bps);
    const venue = venueById(fresh.venueId);
    const approveSpender = fresh.route === "curve" ? fresh.curve : fresh.route === "router" ? venue?.router : "";
    if (fresh.needsApprove && approveSpender) {
      const data = encodeApprove(approveSpender, plan.swapAmount);
      const fees = await feeFor(address, swapToken(tokenIn), 0n, data);
      const holdId = hold({ accountId, index, kind: "approve", tx: { to: swapToken(tokenIn), value: 0n, data }, label: "Approve", summary: `Approve ${knownToken(tokenIn)?.symbol ?? "token"}` });
      return {
        holdId, quote: fresh, chain: XLAYER_NAME, address, feeOkb: formatOkb(fees.feeWei),
        lines: [
          { label: "Action", value: "Approve the swap" },
          { label: "Token", value: swapToken(tokenIn) },
          { label: "Spender", value: approveSpender },
          { label: "Network fee", value: `${formatOkb(fees.feeWei)} OKB` },
        ],
      };
    }
    const nativeIn = isOkb(tokenIn);
    const nativeOut = isOkb(tokenOut);
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 180);
    let data: string;
    let value = 0n;
    let target = venue?.router ?? "";
    if (fresh.route === "curve" && fresh.curve) {
      target = fresh.curve;
      if (nativeIn) {
        data = encodeCurveBuy(plan.swapAmount, BigInt(fresh.minOut), address);
        value = plan.swapAmount;
      } else {
        data = encodeCurveSell(plan.swapAmount, BigInt(fresh.minOut), address);
      }
    } else if (fresh.route === "lifi") {
      const res = await fetch(lifiQuoteUrl(tokenIn, tokenOut, plan.swapAmount.toString(), address, slippageBps), { signal: AbortSignal.timeout(20_000) });
      const built = res.ok ? readLifiQuote(await res.json()) : null;
      if (!built) throw new Error("The route could not be built. Refresh the quote.");
      if (BigInt(built.toAmount) < BigInt(fresh.minOut)) throw new Error("The price moved. Refresh the quote.");
      target = checksumAddress(built.to);
      data = built.data;
      value = hexToBig(built.value);
      if (!isOkb(tokenIn)) {
        const spender = checksumAddress(built.approvalAddress);
        const rawAllowance = await ethCall(swapToken(tokenIn), encodeAllowance(address, spender)).catch(() => "0x");
        const allowance = rawAllowance && rawAllowance !== "0x" ? decodeUint(rawAllowance) : 0n;
        if (allowance < plan.swapAmount) {
          const approve = encodeApprove(spender, plan.swapAmount);
          const fees = await feeFor(address, swapToken(tokenIn), 0n, approve);
          const holdId = hold({ accountId, index, kind: "approve", tx: { to: swapToken(tokenIn), value: 0n, data: approve }, label: "Approve", summary: "Approve the swap" });
          return {
            holdId, chain: XLAYER_NAME, address, feeOkb: formatOkb(fees.feeWei),
            lines: [
              { label: "Action", value: "Approve the swap" },
              { label: "Token", value: swapToken(tokenIn) },
              { label: "Spender", value: spender },
              { label: "Network fee", value: `${formatOkb(fees.feeWei)} OKB` },
            ],
          };
        }
      }
    } else if (venue?.id === "aether-test") {
      data = sel("swapOkbForToken(uint256)") + pad32(BigInt(fresh.minOut));
      value = plan.swapAmount;
    } else if (venue?.kind === "v2") {
      data = encodeV2Swap({ amountIn: plan.swapAmount, minOut: BigInt(fresh.minOut), path: fresh.path, to: address, deadline, nativeIn, nativeOut, feeOnTransfer: (fresh.taxBps ?? 0) > 0 });
      if (nativeIn) value = plan.swapAmount;
    } else if (venue?.kind === "v3") {
      data = encodeV3ExactInputSingle({
        tokenIn: swapToken(tokenIn),
        tokenOut: swapToken(tokenOut),
        fee: fresh.feeTier ?? 3000,
        recipient: address,
        amountIn: plan.swapAmount,
        minOut: BigInt(fresh.minOut),
      });
    } else {
      throw new Error("No X Layer route for this pair.");
    }
    // Fee is taken in the input token and sent to the recipient in the same review, as its own transfer when needed.
    const fees = await feeFor(address, target, value, data);
    const before = plan.feeAmount > 0n && plan.recipient
      ? (isOkb(tokenIn)
        ? { to: plan.recipient, value: plan.feeAmount, data: "0x" }
        : { to: swapToken(tokenIn), value: 0n, data: encodeTransfer(plan.recipient, plan.feeAmount) })
      : undefined;
    const holdId = hold({
      accountId, index, kind: "swap",
      tx: { to: target, value, data },
      before,
      label: "Swap",
      summary: `${formatUnits(amountRaw, isOkb(tokenIn) ? 18 : (knownToken(tokenIn)?.decimals ?? 18), 6)} → ${fresh.venue}`,
    });
    return {
      holdId, quote: fresh, chain: XLAYER_NAME, address, feeOkb: formatOkb(fees.feeWei),
      lines: [
        { label: "You pay", value: formatUnits(amountRaw, fresh.tokenInDecimals ?? (isOkb(tokenIn) ? 18 : (knownToken(tokenIn)?.decimals ?? 18)), 6) },
        { label: "You receive", value: formatUnits(fresh.amountOut, fresh.tokenOutDecimals ?? (isOkb(tokenOut) ? 18 : (knownToken(tokenOut)?.decimals ?? 18)), 6) },
        { label: "Minimum received", value: formatUnits(fresh.minOut, fresh.tokenOutDecimals ?? (isOkb(tokenOut) ? 18 : (knownToken(tokenOut)?.decimals ?? 18)), 6) },
        { label: "Price impact", value: `${fresh.priceImpactPct}%` },
        { label: "Venue", value: fresh.venue },
        { label: "Network fee", value: `${formatOkb(fees.feeWei)} OKB` },
        ...(plan.feeAmount > 0n ? [{ label: "Aetherbase fee", value: `${formatUnits(plan.feeAmount, isOkb(tokenIn) ? 18 : (knownToken(tokenIn)?.decimals ?? 18), 6)}` }] : [{ label: "Aetherbase fee", value: "Free" }]),
      ],
    };
  });
}

export async function sendHeld(holdId: string): Promise<string> {
  const entry = held.get(holdId);
  if (!entry) throw new Error("This review expired. Go back and try again.");
  return withKey(entry.index, async (privateKey, eoa) => {
    const pq = await pqAddress(entry.index).catch(() => null);
    if (pq) {
      const calls = [];
      if (entry.before) calls.push({ target: entry.before.to, value: entry.before.value, data: entry.before.data });
      calls.push({ target: entry.tx.to, value: entry.tx.value, data: entry.tx.data });
      const hash = await signAndSubmit(entry.index, calls);
      held.delete(holdId);
      const rows = ((await store.getLocal("xlayerActivity")) ?? []).filter((row) => row.hash !== hash);
      rows.push({ hash: String(hash), accountId: entry.accountId, at: Date.now(), action: entry.label, summary: entry.summary, status: "pending" });
      await store.setLocal("xlayerActivity", rows.slice(-40));
      return String(hash);
    }
    const address = eoa;
    let nonce = hexToBig(await xlayerRpc("eth_getTransactionCount", [address, "pending"]));
    const sendOne = async (tx: { to: string; value: bigint; data: string }) => {
      const fees = await feeFor(address, tx.to, tx.value, tx.data);
      const signed = signTransaction({
        chainId: XLAYER_CHAIN_ID,
        nonce,
        to: tx.to,
        value: tx.value,
        data: tx.data,
        gasLimit: fees.gasLimit,
        ...(fees.eip1559
          ? { maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas }
          : { gasPrice: fees.gasPrice }),
      }, privateKey);
      nonce += 1n;
      try {
        return String(await xlayerRpc("eth_sendRawTransaction", [signed.raw]));
      } catch (error) {
        // A node that never answered may still have it, and the next node then says "already known".
        // Follow the hash: calling this a failure would invite a second payment at the next nonce.
        const message = error instanceof Error ? error.message : String(error);
        if (/already known|already exists|known transaction|timeout|timed out|abort|network|fetch|RPC 5\d\d/i.test(message)) return signed.hash;
        // The nonce is used: by this very transaction, or by another one that went first.
        if (/nonce too low/i.test(message) && await xlayerRpc("eth_getTransactionByHash", [signed.hash]).catch(() => null)) return signed.hash;
        throw error;
      }
    };
    if (entry.before) await sendOne(entry.before);
    const hash = await sendOne(entry.tx);
    held.delete(holdId);
    const rows = ((await store.getLocal("xlayerActivity")) ?? []).filter((row) => row.hash !== hash);
    rows.push({ hash: String(hash), accountId: entry.accountId, at: Date.now(), action: entry.label, summary: entry.summary, status: "pending" });
    await store.setLocal("xlayerActivity", rows.slice(-40));
    return String(hash);
  });
}

export async function txStatus(hash: string): Promise<{ status: "pending" | "confirmed" | "failed" }> {
  const receipt = await xlayerRpc("eth_getTransactionReceipt", [hash]);
  if (!receipt) return { status: "pending" };
  return { status: receipt.status === "0x1" || receipt.status === "0x01" ? "confirmed" : "failed" };
}

export async function listActivity(accountId: string, index: number): Promise<{ hash: string; at: number; action: string; summary: string; status: "pending" | "confirmed" | "failed" }[]> {
  const local = ((await store.getLocal("xlayerActivity")) ?? []).filter((row) => row.accountId === accountId);
  const out = [];
  for (const row of local) {
    let status = row.status;
    if (status === "pending") {
      try { status = (await txStatus(row.hash)).status; } catch { /* keep pending */ }
    }
    out.push({ ...row, status });
  }
  try {
    const address = await xlayerAddress(index);
    const head = hexToBig(await xlayerRpc("eth_blockNumber"));
    const from = head > 99n ? head - 99n : 0n;
    const pad = "0x" + padAddress(address);
    const logs = await xlayerRpc("eth_getLogs", [{ fromBlock: "0x" + from.toString(16), toBlock: "latest", topics: [TRANSFER_TOPIC, null, pad] }]) as any[];
    for (const log of logs.slice(-20)) {
      if (!log?.transactionHash || out.some((row) => row.hash === log.transactionHash)) continue;
      out.push({ hash: log.transactionHash, at: Date.now(), action: "Receive", summary: "Token received", status: "confirmed" as const });
    }
  } catch { /* local rows still show */ }
  return out.sort((a, b) => b.at - a.at);
}

export async function trending(): Promise<{ address: string; symbol: string; name: string; pool: string }[]> {
  try {
    const res = await fetch("https://api.geckoterminal.com/api/v2/networks/x-layer/trending_pools?page=1", {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return [];
    const body = await res.json() as { data?: { attributes?: { name?: string; address?: string }; relationships?: { base_token?: { data?: { id?: string } } } }[] };
    const rows = [];
    for (const pool of body.data ?? []) {
      const id = pool.relationships?.base_token?.data?.id ?? "";
      const address = id.includes("_") ? id.split("_")[1]! : "";
      if (!isEvmAddress(address) || sameAddress(address, WOKB)) continue;
      const name = pool.attributes?.name ?? "Token";
      rows.push({ address: checksumAddress(address), symbol: name.split("/")[0]!.trim(), name, pool: pool.attributes?.address ?? "" });
    }
    return rows.slice(0, 12);
  } catch {
    return [];
  }
}

export async function tokenChart(address: string): Promise<number[]> {
  const token = isOkb(address) ? WOKB : address;
  if (!isEvmAddress(token)) return [];
  try {
    const res = await fetch(`https://api.geckoterminal.com/api/v2/networks/x-layer/tokens/${token}/ohlcv/hour?aggregate=1&limit=24&currency=usd`, { signal: AbortSignal.timeout(12_000) });
    if (!res.ok) return [];
    const body = await res.json() as { data?: { attributes?: { ohlcv_list?: number[][] } } };
    return (body.data?.attributes?.ohlcv_list ?? []).map((row) => Number(row[4])).filter((n) => Number.isFinite(n) && n > 0).reverse();
  } catch {
    return [];
  }
}

export async function lookupToken(address: string): Promise<XLayerToken> {
  if (!isEvmAddress(address)) throw new Error("Enter an X Layer token contract.");
  return readTokenMeta(address);
}

/** Name search across trending pools and the public token list. A pasted contract is looked up on chain. */
export async function searchTokens(query: string): Promise<XLayerToken[]> {
  const needle = query.trim();
  if (!needle) return [];
  if (isEvmAddress(needle)) return [await readTokenMeta(needle)];
  const out: XLayerToken[] = [];
  const seen = new Set<string>();
  const push = (row: XLayerToken) => {
    const key = row.address.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(row);
  };
  for (const token of XLAYER_KNOWN_TOKENS) {
    if (token.symbol.toLowerCase().includes(needle.toLowerCase()) || token.name.toLowerCase().includes(needle.toLowerCase())) push(token);
  }
  try {
    const res = await fetch(`https://api.geckoterminal.com/api/v2/search/pools?query=${encodeURIComponent(needle)}&network=x-layer&page=1`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      const body = await res.json() as { data?: { attributes?: { name?: string }; relationships?: { base_token?: { data?: { id?: string } } } }[] };
      for (const pool of body.data ?? []) {
        const id = pool.relationships?.base_token?.data?.id ?? "";
        const address = id.includes("_") ? id.split("_")[1]! : "";
        if (!isEvmAddress(address)) continue;
        const name = pool.attributes?.name ?? "Token";
        push({ address: checksumAddress(address), symbol: name.split("/")[0]!.trim() || "Token", name, decimals: 18 });
      }
    }
  } catch { /* local matches still return */ }
  return out.slice(0, 20);
}

export async function prepareDappTx(index: number, accountId: string, tx: { to?: string; value?: string; data?: string }): Promise<XLayerPreview> {
  if (!tx.to || !isEvmAddress(tx.to)) throw new Error("This request has no X Layer recipient.");
  const value = tx.value ? hexToBig(tx.value) : 0n;
  const data = tx.data && tx.data !== "0x" ? tx.data : "0x";
  return withKey(index, async (_key, eoa) => {
    const address = (await pqAddress(index).catch(() => null)) ?? eoa;
    const fees = await feeFor(eoa, checksumAddress(tx.to!), value, data);
    const holdId = hold({ accountId, index, kind: "dapp", tx: { to: checksumAddress(tx.to!), value, data }, label: "Contract call", summary: checksumAddress(tx.to!) });
    return {
      holdId, chain: XLAYER_NAME, address, feeOkb: formatOkb(fees.feeWei),
      lines: [
        { label: "To", value: checksumAddress(tx.to!) },
        { label: "Value", value: `${formatOkb(value)} OKB` },
        { label: "Network fee", value: `${formatOkb(fees.feeWei)} OKB` },
        { label: "Network", value: XLAYER_NAME },
      ],
    };
  });
}

export async function signDappMessage(index: number, message: string): Promise<string> {
  return withKey(index, (privateKey) => personalSign(message, privateKey));
}

export { xlayerExplorerTx, decodeAddressWord, encodeCall };
