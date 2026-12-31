/**
 * The extension's network engine keeps its state in chrome.storage. This is the phone's version of
 * that one small surface: public data (addresses, history, added coins) in files, and the unlocked
 * session in memory only. No key, seed or recovery word is ever written through here.
 */
export interface Disk {
  read(key: string): string | null;
  write(key: string, text: string): void;
  remove(key: string): void;
}

type Bag = Record<string, unknown>;
type Keys = string | string[] | Bag | null | undefined;

const wanted = (keys: Keys, all: () => string[]) => (keys == null ? all() : typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys));

/** Values are kept as text, so what a caller gets back is always its own copy. */
function area(disk: Disk | null) {
  const seen = new Map<string, string | null>();
  const read = (key: string): string | null => {
    if (!seen.has(key)) seen.set(key, disk?.read(key) ?? null);
    return seen.get(key) ?? null;
  };
  return {
    async get(keys?: Keys): Promise<Bag> {
      const out: Bag = {};
      for (const key of wanted(keys, () => [...seen.keys()])) {
        const text = read(key);
        if (text == null) continue;
        try { out[key] = JSON.parse(text); } catch { /* a half-written file reads as missing */ }
      }
      return out;
    },
    async set(values: Bag): Promise<void> {
      for (const [key, value] of Object.entries(values)) {
        if (value === undefined) continue;
        const text = JSON.stringify(value);
        if (seen.get(key) === text) continue;
        seen.set(key, text);
        disk?.write(key, text);
      }
    },
    async remove(keys: string | string[]): Promise<void> {
      for (const key of wanted(keys, () => [])) { seen.set(key, null); disk?.remove(key); }
    },
    async clear(): Promise<void> {
      for (const key of seen.keys()) disk?.remove(key);
      seen.clear();
    },
  };
}

export function createHost(disk: Disk | null) {
  return {
    storage: { local: area(disk), session: area(null) },
    alarms: { create: async () => undefined, clear: async () => true },
  };
}

/** One file per key, in the app's private folder. */
export function phoneDisk(): Disk | null {
  try {
    const { Directory, File, Paths } = require("expo-file-system") as typeof import("expo-file-system");
    const dir = new Directory(Paths.document, "networks");
    if (!dir.exists) dir.create({ intermediates: true });
    const at = (key: string) => new File(dir, `${key.replace(/\W/g, "_")}.json`);
    return {
      read: (key) => { const file = at(key); return file.exists ? file.textSync() : null; },
      write: (key, text) => { const file = at(key); if (!file.exists) file.create(); file.write(text); },
      remove: (key) => { const file = at(key); if (file.exists) file.delete(); },
    };
  } catch {
    return null;
  }
}
