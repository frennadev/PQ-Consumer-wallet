export type DappCategory = "DeFi" | "NFTs" | "Tools";

export interface CuratedDapp {
  name: string;
  url: string;
  blurb: string;
  category: DappCategory;
  mark: string;
  tint: string;
  icon: string;
}

export const DAPP_CATEGORIES = ["All", "DeFi", "NFTs", "Tools"] as const;
export type DappFilter = (typeof DAPP_CATEGORIES)[number];

export const CURATED_DAPPS: CuratedDapp[] = [
  { name: "Jupiter", url: "https://jup.ag", blurb: "Swap and route across Solana.", category: "DeFi", mark: "J", tint: "#C7F284", icon: "https://jup.ag/favicon.ico" },
  { name: "Raydium", url: "https://raydium.io", blurb: "Trade, pool, and farm liquidity.", category: "DeFi", mark: "R", tint: "#5AC4BE", icon: "https://raydium.io/favicon.ico" },
  { name: "Kamino", url: "https://app.kamino.finance", blurb: "Lend, borrow, and multiply.", category: "DeFi", mark: "K", tint: "#7C8CFF", icon: "https://app.kamino.finance/favicon.ico" },
  { name: "Drift", url: "https://app.drift.trade", blurb: "Perps and spot in one venue.", category: "DeFi", mark: "D", tint: "#E39BFF", icon: "https://app.drift.trade/favicon.ico" },
  { name: "Marinade", url: "https://marinade.finance", blurb: "Liquid staking for SOL.", category: "DeFi", mark: "M", tint: "#4FD1C5", icon: "https://marinade.finance/favicon.ico" },
  { name: "Magic Eden", url: "https://magiceden.io", blurb: "Collect and trade Solana NFTs.", category: "NFTs", mark: "ME", tint: "#E42575", icon: "https://icons.duckduckgo.com/ip3/magiceden.io.ico" },
  { name: "Tensor", url: "https://www.tensor.trade", blurb: "Pro NFT marketplace and AMM.", category: "NFTs", mark: "T", tint: "#23F7DD", icon: "https://icons.duckduckgo.com/ip3/tensor.trade.ico" },
  { name: "Solscan", url: "https://solscan.io", blurb: "Inspect accounts and transactions.", category: "Tools", mark: "S", tint: "#8B7CFF", icon: "https://solscan.io/favicon.ico" },
];

export function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

/** Canonical connected-site key, e.g. https://jup.ag */
export function normalizeOrigin(urlOrOrigin: string): string {
  const text = urlOrOrigin.trim();
  if (!text) return "";
  try {
    const url = new URL(text.includes("://") ? text : `https://${text}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return url.origin;
  } catch {
    return "";
  }
}

export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url.replace(/^https?:\/\//, "").split("/")[0] ?? url;
  }
}

export function isHttps(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

/** Turn a typed query into a URL, or return null when it should filter the hub. */
export function normalizeDappUrl(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  if (/^https?:\/\//i.test(text)) {
    try {
      return new URL(text).toString();
    } catch {
      return null;
    }
  }
  if (text.includes(" ") || !text.includes(".")) return null;
  try {
    return new URL(`https://${text}`).toString();
  } catch {
    return null;
  }
}

export function dappForUrl(url: string): CuratedDapp | undefined {
  const host = domainOf(url);
  return CURATED_DAPPS.find((row) => domainOf(row.url) === host || host.endsWith(`.${domainOf(row.url)}`));
}

/** Prefer the curated dApp name so Favorites stay short: Jupiter, not a long page title. */
export function shortPlaceTitle(title: string, url: string): string {
  const curated = dappForUrl(url);
  if (curated) return curated.name;
  const host = domainOf(url);
  const trimmed = title.replace(/\s+/g, " ").trim();
  if (!trimmed || trimmed === url || trimmed.startsWith("http")) {
    const label = host.split(".")[0] || host;
    return label.slice(0, 18);
  }
  const head = trimmed.split(/\s*[|:\-–—]\s*/)[0]?.trim() || trimmed;
  if (head.length <= 18) return head;
  return `${head.slice(0, 16).trim()}…`;
}

export function filterDapps(query: string, category: DappFilter): CuratedDapp[] {
  const needle = query.trim().toLowerCase();
  return CURATED_DAPPS.filter((row) => {
    if (category !== "All" && row.category !== category) return false;
    if (!needle) return true;
    return row.name.toLowerCase().includes(needle) || row.blurb.toLowerCase().includes(needle) || row.url.toLowerCase().includes(needle);
  });
}
