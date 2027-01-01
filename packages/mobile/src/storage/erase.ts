import { clearBiometricPassword } from "./secure";
import type { KeyValueStore } from "./vault";

/** Every key this app writes to secure storage, other than one secret per wallet. */
export const APP_KEYS = [
  "aether.meta",
  "aether.recents",
  "aether.book",
  "aether.tokens",
  "aether.sites",
  "aether.dapp.bookmarks",
  "aether.dapp.history",
  "aether.watch",
] as const;

/**
 * Removes everything Aetherbase keeps on this phone: each wallet's wrapped secret, the
 * saved fingerprint password, address book, history, settings and the other networks'
 * files. Money stays on chain; the recovery words bring a wallet back.
 */
export async function eraseEverything(store: KeyValueStore, walletIds: string[]): Promise<void> {
  await Promise.all(walletIds.map((id) => store.remove(`aether.secret.${id}`).catch(() => undefined)));
  await Promise.all(APP_KEYS.map((key) => store.remove(key).catch(() => undefined)));
  await clearBiometricPassword().catch(() => undefined);
  try {
    const { Directory, Paths } = require("expo-file-system") as typeof import("expo-file-system");
    const dir = new Directory(Paths.document, "networks");
    if (dir.exists) dir.delete();
  } catch {
    // Not on a phone (tests), or the folder was never made.
  }
}
