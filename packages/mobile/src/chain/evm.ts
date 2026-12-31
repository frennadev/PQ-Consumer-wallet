/** Ethereum and Base. One account, the same address as on X Layer, signed with the extension's own EVM code. */
import * as wallet from "../../../extension/src/background/wallet";
import { xlayerEoa } from "../../../extension/src/background/xlayer";
import { ethereumPrivateKey } from "@pq-vault/kit";
import { checksumAddress, decodeString, decodeUint, encodeCall, isEvmAddress, pad32 } from "../../../extension/src/shared/xlayer-codec";
import { hexToBig, quoteFees } from "../../../extension/src/shared/xlayer-gas";
import { applySlippage, encodeAllowance, encodeApprove, encodeBalanceOf, encodeTransfer, priceImpactPct } from "../../../extension/src/shared/xlayer-swap";
import { signTransaction } from "../../../extension/src/shared/xlayer-tx";
import { formatToken } from "../../../extension/src/shared/solana-ux";
import { engineFor, stillOpen } from "./engine";
import { encodeQuote, encodeSwap, type Route } from "./evm-codec";
import { EVM, EVM_COINS, geckoRows, type EvmChain, type EvmNetwork } from "./evm-coins";
import { onDrop, type NetworkSpend } from "./network-holds";
import type { NetworkQuote } from "./network-swap";
import { feeText, networkPreview, type Move } from "./network-ui";
import { bare, networkOf, sameAddress, type NetworkRead } from "./networks";
import { sentRecords, type SentRecord } from "./sent-records";
import type { TokenHit } from "./token-meta";
import type { TokenRow } from "./tokens";

export type { EvmNetwork } from "./evm-coins";

const chainOf = (mint: string) => EVM[networkOf(mint) as EvmNetwork];
const ethOf = (chain: EvmChain) => `${chain.id}:eth`;
const isEth = (mint: string) => mint.endsWith(":eth");
const contractOf = (mint: string) => checksumAddress(isEth(mint) ? chainOf(mint).weth : bare(mint));
const hex = (value: bigint) => `0x${value.toString(16)}`;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- Reading -------------------------------------------------------------------------------------

/** The node understood and said no. Asking another one gives the same answer, only later. */
const ANSWERED = /revert|invalid opcode|execution error|insufficient funds|nonce too|already known|already exists|known transaction|underpriced|intrinsic gas|exceeds (the )?balance/i;
interface Call { method: string; params: unknown[] }
interface Reply { id?: number; result?: unknown; error?: { message?: string } | string }
const errorOf = (row?: Reply) => (typeof row?.error === "string" ? row.error : row?.error?.message ?? "");

/** `unsure` is set when a node may have taken the request without saying so. */
class NodeError extends Error { constructor(message: string, readonly unsure: boolean, readonly answered = false) { super(message); } }

async function ask(url: string, label: string, body: unknown, timeout = 12_000): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeout) });
  } catch { throw new NodeError(`Could not reach ${label}.`, true); }
  if (!res.ok) throw new NodeError(`${label} RPC ${res.status}`, res.status >= 500);
  try { return await res.json(); } catch { throw new NodeError(`${label} did not answer.`, true); }
}

async function rpc<T = string>(chain: EvmChain, method: string, params: unknown[] = []): Promise<T> {
  let unsure = false;
  let last: Error = new NodeError(`Could not reach ${chain.label}.`, false);
  for (const url of chain.rpcs) {
    try {
      const body = (await ask(url, chain.label, { jsonrpc: "2.0", id: 1, method, params })) as Reply;
      if (body?.error) { const text = errorOf(body) || "RPC error"; throw new NodeError(text, false, ANSWERED.test(text)); }
      if (!body || !("result" in body)) throw new NodeError(`${chain.label} did not answer.`, true);
      return body.result as T;
    } catch (err) {
      const said = err as NodeError;
      unsure ||= !!said.unsure;
      last = said;
      if (said.answered) break;
    }
  }
  throw new NodeError(last.message, unsure);
}

/** Many reads at once. One that a node could not answer is asked of the next; null when every node failed it. */
async function batch(chain: EvmChain, calls: Call[]): Promise<(string | null)[]> {
  const out: (string | null)[] = calls.map(() => null);
  let open = calls.map((_, i) => i);
  for (const url of chain.rpcs) {
    const size = url === chain.rpcs[2] ? 3 : 20;
    const parts = Array.from({ length: Math.ceil(open.length / size) }, (_, i) => open.slice(i * size, (i + 1) * size));
    const failed = await Promise.all(parts.map(async (part) => {
      const rows = await ask(url, chain.label, part.map((id) => ({ jsonrpc: "2.0", id, ...calls[id] })), 9_000).catch(() => null);
      const by = new Map((Array.isArray(rows) ? (rows as Reply[]) : []).map((row) => [row.id, row]));
      return part.filter((id) => {
        const row = by.get(id);
        if (typeof row?.result === "string") { out[id] = row.result; return false; }
        return !ANSWERED.test(errorOf(row));
      });
    }));
    open = failed.flat();
    if (!open.length) break;
  }
  return out;
}

const callAt = (to: string, data: string): Call => ({ method: "eth_call", params: [{ to, data }, "latest"] });
/** A contract's number, or null when it gave none. */
const whole = (data: string | null | undefined) => (data && /^0x[0-9a-fA-F]{64}/.test(data) ? decodeUint(data) : null);

const addresses = new Map<string, string>();
/** Public, and slow to work out on a phone, so it is worked out once. */
export async function evmAddressOf(walletId: string): Promise<string> {
  const at = await engineFor(walletId);
  const key = `${walletId}:${at.index}`;
  const known = addresses.get(key) ?? (await xlayerEoa(at.index));
  addresses.set(key, known);
  return known;
}

async function quotesOf(chain: EvmChain, added: TokenHit[]): Promise<Pick<NetworkRead, "prices" | "changes" | "logos">> {
  const out: Pick<NetworkRead, "prices" | "changes" | "logos"> = { prices: {}, changes: {}, logos: { [ethOf(chain)]: EVM_COINS[chain.id][0]!.logo! } };
  const listed = await geckoRows().catch(() => null);
  if (listed) for (const coin of EVM_COINS[chain.id]) {
    const row = listed.get(coin.gecko);
    if (row?.price) out.prices[coin.mint] = row.price;
    if (row?.change != null) out.changes[coin.mint] = row.change;
    if (row?.logo) out.logos[coin.mint] = row.logo;
  }
  // The pools' own prices: for coins the person added, and for all of them when the main source is down.
  const rest = [...(listed ? [] : EVM_COINS[chain.id].slice(1).map((coin) => bare(coin.mint))), ...added.map((coin) => bare(coin.mint))].slice(0, 30);
  if (rest.length) {
    const res = await fetch(`https://api.geckoterminal.com/api/v2/networks/${chain.pools}/tokens/multi/${rest.join(",")}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(9_000) }).catch(() => null);
    const body = res?.ok ? ((await res.json().catch(() => null)) as { data?: { attributes?: { address?: string; price_usd?: string; image_url?: string } }[] } | null) : null;
    for (const { attributes: row } of body?.data ?? []) {
      if (!row?.address) continue;
      const mint = `${chain.id}:${row.address.toLowerCase()}`;
      const price = Number(row.price_usd);
      if (Number.isFinite(price) && price > 0) out.prices[mint] = price;
      if (/^https:\/\/\S+$/.test(row.image_url ?? "") && !/missing/.test(row.image_url!)) out.logos[mint] = row.image_url!;
    }
    if (!listed) { const price = out.prices[`${chain.id}:${chain.weth.toLowerCase()}`]; if (price) out.prices[ethOf(chain)] = price; }
  }
  return out;
}

export async function readEvm(network: EvmNetwork, walletId: string, added: TokenHit[]): Promise<NetworkRead> {
  const chain = EVM[network];
  const address = await evmAddressOf(walletId);
  const [eth, ...listed] = EVM_COINS[network];
  const extra = added.filter((row) => !listed.some((coin) => coin.mint === row.mint));
  const known: TokenHit[] = [...listed, ...extra];
  const [amounts, quotes] = await Promise.all([
    batch(chain, [{ method: "eth_getBalance", params: [address, "latest"] }, ...known.map((row) => callAt(bare(row.mint), encodeBalanceOf(address)))]),
    quotesOf(chain, extra),
  ]);
  if (!amounts[0]) throw new Error(`${chain.label} did not answer.`);
  const coins: TokenRow[] = [{ mint: eth!.mint, symbol: eth!.symbol, name: eth!.name, decimals: 18, amount: BigInt(amounts[0]).toString() }];
  known.forEach((row, i) => {
    const raw = whole(amounts[i + 1]);
    // A listed coin always answers. Leaving it out would make money look gone, so the last read stays on screen instead.
    if (raw == null && i < listed.length) throw new Error(`${chain.label} did not answer.`);
    if (raw == null || (raw === 0n && !added.some((coin) => coin.mint === row.mint))) return;
    coins.push({ mint: row.mint, symbol: row.symbol, name: row.name, decimals: row.decimals, amount: raw.toString() });
  });
  return { address, coins, ...quotes };
}

export async function lookupEvm(network: EvmNetwork, address: string): Promise<TokenHit> {
  const chain = EVM[network];
  const none = `There is no coin at that address on ${chain.label}.`;
  if (!isEvmAddress(address)) throw new Error(none);
  const mint = `${network}:${address.trim().toLowerCase()}`;
  const known = EVM_COINS[network].find((row) => row.mint === mint);
  if (known) return known;
  const to = bare(mint);
  const code = await rpc(chain, "eth_getCode", [to, "latest"]);
  if (!code || code === "0x") throw new Error(none);
  const [decimals, symbol, name] = await batch(chain, ["decimals()", "symbol()", "name()"].map((method) => callAt(to, encodeCall(method, []))));
  const places = whole(decimals);
  // A guessed decimal place would misstate every amount.
  if (places == null || places > 36n) throw new Error(none);
  const text = (data: string | null | undefined, most: number) => { try { return decodeString(data ?? "0x").slice(0, most); } catch { return ""; } };
  return { mint, symbol: text(symbol, 16) || "?", name: text(name, 40) || text(symbol, 16) || "Unknown coin", decimals: Number(places) };
}

/** What sits at an address: a wallet, a coin (money sent there is lost) or an app. */
export async function evmRecipient(network: EvmNetwork, address: string): Promise<{ block?: string; warn?: string }> {
  const chain = EVM[network];
  const lost = { block: "This is a coin address, not a wallet. Money sent there is lost." };
  if (EVM_COINS[network].some((row) => !isEth(row.mint) && sameAddress(bare(row.mint), address))) return lost;
  const code = await rpc(chain, "eth_getCode", [address, "latest"]);
  // 0xef0100 marks a person's own wallet with added features (EIP-7702), not a contract.
  if (!code || code === "0x" || /^0xef0100/i.test(code)) return {};
  const [decimals] = await batch(chain, [callAt(address, encodeCall("decimals()", []))]);
  return whole(decimals) != null ? lost : { warn: "This may belong to an app, not a person. Check it before sending." };
}

// ---- Fees ----------------------------------------------------------------------------------------

async function gasNow(chain: EvmChain): Promise<{ base: bigint; tip: bigint }> {
  const [block, tip] = await Promise.all([
    rpc<{ baseFeePerGas?: string } | null>(chain, "eth_getBlockByNumber", ["latest", false]),
    rpc(chain, "eth_maxPriorityFeePerGas").then(hexToBig),
  ]);
  if (!block?.baseFeePerGas) throw new Error(`${chain.label} did not answer.`);
  return { base: hexToBig(block.baseFeePerGas), tip: tip > chain.minTip ? tip : chain.minTip };
}

/** The most Base can charge for putting `bytes` on Ethereum. Zero elsewhere. */
async function l1Fee(chain: EvmChain, bytes: number): Promise<bigint> {
  if (!chain.l1Oracle) return 0n;
  return decodeUint(await rpc(chain, "eth_call", [{ to: chain.l1Oracle, data: encodeCall("getL1FeeUpperBound(uint256)", [pad32(BigInt(bytes))]) }, "latest"]));
}

/** What to leave behind when all the ETH goes: a normal fee, with room for the price of gas to move before the review. */
export async function evmFeeRoom(network: EvmNetwork, swap: boolean): Promise<bigint> {
  const chain = EVM[network];
  const [{ base, tip }, l1] = await Promise.all([gasNow(chain), l1Fee(chain, swap ? 900 : 160)]);
  return ((swap ? 320_000n : 40_000n) * (base * 2n + tip) * 5n) / 4n + l1 * 2n;
}

// ---- Reviewing and sending -----------------------------------------------------------------------

interface Tx { to: string; value: bigint; data: string }
const TTL_MS = 10 * 60_000;
/** The last one sent from an address. A node that has not heard of it yet would give out its number again. */
const lastSent = new Map<string, { nonce: bigint; hash: string; at: number; landed?: boolean }>();

async function nextNonce(chain: EvmChain, address: string): Promise<bigint> {
  const count = hexToBig(await rpc(chain, "eth_getTransactionCount", [address, "pending"]));
  const last = lastSent.get(`${chain.id}:${address}`);
  if (!last || count > last.nonce) return count;
  if (last.landed || (await rpc<unknown>(chain, "eth_getTransactionByHash", [last.hash]).catch(() => null))) return last.nonce + 1n;
  // Using its number again could replace a payment that is still on its way.
  if (Date.now() - last.at < 120_000) throw new Error(`${chain.label} is still working on your last one. Wait a minute and try again.`);
  return count;
}

/** Hands it over. Once a node may have it, it counts as sent: calling that a failure would invite a second payment. */
async function broadcast(chain: EvmChain, signed: { raw: string; hash: string }): Promise<void> {
  try {
    await rpc(chain, "eth_sendRawTransaction", [signed.raw]);
  } catch (err) {
    const { message, unsure } = err as NodeError;
    if (unsure || /already known|already exists|already imported|known transaction/i.test(message)) return;
    if (/nonce too low/i.test(message) && (await rpc<unknown>(chain, "eth_getTransactionByHash", [signed.hash]).catch(() => null))) return;
    throw err;
  }
}

async function review(chain: EvmChain, walletId: string, tx: Tx, args: { moves: Move[]; record: Omit<SentRecord, "hash" | "walletId" | "at">; next?: NetworkSpend["next"]; step?: string; quote?: NetworkQuote; transfer?: boolean }): Promise<NetworkSpend> {
  const at = await engineFor(walletId);
  const from = await evmAddressOf(walletId);
  const asked = { from, to: tx.to, value: hex(tx.value), data: tx.data };
  const bytes = 130 + Math.max(0, tx.data.length - 2) / 2;
  const [balance, gas, l1] = await Promise.all([rpc(chain, "eth_getBalance", [from, "latest"]).then(hexToBig), gasNow(chain), l1Fee(chain, bytes)]);
  if (balance <= tx.value) throw new Error("insufficient funds");
  // Run it first, exactly as it would run. The gas it needs is measured, never guessed.
  const [ran, estimate] = await Promise.all([rpc(chain, "eth_call", [asked, "latest"]), rpc(chain, "eth_estimateGas", [asked])]);
  // Some coins answer "no" instead of stopping, and would keep the fee.
  if (args.transfer && whole(ran) === 0n) throw new Error("execution reverted");
  const fees = quoteFees({ estimatedGas: hexToBig(estimate), baseFeePerGas: gas.base, priorityFeePerGas: gas.tip });
  const fee = fees.feeWei + l1;
  if (balance < tx.value + fee) throw new Error("insufficient funds");
  stillOpen(at);

  let state: "ready" | "busy" | "over" = "ready";
  const drop = onDrop(() => { state = "over"; });
  const made = Date.now();
  return {
    holdId: `${chain.id}:${made}:${Math.random().toString(36).slice(2)}`, network: chain.id, single: true,
    preview: { lines: [], signatures: [], feePayer: from },
    signPreview: networkPreview({ moves: args.moves, fee: feeText(fee, "ETH").replace(/^less/, "Less").replace(/^(?=\d)/, "Up to ") }),
    send: async () => {
      stillOpen(at);
      if (state !== "ready" || Date.now() - made > TTL_MS) throw new Error("This review expired. Go back and try again.");
      state = "busy";
      try {
        const [nonce, now] = await Promise.all([nextNonce(chain, from), gasNow(chain)]);
        // The fee on screen is the most this can cost. If that no longer gets it in, ask again instead of charging more.
        if ((now.base * 5n) / 4n + fees.maxPriorityFeePerGas > fees.maxFeePerGas) throw new Error("The fee went up. Go back and check it again.");
        const seed = await wallet.sessionSeed();
        stillOpen(at);
        const signed = signTransaction({ chainId: chain.chainId, nonce, to: tx.to, value: tx.value, data: tx.data, gasLimit: fees.gasLimit, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas }, ethereumPrivateKey(seed, at.index));
        if (!sameAddress(signed.from, from)) throw new Error("Unlock the wallet first.");
        await broadcast(chain, signed);
        state = "over";
        drop();
        lastSent.set(`${chain.id}:${from}`, { nonce, hash: signed.hash, at: Date.now() });
        await RECORDS[chain.id].remember({ ...args.record, hash: signed.hash, walletId, at: Date.now() }).catch(() => undefined);
        return signed.hash;
      } catch (err) {
        if (state === "busy") state = "ready";
        throw err;
      }
    },
    ...(args.next ? { next: args.next } : {}),
    ...(args.step ? { step: args.step } : {}),
    ...(args.quote ? { quote: args.quote } : {}),
  };
}

export async function prepareEvmSend(walletId: string, coin: TokenRow, to: string, raw: bigint): Promise<NetworkSpend> {
  if (!isEvmAddress(to) || raw <= 0n) throw new Error("Enter an amount.");
  const tx = isEth(coin.mint) ? { to, value: raw, data: "0x" } : { to: contractOf(coin.mint), value: 0n, data: encodeTransfer(to, raw) };
  return review(chainOf(coin.mint), walletId, tx, {
    moves: [{ ...coin, raw, direction: "out" }], transfer: !isEth(coin.mint),
    record: { title: `Sent ${formatToken(raw, coin.decimals)} ${coin.symbol}`, detail: `To ${to}`, mint: coin.mint },
  });
}

// ---- Swapping ------------------------------------------------------------------------------------

/** `route` is null between ETH and WETH, which trade one for one with no pool. */
interface Ref { route: Route | null; out: string; min: string }

/** Straight across, through ETH, through dollars, or through both. The best of them is taken, whatever its shape. */
function routesOf(chain: EvmChain, a: string, b: string): Route[] {
  const { weth, usdc } = chain;
  const via = [weth, usdc].filter((hub) => !sameAddress(hub, a) && !sameAddress(hub, b));
  const out: Route[] = [100, 500, 3000, 10000].map((fee) => ({ path: [a, b], fees: [fee] }));
  for (const hub of via) for (const first of [100, 500, 3000]) for (const second of [100, 500, 3000]) out.push({ path: [a, hub, b], fees: [first, second] });
  // Neither side is ETH or dollars: one may trade only against the first and the other only against the second.
  if (via.length === 2) for (const [x, y] of [[weth, usdc], [usdc, weth]] as const) for (const first of [500, 3000]) for (const last of [100, 500, 3000]) out.push({ path: [a, x, y, b], fees: [first, 500, last] });
  return out;
}

export async function quoteEvm(from: TokenHit, into: TokenHit, raw: bigint, slippageBps: number): Promise<NetworkQuote> {
  const chain = chainOf(from.mint);
  if (networkOf(into.mint) !== chain.id || from.mint === into.mint || raw <= 0n) throw new Error("no swap route");
  const [a, b] = [contractOf(from.mint), contractOf(into.mint)];
  if (a === b) return shown(chain, { route: null, out: raw.toString(), min: raw.toString() }, "0");
  const routes = routesOf(chain, a, b);
  const answers = await batch(chain, routes.map((route) => callAt(chain.quoter, encodeQuote(route, raw))));
  let best = -1;
  let out = 0n;
  answers.forEach((data, i) => { const value = whole(data) ?? 0n; if (value > out) { out = value; best = i; } });
  if (best < 0) throw new Error("no swap route");
  const route = routes[best]!;
  // The same way through with a hundredth of the money is close to the price before this swap moves it.
  const small = raw / 100n;
  const spot = small > 0n ? whole((await batch(chain, [callAt(chain.quoter, encodeQuote(route, small))]))[0]) : null;
  const impact = spot != null && spot >= 1000n && small >= 1000n ? String(Number(priceImpactPct(raw, out, small, spot)) / 100) : null;
  return shown(chain, { route, out: out.toString(), min: applySlippage(out, slippageBps).toString() }, impact);
}

const shown = (chain: EvmChain, ref: Ref, impact: string | null): NetworkQuote => ({
  network: chain.id, outAmount: ref.out, otherAmountThreshold: ref.min, priceImpactPct: impact, route: ref.route ? "Uniswap" : "One for one", fee: "Free", ref,
});

export async function prepareEvmSwap(walletId: string, from: TokenHit, into: TokenHit, raw: bigint, slippageBps: number, quote: NetworkQuote): Promise<NetworkSpend> {
  const chain = chainOf(from.mint);
  const owner = await evmAddressOf(walletId);
  const coin = contractOf(from.mint);
  const promised = BigInt((quote.ref as Ref).min);
  const fresh = await quoteEvm(from, into, raw, slippageBps);
  const ref = fresh.ref as Ref;
  if (BigInt(ref.out) < promised) throw new Error("The price moved too much. Try again.");
  // Never less than the person was already told they would get.
  const min = BigInt(ref.min) > promised ? BigInt(ref.min) : promised;
  const built: NetworkQuote = { ...fresh, otherAmountThreshold: min.toString() };
  const swapped = {
    moves: [{ ...from, raw, direction: "out" as const }, { ...into, raw: BigInt(ref.out), direction: "in" as const }],
    quote: built,
    record: { title: `Swapped ${formatToken(raw, from.decimals)} ${from.symbol}`, detail: `For ${into.symbol}`, mint: from.mint },
  };
  if (!ref.route) {
    const tx = isEth(from.mint) ? { to: coin, value: raw, data: encodeCall("deposit()", []) } : { to: coin, value: 0n, data: encodeCall("withdraw(uint256)", [pad32(raw)]) };
    return review(chain, walletId, tx, swapped);
  }
  if (!isEth(from.mint)) {
    const allowed = async () => decodeUint(await rpc(chain, "eth_call", [{ to: coin, data: encodeAllowance(owner, chain.router) }, "latest"]));
    const now = await allowed();
    if (now < raw) {
      // Tether on Ethereum refuses to change an old allowance; it has to go back to zero first.
      const reset = now > 0n && chain.id === "ethereum" && from.symbol === "USDT";
      const next = async (hash: string) => {
        await landed(chain, owner, hash);
        // Another node may be a block behind. Until it agrees, the next step would be refused.
        for (let i = 0; i < 10; i++) {
          const seen = await allowed().catch(() => null);
          if (seen != null && (reset ? seen < now : seen >= raw)) break;
          await wait(1_500);
        }
        return prepareEvmSwap(walletId, from, into, raw, slippageBps, built);
      };
      return review(chain, walletId, { to: coin, value: 0n, data: encodeApprove(chain.router, reset ? 0n : raw) }, {
        moves: [], quote: built, next,
        ...(reset ? { step: `First, clear the old limit on your ${from.symbol}. Nothing leaves your wallet.` } : {}),
        record: { title: reset ? "Cleared a swap limit" : "Allowed a swap", detail: `${formatToken(raw, from.decimals)} ${from.symbol}`, mint: from.mint },
      });
    }
  }
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 20 * 60);
  return review(chain, walletId, { to: chain.router, value: isEth(from.mint) ? raw : 0n, data: encodeSwap({ route: ref.route, to: owner, amountIn: raw, minOut: min, deadline, nativeOut: isEth(into.mint) }) }, swapped);
}

const statusOf = (chain: EvmChain) => async (hash: string) => {
  const receipt = await rpc<{ status?: string } | null>(chain, "eth_getTransactionReceipt", [hash]);
  return receipt ? (BigInt(receipt.status ?? "0x0") === 1n ? ("confirmed" as const) : ("failed" as const)) : ("pending" as const);
};

/** Ethereum adds a block every twelve seconds, and a busy one can be missed. */
async function landed(chain: EvmChain, owner: string, hash: string) {
  const until = Date.now() + 180_000;
  while (Date.now() < until) {
    const status = await statusOf(chain)(hash).catch(() => "pending" as const);
    if (status !== "pending") {
      const last = lastSent.get(`${chain.id}:${owner}`);
      if (last?.hash === hash) last.landed = true;
      if (status === "failed") throw new Error(`${chain.label} did not accept this.`);
      return;
    }
    await wait(2_000);
  }
  throw new Error(`${chain.label} is slow right now. Wait a minute and try the swap again.`);
}

// ---- History -------------------------------------------------------------------------------------

/** What this phone sent. Public nodes cannot search for money coming in, so that is not listed. */
const RECORDS = { ethereum: sentRecords("ethereum", "phoneEthereumSent", statusOf(EVM.ethereum)), base: sentRecords("base", "phoneBaseSent", statusOf(EVM.base)) };
export const evmActivity = (network: EvmNetwork, walletId: string) => RECORDS[network].activity(walletId);
export async function forgetEvm(walletId: string): Promise<void> {
  for (const key of addresses.keys()) if (key.startsWith(`${walletId}:`)) addresses.delete(key);
  await Promise.all([RECORDS.ethereum.forget(walletId), RECORDS.base.forget(walletId)]);
}
