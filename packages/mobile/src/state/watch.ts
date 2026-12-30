import { useCallback, useSyncExternalStore } from "react";
import { WSOL } from "../../../extension/src/shared/solana-net";
import { secureStore } from "../storage/secure";
import { listWatch, toggleWatch, type WatchedToken } from "../storage/watch";

let rows: WatchedToken[] = [];
let loaded = false;
const listeners = new Set<() => void>();
const put = (next: WatchedToken[]) => { rows = next; listeners.forEach((fn) => fn()); };
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  if (!loaded) { loaded = true; void listWatch(secureStore).then(put).catch(() => undefined); }
  return () => { listeners.delete(fn); };
};
const id = (mint: string) => (mint === "SOL" ? WSOL : mint);

/** The starred tokens, shared by Market, search and the token page. */
export function useWatch() {
  const watched = useSyncExternalStore(subscribe, () => rows);
  const has = useCallback((mint: string) => watched.some((row) => row.mint === id(mint)), [watched]);
  const toggle = useCallback((token: WatchedToken) => { void toggleWatch(secureStore, { ...token, mint: id(token.mint) }).then(put).catch(() => undefined); }, []);
  return { watched, has, toggle };
}
