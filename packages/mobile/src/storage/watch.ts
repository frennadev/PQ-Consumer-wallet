import type { KeyValueStore } from "./vault";

export interface WatchedToken { mint: string; symbol: string; name: string; decimals: number; logo?: string }

const KEY = "aether.watch";
const MAX = 40;

export async function listWatch(store: KeyValueStore): Promise<WatchedToken[]> {
  const raw = await store.get(KEY);
  if (!raw) return [];
  try {
    const rows = JSON.parse(raw) as unknown;
    return Array.isArray(rows) ? rows.filter((row): row is WatchedToken => !!row && typeof row.mint === "string" && typeof row.symbol === "string") : [];
  } catch {
    return [];
  }
}

/** Adds the token to the front of the list, or takes it off. */
export async function toggleWatch(store: KeyValueStore, token: WatchedToken): Promise<WatchedToken[]> {
  const rows = await listWatch(store);
  const next = rows.some((row) => row.mint === token.mint)
    ? rows.filter((row) => row.mint !== token.mint)
    : [{ mint: token.mint, symbol: token.symbol, name: token.name, decimals: token.decimals, logo: token.logo }, ...rows].slice(0, MAX);
  await store.set(KEY, JSON.stringify(next));
  return next;
}
