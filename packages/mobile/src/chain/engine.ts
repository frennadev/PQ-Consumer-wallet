/**
 * Opens and closes the shared network engine (the extension's own Starknet and X Layer code) for the
 * wallet on screen. It gets the seed only, keeps it in memory, and forgets it on lock.
 */
import * as store from "../../../extension/src/background/store";
import * as wallet from "../../../extension/src/background/wallet";
import { forgetFalcon } from "../crypto/falcon";
import { dropNetworkHolds } from "./network-holds";

interface Open { walletId: string; index: number; turn: number }

let turn = 0;
let open: Open | null = null;
let queue: Promise<void> = Promise.resolve();

/** `seed` is copied before this returns, so the caller can wipe its own. */
export function openEngine(args: { walletId: string; name: string; index: number; seed: Uint8Array }): Promise<void> {
  const mine = ++turn;
  const seed = args.seed.slice();
  open = null;
  dropNetworkHolds();
  queue = queue.catch(() => undefined).then(async () => {
    try {
      if (mine !== turn) return;
      await wallet.unlockWithSeed(seed);
      await ensureAccount(args.walletId, args.name, args.index);
      if (mine !== turn) { await wallet.lock(); return; }
      open = { walletId: args.walletId, index: args.index, turn: mine };
    } finally {
      seed.fill(0);
    }
  });
  queue.catch(() => undefined);
  return queue;
}

export function closeEngine(): void {
  turn++;
  open = null;
  dropNetworkHolds();
  forgetFalcon();
  // Once now, so the keys are gone at once, and once after anything still opening.
  void wallet.lock().catch(() => undefined);
  queue = queue.catch(() => undefined).then(() => wallet.lock()).finally(forgetFalcon);
  queue.catch(() => undefined);
}

/** The open engine, if it belongs to this wallet. Everything that signs comes through here. */
export async function engineFor(walletId: string): Promise<Open> {
  await queue;
  if (!open || open.walletId !== walletId) throw new Error("Unlock the wallet first.");
  return open;
}

/** Throws once the wallet was locked or changed: what was reviewed for one is never signed by another. */
export function stillOpen(at: Open): void {
  if (open?.turn !== at.turn) throw new Error("Unlock the wallet first.");
}

/** Takes a removed wallet's public records off the phone. */
export async function forgetNetworkWallet(walletId: string): Promise<void> {
  await store.setAccounts((await store.getAccounts()).filter((row) => row.id !== walletId));
  await store.setLocal("txNotes", ((await store.getLocal("txNotes")) ?? []).filter((row) => row.accountId !== walletId));
  for (const key of ["history", "tokens", "customTokens"] as const) {
    const all = { ...((await store.getLocal(key)) ?? {}) } as Record<string, never>;
    delete all[walletId];
    await store.setLocal(key, all);
  }
}

/** Making the Starknet keys holds the phone for a second or two, so it is done once, after the wallet is on screen, and then only to sign. */
const PAINT_MS = 350;

async function ensureAccount(id: string, label: string, keyIndex: number) {
  const accounts = await store.getAccounts();
  if (accounts.some((row) => row.id === id && row.keyIndex === keyIndex && row.profile === "pq")) return;
  await new Promise((done) => setTimeout(done, PAINT_MS));
  const address = wallet.vaultAddress((await wallet.keysFor("pq", keyIndex)).ecdsaPublicKey);
  await store.setAccounts([...(await store.getAccounts()).filter((row) => row.id !== id), { id, label, address, profile: "pq", keyIndex, status: "undeployed", verified: false, createdHere: true }]);
}
