/**
 * Quotes and transfer building for Starknet <-> Solana.
 * Layerswap quotes and swap creation work without an API key. An optional
 * PQ_LAYERSWAP_API_KEY is sent when the build sets it; it is never hardcoded.
 * Hyperlane quotes read the live warp contracts. Nothing here adds a wallet fee.
 */
import { ed25519 } from "@noble/curves/ed25519";
import { hash, num } from "starknet";
import { signEd25519 } from "@pq-vault/kit";
import {
  assetsOn, decimalFromRaw, defaultDestination, etaLabel, formatTokenAmount, hyperlaneSupports,
  layerswapNetwork, layerswapPair, parseDecimalAmount, parseLayerswapEta, rankQuotes,
  type BridgeAsset, type BridgeChain, type BridgeQuote,
} from "../shared/bridge.js";
import {
  HYPERLANE_EXPLORER, HYPERLANE_SOLANA_DEST_GAS, HYPERLANE_SOLANA_DOMAIN, HYPERLANE_SOLANA_IGP_PROGRAM, HYPERLANE_SOLANA_INNER_IGP,
  HYPERLANE_SOLANA_OVERHEAD_IGP, HYPERLANE_SOL_STARKNET, HYPERLANE_STARKNET_DEST_GAS, HYPERLANE_STARKNET_DOMAIN,
  HYPERLANE_SYSTEM, encodeQuoteGasPayment, nativeTransferRemoteIx, readDestinationGas, readOverheadGas,
  readOverheadInnerIgp, solanaRecipientBytes, starknetRecipientBytes, starknetTransferRemoteCalldata,
  hyperlaneTokenPda, type BuiltIx,
} from "../shared/hyperlane.js";
import { b58decode, b58encode } from "../shared/solana-vault.js";
import {
  quoteExpired, sameBridgeDestination, sequenceFromSwap, verifySolanaDeposit, verifyStarknetDeposit,
} from "../shared/bridge-deposit.js";
import { compileLegacy } from "../shared/solana-tx.js";
import { compileV1, V1_COMPUTE_UNITS } from "../shared/solana-v1.js";
import { configuredSolanaRpc } from "../shared/solana-net.js";
import { isImportedAccount, type FeeQuote } from "../shared/types.js";
import * as wallet from "./wallet.js";
import * as solana from "./solana.js";
import * as imported from "./imported.js";

declare const __PQ_LAYERSWAP_API_KEY__: string | undefined;

const LAYERSWAP = "https://api.layerswap.io/api/v2";
const STARKNET_RPC = "https://starknet-rpc.publicnode.com";
const SOLANA_RPC = "https://solana-rpc.publicnode.com";
/** Simulation payer only. QuoteGasPayment does not spend from it. */
const QUOTE_PAYER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";

export interface BridgeQuoteRequest {
  fromId: string;
  toId: string;
  amount: string;
  starknetAddress: string;
  solanaAddress: string;
}

export interface BridgePrepared {
  quote: BridgeQuote;
  chain: BridgeChain;
  starknet?: FeeQuote;
  solana?: { holdId: string; preview: unknown };
  depositAddress?: string;
  swapId?: string;
  tracker: string;
}

interface HeldBridge {
  quote: BridgeQuote;
  swapId?: string;
  originTx?: string;
  destAddress: string;
  createdAt: number;
}

const heldQuotes = new Map<string, BridgeQuote & { amountRaw: string; fromAddress: string; toAddress: string; at: number }>();
const tracking = new Map<string, HeldBridge & { destBefore?: bigint }>();
const solHolds = new Map<string, { bytes: Uint8Array; imported: boolean; accountId: string }>();

function layerswapHeaders(): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json", "content-type": "application/json" };
  const key = (typeof __PQ_LAYERSWAP_API_KEY__ === "string" ? __PQ_LAYERSWAP_API_KEY__ : "").trim()
    || (typeof process !== "undefined" ? (process.env.PQ_LAYERSWAP_API_KEY ?? "").trim() : "");
  if (key) headers["X-LS-APIKEY"] = key;
  return headers;
}

async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(url, { ...init, headers: { ...layerswapHeaders(), ...(init?.headers ?? {}) }, signal: AbortSignal.timeout(20_000) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = (body as { error?: { message?: string } })?.error?.message;
    throw new Error(message || "The bridge did not return a quote.");
  }
  return body;
}

function asset(id: string): BridgeAsset {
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
  const id = crypto.randomUUID();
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
    const body = await fetchJson(`${LAYERSWAP}/quote?${params}`);
    return parseLayerswapQuote(body, from, to, amountRaw);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/route not found/i.test(message)) return null;
    throw new Error("Layerswap is unavailable.");
  }
}

async function starknetCall(contract: string, entry: string, calldata: string[]): Promise<string[]> {
  const res = await fetch(STARKNET_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "starknet_call",
      params: [{ contract_address: contract, entry_point_selector: hash.getSelectorFromName(entry), calldata }, "latest"],
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await res.json() as { result?: string[]; error?: { message?: string } };
  if (!body.result) throw new Error(body.error?.message || "Starknet did not answer the bridge quote.");
  return body.result;
}

function u256(words: string[]): bigint {
  return BigInt(words[0] ?? 0) + (BigInt(words[1] ?? 0) << 128n);
}

async function solanaRpc<T>(method: string, params: unknown[]): Promise<T> {
  const url = configuredSolanaRpc() || SOLANA_RPC;
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await res.json() as { result?: T; error?: { message?: string } };
  if (body.error) throw new Error(body.error.message || "Solana did not answer.");
  return body.result as T;
}

async function accountData(address: string): Promise<Uint8Array> {
  const row = await solanaRpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [address, { encoding: "base64" }]);
  if (!row?.value?.data?.[0]) throw new Error("The Hyperlane account could not be read.");
  const raw = atob(row.value.data[0]);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function quoteHyperlaneStarknet(from: BridgeAsset, to: BridgeAsset, amountRaw: bigint): Promise<BridgeQuote> {
  const gas = u256(await starknetCall(HYPERLANE_SOL_STARKNET, "quote_gas_payment", [num.toHex(HYPERLANE_SOLANA_DOMAIN)]));
  const id = crypto.randomUUID();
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
  const id = crypto.randomUUID();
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
  const block = await solanaRpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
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
  const sim = await solanaRpc<{ value: { err: unknown; returnData?: { data: [string, string] } | null } }>("simulateTransaction", [
    bytesToBase64(tx),
    { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true },
  ]);
  const b64 = sim.value?.returnData?.data?.[0];
  if (!b64) throw new Error("Hyperlane did not quote the Solana gas payment.");
  const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  if (raw.length < 8) throw new Error("Hyperlane did not quote the Solana gas payment.");
  // QuoteGasPayment returns a u64. Some nodes append a wrapper byte.
  return new DataView(raw.buffer, raw.byteOffset, 8).getBigUint64(0, true);
}

export async function quoteBridge(req: BridgeQuoteRequest): Promise<{ quotes: BridgeQuote[]; destination: BridgeAsset }> {
  const from = asset(req.fromId);
  const to = req.toId ? asset(req.toId) : defaultDestination(from);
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
    const usdc = asset("sn-usdc");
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

function cairoCalldata(words: string[]): string[] {
  return words.map((word) => num.toHex(word));
}

const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";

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

async function destinationBalance(to: BridgeAsset, solanaAddress: string, starknetAddress: string): Promise<bigint> {
  if (to.chain === "solana" && to.native) {
    const row = await solanaRpc<{ value: number }>("getBalance", [solanaAddress]);
    return BigInt(row.value ?? 0);
  }
  if (to.chain === "solana") {
    return 0n;
  }
  const token = to.symbol === "SOL" ? HYPERLANE_SOL_STARKNET : to.address;
  const words = await starknetCall(token, "balance_of", [num.toHex(starknetAddress)]);
  return u256(words);
}

export async function prepareBridge(args: {
  quoteId: string;
  accountId: string;
  index: number;
  starknetAddress: string;
  solanaAddress: string;
}): Promise<BridgePrepared> {
  const held = heldQuotes.get(args.quoteId);
  if (!held || quoteExpired(held.at)) throw new Error("This quote expired. Get a new one.");
  if (held.from.chain === "starknet" && !args.starknetAddress) throw new Error("This account has no Starknet address.");
  if (held.from.chain === "solana" && !args.solanaAddress) throw new Error("This account has no Solana address.");
  if (held.to.chain === "starknet" && !args.starknetAddress) throw new Error("This account has no Starknet address to receive on.");
  if (held.to.chain === "solana" && !args.solanaAddress) throw new Error("This account has no Solana address to receive on.");
  const ownDest = held.to.chain === "starknet" ? args.starknetAddress : args.solanaAddress;
  if (!sameBridgeDestination(held.to.chain, ownDest, held.to.chain === "starknet" ? args.starknetAddress : args.solanaAddress)) {
    throw new Error("This bridge would not arrive at your own account.");
  }
  if (held.toAddress && !sameBridgeDestination(held.to.chain, held.toAddress, ownDest)) {
    throw new Error("This bridge would not arrive at your own account.");
  }
  if (held.route === "hyperlane" && held.from.chain === "starknet") {
    const recipient = solanaRecipientBytes(args.solanaAddress);
    const gas = BigInt(held.gasFee ?? held.feeAmount);
    const calldata = cairoCalldata(starknetTransferRemoteCalldata({
      destination: HYPERLANE_SOLANA_DOMAIN,
      recipient,
      amount: BigInt(held.amountIn),
      gasPayment: gas,
    }));
    const fee = await wallet.prepareInvoke(args.accountId, hyperlaneStarknetCalls(gas, calldata));
    const destBefore = await destinationBalance(held.to, args.solanaAddress, args.starknetAddress);
    tracking.set(fee.prepId, { quote: held, destAddress: args.solanaAddress, createdAt: Date.now(), destBefore });
    return { quote: held, chain: "starknet", starknet: fee, tracker: `${HYPERLANE_EXPLORER}` };
  }
  if (held.route === "hyperlane" && held.from.chain === "solana") {
    const prepared = await prepareSolanaHyperlane(args, held);
    return prepared;
  }
  return prepareLayerswap(args, held);
}

async function prepareLayerswap(args: { accountId: string; index: number; starknetAddress: string; solanaAddress: string }, held: BridgeQuote & { amountRaw: string }): Promise<BridgePrepared> {
  const pair = layerswapPair(held.from, held.to);
  if (!pair) throw new Error("Layerswap does not carry that pair.");
  const destination = held.to.chain === "starknet" ? args.starknetAddress : args.solanaAddress;
  const refund = held.from.chain === "starknet" ? args.starknetAddress : args.solanaAddress;
  const created = await fetchJson(`${LAYERSWAP}/swaps`, {
    method: "POST",
    body: JSON.stringify({
      source_network: layerswapNetwork(held.from.chain),
      source_token: pair.source,
      destination_network: layerswapNetwork(held.to.chain),
      destination_token: pair.dest,
      amount: Number(decimalFromRaw(BigInt(held.amountIn), held.from.decimals)),
      destination_address: destination,
      refund_address: refund,
      source_address: refund,
    }),
  }) as { data?: { swap?: { id?: string; destination_address?: string; sequence_number?: unknown; metadata?: { sequence_number?: unknown } }; deposit_actions?: { to_address?: string; amount_in_base_units?: string; call_data?: string }[] } };
  const swap = created.data?.swap;
  const swapId = swap?.id;
  const action = created.data?.deposit_actions?.[0];
  if (!swapId || !action?.to_address || !action.call_data) throw new Error("Layerswap did not return a deposit.");
  if (!swap?.destination_address || !sameBridgeDestination(held.to.chain, swap.destination_address, destination)) {
    throw new Error("This bridge would not arrive at your own account.");
  }
  const amountRaw = action.amount_in_base_units && /^\d+$/.test(action.amount_in_base_units) ? BigInt(action.amount_in_base_units) : BigInt(held.amountIn);
  if (amountRaw !== BigInt(held.amountIn)) throw new Error("Layerswap's deposit amount does not match the quote.");
  const sequence = sequenceFromSwap(swap);
  const tracker = `https://layerswap.io/app/swap/${swapId}`;
  if (held.from.chain === "starknet") {
    const calls = verifyStarknetDeposit(action.call_data, {
      token: held.from,
      depositAddress: action.to_address,
      amount: amountRaw,
      sequence,
      destination: swap.destination_address,
      userDestination: args.solanaAddress,
    });
    const fee = await wallet.prepareInvoke(args.accountId, calls);
    tracking.set(fee.prepId, { quote: held, swapId, destAddress: destination, createdAt: Date.now() });
    return { quote: held, chain: "starknet", starknet: fee, depositAddress: action.to_address, swapId, tracker };
  }
  const source = args.solanaAddress;
  const verified = verifySolanaDeposit(action.call_data, {
    source,
    depositAddress: action.to_address,
    amount: amountRaw,
    mint: held.from.native ? null : held.from.address,
    sequence,
  });
  const importedAcc = await imported.importedAccount(args.accountId);
  const preview = importedAcc
    ? await holdImportedDeposit(args.accountId, source, verified.instructions)
    : await solana.prepareVaultBridgeDeposit({
      index: args.index,
      accountId: args.accountId,
      depositAddress: action.to_address,
      amount: amountRaw,
      mint: held.from.native ? null : held.from.address,
      memo: verified.sequence,
    });
  if (!preview.holdId) throw new Error(preview.simulation || "The Layerswap deposit did not simulate.");
  tracking.set(preview.holdId, { quote: held, swapId, destAddress: destination, createdAt: Date.now() });
  return { quote: held, chain: "solana", solana: { holdId: preview.holdId, preview }, depositAddress: action.to_address, swapId, tracker };
}

async function holdImportedDeposit(accountId: string, source: string, instructions: { program: string; accounts: { pubkey: string; signer: boolean; writable: boolean }[]; data: Uint8Array }[]): Promise<{ holdId: string; simulation: string; lines: { label: string; value: string }[] }> {
  const block = await solanaRpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const writable = new Set<string>();
  const mentioned: string[] = [];
  for (const ix of instructions) {
    for (const account of ix.accounts) {
      if (account.writable) writable.add(account.pubkey);
      if (!mentioned.includes(account.pubkey)) mentioned.push(account.pubkey);
    }
    if (!mentioned.includes(ix.program)) mentioned.push(ix.program);
  }
  const unsigned = compileLegacy({
    signers: [b58decode(source)],
    writableUnsigned: mentioned.filter((key) => key !== source && writable.has(key)).map((key) => b58decode(key)),
    readonlyUnsigned: mentioned.filter((key) => key !== source && !writable.has(key)).map((key) => b58decode(key)),
    blockhash: b58decode(block.value.blockhash),
    instructions: instructions.map((ix) => ({ program: b58decode(ix.program), accounts: ix.accounts.map((account) => b58decode(account.pubkey)), data: ix.data })),
  });
  const secret = await wallet.importedSecretFor(accountId);
  let signed: Uint8Array;
  try { signed = signLegacy(unsigned, secret, b58decode(source)); }
  finally { secret.fill(0); }
  const sim = await solanaRpc<{ value: { err: unknown } }>("simulateTransaction", [bytesToBase64(signed), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true }]);
  if (sim.value?.err) throw new Error("The Layerswap deposit did not simulate.");
  const holdId = crypto.randomUUID();
  solHolds.set(holdId, { bytes: signed, imported: true, accountId });
  return { holdId, simulation: "Simulation succeeded", lines: [{ label: "Route", value: "Layerswap" }] };
}

function signLegacy(bytes: Uint8Array, secret: Uint8Array, pub: Uint8Array): Uint8Array {
  const count = bytes[0] ?? 0;
  const messageAt = 1 + count * 64;
  const message = bytes.subarray(messageAt);
  const out = bytes.slice();
  const seed = secret.length === 64 ? secret.slice(0, 32) : secret;
  out.set(signEd25519(message, seed), 1);
  if (secret.length === 64) seed.fill(0);
  if (!pub.length) throw new Error("missing key");
  return out;
}

async function prepareSolanaHyperlane(args: { accountId: string; index: number; starknetAddress: string }, held: BridgeQuote): Promise<BridgePrepared> {
  const importedAcc = await imported.importedAccount(args.accountId);
  if (!importedAcc) {
    throw new Error("Native SOL from the vault needs the relayer to allow the Hyperlane program. Bridge USDC with Layerswap, or use an imported Solana account for native SOL.");
  }
  const overview = await imported.importedOverview(args.accountId);
  const sender = overview.address;
  const uniqueSecret = ed25519.utils.randomPrivateKey();
  const uniquePub = ed25519.getPublicKey(uniqueSecret);
  const unique = b58encode(uniquePub);
  let inner = HYPERLANE_SOLANA_INNER_IGP;
  try { inner = readOverheadInnerIgp(await accountData(HYPERLANE_SOLANA_OVERHEAD_IGP)) || inner; } catch { /* pinned */ }
  const ix = nativeTransferRemoteIx({
    sender,
    unique,
    recipient: args.starknetAddress,
    amount: BigInt(held.amountIn),
    innerIgp: inner,
  });
  const block = await solanaRpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const unsigned = compileBuiltIx(ix, [sender, unique], b58decode(block.value.blockhash));
  const secret = await wallet.importedSecretFor(args.accountId);
  let signed: Uint8Array;
  try {
    signed = signV1(unsigned, secret, b58decode(sender));
    signed = signV1(signed, concatSecret(uniqueSecret, uniquePub), uniquePub);
  } finally {
    secret.fill(0);
    uniqueSecret.fill(0);
  }
  const sim = await solanaRpc<{ value: { err: unknown } }>("simulateTransaction", [bytesToBase64(signed), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true }]);
  if (sim.value?.err) throw new Error("The Hyperlane transfer did not simulate. Check the amount and try again.");
  const holdId = crypto.randomUUID();
  solHolds.set(holdId, { bytes: signed, imported: true, accountId: args.accountId });
  const destBefore = await destinationBalance(held.to, "", args.starknetAddress);
  tracking.set(holdId, { quote: held, destAddress: args.starknetAddress, createdAt: Date.now(), destBefore });
  return {
    quote: held,
    chain: "solana",
    solana: {
      holdId,
      preview: {
        cluster: overview.clusterLabel,
        address: sender,
        nonce: "0",
        lines: [
          { label: "You pay", value: `${formatTokenAmount(held.amountIn, 9)} SOL` },
          { label: "You receive", value: `${formatTokenAmount(held.amountOut, 9)} SOL` },
          { label: "Route fee", value: `${formatTokenAmount(held.feeAmount, 9)} SOL` },
          { label: "To", value: args.starknetAddress },
          { label: "Route", value: "Hyperlane" },
        ],
        signatures: ["Ed25519"],
        feePayer: "This account pays the network fee",
        simulation: "Simulation succeeded",
        imported: true,
      },
    },
    tracker: HYPERLANE_EXPLORER,
  };
}

function concatSecret(seed: Uint8Array, pub: Uint8Array): Uint8Array {
  const out = new Uint8Array(64);
  out.set(seed, 0);
  out.set(pub, 32);
  return out;
}

function compileBuiltIx(ix: BuiltIx, signers: string[], blockhash: Uint8Array): Uint8Array {
  const signerSet = new Set(signers);
  const writable = new Set(ix.accounts.filter((a) => a.writable).map((a) => a.pubkey));
  const mentioned = [ix.program, ...ix.accounts.map((a) => a.pubkey)];
  const writableUnsigned: Uint8Array[] = [];
  const readonlyUnsigned: Uint8Array[] = [];
  const seen = new Set(signers);
  for (const key of mentioned) {
    if (seen.has(key)) continue;
    seen.add(key);
    if (writable.has(key) && !signerSet.has(key)) writableUnsigned.push(b58decode(key));
    else readonlyUnsigned.push(b58decode(key));
  }
  return compileV1({
    signers: signers.map((key) => b58decode(key)),
    writableUnsigned,
    readonlyUnsigned,
    blockhash,
    instructions: [{ program: b58decode(ix.program), accounts: ix.accounts.map((a) => b58decode(a.pubkey)), data: ix.data }],
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
  });
}

function signV1(bytes: Uint8Array, secret: Uint8Array, pub: Uint8Array): Uint8Array {
  if (bytes[0] !== 0x81) throw new Error("bad transaction");
  const count = bytes[1] ?? 0;
  const message = bytes.subarray(0, bytes.length - count * 64);
  // Signer order is not decoded here: match the pubkey against the account list in the message.
  const keys = signerKeys(bytes);
  const index = keys.findIndex((key) => key.length === pub.length && key.every((b, i) => b === pub[i]));
  if (index < 0) throw new Error("This transaction is not for the selected account.");
  const out = bytes.slice();
  const seed = secret.length === 64 ? secret.slice(0, 32) : secret;
  out.set(signEd25519(message, seed), bytes.length - count * 64 + index * 64);
  if (secret.length === 64) seed.fill(0);
  return out;
}

function signerKeys(bytes: Uint8Array): Uint8Array[] {
  const count = bytes[1] ?? 0;
  const message = bytes.subarray(0, bytes.length - count * 64);
  // v1 header: prefix, signers, writable signed (0), readonly unsigned, mask u32, blockhash, ix count, key count
  let offset = 4;
  offset += 4; // mask
  offset += 32; // blockhash
  offset += 1; // ix count
  const keyCount = message[offset] ?? 0;
  offset += 1;
  const keys: Uint8Array[] = [];
  for (let i = 0; i < keyCount; i++) keys.push(message.subarray(offset + i * 32, offset + i * 32 + 32));
  return keys.slice(0, count);
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export async function sendBridgeSolana(holdId: string): Promise<string> {
  const held = solHolds.get(holdId);
  if (!held) {
    if (imported.isImportedHold?.(holdId)) return imported.sendImportedHold(holdId);
    return solana.sendHeld(holdId);
  }
  const signature = await solanaRpc<string>("sendTransaction", [bytesToBase64(held.bytes), { encoding: "base64", skipPreflight: false }]);
  solHolds.delete(holdId);
  const track = tracking.get(holdId);
  if (track) track.originTx = signature;
  return signature;
}

export function dropBridgeHold(holdId: string) {
  solHolds.delete(holdId);
}

export async function bridgeStatus(args: { id: string; hash?: string }): Promise<{ status: string; tracker: string; detail: string }> {
  const track = tracking.get(args.id);
  if (track?.swapId) {
    try {
      const body = await fetchJson(`${LAYERSWAP}/swaps/${track.swapId}`) as { data?: { swap?: { status?: string } } };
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
      const now = await destinationBalance(track.quote.to, track.destAddress, track.destAddress);
      const before = track.destBefore ?? 0n;
      if (now >= before + BigInt(track.quote.amountOut)) {
        return { status: "completed", tracker: `${HYPERLANE_EXPLORER}/message/${hash}`, detail: "Delivered" };
      }
    } catch { /* keep waiting */ }
    return { status: "pending", tracker: `${HYPERLANE_EXPLORER}/message/${hash}`, detail: "Waiting for Hyperlane to deliver" };
  }
  return { status: "pending", tracker: track?.quote.route === "layerswap" ? "https://layerswap.io" : HYPERLANE_EXPLORER, detail: "Submitted" };
}

export function rememberHeldQuoteForTest(quote: BridgeQuote & { amountRaw: string; fromAddress: string; toAddress: string; at: number }) {
  heldQuotes.set(quote.id, quote);
}

export function bridgeCatalog() {
  return { starknet: assetsOn("starknet"), solana: assetsOn("solana") };
}

export { isImportedAccount };
