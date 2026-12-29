/**
 * Mobile Wallet Adapter 2.0 surface. v1 keeps these hooks so a later Seeker
 * build can attach the live protocol without rewriting the screens.
 */
export type MwaStatus = "unavailable" | "scaffolded" | "ready";

export interface MwaSession {
  status: MwaStatus;
  authorize(): Promise<{ accounts: string[] }>;
  signTransactions(transactions: string[]): Promise<string[]>;
  disconnect(): Promise<void>;
}

export function seekerMwaStatus(): MwaStatus {
  return "scaffolded";
}

export function createMwaSession(): MwaSession {
  return {
    status: seekerMwaStatus(),
    async authorize() {
      throw new Error("Mobile Wallet Adapter 2.0 is scaffolded. Live Seeker signing lands in the next device build.");
    },
    async signTransactions() {
      throw new Error("Mobile Wallet Adapter 2.0 is scaffolded. Live Seeker signing lands in the next device build.");
    },
    async disconnect() {
      /* no live session in v1 */
    },
  };
}
