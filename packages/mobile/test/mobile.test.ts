import { describe, expect, it } from "vitest";
import { applyKey, flipSwapAmount, formatUsd, formatUsdParts, percentOf, shortAddress } from "../src/amount";
import { change24hFor, formatUsdApprox, usdPriceFor } from "../src/price";
import { portfolioDelta } from "../src/chain/overview";
import { COPY, userFacingCopy } from "../src/copy";
import { injectedProvider } from "../src/dapp/inject";
import { knownLogo } from "../src/chain/token-meta";
import { AETHER_MINT } from "../../relayer/src/tiers";
import { USDT_MINT } from "../../extension/src/shared/solana-swap";
import { LOCK_CHOICES, clampAutoLock, minutesLabel } from "../src/lock";
import { rememberRecent, listRecents } from "../src/storage/prefs";
import { listBookmarks, listHistory, rememberVisit, toggleBookmark } from "../src/storage/browser";
import { filterDapps, normalizeDappUrl } from "../src/dapp/catalog";
import { activityDateLabel, activityKind, groupActivityByDate } from "../src/chain/activity";
import { decryptSecret, encryptSecret, LEGACY_ITERATIONS, secretNeedsUpgrade } from "../src/crypto/secret";
import { gcm } from "@noble/ciphers/aes";
import { pbkdf2 } from "@noble/hashes/pbkdf2";
import { sha256 } from "@noble/hashes/sha2";
import { falconKeygen } from "../src/crypto/falcon";
import { seedFromMnemonic, vaultKeysFromSeed, wipeKeys } from "../src/crypto/keys";
import { buildHolderProof, clearHolderFeeCache, holderSwapFeeBps, peekHolderFeeCache } from "../src/chain/holder";
import { sampleChartPrices, tokenChart } from "../src/chain/token-meta";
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

  it("formats a missing or zero balance as $0.00", () => {
    expect(formatUsd(null)).toBe("$0.00");
    expect(formatUsd(undefined)).toBe("$0.00");
    expect(formatUsd(0)).toBe("$0.00");
  });

  it("splits whole dollars from dimmed cents", () => {
    expect(formatUsdParts(1234.5)).toEqual({ whole: "$1,234", frac: ".50" });
  });

  it("keeps the typed amount on flip, or carries a quoted receive amount", () => {
    expect(flipSwapAmount("1.25", undefined, 6)).toBe("1.25");
    expect(flipSwapAmount("1.25", "2500000", 6)).toBe("2.5");
    expect(flipSwapAmount("", "0", 6)).toBe("");
  });
});

describe("usd prices", () => {
  it("prices USDC and USDT at about $1 when a live quote is missing", () => {
    expect(usdPriceFor(USDC_MINT, {})).toBe(1);
    expect(usdPriceFor(USDT_MINT, {})).toBe(1);
    expect(formatUsdApprox("12.5", 6, USDC_MINT, {})).toBe("~$12.50");
  });

  it("computes a 24h portfolio delta from live changes", () => {
    const delta = portfolioDelta(
      { address: "x", exists: true, imported: false, sol: "1000000000", nonce: "0", tokens: [{ mint: "SOL", amount: "1000000000", decimals: 9, symbol: "SOL", name: "Solana" }] },
      { So11111111111111111111111111111111111111112: 110 },
      { So11111111111111111111111111111111111111112: 10 },
    );
    expect(delta?.usd).toBeCloseTo(10);
    expect(delta?.pct).toBeCloseTo(10);
  });

  it("reads SOL 24h change from the same WSOL cache key Home uses", () => {
    const changes = { So11111111111111111111111111111111111111112: -1.25 };
    expect(change24hFor("SOL", changes)).toBe(-1.25);
    expect(change24hFor("So11111111111111111111111111111111111111112", changes)).toBe(-1.25);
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

  it("keeps welcome and unlock copy aligned with the extension", () => {
    expect(COPY.welcomeTitle).toBe("Safe from tomorrow.");
    expect(COPY.unlockPrompt).toMatch(/put it back together/);
    expect(COPY.connectVault).toMatch(/never move money without both of your keys/);
    expect(COPY.vaultMissing).toBe("Hybrid vault");
    expect(COPY.vaultReady).toBe("Hybrid vault ready");
  });
});

describe("token logos and dapp injection", () => {
  it("resolves USDT and $AETHER logos", () => {
    expect(knownLogo("USDT", USDT_MINT)).toMatch(/^https:\/\//);
    expect(knownLogo("$AETHER", AETHER_MINT)).toMatch(/^https:\/\//);
  });

  it("registers Aetherbase with Wallet Standard for Jupiter", () => {
    const script = injectedProvider("11111111111111111111111111111111");
    expect(script).toContain("wallet-standard:app-ready");
    expect(script).toContain("wallet-standard:register-wallet");
    expect(script).toContain("navigator");
    expect(script).toContain("wallets");
    expect(script).toContain("standard:connect");
    expect(script).toContain("standard:disconnect");
    expect(script).toContain("standard:events");
    expect(script).toContain("solana:signTransaction");
    expect(script).toContain("solana:signAllTransactions");
    expect(script).toContain("solana:signAndSendTransaction");
    expect(script).toContain("solana:signMessage");
    expect(script).toContain("solana:mainnet");
    expect(script).toContain("solana:devnet");
    expect(script).toContain("data:image/png;base64,");
    expect(script).toContain("window.aetherbase");
    expect(script).toContain("window.solana");
  });
});

describe("holder fee fallback and token charts", () => {
  it("falls back to the standard 80 bps tier when the relayer lookup hangs", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = ((_url: string, init?: RequestInit) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
        });
      })) as typeof fetch;
    const keys = vaultKeysFromSeed(seedFromMnemonic(WORDS), 0);
    clearHolderFeeCache();
    try {
      await expect(holderSwapFeeBps(keys)).resolves.toMatchObject({ bps: 80, view: null });
    } finally {
      globalThis.fetch = original;
      wipeKeys(keys);
      clearHolderFeeCache();
    }
  }, 12_000);

  it("reuses a holder fee lookup for 60 seconds", async () => {
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return {
        ok: true,
        json: async () => ({
          balance: "0",
          supply: "1",
          decimals: 6,
          tierId: "standard",
          tierName: "Standard",
          tierShort: "Standard · 0.8%",
          statusLine: "Standard",
          nextLine: "Hold more",
          swapFeeBps: 80,
          feeLabel: "Aetherbase fee 0.8%",
          dailySponsored: 20,
          sponsoredToday: 0,
          sponsoredRemaining: 20,
          remainingLine: null,
        }),
      } as Response;
    }) as typeof fetch;
    const keys = vaultKeysFromSeed(seedFromMnemonic(WORDS), 0);
    clearHolderFeeCache();
    try {
      await expect(holderSwapFeeBps(keys)).resolves.toMatchObject({ bps: 80 });
      await expect(holderSwapFeeBps(keys)).resolves.toMatchObject({ bps: 80 });
      expect(calls).toBe(1);
      expect(peekHolderFeeCache(keys)?.bps).toBe(80);
    } finally {
      globalThis.fetch = original;
      wipeKeys(keys);
      clearHolderFeeCache();
    }
  });

  it("samples a CoinGecko-style price series", () => {
    expect(sampleChartPrices([1, 2, 3, 4, 5], 3)).toEqual([1, 3, 5]);
  });

  it("loads a public SOL chart without an API key", async () => {
    const rows = await tokenChart("So11111111111111111111111111111111111111112");
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.every((n) => n > 0)).toBe(true);
  }, 20_000);
});

describe("auto-lock and recents", () => {
  it("uses the same idle choices as the extension", () => {
    expect([...LOCK_CHOICES]).toEqual([1, 5, 15, 30, 60, 120, 240]);
    expect(clampAutoLock(15)).toBe(15);
    expect(minutesLabel(60)).toBe("1 hour");
  });

  it("keeps the last recipients for a wallet", async () => {
    const store = memoryStore;
    await rememberRecent(store, "w1", "Addr111111111111111111111111111111111");
    await rememberRecent(store, "w1", "Addr222222222222222222222222222222222");
    const rows = await listRecents(store, "w1");
    expect(rows[0]?.address).toBe("Addr222222222222222222222222222222222");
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
    const packed = await encryptSecret("correct horse", "secret-words");
    expect(JSON.parse(packed).v).toBe(2);
    await expect(decryptSecret("correct horse", packed)).resolves.toBe("secret-words");
    await expect(decryptSecret("wrong horse", packed)).rejects.toThrow(/password/);
    const id = newWalletId();
    await saveWalletSecret(memoryStore, id, "correct horse", { mnemonic: WORDS });
    await expect(loadWalletSecret(memoryStore, id, "correct horse")).resolves.toEqual({ mnemonic: WORDS });
  });

  it("still opens a v1 120k wrap and upgrades it on the next load", async () => {
    const password = "correct horse";
    const salt = new Uint8Array(16).fill(3);
    const iv = new Uint8Array(12).fill(5);
    const key = pbkdf2(sha256, password, salt, { c: LEGACY_ITERATIONS, dkLen: 32 });
    const cipher = gcm(key, iv).encrypt(new TextEncoder().encode(JSON.stringify({ mnemonic: WORDS })));
    const toB64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
    const packed = JSON.stringify({ v: 1, salt: toB64(salt), iv: toB64(iv), data: toB64(cipher) });
    expect(secretNeedsUpgrade(packed)).toBe(true);
    await expect(decryptSecret(password, packed)).resolves.toBe(JSON.stringify({ mnemonic: WORDS }));
    const id = newWalletId();
    await memoryStore.set(`aether.secret.${id}`, packed);
    await expect(loadWalletSecret(memoryStore, id, password)).resolves.toEqual({ mnemonic: WORDS });
    const upgraded = await memoryStore.get(`aether.secret.${id}`);
    expect(upgraded).toBeTruthy();
    expect(secretNeedsUpgrade(upgraded!)).toBe(false);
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

describe("explore hub, bookmarks, and activity grouping", () => {
  it("normalizes dApp URLs and filters curated cards", () => {
    expect(normalizeDappUrl("jup.ag")).toBe("https://jup.ag/");
    expect(normalizeDappUrl("https://raydium.io")).toBe("https://raydium.io/");
    expect(normalizeDappUrl("jupiter")).toBeNull();
    expect(filterDapps("jup", "DeFi").map((row) => row.name)).toEqual(["Jupiter"]);
    expect(filterDapps("", "NFTs").map((row) => row.name)).toEqual(["Magic Eden", "Tensor"]);
  });

  it("stores bookmarks and recent dApp visits", async () => {
    memoryStore.clear();
    await toggleBookmark(memoryStore, { url: "https://jup.ag/", title: "Jupiter" });
    await rememberVisit(memoryStore, { url: "https://jup.ag/", title: "Jupiter" });
    await rememberVisit(memoryStore, { url: "https://solscan.io/", title: "Solscan" });
    expect((await listBookmarks(memoryStore))[0]?.title).toBe("Jupiter");
    expect((await listHistory(memoryStore)).map((row) => row.title)).toEqual(["Solscan", "Jupiter"]);
    await toggleBookmark(memoryStore, { url: "https://jup.ag/", title: "Jupiter" });
    expect(await listBookmarks(memoryStore)).toEqual([]);
  });

  it("groups activity under Today and Yesterday", () => {
    const now = new Date(2026, 11, 29, 18, 0, 0).getTime();
    expect(activityDateLabel(now, now)).toBe("Today");
    expect(activityDateLabel(now - 86_400_000, now)).toBe("Yesterday");
    const groups = groupActivityByDate(
      [
        { signature: "a", slot: 1, time: now, status: "confirmed", title: "Sent 1 SOL", detail: "To Abc", programs: [] },
        { signature: "b", slot: 2, time: now - 86_400_000, status: "confirmed", title: "Received 2 SOL", detail: "From Def", programs: [] },
      ],
      now,
    );
    expect(groups.map((row) => row.label)).toEqual(["Today", "Yesterday"]);
    expect(activityKind(groups[0]!.rows[0]!)).toBe("sent");
    expect(activityKind(groups[1]!.rows[0]!)).toBe("received");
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
