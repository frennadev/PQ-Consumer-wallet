import { shortPlaceTitle } from "../dapp/catalog";
import type { KeyValueStore } from "./vault";

export interface BrowserPlace {
  url: string;
  title: string;
  at: number;
}

const BOOKMARKS = "aether.dapp.bookmarks";
const HISTORY = "aether.dapp.history";
const MAX_BOOKMARKS = 24;
const MAX_HISTORY = 24;

async function readJson<T>(store: KeyValueStore, key: string, fallback: T): Promise<T> {
  const raw = await store.get(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function cleanPlace(row: Partial<BrowserPlace> | null | undefined): BrowserPlace | null {
  if (!row || typeof row.url !== "string" || !row.url.startsWith("http")) return null;
  return {
    url: row.url.slice(0, 240),
    title: shortPlaceTitle(typeof row.title === "string" && row.title.trim() ? row.title : row.url, row.url),
    at: typeof row.at === "number" && Number.isFinite(row.at) ? row.at : Date.now(),
  };
}

export async function listBookmarks(store: KeyValueStore): Promise<BrowserPlace[]> {
  const rows = await readJson<BrowserPlace[]>(store, BOOKMARKS, []);
  return rows.map(cleanPlace).filter((row): row is BrowserPlace => !!row);
}

export async function isBookmarked(store: KeyValueStore, url: string): Promise<boolean> {
  const rows = await listBookmarks(store);
  return rows.some((row) => row.url === url);
}

export async function toggleBookmark(store: KeyValueStore, place: { url: string; title: string }): Promise<BrowserPlace[]> {
  const rows = await listBookmarks(store);
  const exists = rows.some((row) => row.url === place.url);
  const next = exists
    ? rows.filter((row) => row.url !== place.url)
    : [{ url: place.url, title: place.title || place.url, at: Date.now() }, ...rows].slice(0, MAX_BOOKMARKS);
  await store.set(BOOKMARKS, JSON.stringify(next));
  return next;
}

export async function listHistory(store: KeyValueStore): Promise<BrowserPlace[]> {
  const rows = await readJson<BrowserPlace[]>(store, HISTORY, []);
  return rows.map(cleanPlace).filter((row): row is BrowserPlace => !!row);
}

export async function rememberVisit(store: KeyValueStore, place: { url: string; title: string }): Promise<BrowserPlace[]> {
  if (!place.url.startsWith("http")) return listHistory(store);
  const rows = await listHistory(store);
  const next = [{ url: place.url, title: place.title || place.url, at: Date.now() }, ...rows.filter((row) => row.url !== place.url)].slice(0, MAX_HISTORY);
  await store.set(HISTORY, JSON.stringify(next));
  return next;
}
