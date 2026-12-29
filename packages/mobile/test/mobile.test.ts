import { describe, expect, it } from "vitest";
import { applyKey, percentOf, shortAddress } from "../src/amount";
import { userFacingCopy } from "../src/copy";
import { decryptSecret, encryptSecret } from "../src/crypto/secret";
import { falconKeygen } from "../src/crypto/falcon";
import { seedFromMnemonic, vaultKeysFromSeed, wipeKeys } from "../src/crypto/keys";
import { buildHolderProof } from "../src/chain/holder";
import { explorerTx, setCluster } from "../src/chain/config";
import { seekerMwaStatus, seekerSeedVaultStatus } from "../src/seeker";
import { memoryStore } from "../src/storage/memory";
import { loadWalletSecret, newWalletId, saveWalletSecret } from "../src/storage/vault";
import { feeMintForSwap, swapNeedsSolHop, USDC_MINT } from "../../extension/src/shared/solana-swap";
import { WSOL } from "../../extension/src/shared/solana-net";
import { HOLDER_TIERS } from "../../relayer/src/tiers";
import "../src/polyfills";

const WORDS = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

describe("amount keypad", () => {
  it("builds a decimal and respects token places", () => {
    let text = "";
    for (const key of ["1", ".", "2", "5"]) text = applyKey(text, key, 2);
    expect(text).toBe("1.25");
    expect(applyKey(text, "9", 2)).toBe("1.25");
    expect(applyKey("1.25", "back", 2)).toBe("1.2");
  });

  it("takes 25/50/75/Max of a raw balance", () => {
    expect(percentOf(1_000_000_000n, 25, 9)).toBe("0.25");
    expect(percentOf(1_000_000_000n, 100, 9)).toBe("1");
  });
});

describe("v0.3.5 fee tiers", () => {
  it("keeps the live holder schedule", () => {
    expect(HOLDER_TIERS.map((tier) => [tier.minShareBps, tier.swapFeeBps, tier.dailySponsored])).toEqual([
      [100, 0, null],
      [50, 0, null],
      [10, 50, null],
      [0, 80, 20],
    ]);
  });

  it("routes a fee-bearing token-to-token swap through SOL", () => {
    expect(swapNeedsSolHop("TokenA111111111111111111111111111111111", "TokenB111111111111111111111111111111111")).toBe(true);
    expect(swapNeedsSolHop(WSOL, USDC_MINT)).toBe(false);
    expect(feeMintForSwap(WSOL, USDC_MINT)?.mint).toBe(WSOL);
  });
});

describe("copy", () => {
  it("never uses the forbidden token-program word in user-facing strings", () => {
    for (const line of userFacingCopy()) {
      expect(line.toLowerCase()).not.toMatch(/\bmint\b/);
    }
  });
});

describe("wallet crypto", () => {
  it("derives the same vault address the extension would", () => {
    const keys = vaultKeysFromSeed(seedFromMnemonic(WORDS), 0);
    expect(keys.address).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    const again = vaultKeysFromSeed(seedFromMnemonic(WORDS), 0);
    expect(again.address).toBe(keys.address);
    const proof = buildHolderProof(keys, 1_700_000_000_000);
    expect(proof.accounts[0]?.identity).toBeTruthy();
    expect(proof.accounts[0]?.signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]+$/);
    wipeKeys(keys);
    wipeKeys(again);
  });

  it("round-trips a password-wrapped secret", async () => {
    const packed = encryptSecret("correct horse", "secret-words");
    expect(decryptSecret("correct horse", packed)).toBe("secret-words");
    expect(() => decryptSecret("wrong horse", packed)).toThrow(/password/);
    const id = newWalletId();
    await saveWalletSecret(memoryStore, id, "correct horse", { mnemonic: WORDS });
    await expect(loadWalletSecret(memoryStore, id, "correct horse")).resolves.toEqual({ mnemonic: WORDS });
  });

  it("Falcon-512 keygen returns the frozen key sizes", () => {
    const pair = falconKeygen(new Uint8Array(48).fill(7));
    expect(pair.publicKey.length).toBe(897);
    expect(pair.secretKey.length).toBe(1281);
  });
});

describe("Seeker scaffolds", () => {
  it("exposes MWA 2.0 and Seed Vault hooks without claiming a live device", () => {
    expect(seekerMwaStatus()).toBe("scaffolded");
    expect(seekerSeedVaultStatus()).toBe("scaffolded");
    expect(shortAddress("9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM")).toBe("9WzD…AWWM");
  });
});

describe("explorer links", () => {
  it("opens a mainnet transaction on Solana Explorer", () => {
    setCluster("mainnet-beta");
    expect(explorerTx("abc")).toBe("https://explorer.solana.com/tx/abc");
    setCluster("devnet");
    expect(explorerTx("abc")).toBe("https://explorer.solana.com/tx/abc?cluster=devnet");
    setCluster("mainnet-beta");
  });
});
