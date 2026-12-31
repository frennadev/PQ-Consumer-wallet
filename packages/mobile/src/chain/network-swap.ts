import type { SideNetwork } from "./networks";

/** A price from X Layer or Starknet, in the shape the swap screen already reads from Jupiter. */
export interface NetworkQuote {
  network: SideNetwork;
  outAmount: string;
  otherAmountThreshold: string;
  /** A fraction: 0.01 is one percent. Null when the network did not say. */
  priceImpactPct: string | null;
  route: string;
  fee: string;
  /** The engine's own quote, handed back to it for the review. */
  ref: unknown;
}
