import type { PreparedSpend } from "./submit";
import type { SideNetwork } from "./networks";
import type { NetworkQuote } from "./network-swap";

/** A reviewed transaction on any network but Solana. `send` signs exactly what was reviewed. */
export interface NetworkSpend extends PreparedSpend {
  network: SideNetwork;
  /** Signed with one key. */
  single: boolean;
  send: () => Promise<string>;
  /** Set on a first step: waits for it, then prepares the one that follows. */
  next?: (hash: string) => Promise<NetworkSpend>;
  /** What a first step is for, when it is not the usual "let the swap use this coin". */
  step?: string;
  /** A swap: the exact numbers this transaction was built from. */
  quote?: NetworkQuote;
}

export const isNetworkSpend = (row: PreparedSpend | null): row is NetworkSpend => !!row && "send" in row;

const drops = new Set<() => void>();

/** `drop` runs if the wallet is locked or changed before the transaction is sent. */
export function onDrop(drop: () => void): () => void {
  drops.add(drop);
  return () => { drops.delete(drop); };
}

export function dropNetworkHolds(): void {
  for (const drop of drops) drop();
  drops.clear();
}
