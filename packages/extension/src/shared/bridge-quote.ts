/**
 * Quotes and delivery checks for Starknet <-> Solana.
 * Layerswap quotes work without an API key. An optional PQ_LAYERSWAP_API_KEY is
 * sent when the build sets it; it is never hardcoded. Hyperlane quotes read the
 * live warp contracts. Nothing here adds a wallet fee or signs a transaction.
 */
import { hash, num } from "starknet";
import {
  assetsOn, decimalFromRaw, defaultDestination, etaLabel, hyperlaneSupports,
  layerswapNetwork, layerswapPair, parseDecimalAmount, parseLayerswapEta, rankQuotes,
  type BridgeAsset, type BridgeQuote,
} from "./bridge.js";
import {
  HYPERLANE_EXPLORER, HYPERLANE_SOLANA_DEST_GAS, HYPERLANE_SOLANA_DOMAIN, HYPERLANE_SOLANA_IGP_PROGRAM, HYPERLANE_SOLANA_INNER_IGP,
  HYPERLANE_SOLANA_OVERHEAD_IGP, HYPERLANE_SOL_STARKNET, HYPERLANE_STARKNET_DEST_GAS, HYPERLANE_STARKNET_DOMAIN,
  HYPERLANE_SYSTEM, encodeQuoteGasPayment, hyperlaneTokenPda, readDestinationGas, readOverheadGas,
  readOverheadInnerIgp,
} from "./hyperlane.js";
import { quoteExpired } from "./bridge-deposit.js";
import { compileV1 } from "./solana-v1.js";
import { configuredRelayerUrl, configuredSolanaRpc } from "./solana-net.js";
import { b58decode } from "./solana-vault.js";

declare const __PQ_LAYERSWAP_API_KEY__: string | undefined;
declare const __PQ_STARKNET_RPC__: string | undefined;

export const LAYERSWAP = "https://api.layerswap.io/api/v2";
/** Mainnet Starknet JSON-RPC via the relayer. A keyed node URL is never inlined. */
export const STARKNET_RPC = (() => {
  const built = typeof __PQ_STARKNET_RPC__ === "string" ? __PQ_STARKNET_RPC__.trim() : "";
  if (/^https:\/\/\S+$/.test(built)) return built;
  const relayer = configuredRelayerUrl();
  if (relayer) return `${relayer}/starknet/rpc`;
  return "https://aether-relayer.onrender.com/starknet/rpc";
})();
export const SOLANA_RPC = "https://solana-rpc.publicnode.com";
/** Simulation payer only. QuoteGasPayment does not spend from it. */
const QUOTE_PAYER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";

export interface BridgeQuoteRequest {
  fromId: string;
  toId: string;
  amount: string;
  starknetAddress: string;
  solanaAddress: string;
}

export type HeldBridgeQuote = BridgeQuote & { amountRaw: string; fromAddress: string; toAddress: string; at: number };

export interface HeldBridge {
  quote: BridgeQuote;
  swapId?: string;
  originTx?: string;
  destAddress: string;
  createdAt: number;
  destBefore?: bigint;
}

const heldQuotes = new Map<string, HeldBridgeQuote>();
const tracking = new Map<string, HeldBridge>();

function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), ms);
  return ctrl.signal;
}

function newQuoteId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function layerswapHeaders(): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json", "content-type": "application/json" };
  const key = (typeof __PQ_LAYERSWAP_API_KEY__ === "string" ? __PQ_LAYERSWAP_API_KEY__ : "").trim()
    || (typeof process !== "undefined" ? (process.env.PQ_LAYERSWAP_API_KEY ?? "").trim() : "");
  if (key) headers["X-LS-APIKEY"] = key;
  return headers;
}

export async function fetchBridgeJson(url: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(url, { ...init, headers: { ...layerswapHeaders(), ...(init?.headers ?? {}) }, signal: timeoutSignal(20_000) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = (body as { error?: { message?: string } })?.error?.message;
    throw new Error(message || "The bridge did not return a quote.");
  }
  return body;
}

export function bridgeAsset(id: string): BridgeAsset {
  const row = [...assetsOn("starknet"), ...assetsOn("solana")].find((item) => item.id === id);
  if (!row) throw new Error("Choose a token to bridge.");
  return row;
}

export function parseLayerswapQuote(body: unknown, from: BridgeAsset, to: BridgeAsset, amountRaw: bigint): BridgeQuote {
  const quote = (body as { data?: { quote?: Record<string, unknown> } })?.data?.quote;
  if (!quote) throw new Error("Layerswap did not return a quote.");
  const receive = String(quote.receive_amount_in_base_units ?? "");
  const min = String(quote.min_receive_amount_in_base_units ?? receive);
  if (!/^\d+$/.test(receive) || BigInt(receive) <= 0n) throw new Error("Layerswap did not return an amount.");
  const fee = Number(quote.total_fee ?? 0);
  const feeUsd = typeof quote.total_fee_in_usd === "number" ? quote.total_fee_in_usd : undefined;
  const seconds = parseLayerswapEta(quote.avg_completion_time);
  const id = newQuoteId();
  return {
    id,
    route: "layerswap",
    routeLabel: "Layerswap",
    from,
    to,
    amountIn: amountRaw.toString(),
    amountOut: receive,
    minAmountOut: /^\d+$/.test(min) ? min : receive,
    feeAmount: Number.isFinite(fee) ? String(fee) : "0",
    feeSymbol: from.symbol,
    feeUsd,
    etaSeconds: seconds,
    etaLabel: etaLabel(seconds),
    trackerHint: "Layerswap",
  };
}

async function quoteLayerswap(from: BridgeAsset, to: BridgeAsset, amountRaw: bigint): Promise<BridgeQuote | null> {
  const pair = layerswapPair(from, to);
  if (!pair) return null;
  const amount = decimalFromRaw(amountRaw, from.decimals);
  const params = new URLSearchParams({
    source_network: layerswapNetwork(from.chain),
    source_token: pair.source,
    destination_network: layerswapNetwork(to.chain),
    destination_token: pair.dest,
    amount,
  });
  try {
    const body = await fetchBridgeJson(`${LAYERSWAP}/quote?${params}`);
    return parseLayerswapQuote(body, from, to, amountRaw);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/route not found/i.test(message)) return null;
    throw new Error("Layerswap is unavailable.");
  }
}

export async function starknetCall(contract: string, entry: string, calldata: string[]): Promise<string[]> {
  const res = await fetch(STARKNET_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "starknet_call",
      params: [{ contract_address: contract, entry_point_selector: hash.getSelectorFromName(entry), calldata }, "latest"],
    }),
    signal: timeoutSignal(20_000),
  });
  const body = await res.json() as { result?: string[]; error?: { message?: string } };
  if (!body.result) throw new Error(body.error?.message || "Starknet did not answer the bridge quote.");
  return body.result;
}

function u256(words: string[]): bigint {
  return BigInt(words[0] ?? 0) + (BigInt(words[1] ?? 0) << 128n);
}

export async function bridgeSolanaRpc<T>(method: string, params: unknown[]): Promise<T> {
  const url = configuredSolanaRpc() || SOLANA_RPC;
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: timeoutSignal(20_000),
  });
  const body = await res.json() as { result?: T; error?: { message?: string } };
  if (body.error) throw new Error(body.error.message || "Solana did not answer.");
  return body.result as T;
}

async function accountData(address: string): Promise<Uint8Array> {
  const row = await bridgeSolanaRpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [address, { encoding: "base64" }]);
  if (!row?.value?.data?.[0]) throw new Error("The Hyperlane account could not be read.");
  const raw = atob(row.value.data[0]);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function quoteHyperlaneStarknet(from: BridgeAsset, to: BridgeAsset, amountRaw: bigint): Promise<BridgeQuote> {
  const gas = u256(await starknetCall(HYPERLANE_SOL_STARKNET, "quote_gas_payment", [num.toHex(HYPERLANE_SOLANA_DOMAIN)]));
  const id = newQuoteId();
  return {
    id,
    route: "hyperlane",
    routeLabel: "Hyperlane",
    from, to,
    amountIn: amountRaw.toString(),
    amountOut: amountRaw.toString(),
    minAmountOut: amountRaw.toString(),
    feeAmount: gas.toString(),
    feeSymbol: "STRK",
    etaSeconds: 60,
    etaLabel: "About a minute",
    gasFee: gas.toString(),
    gasSymbol: "STRK",
    trackerHint: "Hyperlane",
  };
}

async function quoteHyperlaneSolana(from: BridgeAsset, to: BridgeAsset, amountRaw: bigint): Promise<BridgeQuote> {
  const token = await accountData(hyperlaneTokenPda());
  const destGas = readDestinationGas(token, HYPERLANE_STARKNET_DOMAIN) ?? HYPERLANE_STARKNET_DEST_GAS;
  let overhead = 0n;
  let inner = HYPERLANE_SOLANA_INNER_IGP;
  try {
    const overheadData = await accountData(HYPERLANE_SOLANA_OVERHEAD_IGP);
    overhead = readOverheadGas(overheadData, HYPERLANE_STARKNET_DOMAIN);
    inner = readOverheadInnerIgp(overheadData) || inner;
  } catch { /* use the pinned inner IGP */ }
  const gasAmount = destGas + overhead;
  const payment = await quoteIgp(gasAmount, inner);
  const id = newQuoteId();
  return {
    id,
    route: "hyperlane",
    routeLabel: "Hyperlane",
    from, to,
    amountIn: amountRaw.toString(),
    amountOut: amountRaw.toString(),
    minAmountOut: amountRaw.toString(),
    feeAmount: payment.toString(),
    feeSymbol: "SOL",
    etaSeconds: 60,
    etaLabel: "About a minute",
    gasFee: payment.toString(),
    gasSymbol: "SOL",
    trackerHint: "Hyperlane",
  };
}

async function quoteIgp(gasAmount: bigint, innerIgp: string): Promise<bigint> {
  const data = encodeQuoteGasPayment(HYPERLANE_STARKNET_DOMAIN, gasAmount);
  const keys = [HYPERLANE_SYSTEM, innerIgp, HYPERLANE_SOLANA_OVERHEAD_IGP];
  const block = await bridgeSolanaRpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const tx = compileV1({
    signers: [b58decode(QUOTE_PAYER)],
    writableUnsigned: [],
    readonlyUnsigned: [b58decode(HYPERLANE_SYSTEM), b58decode(innerIgp), b58decode(HYPERLANE_SOLANA_OVERHEAD_IGP), b58decode(HYPERLANE_SOLANA_IGP_PROGRAM)],
    blockhash: b58decode(block.value.blockhash),
    instructions: [{
      program: b58decode(HYPERLANE_SOLANA_IGP_PROGRAM),
      accounts: keys.map((key) => b58decode(key)),
      data,
    }],
    computeUnitLimit: 200_000,
    loadedAccountsDataSizeLimit: 512 * 1024,
  });
  const sim = await bridgeSolanaRpc<{ value: { err: unknown; returnData?: { data: [string, string] } | null } }>("simulateTransaction", [
    bytesToBase64(tx),
    { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true },
  ]);
  const b64 = sim.value?.returnData?.data?.[0];
  if (!b64) throw new Error("Hyperlane did not quote the Solana gas payment.");
  const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  if (raw.length < 8) throw new Error("Hyperlane did not quote the Solana gas payment.");
  return new DataView(raw.buffer, raw.byteOffset, 8).getBigUint64(0, true);
}

export async function quoteBridge(req: BridgeQuoteRequest): Promise<{ quotes: BridgeQuote[]; destination: BridgeAsset }> {
  const from = bridgeAsset(req.fromId);
  const to = req.toId ? bridgeAsset(req.toId) : defaultDestination(from);
  if (from.chain === to.chain) throw new Error("Pick a token on the other chain.");
  const amountRaw = parseDecimalAmount(req.amount, from.decimals);
  const quotes: BridgeQuote[] = [];
  if (hyperlaneSupports(from, to)) {
    try {
      quotes.push(from.chain === "starknet"
        ? await quoteHyperlaneStarknet(from, to, amountRaw)
        : await quoteHyperlaneSolana(from, to, amountRaw));
    } catch (error) {
      if (!layerswapPair(from, to)) throw error;
    }
  }
  let layerswapDown = false;
  try {
    const layerswap = await quoteLayerswap(from, to, amountRaw);
    if (layerswap) quotes.push(layerswap);
  } catch (error) {
    layerswapDown = true;
    if (!quotes.length && !(from.symbol === "SOL" && to.chain === "starknet")) throw error;
  }
  if (!quotes.length && from.symbol === "SOL" && to.chain === "starknet") {
    const usdc = bridgeAsset("sn-usdc");
    try {
      const converted = await quoteLayerswap(from, usdc, amountRaw);
      if (converted) quotes.push(converted);
    } catch (error) {
      if (!quotes.length) throw error;
    }
  }
  if (!quotes.length) throw new Error(layerswapDown ? "Layerswap is unavailable." : "No bridge route is available for that pair right now.");
  const ranked = rankQuotes(quotes);
  const fromAddress = from.chain === "starknet" ? req.starknetAddress : req.solanaAddress;
  const toAddress = to.chain === "starknet" ? req.starknetAddress : req.solanaAddress;
  const at = Date.now();
  for (const [id, row] of heldQuotes) if (quoteExpired(row.at)) heldQuotes.delete(id);
  for (const quote of ranked) heldQuotes.set(quote.id, { ...quote, amountRaw: amountRaw.toString(), fromAddress, toAddress, at });
  return { quotes: ranked, destination: to };
}

/** Exact STRK approve for the quoted gas payment, then the warp transfer. Never an unlimited allowance. */
export function hyperlaneStarknetCalls(gas: bigint, transferCalldata: string[]): { contractAddress: string; entrypoint: string; calldata: string[] }[] {
  if (gas <= 0n) throw new Error("Hyperlane did not quote the Starknet gas payment.");
  const low = gas & ((1n << 128n) - 1n);
  const high = gas >> 128n;
  return [
    { contractAddress: STRK, entrypoint: "approve", calldata: [num.toHex(HYPERLANE_SOL_STARKNET), num.toHex(low), num.toHex(high)] },
    { contractAddress: HYPERLANE_SOL_STARKNET, entrypoint: "transfer_remote", calldata: transferCalldata },
  ];
}

export async function destinationBalance(to: BridgeAsset, solanaAddress: string, starknetAddress: string): Promise<bigint> {
  if (to.chain === "solana" && to.native) {
    const row = await bridgeSolanaRpc<{ value: number }>("getBalance", [solanaAddress]);
    return BigInt(row.value ?? 0);
  }
  if (to.chain === "solana") {
    return 0n;
  }
  const token = to.symbol === "SOL" ? HYPERLANE_SOL_STARKNET : to.address;
  const words = await starknetCall(token, "balance_of", [num.toHex(starknetAddress)]);
  return u256(words);
}

export function heldBridgeQuote(id: string): HeldBridgeQuote | undefined {
  return heldQuotes.get(id);
}

export function rememberHeldQuoteForTest(quote: HeldBridgeQuote) {
  heldQuotes.set(quote.id, quote);
}

export function trackBridge(id: string, row: HeldBridge) {
  tracking.set(id, row);
}

export function trackedBridge(id: string): HeldBridge | undefined {
  return tracking.get(id);
}

export function noteBridgeOrigin(id: string, hash: string) {
  const track = tracking.get(id);
  if (track) track.originTx = hash;
}

export async function bridgeStatus(args: { id: string; hash?: string }): Promise<{ status: string; tracker: string; detail: string }> {
  const track = tracking.get(args.id);
  if (track?.swapId) {
    try {
      const body = await fetchBridgeJson(`${LAYERSWAP}/swaps/${track.swapId}`) as { data?: { swap?: { status?: string } } };
      const status = body.data?.swap?.status ?? "pending";
      if (status === "completed") return { status: "completed", tracker: `https://layerswap.io/app/swap/${track.swapId}`, detail: "Delivered" };
      return { status, tracker: `https://layerswap.io/app/swap/${track.swapId}`, detail: status.replace(/_/g, " ") };
    } catch {
      return { status: "pending", tracker: `https://layerswap.io/app/swap/${track.swapId}`, detail: "Layerswap is unavailable" };
    }
  }
  const hash = args.hash || track?.originTx;
  if (hash && track?.quote.route === "hyperlane") {
    try {
      const dest = track.quote.to.chain === "solana" ? track.destAddress : track.destAddress;
      const now = await destinationBalance(track.quote.to, dest, dest);
      const before = track.destBefore ?? 0n;
      if (now >= before + BigInt(track.quote.amountOut)) {
        return { status: "completed", tracker: `${HYPERLANE_EXPLORER}/message/${hash}`, detail: "Delivered" };
      }
    } catch { /* keep waiting */ }
    return { status: "pending", tracker: `${HYPERLANE_EXPLORER}/message/${hash}`, detail: "Waiting for Hyperlane to deliver" };
  }
  return { status: "pending", tracker: track?.quote.route === "layerswap" ? "https://layerswap.io" : HYPERLANE_EXPLORER, detail: "Submitted" };
}

export function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export function bridgeCatalog() {
  return { starknet: assetsOn("starknet"), solana: assetsOn("solana") };
}

export { HYPERLANE_EXPLORER, HYPERLANE_SOLANA_DEST_GAS };
