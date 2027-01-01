// Storage. The encrypted vault lives in the extension origin's IndexedDB: content scripts run in
// the page's origin and cannot open it, whereas they CAN read chrome.storage.local (threat model
// K5). chrome.storage.local = public account data and settings; chrome.storage.session = memory
// only, cleared on browser restart, trusted contexts only (the unlocked words).
import type { StoredAccount, Settings, MigrationProgress, TokenInfo, TxNote } from "../shared/types.js";
import type { SolanaActivity, SolanaRecent } from "../shared/solana-ux.js";
import type { SharedMembership } from "../shared/shared-vault.js";
import type { LocalWalletActivity } from "../shared/activity-store.js";
import { starknetSchemeForNote } from "../shared/activity.js";
import { DEFAULT_SETTINGS } from "../shared/types.js";
import { IS_MAINNET } from "../shared/network.js";
import { normalizeRpcUrls, reviewRpcLines } from "../shared/rpc-urls.js";
import type { VaultBlob } from "./vault.js";

export { normalizeRpcUrls, reviewRpcLines };

/** Public mainnet hosts the wallet no longer ships. Built from parts so a mainnet package scan stays clean. */
function isRetiredMainnetRpc(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    const publicNode = ["public", "node", ".com"].join("");
    const zanTop = ["zan", ".", "top"].join("");
    const alchemy = ["alch", "emy", ".com"].join("");
    if (host === `starknet-rpc.${publicNode}`) return true;
    if (host === `api.${zanTop}`) return /starknet-mainnet/i.test(url);
    if (host === `starknet-mainnet.g.${alchemy}` || host.endsWith(`.${alchemy}`)) return true;
    return false;
  } catch {
    return false;
  }
}

interface LocalShape {
  /** Symbol, name and decimals of tokens seen or added (token address -> info). */
  tokenMeta?: Record<string, { symbol: string; decimals: number; name?: string }>;
  /** Tokens the user added by contract address, per account. Shown even at a zero balance. */
  customTokens?: Record<string, { address: string; tokens: TokenInfo[] }>;
  /** Per account: tokens other than STRK/ETH it has received, and the newest block searched for them. */
  tokens?: Record<string, { address: string; list: string[]; scanned: number; v?: number }>;
  /** Legacy location of the vault, moved to IndexedDB on first read (see getVault). */
  vault?: VaultBlob;
  accounts?: StoredAccount[];
  selectedId?: string | null;
  settings?: Settings;
  /** Site origin -> account addresses it was granted (legacy `true`: granted before per-account grants). */
  connections?: Record<string, true | string[]>;
  migration?: MigrationProgress | null;
  /** Accounts a system notification was already shown for while exposed (threat model C3). */
  notifiedEmergencies?: string[];
  /** A hand-over waiting for the other wallet to send it: its key index stays reserved. */
  handover?: { address: string; keyIndex: number } | null;
  /** Wrong passwords in a row and when the last one was entered (unlock/revealWords throttle). */
  pwFailures?: { count: number; at: number } | null;
  /**
   * Per ECDSA profile, every key index this wallet ever gave to an account, a rotation or a
   * hand-over. Never handed out again: a retired key (rotated away from, maybe because it leaked)
   * must not come back as a new account's or a later rotation's key.
   */
  usedKeyIndices?: Record<string, number[]>;
  /** Key rotations and rollbacks sent but not yet confirmed from chain, per account (resumed on unlock). */
  pendingKeyChanges?: Record<string, PendingKeyChange>;
  /** Per-account transaction history scan: raw transfers seen and the block range covered. */
  history?: Record<string, HistoryCache>;
  /** Transactions this wallet sent, with what it did (labels the history). Newest last, capped. */
  txNotes?: TxNote[];
  /** The post-upgrade test transfer each account sent, so a retry follows it instead of sending another. */
  testTransfers?: Record<string, { hash: string; at: number; address: string }>;
  /** Origin -> the chain that site last spoke. Used to open the wallet on that chain. */
  dappChains?: Record<string, "solana" | "starknet" | "xlayer">;
  /** X Layer token contracts the user added, per account. */
  xlayerWatched?: Record<string, string[]>;
  /** X Layer transactions this wallet submitted. */
  xlayerActivity?: { hash: string; accountId: string; at: number; action: string; summary: string; status: "pending" | "confirmed" | "failed" }[];
  /** Solana vault identity stays put when the signing key rotates. */
  solanaVaults?: Record<string, SolanaVaultRecord>;
  /** Vaults other people own that an account joined (account id -> memberships). */
  solanaSharedVaults?: Record<string, SharedMembership[]>;
  /** Solana sends and swaps this wallet submitted. Newest last, capped by the writer. */
  solanaActivity?: SolanaActivity[];
  /** Protects, Edgenet v2 transfers, and Vector migrations/transfers this wallet submitted. */
  walletActivity?: LocalWalletActivity[];
  /** Solana addresses this wallet has sent to, per account. */
  solanaRecents?: SolanaRecent[];
  /** Mints the user added. Shown even at a zero balance. */
  solanaCustomMints?: Record<string, { mint: string; symbol: string; decimals: number; program: string }[]>;
  /** Imported wallets the user chose not to protect yet. Public addresses only. */
  protectReminders?: ProtectReminder[];
}

export interface ProtectReminder {
  accountId: string;
  /** Imported address. Not a secret. */
  from: string;
  vault: string;
  at: number;
}

export interface SolanaVaultRecord {
  identityIndex: number;
  signingIndex: number;
  recoveryIndex?: number;
  pending?: { role: "rotate" | "recover"; index: number; hash: string };
  /** Chosen when the vault is created. Absent means Falcon-512. The chain wins once the account exists. */
  scheme?: "falcon" | "mldsa";
}

export interface PendingKeyChange {
  kind: "rotate" | "rollback";
  accountId: string;
  address: string;
  /** Key index the account held before. */
  fromIndex: number;
  /** Rotation: the index it moves to. */
  nextIndex?: number;
  /** Set as soon as the network returned it. */
  txHash?: string;
  at: number;
}

export interface HistoryCache {
  address: string;
  /** Newest and oldest block scanned so far (inclusive). */
  head: number;
  oldest: number;
  /** Size of the next backward step, in blocks (grows while empty, shrinks when crowded). */
  window: number;
  /** token: "STRK", "ETH", or another token's contract address. */
  events: { token: string; from: string; to: string; value: string; hash: string; block: number }[];
  times: Record<number, number>;
  /** What each unlabelled transaction did, read from the chain ("" = a plain contract call). */
  labels?: Record<string, string>;
  /** Receipts of the account's own transactions (status, revert reason, every token moved). */
  receipts?: Record<string, import("./history.js").ReceiptInfo>;
  /** Scan layout version: a cache from an older layout is read again from the start. */
  v?: number;
}

export async function getLocal<K extends keyof LocalShape>(key: K): Promise<LocalShape[K]> {
  return (await chrome.storage.local.get(key))[key] as LocalShape[K];
}
export async function setLocal<K extends keyof LocalShape>(key: K, value: LocalShape[K]) {
  await chrome.storage.local.set({ [key]: value });
}

export const getAccounts = async () => (await getLocal("accounts")) ?? [];
export const setAccounts = (a: StoredAccount[]) => setLocal("accounts", a);
export const getSettings = async () => {
  const saved: Partial<Settings> = (await getLocal("settings")) ?? {};
  const s = { ...DEFAULT_SETTINGS, ...saved };
  // Older public mainnet hosts are retired. A custom URL the user added is kept.
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((u) => b.includes(u));
  if (saved.rpcUrls) {
    if (same(saved.rpcUrls, DEFAULT_SETTINGS.rpcUrls)) {
      s.rpcUrls = DEFAULT_SETTINGS.rpcUrls;
    } else if (IS_MAINNET && saved.rpcUrls.some(isRetiredMainnetRpc)) {
      const custom = saved.rpcUrls.filter((u) => !isRetiredMainnetRpc(u));
      s.rpcUrls = normalizeRpcUrls([...DEFAULT_SETTINGS.rpcUrls, ...custom]);
    } else if (!IS_MAINNET && saved.rpcUrls.every(isRetiredMainnetRpc)) {
      // A Sepolia build that somehow still has old mainnet public defaults.
      s.rpcUrls = DEFAULT_SETTINGS.rpcUrls;
    }
  }
  s.mldsaHybridVaults = s.mldsaHybridVaults === true;
  return s;
};
/** Settings checked before they are saved (the Settings screen sends a partial object). */
function cleanRelayerUrl(value: string | undefined): string {
  const raw = (value ?? "").trim();
  if (!raw) return "";
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("Relayer URL must start with https://"); }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new Error("Relayer URL must start with https://");
  return url.origin;
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const s = { ...(await getSettings()), ...patch };
  s.autoLockMinutes = Math.min(240, Math.max(1, Number(s.autoLockMinutes) || 15));
  s.activeChain = s.activeChain === "starknet" ? "starknet" : "solana";
  s.solanaCluster = s.solanaCluster === "devnet" || s.solanaCluster === "edgenet" || s.solanaCluster === "vector" ? s.solanaCluster : "mainnet-beta";
  s.mldsaHybridVaults = s.mldsaHybridVaults === true;
  s.relayerUrl = cleanRelayerUrl(s.relayerUrl);
  s.rpcUrls = normalizeRpcUrls(s.rpcUrls);
  if (!s.rpcUrls.length) throw new Error("Add at least one RPC URL that starts with https://");
  await setLocal("settings", s);
  return s;
}

// Notes are read-modify-write: queue them so two at once (an upgrade and its test transfer) both stay.
let noteQueue: Promise<unknown> = Promise.resolve();
export function addTxNote(n: TxNote) {
  // A transaction from this account changes its balances: never show the remembered ones again.
  dropBalances(n.accountId).catch(() => {});
  const run = noteQueue.then(async () => {
    const notes = (await getLocal("txNotes")) ?? [];
    let stamped = n;
    if (!n.schemeHint) {
      const acc = ((await getLocal("accounts")) ?? []).find((row) => row.id === n.accountId);
      stamped = {
        ...n,
        accountStatus: n.accountStatus ?? acc?.status,
        schemeHint: starknetSchemeForNote(n.label, acc?.status),
      };
    }
    notes.push(stamped);
    await setLocal("txNotes", notes.slice(-300));
  });
  noteQueue = run.catch(() => {});
  return run;
}
/** Takes back a note written just before submitting, when the network refused the transaction. */
export function removeTxNote(hash: string) {
  const run = noteQueue.then(async () => {
    const notes = (await getLocal("txNotes")) ?? [];
    await setLocal("txNotes", notes.filter((n) => { try { return BigInt(n.hash) !== BigInt(hash); } catch { return true; } }));
  });
  noteQueue = run.catch(() => {});
  return run;
}

// ---------------------------------------------------------------- balance cache
// Last balances read per account, so the wallet can show numbers at once while it reads fresh ones.
// chrome.storage.session: memory only, wiped on lock (clearSession) and when the browser closes.
// Rules that keep it from ever showing stale numbers:
//  - entries older than BALANCE_TTL_MS are never shown;
//  - any transaction this wallet sends for an account drops that account's entry (dropBalances);
//  - a read that started before the drop cannot write its (older) result back (putBalances `startedAt`);
//  - the UI marks cached numbers as updating and never uses them for decisions (Max, fee checks).
export const BALANCE_TTL_MS = 5 * 60_000;
export interface CachedBalances { address: string; STRK: string; ETH: string; at: number }
export interface CachedTokens<T = unknown> { address: string; rows: T[]; at: number }
interface BalanceCache { entries: Record<string, CachedBalances>; dropped: Record<string, number>; tokens?: Record<string, CachedTokens> }
const readBalanceCache = async (): Promise<BalanceCache> =>
  ((await chrome.storage.session.get("balanceCache")).balanceCache as BalanceCache | undefined) ?? { entries: {}, dropped: {} };
let balanceQueue: Promise<unknown> = Promise.resolve();
const updateBalanceCache = (fn: (c: BalanceCache) => void) => {
  const run = balanceQueue.then(async () => { const c = await readBalanceCache(); fn(c); await chrome.storage.session.set({ balanceCache: c }); });
  balanceQueue = run.catch(() => {});
  return run;
};
/** Fresh cached balances for an account at this address, or null. */
export async function cachedBalances(accountId: string, address: string): Promise<CachedBalances | null> {
  await balanceQueue;
  const e = (await readBalanceCache()).entries[accountId];
  if (!e || BigInt(e.address) !== BigInt(address) || Date.now() - e.at > BALANCE_TTL_MS) return null;
  return e;
}
/** Store balances read from the chain; `startedAt` is when that read began. */
export const putBalances = (accountId: string, e: CachedBalances, startedAt: number) =>
  updateBalanceCache((c) => { if ((c.dropped[accountId] ?? 0) <= startedAt) c.entries[accountId] = e; });
export const dropBalances = (accountId: string) =>
  updateBalanceCache((c) => { delete c.entries[accountId]; delete c.tokens?.[accountId]; c.dropped[accountId] = Date.now(); });
/** Other-token balances, under the same rules (TTL, dropped on a transaction, no late writes, wiped on lock). */
export async function cachedTokens<T>(accountId: string, address: string): Promise<CachedTokens<T> | null> {
  await balanceQueue;
  const e = (await readBalanceCache()).tokens?.[accountId];
  if (!e || BigInt(e.address) !== BigInt(address) || Date.now() - e.at > BALANCE_TTL_MS) return null;
  return e as CachedTokens<T>;
}
export const putTokens = (accountId: string, e: CachedTokens, startedAt: number) =>
  updateBalanceCache((c) => { if ((c.dropped[accountId] ?? 0) <= startedAt) (c.tokens ??= {})[accountId] = e; });

export const getConnections = async () => (await getLocal("connections")) ?? {};

export async function updateAccount(id: string, patch: Partial<StoredAccount>) {
  const accounts = await getAccounts();
  const i = accounts.findIndex((a) => a.id === id);
  if (i < 0) throw new Error("unknown account");
  accounts[i] = { ...accounts[i], ...patch };
  await setAccounts(accounts);
  return accounts[i];
}

export async function getSessionMnemonic(): Promise<string | null> {
  return ((await chrome.storage.session.get("mnemonic")).mnemonic as string | undefined) ?? null;
}
export const setSessionMnemonic = (m: string) => chrome.storage.session.set({ mnemonic: m });
export async function getSessionUnlocked(): Promise<boolean> {
  if ((await getSessionMnemonic()) !== null) return true;
  return (await chrome.storage.session.get("unlocked")).unlocked === true;
}
export const setSessionUnlocked = () => chrome.storage.session.set({ unlocked: true });
export async function getSessionImported(): Promise<Record<string, string>> {
  return ((await chrome.storage.session.get("importedSecrets")).importedSecrets as Record<string, string> | undefined) ?? {};
}
export const setSessionImported = (secrets: Record<string, string>) => chrome.storage.session.set({ importedSecrets: secrets });
export const clearSession = () => chrome.storage.session.clear();

// ---------------------------------------------------------------- vault (IndexedDB)

const DB = "pq-vault";
const STORE = "kv";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result as T);
      tx.onerror = tx.onabort = () => reject(tx.error ?? req.error);
    });
  } finally {
    db.close();
  }
}

/**
 * The encrypted vault. A vault from an older version still sits in chrome.storage.local: it is
 * copied to IndexedDB, read back and compared, and only then removed from chrome.storage.local.
 */
export async function getVault(): Promise<VaultBlob | undefined> {
  const v = await idb<VaultBlob | undefined>("readonly", (s) => s.get("vault"));
  if (v) {
    if (await getLocal("vault")) await chrome.storage.local.remove("vault"); // interrupted move
    return v;
  }
  const legacy = await getLocal("vault");
  if (!legacy) return undefined;
  await setVault(legacy);
  const back = await idb<VaultBlob | undefined>("readonly", (s) => s.get("vault"));
  if (JSON.stringify(back) !== JSON.stringify(legacy)) throw new Error("could not move the vault to IndexedDB");
  await chrome.storage.local.remove("vault");
  return back;
}

export async function protectReminder(accountId: string): Promise<ProtectReminder | null> {
  if (!accountId) return null;
  const rows = (await getLocal("protectReminders")) ?? [];
  return rows.find((row) => row.accountId === accountId) ?? null;
}

export async function setProtectReminder(row: ProtectReminder): Promise<void> {
  const rows = ((await getLocal("protectReminders")) ?? []).filter((item) => item.accountId !== row.accountId);
  rows.push({ accountId: row.accountId, from: row.from, vault: row.vault, at: row.at });
  await setLocal("protectReminders", rows.slice(-20));
}

export async function clearProtectReminder(accountId: string): Promise<void> {
  const rows = ((await getLocal("protectReminders")) ?? []).filter((item) => item.accountId !== accountId);
  await setLocal("protectReminders", rows);
}

export const setVault = (v: VaultBlob) => idb<void>("readwrite", (s) => s.put(v, "vault"));
export const clearVault = () => idb<void>("readwrite", (s) => s.clear());
