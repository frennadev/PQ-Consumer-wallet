// Find tokens to buy by name or symbol, Phantom-style, from AVNU's public token list.
//
//   GET https://starknet.api.avnu.fi/v1/starknet/tokens?search=<text>&size=20   (search)
//   GET https://starknet.api.avnu.fi/v1/starknet/tokens?size=20[&tag=Community] (popular / community)
//
// Only the search text leaves the device (plus the IP address the request comes from): never an
// account address. Results are a menu, not a trust source: the wallet reads the chosen token's
// symbol and decimals again from the contract before quoting, and a token AVNU does not mark
// Verified is shown with a warning, since anyone can deploy a token with any name.
// Mainnet only: AVNU's Sepolia token list does not answer.
import { cleanTokenText } from "./tokens.js";

export const TOKEN_LIST_API = "https://starknet.api.avnu.fi/v1/starknet/tokens";
export type TokenListKind = "popular" | "community";

export interface FoundToken {
  token: string;
  symbol: string;
  name: string;
  decimals: number;
  logo?: string;
  verified: boolean;
  /** Last day's trading volume in USD, when AVNU gave one. */
  volumeUsd?: number;
  /** AetherBase's own token, pinned by its fixed contract address. */
  featured?: boolean;
}

/**
 * AetherBase's token (the contract address published on aetherbase.xyz). Pinned first in the
 * Popular list and in matching searches. Matched by address only, never by name, so a copycat
 * token called AETHER is still shown as unverified.
 */
export const AETHER: FoundToken = {
  token: "0x2184716b34e907a79daaafe02e86cb8a1e3853366468bd27f1d474f3789ea19",
  symbol: "AETHER",
  name: "AetherBase",
  decimals: 18,
  logo: "brand/mark.png",
  verified: true,
  featured: true,
};

export const isFeatured = (token: string): boolean => {
  try { return BigInt(token) === BigInt(AETHER.token); } catch { return false; }
};

/** Put AETHER first: always in Popular, and in a search that names it or already returned it. */
export function pinFeatured(rows: FoundToken[], query: string, kind: TokenListKind): FoundToken[] {
  const q = cleanQuery(query).toLowerCase();
  const rest = rows.filter((r) => !isFeatured(r.token));
  const found = rest.length !== rows.length;
  const named = !!q && (AETHER.symbol.toLowerCase().startsWith(q) || AETHER.name.toLowerCase().startsWith(q) || "aether base".startsWith(q) || isFeatured(q));
  const show = found || named || (!q && kind === "popular");
  return show ? [AETHER, ...rest].slice(0, MAX_ROWS) : rest;
}

const MAX_ROWS = 25;

function felt(v: unknown): string | null {
  if (typeof v !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(v)) return null;
  const n = BigInt(v);
  if (n <= 0n || n >= 2n ** 251n) return null;
  return "0x" + n.toString(16);
}

/** Search text as sent: printable ASCII, trimmed, at most 40 characters. */
export function cleanQuery(q: string): string {
  return cleanTokenText(String(q ?? ""), 40);
}

export function tokenListUrl(query: string, kind: TokenListKind): string {
  const p = new URLSearchParams({ size: "20" });
  const q = cleanQuery(query);
  if (q) p.set("search", q);
  else if (kind === "community") p.set("tag", "Community");
  return `${TOKEN_LIST_API}?${p}`;
}

/** Rows from AVNU's answer. Anything malformed is dropped, never repaired. */
export function parseTokenList(raw: unknown): FoundToken[] {
  const list = (raw as { content?: unknown })?.content;
  if (!Array.isArray(list)) return [];
  const out: FoundToken[] = [];
  for (const r of list) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const token = felt(o.address);
    const symbol = typeof o.symbol === "string" ? cleanTokenText(o.symbol, 16) : "";
    const name = typeof o.name === "string" ? cleanTokenText(o.name, 40) : "";
    const decimals = typeof o.decimals === "number" && Number.isInteger(o.decimals) && o.decimals >= 0 && o.decimals <= 36 ? o.decimals : null;
    if (!token || !symbol || decimals === null) continue;
    if (out.some((x) => x.token === token)) continue;
    const tags = Array.isArray(o.tags) ? o.tags.filter((t): t is string => typeof t === "string") : [];
    const row: FoundToken = { token, symbol, name: name || symbol, decimals, verified: tags.includes("Verified") };
    if (typeof o.logoUri === "string" && /^https:\/\/[^\s"'<>]+$/.test(o.logoUri) && o.logoUri.length < 500) row.logo = o.logoUri;
    const vol = Number(o.lastDailyVolumeUsd);
    if (Number.isFinite(vol) && vol > 0) row.volumeUsd = vol;
    out.push(row);
    if (out.length >= MAX_ROWS) break;
  }
  return out;
}

const cache = new Map<string, { at: number; rows: FoundToken[] }>();
const TTL = 2 * 60_000;

export async function findTokens(query: string, kind: TokenListKind, fetchImpl: typeof fetch = fetch): Promise<FoundToken[]> {
  const url = tokenListUrl(query, kind);
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < TTL) return hit.rows;
  let r: Response;
  try {
    r = await fetchImpl(url, {
      headers: { accept: "application/json" },
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    throw new Error("Token search did not answer. Try again, or paste the token's contract address.");
  }
  if (!r.ok) throw new Error(`Token search returned ${r.status}. Paste the token's contract address instead.`);
  const rows = pinFeatured(parseTokenList(await r.json()), query, kind);
  if (cache.size > 50) cache.clear();
  cache.set(url, { at: Date.now(), rows });
  return rows;
}
