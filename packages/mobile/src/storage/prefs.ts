import type { KeyValueStore } from "./vault";

export interface RecentRecipient {
  walletId: string;
  address: string;
  at: number;
}

export interface AddressBookEntry {
  walletId: string;
  address: string;
  label: string;
}

export interface CustomToken {
  walletId: string;
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  logo?: string;
}

export interface ConnectedSite {
  origin: string;
  walletId: string;
  at: number;
}

const RECENTS = "aether.recents";
const BOOK = "aether.book";
const TOKENS = "aether.tokens";
const SITES = "aether.sites";

async function readJson<T>(store: KeyValueStore, key: string, fallback: T): Promise<T> {
  const raw = await store.get(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function listRecents(store: KeyValueStore, walletId: string): Promise<RecentRecipient[]> {
  const rows = await readJson<RecentRecipient[]>(store, RECENTS, []);
  return rows.filter((row) => row.walletId === walletId).slice().reverse();
}

export async function rememberRecent(store: KeyValueStore, walletId: string, address: string): Promise<void> {
  const rows = await readJson<RecentRecipient[]>(store, RECENTS, []);
  const kept = rows.filter((row) => !(row.walletId === walletId && row.address === address));
  kept.push({ walletId, address, at: Date.now() });
  await store.set(RECENTS, JSON.stringify(kept.slice(-24)));
}

export async function listAddressBook(store: KeyValueStore, walletId: string): Promise<AddressBookEntry[]> {
  const rows = await readJson<AddressBookEntry[]>(store, BOOK, []);
  return rows.filter((row) => row.walletId === walletId);
}

export async function saveAddressBook(store: KeyValueStore, entry: AddressBookEntry): Promise<void> {
  const rows = await readJson<AddressBookEntry[]>(store, BOOK, []);
  const next = [...rows.filter((row) => !(row.walletId === entry.walletId && row.address === entry.address)), entry];
  await store.set(BOOK, JSON.stringify(next.slice(-40)));
}

export async function removeAddressBook(store: KeyValueStore, walletId: string, address: string): Promise<void> {
  const rows = await readJson<AddressBookEntry[]>(store, BOOK, []);
  await store.set(BOOK, JSON.stringify(rows.filter((row) => !(row.walletId === walletId && row.address === address))));
}

export async function listCustomTokens(store: KeyValueStore, walletId: string): Promise<CustomToken[]> {
  const rows = await readJson<CustomToken[]>(store, TOKENS, []);
  return rows.filter((row) => row.walletId === walletId);
}

export async function saveCustomToken(store: KeyValueStore, token: CustomToken): Promise<void> {
  const rows = await readJson<CustomToken[]>(store, TOKENS, []);
  const next = [token, ...rows.filter((row) => !(row.walletId === token.walletId && row.mint === token.mint))].slice(0, 40);
  await store.set(TOKENS, JSON.stringify(next));
}

export async function removeCustomToken(store: KeyValueStore, walletId: string, mint: string): Promise<void> {
  const rows = await readJson<CustomToken[]>(store, TOKENS, []);
  await store.set(TOKENS, JSON.stringify(rows.filter((row) => !(row.walletId === walletId && row.mint === mint))));
}

export async function listSites(store: KeyValueStore): Promise<ConnectedSite[]> {
  return readJson<ConnectedSite[]>(store, SITES, []);
}

function siteKey(origin: string): string {
  try {
    const url = new URL(origin.includes("://") ? origin : `https://${origin}`);
    if (url.protocol === "http:" || url.protocol === "https:") return url.origin;
  } catch {
    /* keep the raw origin when it is not a URL */
  }
  return origin;
}

export async function grantSite(store: KeyValueStore, origin: string, walletId: string): Promise<void> {
  const key = siteKey(origin);
  if (!key) return;
  const rows = await listSites(store);
  const next = [{ origin: key, walletId, at: Date.now() }, ...rows.filter((row) => siteKey(row.origin) !== key)].slice(0, 40);
  await store.set(SITES, JSON.stringify(next));
}

export async function revokeSite(store: KeyValueStore, origin: string): Promise<void> {
  const key = siteKey(origin);
  const rows = await listSites(store);
  await store.set(SITES, JSON.stringify(rows.filter((row) => siteKey(row.origin) !== key)));
}

export async function hasSiteGrant(store: KeyValueStore, origin: string, walletId: string): Promise<boolean> {
  const key = siteKey(origin);
  const rows = await listSites(store);
  return rows.some((row) => siteKey(row.origin) === key && row.walletId === walletId);
}
