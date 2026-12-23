// Decisions for the Solana send and swap screens. Pure: no network, no storage.
// Address checks, the .sol name account, spendable SOL, dust, and quote freshness.
import { sha256 } from "@noble/hashes/sha2";
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM, WSOL } from "./solana-net.js";
import { AETHER_DECIMALS, AETHER_MINT } from "../../../relayer/src/tiers.js";
import { tokenUsd } from "./portfolio.js";
import { VAULT_RENT, b58decode, b58encode, findProgramAddress, onCurve } from "./solana-vault.js";

/** Mainnet USDT. Kept here so the swap picker does not import the quote module. */
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

/** SPL Name Service program. The name account is read with getAccountInfo. */
export const SNS_NAME_PROGRAM = "namesLPneVptA9Z5rqUDD9tMTWEJwofgaYwp8cawRkX";
/** Parent of every .sol name. */
export const SNS_ROOT = "58PwtjSDuFHuUkYjH9BYnnQKHfwo9reZhC2zMJv9JPkx";
/** Rent for a new 0-byte account: (0 + 128) * 2575 lamports. */
export const ACCOUNT_RENT_LAMPORTS = 329_600n;
/** Rent for a classic 165-byte token account: (165 + 128) * 2575 lamports. */
export const TOKEN_ACCOUNT_RENT_LAMPORTS = 754_475n;
/** Matches Solflare's default and the quote the wallet already requests. */
export const DEFAULT_SLIPPAGE_BPS = 50;
export const QUOTE_TTL_MS = 30_000;
/** Jupiter's priceImpactPct is a fraction. 0.01 is 1%. */
export const HIGH_IMPACT = 0.01;
export const SEVERE_IMPACT = 0.05;

export interface SolanaActivity {
  signature: string;
  accountId: string;
  kind: "send" | "swap";
  symbol: string;
  amount: string;
  /** Received amount, once the signed quote names it. */
  received?: string;
  to?: string;
  at: number;
  status: "pending" | "confirmed" | "failed";
  /** Cluster this send or swap was submitted on. Missing on records saved before Activity stored it. */
  cluster?: "mainnet-beta" | "devnet" | "edgenet" | "vector";
}

export interface SolanaRecent {
  accountId: string;
  address: string;
  at: number;
}

export type AccountKind = "empty" | "wallet" | "mint" | "program" | "token";

/** A single .sol label, such as bonfida from bonfida.sol. Subdomains return null. */
export function solDomainLabel(raw: string): string | null {
  const text = raw.trim().toLowerCase();
  if (!text.endsWith(".sol")) return null;
  const name = text.slice(0, -4);
  if (!/^[a-z0-9-]{1,32}$/.test(name) || name.startsWith("-") || name.endsWith("-") || name.includes(".")) return null;
  return name;
}

/** Name-registry account for a .sol label. Verified against bonfida.sol on mainnet. */
export function snsNameAccount(label: string): string {
  const hashed = sha256(new TextEncoder().encode(`SPL Name Service${label}`));
  const name = findProgramAddress(
    [hashed, new Uint8Array(32), b58decode(SNS_ROOT)],
    b58decode(SNS_NAME_PROGRAM),
  );
  return b58encode(name.address);
}

/** Owner pubkey stored in a name-registry account. */
export function registryOwner(data: Uint8Array): string | null {
  if (data.length < 64) return null;
  const owner = data.subarray(32, 64);
  if (owner.every((b) => b === 0)) return null;
  return b58encode(owner);
}

export type RecipientParse =
  | { kind: "empty" }
  | { kind: "invalid"; reason: "address" | "subdomain" }
  | { kind: "domain"; domain: string }
  | { kind: "address"; address: string };

export function classifyRecipient(raw: string): RecipientParse {
  const text = raw.trim();
  if (!text) return { kind: "empty" };
  if (text.toLowerCase().endsWith(".sol")) {
    const domain = solDomainLabel(text);
    return domain ? { kind: "domain", domain } : { kind: "invalid", reason: "subdomain" };
  }
  try {
    const bytes = b58decode(text);
    if (bytes.length !== 32) return { kind: "invalid", reason: "address" };
    return { kind: "address", address: text };
  } catch {
    return { kind: "invalid", reason: "address" };
  }
}

export function isOffCurve(address: string): boolean {
  try { return !onCurve(b58decode(address)); }
  catch { return false; }
}

/**
 * What an account is, from its owner and size. A classic mint is 82 bytes.
 * A classic token account is 165. Anything else owned by a token program is
 * treated as a mint or a token account so a send cannot land on it by mistake.
 */
export function accountKind(info: { executable: boolean; owner: string; dataLength: number } | null): AccountKind {
  if (!info) return "empty";
  if (info.executable) return "program";
  const tokenOwned = info.owner === TOKEN_PROGRAM || info.owner === TOKEN_2022_PROGRAM;
  if (!tokenOwned) return "wallet";
  if (info.dataLength === 165) return "token";
  return "mint";
}

/** SOL that can leave the vault. The reserve stays so the vault can keep paying rent. */
export function spendableLamports(balance: bigint): bigint {
  return balance > BigInt(VAULT_RENT) ? balance - BigInt(VAULT_RENT) : 0n;
}

/** Swap form copy when the pay amount is more than the vault holds. */
export function swapShortMessage(pay: string, payBalance: bigint, symbol: string): string {
  if (pay === "SOL") {
    if (payBalance <= 0n) return "No SOL balance to swap.";
    return "Not enough SOL. Keep a little in the vault for network rent.";
  }
  return `Not enough ${symbol} for this swap.`;
}

/** Whole tokens plus up to `maxFrac` decimals. A non-zero amount that would show as 0 is dust. */
export function formatToken(amount: bigint, decimals: number, maxFrac = 6): string {
  const neg = amount < 0n;
  const abs = neg ? -amount : amount;
  if (abs === 0n) return "0";
  const scale = 10n ** BigInt(Math.max(0, decimals));
  const whole = abs / scale;
  const frac = (abs % scale).toString().padStart(decimals, "0");
  const shown = frac.slice(0, Math.min(maxFrac, decimals)).replace(/0+$/, "");
  if (whole === 0n && !shown) {
    const places = Math.min(maxFrac, Math.max(decimals, 1));
    return `${neg ? "-" : ""}<0.${"0".repeat(places - 1)}1`;
  }
  const body = `${whole.toString()}${shown ? `.${shown}` : ""}`;
  return neg ? `-${body}` : body;
}

/** Vault error 4: the signed slot deadline is already behind the cluster. */
export function isExpiredSpend(message: string): boolean {
  return /custom program error: 0x4\b|"Custom"\s*:\s*4\b/i.test(message);
}

/**
 * Sign, then submit. The signature is made inside this call, never taken from an
 * earlier review. If that submit is expired, sign once more and submit that.
 */
export async function submitWithFreshSignature<T>(
  sign: () => Promise<Uint8Array>,
  send: (bytes: Uint8Array) => Promise<T>,
): Promise<T> {
  const attempt = () => sign().then(send);
  try {
    return await attempt();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!isExpiredSpend(message)) throw error;
    return attempt();
  }
}

export interface MintChoice {
  mint: string;
  symbol: string;
  decimals: number;
}

export interface PopularMint extends MintChoice {
  name: string;
}

export interface SwapPickerToken extends PopularMint {
  amount: string;
  usd: number | null;
}

export type SwapPickerSide = "pay" | "receive";

/** Static popular symbols for the Solana swap picker. */
export const POPULAR_MINTS = ["SOL", "USDC", "USDT", "$AETHER"] as const;

/** Fixed popular list for the Solana swap picker. Offline; no trending feed. */
export function popularMints(usdc: string): PopularMint[] {
  return [
    { mint: "SOL", symbol: "SOL", name: "Solana", decimals: 9 },
    { mint: usdc, symbol: "USDC", name: "USD Coin", decimals: 6 },
    { mint: USDT_MINT, symbol: "USDT", name: "Tether", decimals: 6 },
    { mint: AETHER_MINT, symbol: "$AETHER", name: "Aetherbase", decimals: AETHER_DECIMALS },
  ];
}

function popularByMint(usdc: string): Map<string, PopularMint> {
  const map = new Map<string, PopularMint>();
  for (const row of popularMints(usdc)) map.set(row.mint, row);
  map.set(WSOL, { mint: "SOL", symbol: "SOL", name: "Solana", decimals: 9 });
  return map;
}

function pickerMint(side: SwapPickerSide, mint: string, wsol: string): string {
  if (mint === "SOL" || mint === wsol) return side === "pay" ? "SOL" : wsol;
  return mint;
}

function priceKey(mint: string, wsol: string): string {
  return mint === "SOL" ? wsol : mint;
}

function amountOf(raw: string | undefined): bigint {
  try { return BigInt(raw || "0"); } catch { return 0n; }
}

function knownToken(mint: string, symbol: string, decimals: number, usdc: string): PopularMint {
  const known = popularByMint(usdc).get(mint);
  if (known) return { mint: known.mint === "SOL" ? mint : known.mint, symbol: known.symbol, name: known.name, decimals: known.decimals };
  return { mint, symbol: symbol || mint.slice(0, 4), name: symbol || "Token", decimals };
}

function withUsd(row: PopularMint, amount: string, prices: Record<string, number> | null | undefined, wsol: string): SwapPickerToken {
  const price = prices?.[priceKey(row.mint, wsol)];
  return { ...row, amount, usd: tokenUsd(amount || "0", row.decimals, price) };
}

function sortHoldings(rows: SwapPickerToken[]): SwapPickerToken[] {
  return [...rows].sort((a, b) => {
    const usdA = a.usd ?? -1;
    const usdB = b.usd ?? -1;
    if (usdA !== usdB) return usdB - usdA;
    const amtA = amountOf(a.amount);
    const amtB = amountOf(b.amount);
    if (amtA !== amtB) return amtA > amtB ? -1 : 1;
    return a.symbol.localeCompare(b.symbol);
  });
}

/**
 * Holdings for the swap picker. Same source as home: SOL plus overview tokens.
 * Pay lists SOL and tokens with a positive balance. Receive keeps zero balances
 * so a pair can be flipped. Wrapped SOL is shown as SOL.
 */
export function swapPickerHoldings(args: {
  side: SwapPickerSide;
  sol: string;
  tokens: { mint: string; amount: string; decimals: number; symbol: string }[];
  added?: MintChoice[];
  prices?: Record<string, number> | null;
  usdc: string;
  wsol?: string;
}): SwapPickerToken[] {
  const wsol = args.wsol ?? WSOL;
  const prices = args.prices ?? null;
  const rows: SwapPickerToken[] = [];
  const seen = new Set<string>();
  const solMint = pickerMint(args.side, "SOL", wsol);
  rows.push(withUsd({ mint: solMint, symbol: "SOL", name: "Solana", decimals: 9 }, args.sol || "0", prices, wsol));
  seen.add("SOL");
  seen.add(wsol);
  for (const token of args.tokens) {
    if (!token.mint || token.decimals <= 0) continue;
    if (token.mint === wsol || token.mint === "SOL") continue;
    if (seen.has(token.mint)) continue;
    const amount = token.amount || "0";
    if (args.side === "pay" && amountOf(amount) <= 0n) continue;
    seen.add(token.mint);
    const meta = knownToken(token.mint, token.symbol, token.decimals, args.usdc);
    rows.push(withUsd({ ...meta, mint: token.mint }, amount, prices, wsol));
  }
  for (const token of args.added ?? []) {
    if (!token.mint || seen.has(token.mint) || token.mint === wsol) continue;
    const held = args.tokens.find((row) => row.mint === token.mint);
    const amount = held?.amount || "0";
    if (args.side === "pay" && amountOf(amount) <= 0n) continue;
    seen.add(token.mint);
    const meta = knownToken(token.mint, token.symbol, token.decimals, args.usdc);
    rows.push(withUsd({ ...meta, mint: token.mint, decimals: token.decimals }, amount, prices, wsol));
  }
  return sortHoldings(rows);
}

/** Quick-pick chips for the swap sheet. SOL is native on Pay and wrapped SOL on Receive. */
export function swapPickerChips(side: SwapPickerSide, usdc: string, wsol = WSOL): PopularMint[] {
  return popularMints(usdc).map((row) => ({ ...row, mint: pickerMint(side, row.mint, wsol) }));
}

/** Map a pasted wrapped-SOL address onto the mint this swap side uses. */
export function swapSideMint(side: SwapPickerSide, mint: string, wsol = WSOL): string {
  return pickerMint(side, mint, wsol);
}

const DEVNET_USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

/** Tokens the swap sheet treats as known. Everything else is unverified. */
export function swapTokenVerified(mint: string, usdc: string, wsol = WSOL): boolean {
  return mint === "SOL" || mint === wsol || mint === usdc || mint === DEVNET_USDC || mint === USDT_MINT || mint === AETHER_MINT;
}

/** Held tokens plus quick picks, so search can reach a popular token the wallet does not hold. */
export function swapPickerCatalog(holdings: SwapPickerToken[], chips: PopularMint[]): SwapPickerToken[] {
  const rows = [...holdings];
  const seen = new Set(holdings.flatMap((row) => row.symbol === "SOL" || row.mint === "SOL" ? [row.mint, "SOL", WSOL] : [row.mint]));
  for (const chip of chips) {
    if (seen.has(chip.mint)) continue;
    seen.add(chip.mint);
    rows.push({ ...chip, amount: "0", usd: null });
  }
  return rows;
}

/** Case-insensitive symbol or name match. An empty query returns the list unchanged. */
export function filterSwapPicker(query: string, rows: SwapPickerToken[]): SwapPickerToken[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return rows;
  return rows.filter((row) => row.symbol.toLowerCase().includes(needle) || row.name.toLowerCase().includes(needle));
}

export type SwapTokenAddressParse =
  | { kind: "empty" }
  | { kind: "invalid"; error: "That is not a token address." }
  | { kind: "address"; address: string };

/** Paste CA: a Solana token address, never a .sol name. */
export function parseSwapTokenAddress(raw: string): SwapTokenAddressParse {
  const parsed = classifyRecipient(raw);
  if (parsed.kind === "empty") return { kind: "empty" };
  if (parsed.kind === "address") return { kind: "address", address: parsed.address };
  return { kind: "invalid", error: "That is not a token address." };
}

function mergeChoices(base: MintChoice[], held: MintChoice[], added: MintChoice[]): MintChoice[] {
  const out = [...base];
  const seen = new Set(out.map((row) => row.mint));
  for (const row of [...held, ...added]) {
    if (!row.mint || seen.has(row.mint)) continue;
    seen.add(row.mint);
    out.push({ mint: row.mint, symbol: row.symbol, decimals: row.decimals });
  }
  return out;
}

/** Pay list: popular tokens, tokens the vault holds, then a token the user added by address. */
export function payMintChoices(usdc: string, held: MintChoice[], added: MintChoice[]): MintChoice[] {
  return mergeChoices(popularMints(usdc).map(({ mint, symbol, decimals }) => ({ mint, symbol, decimals })), held, added);
}

/** Receive list: popular tokens (SOL as wrapped SOL), holdings, then a token added by address. */
export function receiveMintChoices(usdc: string, wsol: string, held: MintChoice[], added: MintChoice[]): MintChoice[] {
  const popular = popularMints(usdc).map((row) => ({
    mint: row.mint === "SOL" ? wsol : row.mint,
    symbol: row.symbol,
    decimals: row.decimals,
  }));
  return mergeChoices(popular, held, added);
}

/** Quote rows in the pay and receive mints. Decimals follow those mints, not SOL and USDC. */
export function swapQuoteCopy(args: {
  paySymbol: string;
  payDecimals: number;
  receiveSymbol: string;
  receiveDecimals: number;
  inAmount: string;
  outAmount: string;
  minimum?: string;
}): { pay: string; receive: string; minimum: string | null; rate: string } {
  const pay = `${formatToken(BigInt(args.inAmount), args.payDecimals, args.payDecimals)} ${args.paySymbol}`;
  const receive = `${formatToken(BigInt(args.outAmount), args.receiveDecimals, args.receiveDecimals)} ${args.receiveSymbol}`;
  const minimum = args.minimum
    ? `${formatToken(BigInt(args.minimum), args.receiveDecimals, args.receiveDecimals)} ${args.receiveSymbol}`
    : null;
  const inn = Number(args.inAmount) / 10 ** args.payDecimals;
  const out = Number(args.outAmount) / 10 ** args.receiveDecimals;
  const rate = inn > 0 && Number.isFinite(out) ? out / inn : 0;
  return {
    pay,
    receive,
    minimum,
    rate: `1 ${args.paySymbol} ≈ ${rate.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${args.receiveSymbol}`,
  };
}

/** Decimal text to raw units. Null when the text is not a plain number or has too many places. */
export function parseDecimal(text: string, decimals: number): bigint | null {
  const t = text.trim();
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  if (frac.length > decimals || whole.length > 15) return null;
  return BigInt(whole + frac.padEnd(decimals, "0"));
}

export function slippageBpsOf(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > 500) return DEFAULT_SLIPPAGE_BPS;
  return value;
}

export type ImpactLevel = "ok" | "high" | "severe" | "unknown";

export function priceImpactLevel(fraction: number): ImpactLevel {
  if (!Number.isFinite(fraction) || fraction < 0) return "unknown";
  if (fraction >= SEVERE_IMPACT) return "severe";
  if (fraction >= HIGH_IMPACT) return "high";
  return "ok";
}

export function formatImpact(fraction: number): string {
  if (!Number.isFinite(fraction) || fraction < 0) return "—";
  const pct = fraction * 100;
  if (pct > 0 && pct < 0.01) return "<0.01%";
  return `${pct.toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
}

export function routeLabel(plan: { swapInfo?: { label?: string } }[] | undefined): string {
  const labels = (plan ?? []).map((row) => row.swapInfo?.label).filter((label): label is string => !!label);
  return [...new Set(labels)].join(" → ") || "Jupiter";
}

/**
 * Words for a swap that could not be quoted or signed.
 * Balance, quote, RPC, and slippage each get their own sentence.
 */
export function swapFlowError(message: string): string {
  const text = message.trim();
  if (!text) return "The swap could not be prepared. Try again.";
  if (/not enough|insufficient|balance/i.test(text) && !/rpc/i.test(text)) return text;
  if (/decimal places/i.test(text) || /enter an amount/i.test(text)) return text;
  if (/slippage|price moved|expired|Price impact/i.test(text)) return "The price moved past your slippage. Refresh the quote and try again.";
  if (/did not return a quote/i.test(text)) return "Jupiter did not return a quote. Try again in a moment.";
  if (/did not return a route/i.test(text)) return "Jupiter did not return a route for this pair.";
  if (/too large|does not fit|more than 8 instructions|more than 32 accounts/i.test(text)) return text;
  if (/timeout|failed to fetch|network|rpc|did not answer/i.test(text)) return "The network did not answer. Try again.";
  return text;
}

export function quoteFresh(at: number, now: number, ttl = QUOTE_TTL_MS): boolean {
  return now >= at && now - at < ttl;
}

export function usdText(raw: bigint, decimals: number, price: number): string | null {
  if (!Number.isFinite(price) || price <= 0) return null;
  const value = Number(raw) / 10 ** decimals * price;
  if (!Number.isFinite(value)) return null;
  if (value > 0 && value < 0.01) return "<$0.01";
  return value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
}

/**
 * Dollar text for Max. Floors to the cent so the shown number is never above
 * what the vault can spend.
 */
export function maxUsdText(raw: bigint, decimals: number, price: number): string {
  if (!Number.isFinite(price) || price <= 0 || raw <= 0n) return "0.00";
  const dollars = Number(raw) / 10 ** decimals * price;
  const cents = Math.floor(dollars * 100 + 1e-8);
  return (Math.max(0, cents) / 100).toFixed(2);
}

/**
 * Dollars typed by the user, turned back into token units at the shown price.
 * A dollar amount at or above `cap` becomes `cap` exactly, so a rounded Max
 * does not ask for more than the vault can spend.
 */
export function usdToRaw(text: string, decimals: number, price: number, cap?: bigint): bigint | null {
  const dollars = parseDecimal(text, 2);
  if (dollars == null || !Number.isFinite(price) || price <= 0) return null;
  const typed = Number(dollars) / 100;
  if (cap != null && cap >= 0n) {
    const capDollars = Number(cap) / 10 ** decimals * price;
    if (Number.isFinite(capDollars) && typed + 1e-6 >= capDollars) return cap;
  }
  const tokens = typed / price;
  if (!Number.isFinite(tokens) || tokens < 0) return null;
  const raw = parseDecimal(tokens.toFixed(Math.min(decimals, 9)), decimals);
  if (raw == null) return null;
  if (cap != null && raw > cap) return cap;
  return raw;
}

/** Rent the vault keeps. Neutral: this is not a charge. */
export function vaultKeepLine(lamports: bigint = BigInt(VAULT_RENT)): string {
  const text = (Number(lamports) / 1e9).toFixed(4);
  return `Keeps ${text} SOL so your vault stays open`;
}

/** The quote on screen is the one this spend will sign. An expired quote is not. */
export function quoteMatchesSpend(
  quote: { inAmount?: string; inputMint?: string; outputMint?: string; outAmount?: string; at?: number } | null | undefined,
  lamports: bigint,
  inputMint: string,
  outputMint: string,
  now = Date.now(),
): boolean {
  if (!quote || typeof quote.outAmount !== "string" || quote.outAmount.length === 0) return false;
  if (quote.inputMint !== inputMint || quote.outputMint !== outputMint) return false;
  if (quote.inAmount !== lamports.toString()) return false;
  if (typeof quote.at === "number" && !quoteFresh(quote.at, now)) return false;
  return true;
}

/** Recent-row text for a swap: the pair, and the received amount when the quote named it. */
export function swapActivityText(sol: string, out: string): { amount: string; received: string } {
  return { amount: `${sol} SOL to USDC`, received: `${out} USDC` };
}

/** Recent-row title. An older swap stored only the SOL amount, before the pair was saved. */
export function activityTitle(kind: "send" | "swap", amount: string): string {
  if (kind !== "swap") return `Send ${amount}`;
  if (amount.includes(" to ")) return `Swap ${amount}`;
  return `Swap ${amount.replace(/ SOL$/, "")} SOL to USDC`;
}

/** Local art for SOL, USDC, and USDT. Paths are relative to the extension root. */
const BUNDLED_TOKEN_LOGOS: Record<string, string> = {
  SOL: "tokens/sol.png",
  USDC: "tokens/usdc.png",
  USDT: "tokens/usdt.png",
};

/** Bundled logo for a symbol, when this wallet ships one. */
export function bundledTokenLogo(symbol: string): string | undefined {
  return BUNDLED_TOKEN_LOGOS[symbol.trim().toUpperCase()];
}

/** Bundled symbols named in text, in the order they appear. */
export function bundledSymbolsIn(text: string): string[] {
  const upper = text.toUpperCase();
  return Object.keys(BUNDLED_TOKEN_LOGOS)
    .map((symbol) => ({ symbol, at: upper.search(new RegExp(`\\b${symbol}\\b`)) }))
    .filter((row) => row.at >= 0)
    .sort((a, b) => a.at - b.at)
    .map((row) => row.symbol);
}

/** Logos for a Recent row. Swaps show the pair; a send shows the token that moved. */
export function recentTokenSymbols(kind: "send" | "swap", amount: string, symbol: string): string[] {
  if (kind === "swap") {
    const named = bundledSymbolsIn(activityTitle(kind, amount));
    return named.length > 0 ? named : ["SOL", "USDC"];
  }
  return [symbol];
}

/** Activity that moved this token. A swap counts for both sides of the pair. */
export function tokenActivity<T extends { kind: "send" | "swap"; amount: string; symbol: string }>(items: T[], symbol: string): T[] {
  const want = symbol.trim().toUpperCase();
  return items.filter((item) => recentTokenSymbols(item.kind, item.amount, item.symbol).some((name) => name.toUpperCase() === want));
}

/** Any Solana token the vault holds can be swapped. Starknet already lists its tokens. */
export function canSwapToken(chain: "solana" | "starknet", symbol: string): boolean {
  if (chain === "starknet") return true;
  return symbol.trim().length > 0;
}

/** Native SOL is the vault balance. A wSOL token account can be closed at any balance; other token accounts only when empty. */
export function canCloseTokenAccount(args: { chain: string; mint: string; native?: boolean; amount: bigint }): boolean {
  if (args.chain !== "solana" || args.native) return false;
  if (args.mint === WSOL) return true;
  return args.amount === 0n;
}

/** Solscan page for a mint. Native SOL uses the wrapped-SOL mint. */
export function solscanToken(cluster: string, mint: string): string {
  return cluster === "Devnet" ? `https://solscan.io/token/${mint}?cluster=devnet` : `https://solscan.io/token/${mint}`;
}

/** Starknet history lines for one token, matched by symbol or contract. */
export function historyForToken<T extends { symbol?: string; token?: string; in?: { symbol?: string; token?: string } }>(items: T[], symbol: string, address: string): T[] {
  const want = symbol.trim().toUpperCase();
  const same = (a?: string, b?: string) => {
    if (!a || !b) return false;
    if (a.toLowerCase() === b.toLowerCase()) return true;
    try { return a.startsWith("0x") && b.startsWith("0x") && BigInt(a) === BigInt(b); } catch { return false; }
  };
  return items.filter((item) => {
    const symbols = [item.symbol, item.in?.symbol].filter((name): name is string => !!name).map((name) => name.toUpperCase());
    return symbols.includes(want) || same(item.token, address) || same(item.in?.token, address);
  });
}

/** Balance of one mint the vault holds. Missing means zero. */
export function heldAmount(tokens: { mint: string; amount: string; decimals: number }[] | undefined, mint: string, decimals = 6): string {
  const row = tokens?.find((token) => token.mint === mint);
  return formatToken(BigInt(row?.amount || "0"), row?.decimals ?? decimals);
}

export interface RecipientCheck {
  address: string;
  exists: boolean;
  executable: boolean;
  owner: string;
  kind: AccountKind;
  offCurve: boolean;
  tokenAccount?: "exists" | "missing";
  tokenProgram?: string;
}

export interface SendGate {
  /** Address that will be sent to, after a .sol name resolves. */
  address: string | null;
  /** Why Review stays disabled. Null when the address itself is acceptable. */
  block: string | null;
  warns: string[];
}

/**
 * What the send form should say. A program, a mint, a token account, and the
 * vault itself cannot be the recipient. An off-curve address is only a warning:
 * a program-derived address is a valid recipient.
 */
export function sendGate(args: {
  raw: string;
  resolved: string | null;
  domainMissing: boolean;
  self: string;
  check: RecipientCheck | null;
  recents: string[];
  amount: bigint | null;
  amountInvalid: boolean;
  spendable: bigint;
  symbol: string;
  sol: boolean;
  decimals: number;
}): SendGate {
  const parsed = classifyRecipient(args.raw);
  if (parsed.kind === "empty") return { address: null, block: null, warns: [] };
  if (parsed.kind === "invalid") {
    return {
      address: null,
      block: parsed.reason === "subdomain"
        ? "Only a name like name.sol can be resolved here. Paste the address for anything else."
        : "That is not a Solana address.",
      warns: [],
    };
  }
  if (parsed.kind === "domain") {
    if (args.domainMissing) return { address: null, block: "No .sol name is registered for that.", warns: [] };
    if (!args.resolved) return { address: null, block: null, warns: [] };
  }
  const address = parsed.kind === "address" ? parsed.address : args.resolved;
  if (!address) return { address: null, block: null, warns: [] };
  const warns: string[] = [];
  let block: string | null = null;
  if (args.self && address === args.self) block = "This is your own vault.";
  else if (args.check?.kind === "program") block = "This is a program account. A send here would not reach a wallet.";
  else if (args.check?.kind === "mint") block = "This is a token mint, not a wallet. A send here would not reach a wallet.";
  else if (args.check?.kind === "token") block = "This is a token account, not a wallet. Paste the owner's address instead.";
  if (!block && args.check?.offCurve) warns.push("This address is off the ed25519 curve. It can still be a program-derived address. Check it before sending.");
  if (!args.sol && args.check?.tokenAccount === "missing") {
    warns.push(`This address has no ${args.symbol} account yet. The vault will open one. Rent comes from the vault.`);
  }
  if (!block && args.check && args.check.kind !== "empty" && !args.recents.includes(address)) {
    warns.push("First time sending to this address. Check it carefully.");
  }
  if (!block && args.sol && args.check?.kind === "empty") warns.push("This address has not been used on Solana yet.");
  if (args.amountInvalid) block = block ?? `Use at most ${args.decimals} decimal places.`;
  if (args.amount != null && args.amount > args.spendable) {
    block = args.sol
      ? "Not enough SOL. Max leaves a reserve in the vault for rent."
      : `Not enough ${args.symbol} for this send.`;
  }
  if (!block && args.sol && args.check?.kind === "empty" && args.amount != null && args.amount > 0n && args.amount < ACCOUNT_RENT_LAMPORTS) {
    block = "This amount is too small to create a new account. Send at least 0.00033 SOL, or pick an address that already exists.";
  }
  return { address, block, warns };
}
