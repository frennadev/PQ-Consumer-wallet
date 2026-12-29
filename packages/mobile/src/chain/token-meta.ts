import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM, WSOL } from "../../../extension/src/shared/solana-net";
import { AETHER_MINT } from "../../../relayer/src/tiers";
import { clusterMeta } from "./config";
import { rpc } from "./rpc";
import { nameFor, symbolFor } from "./tokens";

export interface TokenHit {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  logo?: string;
}

const KNOWN_LOGOS: Record<string, string> = {
  SOL: "https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/So11111111111111111111111111111111111111112/logo.png",
  USDC: "https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/logo.png",
  USDT: "https://static.datapi.jup.ag/token-icons/36574a5ee2cd469e059d070180985e59fbd57c82a54ea95763fab39973174100.webp",
  $AETHER: "https://static.datapi.jup.ag/token-icons/259ee657c0b9064c92d22524a5ce58abb4abc59ce68b26a661d0a9d41fed9c8d.webp",
};

const logoCache = new Map<string, string>();

export function knownLogo(symbol: string, mint?: string): string | undefined {
  if (mint && logoCache.get(mint)) return logoCache.get(mint);
  if (mint === WSOL) return KNOWN_LOGOS.SOL;
  if (mint === AETHER_MINT) return KNOWN_LOGOS.$AETHER;
  const key = symbol.trim().toUpperCase();
  if (key === "$AETHER" || key === "AETHER") return KNOWN_LOGOS.$AETHER;
  return KNOWN_LOGOS[key];
}

export function rememberLogo(mint: string, logo?: string) {
  if (logo && logo.startsWith("https://")) logoCache.set(mint, logo);
}

export async function searchSolanaTokens(query: string): Promise<TokenHit[]> {
  const needle = query.trim().slice(0, 64);
  if (!needle) return [];
  const base = clusterMeta().jupiter;
  if (!base) return [];
  try {
    const res = await fetch(`${base}/tokens/v2/search?query=${encodeURIComponent(needle)}`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return [];
    const list = (await res.json()) as { id?: string; symbol?: string; name?: string; decimals?: number; icon?: string }[];
    if (!Array.isArray(list)) return [];
    const out: TokenHit[] = [];
    for (const row of list) {
      if (!row.id || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(row.id)) continue;
      const decimals = Number(row.decimals);
      if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) continue;
      const symbol = (row.symbol || row.id.slice(0, 4)).slice(0, 16);
      const name = (row.name || symbol).slice(0, 40);
      const logo = typeof row.icon === "string" && row.icon.startsWith("https://") ? row.icon : undefined;
      rememberLogo(row.id, logo);
      out.push({ mint: row.id, symbol, name, decimals, logo });
      if (out.length >= 20) break;
    }
    return out;
  } catch {
    return [];
  }
}

export async function lookupMint(mint: string): Promise<TokenHit> {
  if (mint === "SOL" || mint === WSOL) return { mint: "SOL", symbol: "SOL", name: "Solana", decimals: 9, logo: knownLogo("SOL") };
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) throw new Error("That is not a token address.");
  const info = await rpc<{ value: { owner?: string; data?: [string, string] } | null }>("getAccountInfo", [mint, { encoding: "base64" }]);
  const owner = info.value?.owner ?? "";
  if (owner !== TOKEN_PROGRAM && owner !== TOKEN_2022_PROGRAM) throw new Error("That account is not a token on Solana.");
  const raw = Uint8Array.from(atob(info.value?.data?.[0] ?? ""), (ch) => ch.charCodeAt(0));
  if (raw.length < 45) throw new Error("That token could not be read.");
  const decimals = raw[44] ?? 0;
  let symbol = symbolFor(mint);
  let name = nameFor(mint);
  let logo: string | undefined;
  try {
    const hits = await searchSolanaTokens(mint);
    const hit = hits.find((row) => row.mint === mint);
    if (hit?.symbol) symbol = hit.symbol;
    if (hit?.name) name = hit.name;
    logo = hit?.logo;
  } catch {
    /* the short symbol is enough */
  }
  return { mint, symbol, name, decimals, logo };
}

export async function tokenChart(mint: string): Promise<number[]> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return [];
  try {
    const res = await fetch(`https://api.geckoterminal.com/api/v2/networks/solana/tokens/${mint}/ohlcv/hour?aggregate=1&limit=24&currency=usd`);
    if (!res.ok) return [];
    const body = (await res.json()) as { data?: { attributes?: { ohlcv_list?: number[][] } } };
    const rows = body.data?.attributes?.ohlcv_list ?? [];
    return rows.map((row) => Number(row[4])).filter((n) => Number.isFinite(n) && n > 0).reverse();
  } catch {
    return [];
  }
}

export async function logosFor(mints: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  await Promise.all(
    mints.map(async (mint) => {
      const key = mint === "SOL" ? WSOL : mint;
      const cached = logoCache.get(key) || knownLogo(mint === "SOL" ? "SOL" : symbolFor(mint), key);
      if (cached) {
        out[mint] = cached;
        return;
      }
      const hits = await searchSolanaTokens(key);
      const hit = hits.find((row) => row.mint === key);
      if (hit?.logo) {
        rememberLogo(key, hit.logo);
        out[mint] = hit.logo;
      }
    }),
  );
  return out;
}
