// chrome.storage wrappers. local = persistent (encrypted vault + public account data);
// session = memory only, cleared on browser restart, trusted contexts only (the unlocked words).
import type { StoredAccount, Settings, MigrationProgress } from "../shared/types.js";
import { DEFAULT_SETTINGS } from "../shared/types.js";
import type { VaultBlob } from "./vault.js";

interface LocalShape {
  vault?: VaultBlob;
  accounts?: StoredAccount[];
  selectedId?: string | null;
  settings?: Settings;
  connections?: Record<string, true>;
  migration?: MigrationProgress | null;
}

export async function getLocal<K extends keyof LocalShape>(key: K): Promise<LocalShape[K]> {
  return (await chrome.storage.local.get(key))[key] as LocalShape[K];
}
export async function setLocal<K extends keyof LocalShape>(key: K, value: LocalShape[K]) {
  await chrome.storage.local.set({ [key]: value });
}

export const getAccounts = async () => (await getLocal("accounts")) ?? [];
export const setAccounts = (a: StoredAccount[]) => setLocal("accounts", a);
export const getSettings = async () => ({ ...DEFAULT_SETTINGS, ...((await getLocal("settings")) ?? {}) });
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
export const clearSession = () => chrome.storage.session.clear();
