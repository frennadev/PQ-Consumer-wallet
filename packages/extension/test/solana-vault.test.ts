import { describe, expect, it } from "vitest";
import { bytesToHex } from "@noble/hashes/utils";
import { SOLANA_SPEND } from "../src/shared/signing-policy.js";
import { SOLANA_PROGRAM_ID, DEFAULT_SOLANA_CLUSTER, solanaClusterOf } from "../src/shared/solana-net.js";
import { associatedTokenAddress, b58decode, b58encode, findVaultPda, isVaultDomain, SIGN_DOMAIN, solTransferAction, spendMessage } from "../src/shared/solana-vault.js";

describe("Solana vault codec", () => {
  it("derives the frozen program address for a fixed identity", () => {
    const found = findVaultPda(new Uint8Array(32).fill(1));
    expect(found.bump).toBe(254);
    expect(bytesToHex(found.address)).toBe("1eac5477b3b9501d79991099388d2d075c3bcadc7c3b98e0b566f1cfd56d1377");
  });

  it("binds a spend to the vault domain, so an Ed25519 signature alone is not a spend", () => {
    const action = solTransferAction(new Uint8Array(32).fill(2), 5n);
    const message = spendMessage(new Uint8Array(32).fill(3), 1, 1n, 0n, action);
    expect(new TextDecoder().decode(message.subarray(0, SIGN_DOMAIN.length))).toBe(SIGN_DOMAIN);
    expect(isVaultDomain(message)).toBe(true);
    expect(SOLANA_SPEND).toBe("hybrid-vault");
  });

  it("derives the USDC token account the same way as Solana", () => {
    const ata = associatedTokenAddress(new Uint8Array(32).fill(1), b58decode("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"));
    expect(b58encode(ata)).toBe("Gs6NxmndAL3PULGZeYUHCknpMdDVbL46eFCBh856p5z6");
  });

  it("decodes the system address as 32 zero bytes and round-trips a leading zero", () => {
    const system = b58decode("11111111111111111111111111111111");
    expect(system.length).toBe(32);
    expect(Array.from(system).every((b) => b === 0)).toBe(true);
    const raw = new Uint8Array(32);
    raw[1] = 9;
    expect(Array.from(b58decode(b58encode(raw)))).toEqual(Array.from(raw));
  });

  it("defaults to Solana mainnet and keeps the program id", () => {
    expect(DEFAULT_SOLANA_CLUSTER).toBe("mainnet-beta");
    expect(solanaClusterOf(undefined)).toBe("mainnet-beta");
    expect(solanaClusterOf("devnet")).toBe("devnet");
    expect(SOLANA_PROGRAM_ID).toBe("9jt4q4X3mqF7tF9sWzDwJh72kX1yQ8Bn39NTycZJ3rhk");
  });
});
