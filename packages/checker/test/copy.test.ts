import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  COPY, STORE_URL, VAULT_PROGRAM_ID, agePhrase, historyBody, holdingsNotes,
  isSolanaAddress, nightOf, relayerOrigin, resultUrl, viewModel,
} from "../app.js";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const NOW = Date.UTC(2026, 11, 17);
const FIRST = new Date(Date.UTC(2024, 8, 17)).toISOString();

function report(over: Record<string, unknown> = {}) {
  return {
    address: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
    publicKey: { onChain: true, note: "Your address is your public key." },
    history: { firstSeen: FIRST, signature: "sig", scanned: 4, capped: false, cap: 10_000 },
    balances: {
      sol: { lamports: "2500000000", uiAmount: "2.5", usd: 250 },
      tokens: [{
        mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
        program: "spl",
        amount: "1000000",
        decimals: 6,
        uiAmount: "1",
        symbol: "USDC",
        usd: 1,
      }, {
        mint: "SoMeMintWithoutAPrice111111111111111111111",
        program: "token-2022",
        amount: "5",
        decimals: 0,
        uiAmount: "5",
        symbol: null,
        usd: null,
      }],
      usdTotal: 251,
      unpriced: 1,
      tokensOmitted: 0,
      prices: "ok",
    },
    isVault: false,
    programId: VAULT_PROGRAM_ID,
    ...over,
  };
}

describe("checker copy", () => {
  it("states the age, the key, and the vault without grading the address", () => {
    expect(agePhrase(FIRST, NOW)).toBe("public for 2 years, 3 months");
    expect(agePhrase(new Date(NOW).toISOString(), NOW)).toBe("public since today");
    expect(agePhrase(new Date(NOW - 86_400_000).toISOString(), NOW)).toBe("public for 1 day");
    expect(historyBody({ firstSeen: null, signature: null, scanned: 0, capped: false, cap: 10_000 }, NOW))
      .toBe("No on-chain transaction yet. The key becomes public the first time it is shared or used.");
    expect(historyBody({ firstSeen: FIRST, signature: "sig", scanned: 4, capped: false, cap: 10_000 }, NOW))
      .toBe("First on-chain transaction: 17 September 2024. Public for 2 years, 3 months.");
    expect(historyBody({ firstSeen: FIRST, signature: "sig", scanned: 10_000, capped: true, cap: 10_000 }, NOW))
      .toBe("More than 10,000 transactions. The oldest one this check reached is 17 September 2024, so the key has been public for at least 2 years, 3 months.");

    const plain = viewModel(report(), NOW);
    expect(plain.publicKeyBody).toContain("Your address is your public key.");
    expect(plain.vaultBody).toContain("An Ed25519 signature is enough to move what sits here.");
    expect(plain.lights).toBe("one");
    expect(plain.hero).toBe("251.00");
    expect(plain.heroUnit).toBe("USD");
    expect(plain.notes).toEqual(["1 token has no price, so it is not in the total."]);
    expect(plain.cta).toBe(COPY.cta);
    expect(plain.protect).toContain("Falcon-512");
    expect(plain.protect).toContain("The network fee is paid by Aetherbase.");

    const vault = viewModel(report({ isVault: true }), NOW);
    expect(vault.vaultBody).toBe("This address is an Aetherbase vault. Moving these funds already needs a Falcon-512 signature too.");
    expect(vault.lights).toBe("two");
    expect(vault.showProgram).toBe(true);

    const down = viewModel(report({
      balances: {
        sol: { lamports: "1", uiAmount: "0.000000001", usd: null },
        tokens: [],
        usdTotal: null,
        unpriced: 0,
        tokensOmitted: 3,
        prices: "unavailable",
      },
    }), NOW);
    expect(down.heroUnit).toBe("SOL");
    expect(down.total).toBeNull();
    expect(holdingsNotes(down && report({
      balances: {
        sol: { lamports: "1", uiAmount: "0.000000001", usd: null },
        tokens: [],
        usdTotal: null,
        unpriced: 0,
        tokensOmitted: 3,
        prices: "unavailable",
      },
    }).balances)).toEqual([
      "Dollar prices are unavailable right now. Amounts are listed without a total.",
      "3 more token accounts have a balance and are not listed or priced.",
    ]);
  });

  it("builds a shareable link and only calls the public relayer in production", () => {
    expect(isSolanaAddress("9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM")).toBe(true);
    expect(isSolanaAddress("nope")).toBe(false);
    expect(resultUrl("https://checker.example", "/checker/", "Addr")).toBe("https://checker.example/checker/?address=Addr");
    expect(relayerOrigin({ hostname: "checker.example", href: "https://checker.example/?api=http://127.0.0.1:9" }))
      .toBe("https://aether-relayer.onrender.com");
    expect(relayerOrigin({ hostname: "127.0.0.1", href: "http://127.0.0.1:8000/?api=http://127.0.0.1:10000" }))
      .toBe("http://127.0.0.1:10000");
    expect(nightOf("same")).toEqual(nightOf("same"));
    expect(STORE_URL).toContain("fpdpncdcckpddippjlpgdiefoojmfchf");
  });

  it("keeps the forbidden phrases out of the page", () => {
    const files = ["index.html", "app.js", "app.css"].map((name) => readFileSync(join(root, name), "utf8")).join("\n");
    expect(files).not.toMatch(/\u2014/);
    expect(files).not.toMatch(/\bnot exposed\b/i);
    expect(files).not.toMatch(/\bsafe\b/i);
    expect(files).not.toMatch(/\btreasury\b/i);
    expect(files).not.toMatch(/\bpayout/i);
    expect(files).toContain("Protect it in Aetherbase");
    expect(files).toContain(VAULT_PROGRAM_ID);
    expect(files).toContain('property="og:image"');
    expect(files).toContain('name="twitter:card"');
  });
});
