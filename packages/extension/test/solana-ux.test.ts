import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PURSE_RENT, VAULT_RENT, b58decode, spendableVaultSol, splTransferAction } from "../src/shared/solana-vault.js";
import { jupiterQuotePath } from "../src/shared/solana-swap.js";
import { WSOL } from "../src/shared/solana-net.js";
import {
  ACCOUNT_RENT_LAMPORTS, POPULAR_MINTS, TOKEN_ACCOUNT_RENT_LAMPORTS, USDT_MINT, accountKind, activityTitle, bundledSymbolsIn, bundledTokenLogo, canCloseTokenAccount, canSwapToken, classifyRecipient, filterSwapPicker, formatImpact, formatToken, heldAmount, historyForToken, isExpiredSpend, isOffCurve, maxUsdText, parseDecimal, parseSwapTokenAddress, popularMints, priceImpactLevel, quoteFresh, quoteMatchesSpend, receiveMintChoices, recentTokenSymbols, registryOwner, routeLabel, sendGate, slippageBpsOf, snsNameAccount, solscanToken, spendableLamports, submitWithFreshSignature, swapActivityText, swapPickerCatalog, swapPickerChips, swapPickerHoldings, swapQuoteCopy, swapShortMessage, swapTokenVerified, tokenActivity, usdToRaw, vaultKeepLine,
} from "../src/shared/solana-ux.js";

const BONFIDA = "Crf8hzfthWGbGbLTVCiqRqV5MVnbpHB1L9KQMd6gsinb";
const TOLY = "FX1APjKbFu6M8GKb3dGXcZLXjxX4fGaYwvHqb5Vaee8q";
const FEE_PAYER = "D5661mMz9jxv93g22qDXLiELeCkf57EdgXfyYM2QaGpG";
const SELF = "9rp9vF3SVs52D7QRHoPi9nWdbWfRkRa8N3oXcMQYGxXn";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

const base = {
  resolved: null,
  domainMissing: false,
  self: SELF,
  check: null,
  recents: [] as string[],
  amount: null,
  amountInvalid: false,
  spendable: 1_000_000_000n,
  symbol: "SOL",
  sol: true,
  decimals: 9,
};

describe("solana send and quote decisions", () => {
  it("derives the bonfida.sol and toly.sol name accounts", () => {
    expect(snsNameAccount("bonfida")).toBe(BONFIDA);
    expect(snsNameAccount("toly")).toBe(TOLY);
    const owner = new Uint8Array(96);
    owner.set(b58decode(FEE_PAYER), 32);
    expect(registryOwner(owner)).toBe(FEE_PAYER);
    expect(registryOwner(new Uint8Array(96))).toBeNull();
  });

  it("classifies addresses, names, and bad input", () => {
    expect(classifyRecipient("")).toEqual({ kind: "empty" });
    expect(classifyRecipient("bonfida.sol")).toEqual({ kind: "domain", domain: "bonfida" });
    expect(classifyRecipient("dex.bonfida.sol")).toEqual({ kind: "invalid", reason: "subdomain" });
    expect(classifyRecipient("not an address")).toEqual({ kind: "invalid", reason: "address" });
    expect(classifyRecipient(FEE_PAYER)).toEqual({ kind: "address", address: FEE_PAYER });
    expect(isOffCurve(BONFIDA)).toBe(true);
    expect(isOffCurve(FEE_PAYER)).toBe(false);
  });

  it("tells a mint, a program, and a token account apart", () => {
    expect(accountKind(null)).toBe("empty");
    expect(accountKind({ executable: true, owner: "11111111111111111111111111111111", dataLength: 0 })).toBe("program");
    expect(accountKind({ executable: false, owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", dataLength: 82 })).toBe("mint");
    expect(accountKind({ executable: false, owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", dataLength: 165 })).toBe("token");
    expect(accountKind({ executable: false, owner: "11111111111111111111111111111111", dataLength: 0 })).toBe("wallet");
  });

  it("names an empty SOL swap plainly, and keeps the rent reserve wording when SOL is there", () => {
    expect(swapShortMessage("SOL", 0n, "SOL")).toBe("No SOL balance to swap.");
    expect(swapShortMessage("SOL", 1_000_000n, "SOL")).toBe("Not enough SOL. Keep a little in the vault for network rent.");
    expect(swapShortMessage(USDC, 0n, "USDC")).toBe("Not enough USDC for this swap.");
  });

  it("leaves the vault rent reserve and hides dust", () => {
    expect(spendableLamports(BigInt(VAULT_RENT) + 10_000_000n)).toBe(10_000_000n);
    expect(spendableLamports(BigInt(VAULT_RENT))).toBe(0n);
    expect(spendableVaultSol(BigInt(VAULT_RENT), 5_000_000n)).toBe(5_000_000n - BigInt(PURSE_RENT));
    expect(spendableVaultSol(BigInt(VAULT_RENT), BigInt(PURSE_RENT))).toBe(0n);
    expect(spendableVaultSol(BigInt(VAULT_RENT) + 10_000_000n, 0n)).toBe(10_000_000n);
    expect(formatToken(10_000_000n, 9)).toBe("0.01");
    expect(formatToken(19_245_525n, 9, 9)).toBe("0.019245525");
    expect(formatToken(1n, 9)).toBe("<0.000001");
    expect(formatToken(1n, 9, 9)).toBe("0.000000001");
    expect(parseDecimal("0.01", 9)).toBe(10_000_000n);
    expect(parseDecimal("0.0000000001", 9)).toBeNull();
    expect(ACCOUNT_RENT_LAMPORTS).toBe(329_600n);
    expect(TOKEN_ACCOUNT_RENT_LAMPORTS).toBe(754_475n);
  });

  it("blocks a bad recipient and warns on a first send and an off-curve address", () => {
    expect(sendGate({ ...base, raw: "nope" }).block).toMatch(/not a Solana address/);
    expect(sendGate({ ...base, raw: SELF }).block).toMatch(/own vault/);
    const program = sendGate({
      ...base, raw: FEE_PAYER, check: { address: FEE_PAYER, exists: true, executable: true, owner: "", kind: "program", offCurve: false },
    });
    expect(program.block).toMatch(/program account/);
    const mint = sendGate({
      ...base, raw: USDC, check: { address: USDC, exists: true, executable: false, owner: "", kind: "mint", offCurve: false },
    });
    expect(mint.block).toMatch(/token mint/);
    const first = sendGate({
      ...base, raw: FEE_PAYER, check: { address: FEE_PAYER, exists: true, executable: false, owner: "", kind: "wallet", offCurve: false },
    });
    expect(first.block).toBeNull();
    expect(first.warns.join(" ")).toMatch(/First time sending/);
    const known = sendGate({ ...base, raw: FEE_PAYER, recents: [FEE_PAYER], check: { address: FEE_PAYER, exists: true, executable: false, owner: "", kind: "wallet", offCurve: false } });
    expect(known.warns).toEqual([]);
    const off = sendGate({
      ...base, raw: BONFIDA, check: { address: BONFIDA, exists: true, executable: false, owner: "", kind: "wallet", offCurve: true },
    });
    expect(off.block).toBeNull();
    expect(off.warns.join(" ")).toMatch(/off the ed25519 curve/);
    const missingAta = sendGate({
      ...base, raw: FEE_PAYER, sol: false, symbol: "USDC", decimals: 6,
      check: { address: FEE_PAYER, exists: true, executable: false, owner: "", kind: "wallet", offCurve: false, tokenAccount: "missing" },
    });
    expect(missingAta.block).toBeNull();
    expect(missingAta.warns.join(" ")).toMatch(/vault will open one/);
    expect(missingAta.warns.join(" ")).toMatch(/Rent comes from the vault/);
    expect(sendGate({ ...base, raw: FEE_PAYER, amount: 2_000_000_000n }).block).toMatch(/Not enough SOL/);
    expect(sendGate({
      ...base, raw: FEE_PAYER, amount: 1n,
      check: { address: FEE_PAYER, exists: false, executable: false, owner: "", kind: "empty", offCurve: false },
    }).block).toMatch(/too small to create/);
    expect(sendGate({ ...base, raw: "bonfida.sol", domainMissing: true }).block).toMatch(/No \.sol name/);
    expect(sendGate({ ...base, raw: "bonfida.sol", resolved: FEE_PAYER }).address).toBe(FEE_PAYER);
  });

  it("signs again at approval, including after the review signature has expired", async () => {
    let slot = 1_000n;
    const sign = async () => {
      const expiry = slot + 300n;
      const out = new Uint8Array(8);
      new DataView(out.buffer).setBigUint64(0, expiry, true);
      return out;
    };
    const reviewed = await sign();
    slot += 400n;
    const sent = await submitWithFreshSignature(sign, async (bytes) => {
      const expiry = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(0, true);
      if (expiry <= slot) throw new Error('{"InstructionError":[0,{"Custom":4}]}');
      return bytes;
    });
    expect(Buffer.from(sent)).not.toEqual(Buffer.from(reviewed));
    expect(new DataView(sent.buffer).getBigUint64(0, true)).toBe(slot + 300n);
    let tries = 0;
    slot = 5_000n;
    const retried = await submitWithFreshSignature(sign, async (bytes) => {
      tries += 1;
      const expiry = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(0, true);
      if (tries === 1) {
        slot = expiry + 1n;
        throw new Error("Transaction simulation failed: Error processing Instruction 0: custom program error: 0x4");
      }
      if (expiry <= slot) throw new Error("still expired");
      return "sent";
    });
    expect(retried).toBe("sent");
    expect(tries).toBe(2);
    expect(isExpiredSpend('{"Custom":4}')).toBe(true);
  });

  it("closes a wrapped SOL account at any balance and never the native SOL row", () => {
    expect(canCloseTokenAccount({ chain: "solana", mint: WSOL, native: true, amount: 0n })).toBe(false);
    expect(canCloseTokenAccount({ chain: "solana", mint: WSOL, amount: 400_000_000n })).toBe(true);
    expect(canCloseTokenAccount({ chain: "solana", mint: USDC, amount: 0n })).toBe(true);
    expect(canCloseTokenAccount({ chain: "solana", mint: USDC, amount: 1n })).toBe(false);
  });

  it("quotes a token pair in that pair's symbols and keeps an added mint", () => {
    const usdt = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
    const copy = swapQuoteCopy({
      paySymbol: "USDC", payDecimals: 6, receiveSymbol: "USDT", receiveDecimals: 6,
      inAmount: "500000", outAmount: "496600", minimum: "494000",
    });
    expect(copy.pay).toBe("0.5 USDC");
    expect(copy.receive).toBe("0.4966 USDT");
    expect(copy.minimum).toBe("0.494 USDT");
    expect(copy.rate).toBe("1 USDC ≈ 0.9932 USDT");
    const choices = receiveMintChoices(USDC, WSOL, [], [{ mint: usdt, symbol: "USDT", decimals: 6 }]);
    expect(choices.map((row) => row.symbol)).toEqual(["SOL", "USDC", "USDT", "$AETHER"]);
  });

  it("merges held tokens with the static popular list for the swap picker", () => {
    const heldMint = "MintHeld1111111111111111111111111111111111";
    expect(POPULAR_MINTS).toEqual(["SOL", "USDC", "USDT", "$AETHER"]);
    expect(popularMints(USDC).map((row) => row.symbol)).toEqual([...POPULAR_MINTS]);
    const tokens = [
      { mint: USDC, symbol: "USDC", amount: "2500000", decimals: 6 },
      { mint: heldMint, symbol: "HELD", amount: "1000000000", decimals: 9 },
      { mint: WSOL, symbol: "Wrapped SOL", amount: "1", decimals: 9 },
      { mint: USDT_MINT, symbol: "USDT", amount: "0", decimals: 6 },
    ];
    const prices = { [WSOL]: 100, [USDC]: 1, [heldMint]: 2, [USDT_MINT]: 1 };
    const payHeld = swapPickerHoldings({ side: "pay", sol: "1500000000", tokens, prices, usdc: USDC, wsol: WSOL });
    expect(payHeld.map((row) => row.symbol)).toEqual(["SOL", "USDC", "HELD"]);
    expect(payHeld.find((row) => row.symbol === "SOL")?.usd).toBe(150);
    expect(payHeld.find((row) => row.symbol === "USDC")?.usd).toBe(2.5);
    expect(payHeld.some((row) => row.mint === WSOL)).toBe(false);
    expect(swapPickerChips("pay", USDC, WSOL).map((row) => row.mint)).toEqual(["SOL", USDC, USDT_MINT, "8bQ7KEn57YakeQbqU1R3BELCi2W7NcLoUQpgc6aopump"]);
    expect(swapPickerChips("receive", USDC, WSOL).map((row) => [row.symbol, row.mint])).toEqual([["SOL", WSOL], ["USDC", USDC], ["USDT", USDT_MINT], ["$AETHER", "8bQ7KEn57YakeQbqU1R3BELCi2W7NcLoUQpgc6aopump"]]);
    expect(parseSwapTokenAddress("")).toEqual({ kind: "empty" });
    expect(parseSwapTokenAddress("not-a-real-address")).toEqual({ kind: "invalid", error: "That is not a token address." });
    expect(parseSwapTokenAddress(USDC)).toEqual({ kind: "address", address: USDC });
    const catalog = swapPickerCatalog(payHeld, swapPickerChips("pay", USDC, WSOL));
    expect(filterSwapPicker("usd", catalog).map((row) => row.symbol)).toEqual(["USDC", "USDT"]);
    expect(filterSwapPicker("solana", catalog).map((row) => row.symbol)).toEqual(["SOL"]);
    expect(filterSwapPicker("zzzz", catalog)).toEqual([]);
    expect(swapTokenVerified("SOL", USDC)).toBe(true);
    expect(swapTokenVerified(USDC, USDC)).toBe(true);
    expect(swapTokenVerified(USDT_MINT, USDC)).toBe(true);
    expect(swapTokenVerified(heldMint, USDC)).toBe(false);
    const receiveHeld = swapPickerHoldings({ side: "receive", sol: "1500000000", tokens, prices, usdc: USDC, wsol: WSOL });
    expect(receiveHeld.map((row) => row.symbol)).toEqual(["SOL", "USDC", "HELD", "USDT"]);
    expect(receiveHeld.find((row) => row.symbol === "SOL")?.mint).toBe(WSOL);
    const unpriced = swapPickerHoldings({
      side: "pay", sol: "0", tokens: [{ mint: heldMint, symbol: "HELD", amount: "5", decimals: 0 + 9 }], prices: {}, usdc: USDC,
    });
    expect(unpriced.find((row) => row.symbol === "HELD")?.usd).toBeNull();
  });

  it("reads a price impact and keeps the default slippage at 0.5%", () => {
    expect(priceImpactLevel(0.00007)).toBe("ok");
    expect(priceImpactLevel(0.01)).toBe("high");
    expect(priceImpactLevel(0.05)).toBe("severe");
    expect(formatImpact(0.000074)).toBe("<0.01%");
    expect(formatImpact(0.012)).toBe("1.2%");
    expect(routeLabel([{ swapInfo: { label: "BisonFi" } }, { swapInfo: { label: "BisonFi" } }])).toBe("BisonFi");
    expect(slippageBpsOf(50)).toBe(50);
    expect(slippageBpsOf(10_000)).toBe(50);
    expect(quoteFresh(1_000, 1_000 + 29_000)).toBe(true);
    expect(quoteFresh(1_000, 1_000 + 30_000)).toBe(false);
    expect(usdToRaw("1.00", 9, 50)).toBe(20_000_000n);
    const max = 34_245_525n;
    const price = 1.91 / 0.03433;
    expect(usdToRaw("1.91", 9, price)! > max).toBe(true);
    expect(usdToRaw("1.91", 9, price, max)).toBe(max);
    expect(usdToRaw("1.00", 9, price, max)).toBeLessThan(max);
    expect(maxUsdText(max, 9, price)).toBe("1.90");
    expect(spendableVaultSol(8_827_100n + 754_475n, BigInt(PURSE_RENT), 8_827_100n, BigInt(PURSE_RENT))).toBe(754_475n);
    const freshQuote = { inAmount: max.toString(), inputMint: WSOL, outputMint: USDC, outAmount: "100", at: 1_000 };
    expect(quoteMatchesSpend(freshQuote, max, WSOL, USDC, 1_000 + 1_000)).toBe(true);
    expect(quoteMatchesSpend({ ...freshQuote, at: 1_000 }, max, WSOL, USDC, 1_000 + 30_000)).toBe(false);
    expect(quoteMatchesSpend({ ...freshQuote, outAmount: "200" }, max + 1n, WSOL, USDC, 1_000)).toBe(false);
    expect(swapActivityText("0.005", "0.28")).toEqual({ amount: "0.005 SOL to USDC", received: "0.28 USDC" });
    expect(activityTitle("swap", "0.005")).toBe("Swap 0.005 SOL to USDC");
    expect(activityTitle("swap", "0.005 SOL")).toBe("Swap 0.005 SOL to USDC");
    expect(activityTitle("swap", "0.005 SOL to USDC")).toBe("Swap 0.005 SOL to USDC");
    expect(activityTitle("send", "0.002 SOL")).toBe("Send 0.002 SOL");
    expect(heldAmount([{ mint: USDC, amount: "1500000", decimals: 6 }], USDC)).toBe("1.5");
    expect(heldAmount(undefined, USDC)).toBe("0");
    const usdc = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
    expect(jupiterQuotePath(WSOL, usdc, "1", null)).toContain("slippageBps=50");
    expect(jupiterQuotePath(WSOL, usdc, "1", 80, null, 100)).toContain("slippageBps=100");
    expect(jupiterQuotePath(WSOL, usdc, "1", 80, null, 100)).toContain("platformFeeBps=80");
  });

  it("builds a 105-byte token transfer and does not add another fee label", () => {
    const action = splTransferAction(new Uint8Array(32).fill(1), new Uint8Array(32).fill(2), new Uint8Array(32).fill(3), 5n);
    expect(action.length).toBe(105);
    expect(action[0]).toBe(1);
    expect(new DataView(action.buffer).getBigUint64(97, true)).toBe(5n);
    const ui = readFileSync(resolve(__dirname, "../src/ui/multichain.tsx"), "utf8");
    const logic = readFileSync(resolve(__dirname, "../src/shared/solana-ux.ts"), "utf8");
    const swap = readFileSync(resolve(__dirname, "../src/shared/solana-swap.ts"), "utf8");
    const background = readFileSync(resolve(__dirname, "../src/background/solana.ts"), "utf8");
    expect(ui).toContain("displayedSwapFee");
    expect(ui).toContain("HOLDER_COPY.swapInto");
    expect(ui).toContain("HOLDER_COPY.yourTier");
    expect(ui).toContain("holder-card");
    expect(swap).toContain("feeLineLabel");
    expect(`${ui}\n${logic}\n${swap}\n${background}`).not.toMatch(/treasury/i);
    expect(logic).toContain("First time sending to this address");
    expect(background).toContain("Paid by the relayer");
    expect(background).toContain("Balance after");
    expect(ui).toContain("Price impact");
    expect(ui).toContain("Minimum received");
    expect(ui).toContain("Refresh quote");
    expect(ui).toContain("This quote expired");
    expect(ui).toContain("Waiting for the network");
    expect(ui).toContain('class="result"');
    expect(ui).toContain("shortAddr(done)");
    expect(ui).toContain("View on Solscan");
    expect(ui).toContain("swap-dock");
    expect(ui).not.toContain("vaultKeepLine()");
    expect(ui).toContain("Refreshing quote");
    expect(ui).toContain(">Venue<");
    expect(background).toContain("Minimum received");
    expect(background).toContain("quoteMatchesSpend");
    expect(ui).not.toContain("Keeps 0.0239 SOL");
    expect(ui).toContain(">Paste<");
    expect(ui).toContain("name.sol");
    expect(ui).toContain("solanaActivity");
    expect(ui).toContain("activityTitle(item.kind, item.amount)");
    expect(ui).toContain("swapQuoteCopy");
    expect(ui).toContain("receiveMintChoices");
    expect(ui).toContain("Your tokens");
    expect(ui).toContain("Select token");
    expect(ui).toContain("Search token or paste address");
    expect(ui).toContain("No tokens found");
    expect(ui).toContain("Unverified");
    expect(ui).toContain("⚠ Unverified");
    expect(ui).toContain("Unverified token, check the address before you swap.");
    expect(ui).toContain("UnverifiedMark");
    expect(ui).not.toContain("Paste CA");
    expect(ui).not.toContain("Paste token address");
    expect(ui).not.toContain("Anyone can create a token with any name, check the address.");
    expect(logic).toContain("That is not a token address.");
    expect(ui).toContain("parseSwapTokenAddress");
    expect(ui).toContain("filterSwapPicker");
    expect(ui).toContain("solanaTokenSearch");
    expect(ui).toContain("solanaAddMint");
    expect(ui).toContain("swapPickerChips");
    expect(background).toContain("tokens/v2/search");
    expect(ui).not.toContain("swapPickerPopular");
    expect(ui).not.toContain('aria-label="Popular"');
    expect(ui).not.toContain("Mint address");
    expect(ui).not.toContain("Add a token by address");
    expect(ui).not.toContain("Add a mint");
    expect(ui).not.toContain("paste-token");
    expect(ui).not.toContain("Receive USDC{solBalance");
    expect(ui).toContain("Try again");
    expect(ui).toContain("sendGate");
  });

  it("shows bundled Solana logos instead of a letter", () => {
    expect(bundledTokenLogo("SOL")).toBe("tokens/sol.png");
    expect(bundledTokenLogo("usdc")).toBe("tokens/usdc.png");
    expect(bundledTokenLogo("USDT")).toBe("tokens/usdt.png");
    expect(bundledTokenLogo("STRK")).toBeUndefined();
    expect(bundledTokenLogo("SOL")).not.toMatch(/^https?:/);
    expect(bundledSymbolsIn("Swap 0.005 SOL to USDC")).toEqual(["SOL", "USDC"]);
    expect(bundledSymbolsIn("Send 1 USDT")).toEqual(["USDT"]);
    expect(bundledSymbolsIn("Solana")).toEqual([]);
    expect(recentTokenSymbols("swap", "0.005", "SOL")).toEqual(["SOL", "USDC"]);
    expect(recentTokenSymbols("swap", "0.005 SOL to USDC", "SOL")).toEqual(["SOL", "USDC"]);
    expect(recentTokenSymbols("send", "0.002 SOL", "SOL")).toEqual(["SOL"]);
    expect(recentTokenSymbols("send", "1", "USDC")).toEqual(["USDC"]);

    for (const file of ["sol.png", "usdc.png", "usdt.png"]) {
      const buf = readFileSync(resolve(__dirname, "../static/tokens", file));
      expect(buf.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect(buf.readUInt32BE(16)).toBe(250);
      expect(buf.readUInt32BE(20)).toBe(250);
    }

    const ui = readFileSync(resolve(__dirname, "../src/ui/multichain.tsx"), "utf8");
    const components = readFileSync(resolve(__dirname, "../src/ui/components.tsx"), "utf8");
    expect(components).toContain("bundledTokenLogo(t.symbol)");
    expect(ui).toContain("TokenLogo t={{ symbol: row.symbol }}");
    expect(ui).toContain("TokenLogo t={{ symbol: payToken.symbol");
    expect(ui).toContain("TokenLogo t={{ symbol: receiveToken.symbol");
    expect(ui).toContain("recentTokenSymbols(item.kind, item.amount, item.symbol)");
    expect(ui).toContain("bundledSymbolsIn");
    expect(ui).toContain('class="asset__chain"');
    expect(ui).toContain('class="summary__token"');
    expect(ui).toContain('class="chip-sym"');
    expect(ui).toContain('class="with-logo"');
    expect(`${ui}\n${components}`).not.toMatch(/https?:\/\/\S+\.(?:png|svg)/);
  });

  it("opens a token page for the row that was tapped", () => {
    const rows = [
      { kind: "send" as const, symbol: "SOL", amount: "0.002 SOL" },
      { kind: "send" as const, symbol: "USDC", amount: "1 USDC" },
      { kind: "send" as const, symbol: "USDT", amount: "2 USDT" },
      { kind: "swap" as const, symbol: "SOL", amount: "0.005" },
    ];
    expect(tokenActivity(rows, "SOL").map((row) => row.amount)).toEqual(["0.002 SOL", "0.005"]);
    expect(tokenActivity(rows, "USDC").map((row) => row.amount)).toEqual(["1 USDC", "0.005"]);
    expect(tokenActivity(rows, "USDT").map((row) => row.amount)).toEqual(["2 USDT"]);
    expect(tokenActivity(rows, "BONK")).toEqual([]);
    expect(canSwapToken("solana", "SOL")).toBe(true);
    expect(canSwapToken("solana", "USDC")).toBe(true);
    expect(canSwapToken("solana", "usdt")).toBe(true);
    expect(canSwapToken("starknet", "STRK")).toBe(true);
    expect(solscanToken("Mainnet", WSOL)).toBe(`https://solscan.io/token/${WSOL}`);
    expect(solscanToken("Devnet", USDC)).toBe(`https://solscan.io/token/${USDC}?cluster=devnet`);
    const strk = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
    expect(historyForToken([
      { symbol: "STRK", token: strk },
      { symbol: "ETH", token: "0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7" },
      { symbol: "ETH", in: { symbol: "USD", token: `0x${strk.slice(2).replace(/^0+/, "")}` } },
    ], "STRK", strk)).toHaveLength(2);

    const ui = readFileSync(resolve(__dirname, "../src/ui/multichain.tsx"), "utf8");
    const popup = readFileSync(resolve(__dirname, "../src/ui/popup.tsx"), "utf8");
    const background = readFileSync(resolve(__dirname, "../src/background/solana.ts"), "utf8");
    expect(ui).toContain('class="asset asset--btn"');
    expect(popup).toContain('class="asset asset--btn"');
    expect(ui).toContain('class="asset__chain"');
    expect(ui).toContain("initialMint={sendMint}");
    expect(ui).toContain("solscanToken");
    expect(ui).toContain("Swaps aren't available for");
    expect(ui).toContain("No {symbol} activity from this wallet yet.");
    expect(ui).toContain('explorerName={held.chain === "solana" ? "Solscan" : "Voyager"}');
    expect(popup).toContain("TokenPage");
    expect(background).toContain('return "USDT"');
  });

  it("prepares a close from the token page and shows a failure there", () => {
    const ui = readFileSync(resolve(__dirname, "../src/ui/multichain.tsx"), "utf8");
    const routing = readFileSync(resolve(__dirname, "../src/background/index.ts"), "utf8");
    const home = ui.slice(ui.indexOf("export function SolanaHome"));
    const previewAt = home.indexOf("if (preview)");
    const heldAt = home.indexOf("if (held && overview)");
    const held = home.slice(heldAt, home.indexOf("const showSol"));
    expect(previewAt).toBeGreaterThan(-1);
    expect(previewAt).toBeLessThan(heldAt);
    expect(held).toContain('await rpc<SolanaPreview & { holdId: string }>("solanaCloseToken"');
    expect(held).toContain("setPreview(row)");
    expect(held).toContain("setCloseErr(");
    expect(held).toContain("notice={closeErr}");
    expect(ui.slice(ui.indexOf("export function TokenPage"), ui.indexOf("export function useSolanaAddresses"))).toContain("<Err msg={notice ?? null} />");
    expect(routing).toContain("solanaCloseToken: ({ accountId, index, mint }) => solana.prepareCloseToken");
  });
});
