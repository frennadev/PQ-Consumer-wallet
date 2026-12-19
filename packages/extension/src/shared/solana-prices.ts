// Jupiter price batches for Solana mints. Pure helpers: the background does the fetch.

/** Stay under Jupiter's 50-id cap, in chunks the homepage can retry independently. */
export const SOLANA_PRICE_BATCH = 25;

const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Unique base58 mints, in the order they were asked for. */
export function uniquePriceMints(mints: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const mint of mints) {
    if (!MINT.test(mint) || seen.has(mint)) continue;
    seen.add(mint);
    out.push(mint);
  }
  return out;
}

/** Split every held mint into request-sized batches. No mint is dropped for count. */
export function priceMintBatches(mints: string[], size = SOLANA_PRICE_BATCH): string[][] {
  const ids = uniquePriceMints(mints);
  const width = size > 0 ? size : SOLANA_PRICE_BATCH;
  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += width) batches.push(ids.slice(i, i + width));
  return batches;
}

/** Keep only finite positive USD prices. A mint the feed omitted stays unpriced. */
export function readPriceBatch(ids: string[], body: Record<string, { usdPrice?: unknown } | undefined> | null | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  if (!body) return out;
  for (const mint of ids) {
    const price = body[mint]?.usdPrice;
    if (typeof price === "number" && Number.isFinite(price) && price > 0) out[mint] = price;
  }
  return out;
}

/** Homepage mint list: wrapped SOL first, then every held token with decimals. */
export function homepagePriceMints(wsol: string, tokens: { mint: string; decimals: number }[]): string[] {
  return uniquePriceMints([wsol, ...tokens.filter((token) => token.decimals > 0 && token.mint !== "SOL").map((token) => token.mint)]);
}
