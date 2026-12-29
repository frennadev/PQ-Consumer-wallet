/**
 * Solana Mobile Seed Vault surface. The Seed Vault holds the seed on Seeker
 * hardware. v1 stores the encrypted seed locally and leaves these hooks ready.
 */
export type SeedVaultStatus = "unavailable" | "scaffolded" | "ready";

export interface SeedVaultClient {
  status: SeedVaultStatus;
  hasSeed(): Promise<boolean>;
  requestUnlock(): Promise<void>;
  signWithSeed(payload: Uint8Array): Promise<Uint8Array>;
}

export function seekerSeedVaultStatus(): SeedVaultStatus {
  return "scaffolded";
}

export function createSeedVaultClient(): SeedVaultClient {
  return {
    status: seekerSeedVaultStatus(),
    async hasSeed() {
      return false;
    },
    async requestUnlock() {
      throw new Error("Solana Mobile Seed Vault is scaffolded. Live Seeker signing lands in the next device build.");
    },
    async signWithSeed() {
      throw new Error("Solana Mobile Seed Vault is scaffolded. Live Seeker signing lands in the next device build.");
    },
  };
}
