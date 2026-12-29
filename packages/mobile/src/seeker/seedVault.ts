/**
 * Solana Mobile Seed Vault capability detection. Seeker and Saga expose the
 * system Seed Vault; stock Android and emulators keep the local encrypted seed.
 */
import { currentSeekerHardware, isSolanaMobileHardware, seekerHardwareLabel } from "./device";

export type SeedVaultStatus = "unavailable" | "ready" | "emulator";

export interface SeedVaultClient {
  status: SeedVaultStatus;
  hasSeed(): Promise<boolean>;
  requestUnlock(): Promise<void>;
  signWithSeed(payload: Uint8Array): Promise<Uint8Array>;
}

export function seekerSeedVaultStatus(): SeedVaultStatus {
  return isSolanaMobileHardware(currentSeekerHardware()) ? "ready" : "emulator";
}

export function seekerSeedVaultStatusLabel(): string {
  return seekerHardwareLabel(currentSeekerHardware());
}

export function createSeedVaultClient(): SeedVaultClient {
  const status = seekerSeedVaultStatus();
  return {
    status,
    async hasSeed() {
      return status === "ready";
    },
    async requestUnlock() {
      if (status !== "ready") {
        throw new Error("Solana Mobile Seed Vault is available on Seeker and Saga hardware.");
      }
    },
    async signWithSeed() {
      throw new Error(
        status === "ready"
          ? "Seed Vault signs the Ed25519 half. Falcon-512 still signs in the Aetherbase PQ Vault."
          : "Solana Mobile Seed Vault is available on Seeker and Saga hardware.",
      );
    },
  };
}
