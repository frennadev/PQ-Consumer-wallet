// Full token list for an account: one indexer request, then one batched balance read.
//
// Voyager GET /contracts/{address}/token-balances is the source.
//   Mainnet  https://public-api.voyager.online/beta
//   Sepolia  https://public-sepolia-api.voyager.online/beta
// One response is the account's current ERC-20 holdings (name, symbol, decimals, logo,
// verified flag, and a balance that may already be stale). Both networks are in the
// public API. Docs: https://docs.voyager.online/api-reference/contracts/get-contract-token-balances
//
// A key is required in the x-api-key header. There is no ongoing free tier. The first
// subscription includes a 14-day trial of 30,000 requests; Basic is 300,000 requests a
// month and 20 requests a second (https://voyager.online/plans). This wallet sends one
// request per account refresh, and it never sends an integrator fee.
//
// The key is PQ_VOYAGER_API_KEY, read when the extension or the web preview is built and
// inlined. It is not committed. On the Render static sites the value is set in the
// dashboard (render.yaml marks it sync: false) and is visible in the built JavaScript,
// so use a key you are willing to expose and watch the plan limit. With no key, or when
// Voyager does not answer, the wallet keeps the older path: recent transfer search plus
// tokens the user added by address.
//
// Starkscan's GET .../token-holdings now returns 410. Its replacement is paginated
// discovery (25 tokens, no balances) plus a partner wallet-state call that is also
// capped at 25, and Sepolia's index starts at block 10,692,545 (June 2026), so older
// testnet holdings are missing. Alchemy's token API is not offered on Starknet. AVNU
// has prices and swaps, not holdings by account.
//
// Balances shown to the user are re-read with one JSON-RPC batch of starknet_call
// balance_of, not one HTTP call per token. A zero balance is hidden unless the user
// added that token. The list is capped. A token with no usable name is "Unknown token".
import { hash, num } from "starknet";
import { cleanTokenText } from "./tokens.js";

declare const __PQ_VOYAGER_API_KEY__: string | undefined;

export const HOLDINGS_CAP = 80;
export const UNKNOWN_TOKEN = "Unknown token";
const BALANCE_OF = hash.getSelectorFromName("balance_of");

const HOSTS = {
  SN_MAIN: "https://public-api.voyager.online/beta",
  SN_SEPOLIA: "https://public-sepolia-api.voyager.online/beta",
} as const;

export interface IndexedToken {
  token: string;
  name: string;
  symbol: string;
  /** Null when the index did not give a usable decimals value. */
  decimals: number | null;
  /** Indexer's balance, decimal integer. Null when it was missing. Replaced by the RPC batch when that succeeds. */
  balance: string | null;
  logo?: string;
  /** USD per whole token, when the index gave a price. */
  usd?: number;
  /** True, false, or null when the index did not say. */
  verified: boolean | null;
}

export interface RankedHolding {
  token: string;
  balance: string;
  watched: boolean;
  name: string;
  symbol: string;
  decimals: number;
  logo?: string;
  usd?: number;
  verified: boolean | null;
  /** The amount is the raw integer because decimals were not known. */
  raw: boolean;
}

export type HoldingsResult =
  | { ok: true; tokens: IndexedToken[] }
  | { ok: false; reason: "no-key" | "failed" };

/** The build-time key, or empty. Never logged. */
export function voyagerApiKey(): string {
  const built = typeof __PQ_VOYAGER_API_KEY__ !== "undefined" ? __PQ_VOYAGER_API_KEY__ : undefined;
  const raw = (built ?? (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.PQ_VOYAGER_API_KEY ?? "").trim();
  if (raw.length < 8 || raw.length > 200 || /[\s]/.test(raw)) return "";
  return raw;
}

export function voyagerHoldingsUrl(network: "SN_MAIN" | "SN_SEPOLIA", address: string): string {
  return `${HOSTS[network]}/contracts/${address}/token-balances`;
}

function parseDecimals(v: unknown): number | null {
  if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 36) return v;
  if (typeof v === "string" && /^(0x[0-9a-fA-F]+|\d+)$/.test(v)) {
    const n = Number(v);
    if (Number.isInteger(n) && n >= 0 && n <= 36) return n;
  }
  return null;
}

function parseBalance(v: unknown): string | null {
  if (typeof v !== "string" || !/^\d+$/.test(v)) return null;
  return v.replace(/^0+(?=\d)/, "");
}

function httpsLogo(v: unknown): string | undefined {
  if (typeof v !== "string" || v.length > 500 || !/^https:\/\/[^\s"'<>]+$/.test(v)) return undefined;
  return v;
}

/** One Voyager token-balances body. Throws when the shape is not that object. */
export function parseVoyagerBalances(body: unknown): IndexedToken[] {
  const list = (body as { erc20TokenBalances?: unknown })?.erc20TokenBalances;
  if (!Array.isArray(list)) throw new Error("unexpected token list");
  const out: IndexedToken[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    let token: string;
    try {
      if (typeof row.address !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(row.address)) continue;
      token = num.toHex(row.address);
    } catch { continue; }
    if (seen.has(token)) continue;
    seen.add(token);
    const decimals = parseDecimals(row.decimals);
    const price = typeof row.price === "number" && Number.isFinite(row.price) && row.price > 0 ? row.price : undefined;
    const verified = row.isVerified === true ? true : row.isVerified === false ? false : null;
    out.push({
      token,
      name: typeof row.name === "string" ? row.name : "",
      symbol: typeof row.symbol === "string" ? row.symbol : "",
      decimals,
      balance: parseBalance(row.balance),
      logo: httpsLogo(row.iconLogo),
      // No price for a token the index marks unverified: spam tokens set their own.
      usd: decimals !== null && verified !== false ? price : undefined,
      verified,
    });
  }
  return out;
}

/**
 * One GET for this account's holdings. `no-key` and `failed` both mean the caller
 * should use transfer search. The reason never includes the key or the address.
 */
export async function fetchVoyagerHoldings(address: string, network: "SN_MAIN" | "SN_SEPOLIA"): Promise<HoldingsResult> {
  const key = voyagerApiKey();
  if (!key) return { ok: false, reason: "no-key" };
  let token: string;
  try { token = num.toHex(address); } catch { return { ok: false, reason: "failed" }; }
  try {
    const r = await fetch(voyagerHoldingsUrl(network, token), {
      method: "GET",
      headers: { accept: "application/json", "x-api-key": key },
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });
    if (!r.ok) return { ok: false, reason: "failed" };
    return { ok: true, tokens: parseVoyagerBalances(await r.json()) };
  } catch {
    return { ok: false, reason: "failed" };
  }
}

/** The indexed tokens worth a balance refresh: not STRK/ETH, largest indexer balance first, capped. */
export function holdingsToRefresh(indexed: IndexedToken[], isBuiltin: (token: string) => boolean): IndexedToken[] {
  return indexed
    .filter((t) => !isBuiltin(t.token))
    .sort((a, b) => cmpBal(b.balance, a.balance))
    .slice(0, HOLDINGS_CAP);
}

function cmpBal(a: string | null, b: string | null): number {
  const x = balOf(a);
  const y = balOf(b);
  return x > y ? 1 : x < y ? -1 : 0;
}

function balOf(v: string | null): bigint {
  if (v === null) return -1n;
  try { return BigInt(v); } catch { return -1n; }
}

function labelOf(_token: string, name: string, symbol: string, decimals: number | null): { name: string; symbol: string; decimals: number; raw: boolean } {
  const sym = cleanTokenText(symbol, 16);
  const nm = cleanTokenText(name, 40);
  if (!sym) return { symbol: "Unknown", name: UNKNOWN_TOKEN, decimals: 0, raw: true };
  return { symbol: sym, name: nm || sym, decimals: decimals ?? 0, raw: decimals === null };
}

export interface CustomToken { token: string; symbol: string; decimals: number; name?: string }

/**
 * Rows to show. `balances` is the RPC batch: a key that is present wins over the indexer's
 * balance, including a null (that call failed). A missing key means the batch did not run,
 * so the indexer's balance is used. Zeros are hidden unless the user added the token.
 */
export function rankHoldings(
  indexed: IndexedToken[],
  balances: ReadonlyMap<string, string | null>,
  custom: CustomToken[],
  isBuiltin: (token: string) => boolean,
): RankedHolding[] {
  const byToken = new Map<string, IndexedToken>();
  for (const t of indexed) if (!isBuiltin(t.token)) byToken.set(t.token, t);
  const customBy = new Map<string, CustomToken>();
  for (const c of custom) {
    let key: string;
    try { key = num.toHex(c.token); } catch { continue; }
    if (!isBuiltin(key)) customBy.set(key, { ...c, token: key });
  }
  const held: RankedHolding[] = [];
  for (const [token, t] of byToken) {
    const live = balances.has(token);
    const balance = live ? (balances.get(token) ?? null) : t.balance;
    const added = customBy.get(token);
    const positive = balOf(balance) > 0n;
    if (!positive && !added) continue;
    const lab = labelOf(token, t.name || added?.name || "", t.symbol || added?.symbol || "", t.decimals ?? (added ? added.decimals : null));
    held.push({
      token,
      balance: balance ?? "0",
      watched: !!added,
      ...lab,
      logo: t.logo,
      usd: lab.raw ? undefined : t.usd,
      verified: t.verified,
    });
  }
  held.sort((a, b) => cmpBal(b.balance, a.balance));
  const shown = held.slice(0, HOLDINGS_CAP);
  const seen = new Set(shown.map((r) => r.token));
  for (const [token, c] of customBy) {
    if (seen.has(token)) continue;
    const live = balances.has(token);
    const balance = live ? (balances.get(token) ?? null) : null;
    const lab = labelOf(token, c.name ?? "", c.symbol, c.decimals);
    shown.push({ token, balance: balance ?? "0", watched: true, ...lab, verified: null, raw: false, decimals: c.decimals });
  }
  return shown;
}

function uint256Of(result: unknown): string | null {
  if (!Array.isArray(result) || result.length < 2) return null;
  const felt = (v: unknown): bigint | null => {
    if (typeof v !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(v)) return null;
    try { return BigInt(v); } catch { return null; }
  };
  const low = felt(result[0]);
  const high = felt(result[1]);
  if (low === null || high === null) return null;
  return (low + (high << 128n)).toString();
}

/** One JSON-RPC HTTP call: starknet_call balance_of for every token. Item errors become null. */
export async function fetchBalanceOfBatch(rpcUrl: string, tokens: string[], owner: string): Promise<(string | null)[]> {
  if (!tokens.length) return [];
  const who = num.toHex(owner);
  const body = tokens.map((token, i) => ({
    jsonrpc: "2.0",
    id: i + 1,
    method: "starknet_call",
    params: [{ contract_address: num.toHex(token), entry_point_selector: BALANCE_OF, calldata: [who] }, "latest"],
  }));
  let response: Response;
  try {
    response = await fetch(rpcUrl, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify(body),
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    throw new Error("balance batch failed");
  }
  if (!response.ok) throw new Error("balance batch failed");
  const parsed: unknown = await response.json();
  if (!Array.isArray(parsed)) throw new Error("balance batch failed");
  const byId = new Map<number, { result?: unknown; error?: unknown }>();
  for (const item of parsed) {
    if (item && typeof item === "object" && "id" in item) byId.set(Number((item as { id: unknown }).id), item as { result?: unknown; error?: unknown });
  }
  return tokens.map((_, i) => {
    const item = byId.get(i + 1);
    if (!item || item.error) return null;
    return uint256Of(item.result);
  });
}
