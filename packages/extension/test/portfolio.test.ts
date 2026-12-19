import { describe, expect, it } from "vitest";
import {
  chainMainnetUsd, chainPillDetail, combinePortfolio, filterPortfolioAssets, holdingUsdLabel, isZeroRaw, portfolioWaiting, solanaHoldings, sortPortfolioAssets, starknetHoldings, tokenUsd, totalCaption, unpricedHoldingCount, visibleAssets,
  type ChainSnapshot, type PortfolioAsset,
} from "../src/shared/portfolio.js";
import { homepagePriceMints, priceMintBatches, SOLANA_PRICE_BATCH } from "../src/shared/solana-prices.js";

const WSOL = "So11111111111111111111111111111111111111112";
const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const ETH = "0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

function asset(over: Partial<PortfolioAsset> & Pick<PortfolioAsset, "id" | "chain" | "symbol">): PortfolioAsset {
  return {
    raw: "1",
    decimals: 9,
    usd: null,
    native: false,
    address: over.id,
    ...over,
  };
}

function chain(over: Partial<ChainSnapshot> & Pick<ChainSnapshot, "chain">): ChainSnapshot {
  return {
    network: "mainnet",
    phase: "ready",
    prices: "ready",
    assets: [],
    ...over,
  };
}

describe("combined Solana + Starknet USD total", () => {
  it("adds both mainnet chains", () => {
    const totals = combinePortfolio(
      chain({
        chain: "solana",
        assets: [
          asset({ id: "sol", chain: "solana", symbol: "SOL", usd: 150 }),
          asset({ id: "usdc", chain: "solana", symbol: "USDC", usd: 25.5 }),
        ],
      }),
      chain({
        chain: "starknet",
        assets: [
          asset({ id: "strk", chain: "starknet", symbol: "STRK", usd: 40 }),
          asset({ id: "eth", chain: "starknet", symbol: "ETH", usd: 10.25 }),
        ],
      }),
    );
    expect(totals.solanaUsd).toBe(175.5);
    expect(totals.starknetUsd).toBe(50.25);
    expect(totals.totalUsd).toBe(225.75);
    expect(totals.partial).toBe(false);
  });

  it("prices a raw balance into dollars", () => {
    expect(tokenUsd("2000000000", 9, 100)).toBe(200);
    expect(tokenUsd("0", 9, 100)).toBe(0);
    expect(tokenUsd("1", 18, 2)).toBeCloseTo(2e-18);
    expect(tokenUsd("5", 9, 0)).toBeNull();
    expect(tokenUsd("5", 9, -1)).toBeNull();
    expect(tokenUsd("nope", 9, 1)).toBeNull();
  });

  it("builds both chains from holdings and sums them", () => {
    const solana = chain({
      chain: "solana",
      assets: solanaHoldings({
        lamports: "1500000000",
        tokens: [{ mint: USDC, symbol: "USDC", amount: "25000000", decimals: 6 }],
        prices: { [WSOL]: 100, [USDC]: 1 },
        network: "mainnet",
        wsol: WSOL,
      }),
    });
    const starknet = chain({
      chain: "starknet",
      assets: starknetHoldings({
        strk: (2n * 10n ** 18n).toString(),
        eth: (1n * 10n ** 17n).toString(),
        strkAddress: STRK,
        ethAddress: ETH,
        prices: { STRK: 0.5, ETH: 3000 },
        network: "mainnet",
        others: [{ token: "0xabc", symbol: "ABC", balance: (4n * 10n ** 18n).toString(), decimals: 18, usd: 1.25 }],
      }),
    });
    const totals = combinePortfolio(solana, starknet);
    // 1.5 SOL * $100 + 25 USDC + 2 STRK * $0.50 + 0.1 ETH * $3000 + 4 ABC * $1.25
    expect(totals.solanaUsd).toBeCloseTo(175);
    expect(totals.starknetUsd).toBeCloseTo(306);
    expect(totals.totalUsd).toBeCloseTo(481);
  });
});

describe("unified asset list sorting and filters", () => {
  const rows = [
    asset({ id: "sol", chain: "solana", symbol: "SOL", raw: "0", native: true, usd: 0 }),
    asset({ id: "usdc", chain: "solana", symbol: "USDC", raw: "5000000", decimals: 6, usd: 5, address: USDC }),
    asset({ id: "strk", chain: "starknet", symbol: "STRK", raw: "1000", native: true, usd: 20 }),
    asset({ id: "eth", chain: "starknet", symbol: "ETH", raw: "0", native: true, usd: 0 }),
    asset({ id: "empty", chain: "solana", symbol: "BONK", raw: "0", usd: 0 }),
    asset({ id: "dust", chain: "solana", symbol: "JUP", raw: "10", usd: null }),
  ];

  it("sorts by USD descending and parks zero native tokens after balances", () => {
    expect(sortPortfolioAssets(rows).map((row) => row.symbol)).toEqual(["STRK", "USDC", "JUP", "SOL", "ETH", "BONK"]);
  });

  it("filters All, Solana, and Starknet without dropping zero native tokens on that chain", () => {
    const solana = chain({ chain: "solana", assets: rows.filter((row) => row.chain === "solana") });
    const starknet = chain({ chain: "starknet", assets: rows.filter((row) => row.chain === "starknet") });
    expect(visibleAssets(solana, starknet, "all").map((row) => row.symbol)).toEqual(["STRK", "USDC", "JUP", "SOL", "ETH", "BONK"]);
    expect(filterPortfolioAssets(visibleAssets(solana, starknet, "all"), "solana").every((row) => row.chain === "solana")).toBe(true);
    expect(visibleAssets(solana, starknet, "solana").map((row) => row.symbol)).toEqual(["USDC", "JUP", "SOL", "BONK"]);
    expect(visibleAssets(solana, starknet, "starknet").map((row) => row.symbol)).toEqual(["STRK", "ETH"]);
    expect(isZeroRaw("0")).toBe(true);
    expect(visibleAssets(solana, starknet, "solana").some((row) => row.symbol === "SOL" && isZeroRaw(row.raw))).toBe(true);
  });

  it("keeps a zero SOL row even when the vault is empty", () => {
    const assets = solanaHoldings({ lamports: "0", tokens: [], prices: { [WSOL]: 150 }, network: "mainnet", wsol: WSOL });
    expect(assets.map((row) => row.symbol)).toEqual(["SOL"]);
    expect(assets[0]?.usd).toBe(0);
  });
});

describe("partial loading and a single-chain RPC failure", () => {
  const solanaReady = chain({
    chain: "solana",
    assets: [asset({ id: "sol", chain: "solana", symbol: "SOL", usd: 80, raw: "1000000000", native: true })],
  });
  const starknetReady = chain({
    chain: "starknet",
    assets: [asset({ id: "strk", chain: "starknet", symbol: "STRK", usd: 20, raw: "1", native: true })],
  });

  it("shows the chain that loaded and does not treat the other as zero", () => {
    const waiting = combinePortfolio(solanaReady, chain({ chain: "starknet", phase: "loading", prices: "loading" }));
    expect(waiting.totalUsd).toBe(80);
    expect(waiting.starknetUsd).toBeNull();
    expect(waiting.partial).toBe(true);
    expect(totalCaption(waiting)).toBe("One network is still loading.");
    expect(chainPillDetail(waiting.starknet, waiting.starknetUsd)).toBe("loading");

    const neither = combinePortfolio(
      chain({ chain: "solana", phase: "loading", prices: "loading" }),
      chain({ chain: "starknet", phase: "loading", prices: "loading" }),
    );
    expect(neither.totalUsd).toBeNull();
    expect(neither.partial).toBe(true);
  });

  it("keeps the healthy chain when the other RPC fails", () => {
    const failed = chain({
      chain: "starknet",
      phase: "error",
      prices: "unavailable",
      assets: [asset({ id: "strk", chain: "starknet", symbol: "STRK", usd: 999 })],
    });
    const totals = combinePortfolio(solanaReady, failed);
    expect(totals.totalUsd).toBe(80);
    expect(totals.starknetUsd).toBeNull();
    expect(chainMainnetUsd(failed)).toBeNull();
    expect(totals.partial).toBe(true);
    expect(totalCaption(totals)).toBe("Starknet couldn't be reached. Showing the Solana balance.");
    expect(visibleAssets(solanaReady, failed, "all").map((row) => row.symbol)).toEqual(["SOL"]);
    expect(chainPillDetail(failed, null)).toBe("error");
    expect(portfolioWaiting(totals)).toBe(false);
  });

  it("does not leave the homepage on a spinner when both networks fail", () => {
    const totals = combinePortfolio(
      chain({ chain: "solana", phase: "error", prices: "unavailable", assets: [asset({ id: "sol", chain: "solana", symbol: "SOL", usd: 10 })] }),
      chain({ chain: "starknet", phase: "error", prices: "unavailable", assets: [asset({ id: "strk", chain: "starknet", symbol: "STRK", usd: 10 })] }),
    );
    expect(totals.totalUsd).toBeNull();
    expect(totals.partial).toBe(true);
    expect(portfolioWaiting(totals)).toBe(false);
    expect(totalCaption(totals)).toBe("Solana and Starknet couldn't be reached.");
    expect(visibleAssets(totals.solana, totals.starknet, "all")).toEqual([]);
  });

  it("still lists Solana when Starknet prices are missing", () => {
    const totals = combinePortfolio(solanaReady, { ...starknetReady, prices: "unavailable" });
    expect(totals.totalUsd).toBe(80);
    expect(totals.starknetUsd).toBeNull();
    expect(totals.partial).toBe(true);
    expect(visibleAssets(solanaReady, { ...starknetReady, prices: "unavailable" }, "all").map((row) => row.chain)).toEqual(["solana", "starknet"]);
    expect(totalCaption(totals)).toBe("Starknet dollar prices are unavailable.");
  });

  it("marks a chain that is still refreshing its extra tokens as partial without dropping the dollars already read", () => {
    const totals = combinePortfolio(solanaReady, { ...starknetReady, updating: true });
    expect(totals.totalUsd).toBe(100);
    expect(totals.partial).toBe(true);
  });
});

describe("testnet and Edgenet stay out of the mainnet USD total", () => {
  it("drops Edgenet SOL and Sepolia STRK even when a caller attached a dollar figure", () => {
    const edgenet = chain({
      chain: "solana",
      network: "testnet",
      assets: solanaHoldings({
        lamports: "5000000000",
        tokens: [{ mint: USDC, symbol: "USDC", amount: "1000000", decimals: 6 }],
        prices: { [WSOL]: 100, [USDC]: 1 },
        network: "testnet",
        wsol: WSOL,
      }),
    });
    const sepolia = chain({
      chain: "starknet",
      network: "testnet",
      assets: starknetHoldings({
        strk: (10n * 10n ** 18n).toString(),
        eth: "0",
        strkAddress: STRK,
        ethAddress: ETH,
        prices: { STRK: 2, ETH: 3000 },
        network: "testnet",
      }),
    });
    expect(edgenet.assets.every((row) => row.usd == null)).toBe(true);
    expect(sepolia.assets.every((row) => row.usd == null)).toBe(true);
    const totals = combinePortfolio(edgenet, sepolia);
    expect(totals.totalUsd).toBeNull();
    expect(totals.solanaUsd).toBeNull();
    expect(totals.starknetUsd).toBeNull();
    expect(totals.partial).toBe(false);
    expect(totalCaption(totals)).toBe("Testnet balances stay off the mainnet total.");
    expect(chainPillDetail(edgenet, null)).toBe("testnet");
    const shown = visibleAssets(
      { ...edgenet, assets: edgenet.assets.map((row) => ({ ...row, usd: 999 })) },
      sepolia,
      "all",
    );
    expect(shown.every((row) => row.usd == null)).toBe(true);
    expect(shown.map((row) => row.symbol)).toEqual(["SOL", "STRK", "USDC", "ETH"]);
  });

  it("counts only the mainnet chain when the other network is a testnet", () => {
    const mainnetSol = chain({
      chain: "solana",
      assets: [asset({ id: "sol", chain: "solana", symbol: "SOL", usd: 42, raw: "1", native: true })],
    });
    const sepolia = chain({
      chain: "starknet",
      network: "testnet",
      assets: [asset({ id: "strk", chain: "starknet", symbol: "STRK", usd: 80, raw: "1", native: true })],
    });
    const totals = combinePortfolio(mainnetSol, sepolia);
    expect(totals.totalUsd).toBe(42);
    expect(totals.starknetUsd).toBeNull();
    expect(totals.partial).toBe(false);
    expect(totalCaption(totals)).toBe("Starknet testnet is not included in this total.");
    expect(visibleAssets(mainnetSol, sepolia, "starknet").every((row) => row.usd == null)).toBe(true);
  });

  it("leaves an unverified airdrop out of the Starknet list and the total", () => {
    const rows = starknetHoldings({
      strk: "0",
      eth: "0",
      strkAddress: STRK,
      ethAddress: ETH,
      prices: { STRK: 1, ETH: 1 },
      network: "mainnet",
      others: [
        { token: "0xspam", symbol: "SPAM", balance: "1000", decimals: 18, usd: 999, verified: false },
        { token: "0xmine", symbol: "MINE", balance: (2n * 10n ** 18n).toString(), decimals: 18, usd: 3, verified: false, watched: true },
        { token: "0xok", symbol: "OK", balance: (1n * 10n ** 18n).toString(), decimals: 18, usd: 4 },
      ],
    });
    expect(rows.map((row) => row.symbol)).toEqual(["STRK", "ETH", "MINE", "OK"]);
    expect(rows.find((row) => row.symbol === "MINE")?.usd).toBeNull();
    expect(rows.find((row) => row.symbol === "OK")?.usd).toBe(4);
  });
});

describe("homepage prices beyond eight mints", () => {
  const mintAt = (index: number) => {
    const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZ";
    const tag = `${alphabet[index % alphabet.length]}${alphabet[Math.floor(index / alphabet.length) % alphabet.length]}`;
    return `TokenMint${tag}AAAAAAAAAAAAAAAAAAAAAAAAAAAAA`.slice(0, 44);
  };

  it("asks for every held mint and prices them into the unified total", () => {
    const tokens = Array.from({ length: 12 }, (_, index) => ({
      mint: mintAt(index),
      symbol: `T${index}`,
      amount: "1000000",
      decimals: 6,
    }));
    const mints = homepagePriceMints(WSOL, tokens);
    expect(mints).toHaveLength(13);
    expect(mints[0]).toBe(WSOL);
    expect(priceMintBatches(mints, SOLANA_PRICE_BATCH)).toHaveLength(1);

    const many = Array.from({ length: 30 }, (_, index) => mintAt(index + 20));
    const batches = priceMintBatches([WSOL, ...many]);
    expect(batches.length).toBeGreaterThan(1);
    expect(batches.flat()).toHaveLength(31);
    expect(batches.every((batch) => batch.length <= SOLANA_PRICE_BATCH)).toBe(true);

    const prices: Record<string, number> = { [WSOL]: 100 };
    for (const token of tokens) prices[token.mint] = 2;
    const assets = solanaHoldings({
      lamports: "1000000000",
      tokens,
      prices,
      network: "mainnet",
      wsol: WSOL,
    });
    expect(assets.filter((row) => row.usd != null)).toHaveLength(13);
    const totals = combinePortfolio(
      chain({ chain: "solana", assets }),
      chain({
        chain: "starknet",
        assets: [asset({ id: "strk", chain: "starknet", symbol: "STRK", usd: 10, raw: "1", native: true })],
      }),
    );
    // 1 SOL * $100 + 12 tokens * 1.0 * $2 + $10 STRK
    expect(totals.solanaUsd).toBeCloseTo(124);
    expect(totals.totalUsd).toBeCloseTo(134);
    expect(unpricedHoldingCount(totals)).toBe(0);
    expect(totalCaption(totals)).toBeNull();
  });

  it("keeps an unpriced holding visible and captions the total", () => {
    const priced = mintAt(1);
    const missing = mintAt(2);
    const assets = solanaHoldings({
      lamports: "1000000000",
      tokens: [
        { mint: priced, symbol: "YES", amount: "2000000", decimals: 6 },
        { mint: missing, symbol: "NOPE", amount: "5000000", decimals: 6 },
      ],
      prices: { [WSOL]: 50, [priced]: 3 },
      network: "mainnet",
      wsol: WSOL,
    });
    const solana = chain({ chain: "solana", assets });
    const starknet = chain({
      chain: "starknet",
      assets: [asset({ id: "strk", chain: "starknet", symbol: "STRK", usd: 5, raw: "1", native: true })],
    });
    const totals = combinePortfolio(solana, starknet);
    expect(assets.find((row) => row.symbol === "NOPE")?.usd).toBeNull();
    expect(holdingUsdLabel(assets.find((row) => row.symbol === "NOPE")!, solana)).toBe("Unpriced");
    expect(visibleAssets(solana, starknet, "all").some((row) => row.symbol === "NOPE")).toBe(true);
    expect(unpricedHoldingCount(totals)).toBe(1);
    expect(totalCaption(totals)).toBe("Excludes 1 unpriced token");
    expect(totals.solanaUsd).toBeCloseTo(56);
    expect(totals.totalUsd).toBeCloseTo(61);
  });
});
