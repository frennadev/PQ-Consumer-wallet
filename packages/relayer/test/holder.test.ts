import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { RateLimits } from "../src/limits.js";
import { createServer } from "../src/server.js";
import { VAULT_PROGRAM_ID } from "../src/policy.js";
import { HolderService, associatedTokenAddress, feeMintFor, jupiterInstructions, readJupiterFee, verifyHolderProof, type HolderProof } from "../src/holder.js";
import {
  AETHER_MINT, DEFAULT_SWAP_FEE_WALLET, HOLDER_COPY, HOLDER_TIERS, SponsoredQuota, WALLET_ACTIONS,
  actionsCompletelyFree, chargeForAction, feeLineLabel, formatRaw, freeHoldText, holderCopyCatalog,
  holderMessage, nextLine, pricedTier, quotaMessage, rawForShare, statusLine,
  sumBalances, tierForBalance, tierShort, unlimitedHoldText,
} from "../src/tiers.js";
import { compileV1 } from "../../extension/src/shared/solana-v1.ts";
import { b58encode, cpiAction, findVaultPda } from "../../extension/src/shared/solana-vault.ts";
import { DEFAULT_SWAP_FEE_WALLET as EXTENSION_FEE_WALLET } from "../../extension/src/shared/solana-net.ts";

const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const WSOL = "So11111111111111111111111111111111111111112";
const JUPITER = new PublicKey("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
const PROGRAM = new PublicKey(VAULT_PROGRAM_ID);
const ONE = 1_000_000n;
const SUPPLY = 1_000_000_000n * ONE;

function rawTokens(tokens: bigint): bigint {
  return tokens * ONE;
}

describe("tier math", () => {
  it("lands on each tier at exactly 1M, 5M and 10M, and one raw unit below", () => {
    expect(SUPPLY).toBe(1_000_000_000_000_000n);
    expect(rawForShare(SUPPLY, 10)).toBe(rawTokens(1_000_000n));
    expect(rawForShare(SUPPLY, 50)).toBe(rawTokens(5_000_000n));
    expect(rawForShare(SUPPLY, 100)).toBe(rawTokens(10_000_000n));
    expect(tierForBalance(rawTokens(1_000_000n) - 1n, SUPPLY).id).toBe("standard");
    expect(tierForBalance(rawTokens(1_000_000n), SUPPLY).swapFeeBps).toBe(50);
    expect(tierForBalance(rawTokens(5_000_000n) - 1n, SUPPLY).swapFeeBps).toBe(50);
    expect(tierForBalance(rawTokens(5_000_000n), SUPPLY).swapFeeBps).toBe(0);
    expect(tierForBalance(rawTokens(10_000_000n) - 1n, SUPPLY).swapFeeBps).toBe(0);
    expect(tierForBalance(rawTokens(10_000_000n), SUPPLY).swapFeeBps).toBe(0);
    expect(tierForBalance(0n, SUPPLY).dailySponsored).toBe(20);
    expect(tierForBalance(rawTokens(1_000_000n), SUPPLY).dailySponsored).toBeNull();
  });

  it("uses the live supply, so a 2B supply makes 0.1% two million tokens", () => {
    const doubled = SUPPLY * 2n;
    expect(rawForShare(doubled, 10)).toBe(rawTokens(2_000_000n));
    expect(tierForBalance(rawTokens(1_000_000n), doubled).id).toBe("standard");
    expect(tierForBalance(rawTokens(2_000_000n), doubled).swapFeeBps).toBe(50);
    expect(tierForBalance(-1n, SUPPLY).id).toBe("standard");
    expect(tierForBalance(rawTokens(10_000_000n), 0n).id).toBe("standard");
  });

  it("adds every account and refuses a negative balance", () => {
    expect(sumBalances([rawTokens(600_000n), rawTokens(400_000n)])).toBe(rawTokens(1_000_000n));
    expect(tierForBalance(sumBalances([rawTokens(600_000n), rawTokens(400_000n)]), SUPPLY).swapFeeBps).toBe(50);
    expect(tierForBalance(sumBalances([rawTokens(600_000n), rawTokens(400_000n) - 1n]), SUPPLY).id).toBe("standard");
    expect(() => sumBalances([1n, -1n])).toThrow(/negative/);
  });

  it("names the fee, the tier, and the next hold in one place", () => {
    const standard = HOLDER_TIERS[3]!;
    expect(feeLineLabel(80)).toBe("Aetherbase fee 0.8%");
    expect(tierShort(standard)).toBe("Standard · 0.8%");
    expect(statusLine(standard)).toBe("Standard tier. Swap fee 0.8%. 20 sponsored transactions a day.");
    expect(nextLine(standard, SUPPLY)).toBe("Hold 1,000,000 $AETHER for a 0.5% swap fee and unlimited sponsored transactions.");
    expect(nextLine(HOLDER_TIERS[0]!, SUPPLY)).toBe(HOLDER_COPY.highest);
    expect(unlimitedHoldText(0n)).toBe("1,000,000");
    expect(quotaMessage(20, SUPPLY)).toBe("You've used today's 20 sponsored transactions. They reset at 00:00 UTC. Hold 1,000,000 $AETHER for unlimited sponsored transactions.");
    expect(formatRaw(rawTokens(1_000_000n))).toBe("1,000,000");
    const catalog = holderCopyCatalog(SUPPLY);
    expect(catalog).toContain("0.1% tier. Swap fee 0.5%. Unlimited sponsored transactions.");
    expect(catalog).toContain("0.5% tier. Swap fee 0%. Unlimited sponsored transactions.");
    expect(catalog).toContain("1% tier. Swap fee 0%. Unlimited sponsored transactions.");
    expect(catalog).toContain("Hold 5,000,000 $AETHER and every swap and transaction is free.");
    expect(catalog).toContain("Hold 0.5% of $AETHER and every swap and transaction is free.");
    expect(catalog.join("\n")).not.toMatch(/0\.25%/);
    expect(catalog.join("\n")).not.toMatch(/More than 0\.5%/);
    expect(catalog.join("\n")).not.toMatch(/\u2014/);
    expect(catalog.join("\n")).not.toMatch(/\bmint\b/i);
    expect(catalog).toContain("20 of 20 sponsored transactions left today.");
    expect(new Set(catalog).size).toBe(catalog.length);
    expect(catalog).toContain(freeHoldText(SUPPLY));
    expect(catalog).toContain(HOLDER_COPY.freeFee);
    expect(catalog).toContain(HOLDER_COPY.supplyFallback);
    expect(nextLine(HOLDER_TIERS[1]!, SUPPLY)).toBe(HOLDER_COPY.highest);
  });

  it("waives every wallet action at exactly 0.5% of supply, and not one raw unit below", () => {
    const justUnder = rawTokens(5_000_000n) - 1n;
    const exact = rawTokens(5_000_000n);
    const above = rawTokens(5_000_000n) + 1n;
    expect(justUnder * 10_000n < SUPPLY * 50n).toBe(true);
    expect(exact * 10_000n === SUPPLY * 50n).toBe(true);
    expect(above * 10_000n > SUPPLY * 50n).toBe(true);
    expect(actionsCompletelyFree(justUnder, SUPPLY)).toBe(false);
    expect(actionsCompletelyFree(exact, SUPPLY)).toBe(true);
    expect(actionsCompletelyFree(above, SUPPLY)).toBe(true);
    expect(actionsCompletelyFree(above, 0n)).toBe(false);
    expect(actionsCompletelyFree(0n, SUPPLY)).toBe(false);
    for (const action of WALLET_ACTIONS) {
      expect(chargeForAction(action, justUnder, SUPPLY).waived).toBe(false);
      const atExact = chargeForAction(action, exact, SUPPLY);
      expect(atExact.waived).toBe(true);
      expect(atExact.aetherbaseFeeBps).toBe(0);
      expect(atExact.dailySponsored).toBeNull();
      const free = chargeForAction(action, above, SUPPLY);
      expect(free.waived).toBe(true);
      expect(free.aetherbaseFeeBps).toBe(0);
      expect(free.dailySponsored).toBeNull();
      expect(chargeForAction(action, above, 0n).waived).toBe(false);
    }
    expect(chargeForAction("swap", justUnder, SUPPLY).aetherbaseFeeBps).toBe(50);
    expect(chargeForAction("swap", exact, SUPPLY).aetherbaseFeeBps).toBe(0);
    expect(chargeForAction("swap", above, SUPPLY).aetherbaseFeeBps).toBe(0);
    expect(chargeForAction("send", justUnder, SUPPLY).aetherbaseFeeBps).toBe(0);
    expect(chargeForAction("send", justUnder, SUPPLY).dailySponsored).toBeNull();
    expect(pricedTier(justUnder, SUPPLY).swapFeeBps).toBe(50);
    expect(pricedTier(exact, SUPPLY).swapFeeBps).toBe(0);
    expect(pricedTier(above, SUPPLY).swapFeeBps).toBe(0);
    expect(freeHoldText(0n)).toBe(HOLDER_COPY.supplyFallback);
    expect(freeHoldText(SUPPLY)).toBe("Hold 5,000,000 $AETHER (0.5% of supply) and every swap and transaction is free.");
  });
});

describe("sponsored quota", () => {
  it("stops at 20 and starts again on the next UTC day", () => {
    let now = Date.parse("2026-12-17T23:00:00.000Z");
    const quota = new SponsoredQuota(() => now);
    const keys = ["acct:a"];
    for (let i = 0; i < 20; i++) quota.commit(keys, now);
    expect(quota.used(keys, now)).toBe(20);
    expect(() => quota.assertWithin(keys, 20, SUPPLY, now)).toThrow(/00:00 UTC/);
    now = Date.parse("2026-12-18T00:00:00.000Z");
    expect(quota.used(keys, now)).toBe(0);
    quota.assertWithin(keys, 20, SUPPLY, now);
    quota.commit(keys, now);
    expect(quota.used(keys, now)).toBe(1);
  });

  it("keeps the higher count when a later request drops an account", () => {
    const quota = new SponsoredQuota(() => Date.parse("2026-12-17T12:00:00.000Z"));
    const linked = ["set:a,b", "acct:a", "acct:b"];
    for (let i = 0; i < 20; i++) quota.commit(linked);
    expect(() => quota.assertWithin(["acct:b"], 20, SUPPLY)).toThrow(/unlimited sponsored/);
    expect(() => quota.assertWithin(["set:a,b", "acct:a", "acct:b"], null, SUPPLY)).not.toThrow();
  });
});

function prove(expires: number, signers: Keypair[], identityFor = new Map<string, Keypair>()): HolderProof {
  const addresses = signers.map((row) => row.publicKey.toBase58());
  const message = holderMessage(expires, addresses);
  return {
    expires,
    accounts: signers.map((row) => {
      const identity = identityFor.get(row.publicKey.toBase58());
      const signer = identity ?? row;
      return {
        address: row.publicKey.toBase58(),
        signature: b58encode(ed25519.sign(message, signer.secretKey.subarray(0, 32))),
        ...(identity ? { identity: identity.publicKey.toBase58() } : {}),
      };
    }),
  };
}

function routeData(bps: number, inAmount = 1_000n, quotedOut = 1_000n): Uint8Array {
  const disc = createHash("sha256").update("global:route").digest().subarray(0, 8);
  const data = Buffer.alloc(31);
  data.set(disc);
  data.writeBigUInt64LE(inAmount, 12);
  data.writeBigUInt64LE(quotedOut, 20);
  data[data.length - 1] = bps;
  return data;
}

function sharedRouteData(bps: number, inAmount = 1_000n, quotedOut = 1_000n): Uint8Array {
  const disc = createHash("sha256").update("global:shared_accounts_route").digest().subarray(0, 8);
  const data = Buffer.alloc(32);
  data.set(disc);
  data.writeBigUInt64LE(inAmount, 13);
  data.writeBigUInt64LE(quotedOut, 21);
  data[data.length - 1] = bps;
  return data;
}

function ledgerRouteData(bps: number, quotedOut = 1_000n): Uint8Array {
  const disc = createHash("sha256").update("global:shared_accounts_route_with_token_ledger").digest().subarray(0, 8);
  const data = Buffer.alloc(24);
  data.set(disc);
  data.writeBigUInt64LE(quotedOut, 13);
  data[data.length - 1] = bps;
  return data;
}

function routeLedgerData(bps: number, quotedOut = 1_000n): Uint8Array {
  const disc = createHash("sha256").update("global:route_with_token_ledger").digest().subarray(0, 8);
  const data = Buffer.alloc(27);
  data.set(disc);
  data.writeBigUInt64LE(quotedOut, 16);
  data[data.length - 1] = bps;
  return data;
}

function setLedgerData(): Uint8Array {
  return createHash("sha256").update("global:set_token_ledger").digest().subarray(0, 8);
}

function splitSwap(payer: Keypair, user: Keypair, vault: PublicKey, bps: number, feeAccount?: PublicKey): Uint8Array {
  const withdraw = new Uint8Array(747 + 1 + 32 + 8);
  withdraw[0] = 1;
  withdraw[747] = 0;
  withdraw.set(user.publicKey.toBytes(), 748);
  new DataView(withdraw.buffer).setBigUint64(780, 1_000n, true);
  const fee = feeAccount ?? associatedTokenAddress(new PublicKey(DEFAULT_SWAP_FEE_WALLET), USDC, TOKEN);
  const source = Keypair.generate().publicKey;
  const mid = Keypair.generate().publicKey;
  const pool = Keypair.generate().publicKey;
  const event = Keypair.generate().publicKey;
  return compileV1({
    signers: [payer.publicKey.toBytes(), user.publicKey.toBytes()],
    writableUnsigned: [vault.toBytes()],
    readonlyUnsigned: [
      SystemProgram.programId.toBytes(), PROGRAM.toBytes(), JUPITER.toBytes(), TOKEN.toBytes(),
      source.toBytes(), mid.toBytes(), pool.toBytes(), USDC.toBytes(), fee.toBytes(), event.toBytes(),
    ],
    blockhash: Keypair.generate().publicKey.toBytes(),
    instructions: [
      { program: PROGRAM.toBytes(), accounts: [vault.toBytes(), user.publicKey.toBytes(), SystemProgram.programId.toBytes()], data: withdraw },
      {
        program: JUPITER.toBytes(),
        accounts: [TOKEN.toBytes(), user.publicKey.toBytes(), source.toBytes(), mid.toBytes(), pool.toBytes(), USDC.toBytes(), fee.toBytes(), event.toBytes(), JUPITER.toBytes()],
        data: routeData(bps),
      },
    ],
    computeUnitLimit: 1_400_000,
    loadedAccountsDataSizeLimit: 4 * 1024 * 1024,
  });
}

describe("holder proof and fee", () => {
  it("checks a vault binding against the same PDA the wallet derives", () => {
    const identity = Keypair.generate();
    const [pda] = PublicKey.findProgramAddressSync([Buffer.from("vault"), identity.publicKey.toBuffer()], PROGRAM);
    const local = findVaultPda(identity.publicKey.toBytes(), PROGRAM.toBytes());
    expect(b58encode(local.address)).toBe(pda.toBase58());
    expect(DEFAULT_SWAP_FEE_WALLET).toBe(EXTENSION_FEE_WALLET);
    expect(AETHER_MINT).toBe("8bQ7KEn57YakeQbqU1R3BELCi2W7NcLoUQpgc6aopump");
    const now = 1_700_000_000;
    const vaultProof: HolderProof = {
      expires: now + 60,
      accounts: [{
        address: pda.toBase58(),
        identity: identity.publicKey.toBase58(),
        signature: b58encode(ed25519.sign(holderMessage(now + 60, [pda.toBase58()]), identity.secretKey.subarray(0, 32))),
      }],
    };
    expect(verifyHolderProof(vaultProof, now, PROGRAM)).toEqual([pda.toBase58()]);
    expect(readJupiterFee({ data: routeData(80), accounts: [] })?.bps).toBe(80);
    expect(Buffer.from(routeData(80).subarray(0, 8)).toString("hex")).toBe("e517cb977ae3ad2a");
  });

  it("sums signed accounts, applies the fee, and shares one daily quota", async () => {
    let now = Date.parse("2026-12-17T12:00:00.000Z");
    const book = new Map<string, bigint>();
    let supply = SUPPLY;
    let reads = 0;
    const holder = new HolderService({
      rpcUrl: null,
      programId: PROGRAM,
      now: () => now,
      allowLegacySwapFees: false,
      balances: async (owners) => {
        reads += 1;
        return { amounts: owners.map((owner) => book.get(owner) ?? 0n), supply };
      },
    });
    const first = Keypair.generate();
    const second = Keypair.generate();
    book.set(first.publicKey.toBase58(), rawTokens(600_000n));
    book.set(second.publicKey.toBase58(), rawTokens(400_000n));
    const expires = Math.floor(now / 1000) + 120;
    const proof = prove(expires, [first, second]);
    const view = await holder.status(proof);
    expect(view.tierId).toBe("holder");
    expect(view.swapFeeBps).toBe(50);
    expect(view.balance).toBe(rawTokens(1_000_000n).toString());
    expect(view.statusLine).toBe("0.1% tier. Swap fee 0.5%. Unlimited sponsored transactions.");
    expect(view.nextLine).toBe("Hold 5,000,000 $AETHER and every swap and transaction is free.");
    expect(view.actionsFree).toBe(false);
    expect(view.supplyKnown).toBe(true);
    const after = reads;
    await holder.status(proof);
    expect(reads).toBe(after);

    book.set(second.publicKey.toBase58(), rawTokens(400_000n) - 1n);
    now += 60_000;
    const lower = await holder.status(proof);
    expect(lower.tierId).toBe("standard");
    expect(lower.swapFeeBps).toBe(80);

    const payer = Keypair.generate();
    const user = Keypair.generate();
    const vault = Keypair.generate().publicKey;
    await expect(holder.admit({ proof: null, vaults: [vault.toBase58()], bytes: splitSwap(payer, user, vault, 0) })).rejects.toThrow(HOLDER_COPY.feeMismatch);
    await expect(holder.admit({ proof: null, vaults: [vault.toBase58()], bytes: splitSwap(payer, user, vault, 50) })).rejects.toThrow(HOLDER_COPY.feeMismatch);
    await expect(holder.admit({ proof: null, vaults: [vault.toBase58()], bytes: splitSwap(payer, user, vault, 80, Keypair.generate().publicKey) })).rejects.toThrow(HOLDER_COPY.feeMismatch);
    await holder.admit({ proof: null, vaults: [vault.toBase58()], bytes: splitSwap(payer, user, vault, 80) });

    now += 60_000;
    const richVault = Keypair.generate();
    book.set(richVault.publicKey.toBase58(), rawTokens(10_000_000n));
    const richProof = prove(Math.floor(now / 1000) + 120, [richVault]);
    await holder.admit({ proof: richProof, vaults: [richVault.publicKey.toBase58()], bytes: splitSwap(payer, user, richVault.publicKey, 0) });

    const linkedA = Keypair.generate();
    const linkedB = Keypair.generate();
    for (let i = 0; i < 20; i++) {
      await holder.admit({
        proof: prove(Math.floor(now / 1000) + 300, [linkedA, linkedB]),
        vaults: [linkedA.publicKey.toBase58()],
        bytes: splitSwap(payer, user, linkedA.publicKey, 80),
      });
    }
    await expect(holder.admit({
      proof: prove(Math.floor(now / 1000) + 300, [linkedB]),
      vaults: [linkedB.publicKey.toBase58()],
      bytes: splitSwap(payer, user, linkedB.publicKey, 80),
    })).rejects.toThrow(/00:00 UTC/);
    now = Date.parse("2026-12-18T00:30:00.000Z");
    await holder.admit({
      proof: prove(Math.floor(now / 1000) + 300, [linkedB]),
      vaults: [linkedB.publicKey.toBase58()],
      bytes: splitSwap(payer, user, linkedB.publicKey, 80),
    });
  });

  it("reads the platform fee inside a vault CPI the same way as a top-level swap", () => {
    const payer = Keypair.generate();
    const user = Keypair.generate();
    const vault = Keypair.generate().publicKey;
    const fee = associatedTokenAddress(new PublicKey(DEFAULT_SWAP_FEE_WALLET), USDC, TOKEN);
    const source = Keypair.generate().publicKey;
    const mid = Keypair.generate().publicKey;
    const pool = Keypair.generate().publicKey;
    const event = Keypair.generate().publicKey;
    const inner = [TOKEN, user.publicKey, source, mid, pool, USDC, fee, event, JUPITER];
    const order = [vault, ...inner];
    const action = cpiAction([{
      program: JUPITER.toBytes(),
      accounts: inner.map((key) => ({ key: key.toBytes(), signer: false, writable: true })),
      data: routeData(25),
    }], order.map((key) => key.toBytes()));
    const data = new Uint8Array(747 + action.length);
    data[0] = 1;
    data.set(action, 747);
    const raw = compileV1({
      signers: [payer.publicKey.toBytes(), user.publicKey.toBytes()],
      writableUnsigned: [vault.toBytes()],
      readonlyUnsigned: [PROGRAM.toBytes(), ...inner.filter((key) => !key.equals(user.publicKey)).map((key) => key.toBytes())],
      blockhash: Keypair.generate().publicKey.toBytes(),
      instructions: [{ program: PROGRAM.toBytes(), accounts: order.map((key) => key.toBytes()), data }],
      computeUnitLimit: 1_400_000,
      loadedAccountsDataSizeLimit: 4 * 1024 * 1024,
    });
    const found = jupiterInstructions(raw, PROGRAM);
    expect(found).toHaveLength(1);
    expect(readJupiterFee(found[0]!)?.bps).toBe(25);
    expect(readJupiterFee(found[0]!)?.feeAccount?.equals(fee)).toBe(true);
  });

  it("takes a fee only in a base token, and lets a SOL hop pay that fee once", async () => {
    const other = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
    const bonk = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    expect(feeMintFor(WSOL, USDC.toBase58())).toBe(WSOL);
    expect(feeMintFor(other, USDC.toBase58())).toBe(USDC.toBase58());
    expect(feeMintFor(other, bonk)).toBeNull();
    const payer = Keypair.generate();
    const user = Keypair.generate();
    const vault = Keypair.generate().publicKey;
    const holder = new HolderService({
      rpcUrl: null,
      programId: PROGRAM,
      allowLegacySwapFees: false,
      balances: async () => ({ amounts: [], supply: SUPPLY }),
    });
    const hop = (firstBps: number, secondBps: number, order: "paid-first" | "unpaid-first" = "paid-first", secondIn?: bigint, liveLedger = false) => {
      const withdraw = new Uint8Array(747 + 1 + 32 + 8);
      withdraw[0] = 1;
      withdraw[747] = 0;
      withdraw.set(user.publicKey.toBytes(), 748);
      new DataView(withdraw.buffer).setBigUint64(780, 1_000n, true);
      const wsol = new PublicKey(WSOL);
      const fee = associatedTokenAddress(new PublicKey(DEFAULT_SWAP_FEE_WALLET), wsol, TOKEN);
      const source = Keypair.generate().publicKey;
      const wsolAta = liveLedger ? associatedTokenAddress(user.publicKey, wsol, TOKEN) : Keypair.generate().publicKey;
      const ledger = Keypair.generate().publicKey;
      const pool = Keypair.generate().publicKey;
      const event = Keypair.generate().publicKey;
      const out = new PublicKey(bonk);
      const paid = {
        program: JUPITER.toBytes(),
        accounts: [TOKEN.toBytes(), user.publicKey.toBytes(), source.toBytes(), wsolAta.toBytes(), wsolAta.toBytes(), wsol.toBytes(), fee.toBytes(), event.toBytes(), JUPITER.toBytes()],
        data: routeData(firstBps, 1_000n, 1_000n),
      };
      const unpaid = secondIn != null
        ? {
          program: JUPITER.toBytes(),
          accounts: [TOKEN.toBytes(), pool.toBytes(), user.publicKey.toBytes(), wsolAta.toBytes(), pool.toBytes(), pool.toBytes(), out.toBytes(), wsol.toBytes(), out.toBytes(), fee.toBytes()],
          data: sharedRouteData(secondBps, secondIn, 1_000n),
        }
        : liveLedger
          ? {
            program: JUPITER.toBytes(),
            accounts: [TOKEN.toBytes(), user.publicKey.toBytes(), wsolAta.toBytes(), out.toBytes(), wsolAta.toBytes(), out.toBytes(), fee.toBytes(), event.toBytes(), JUPITER.toBytes()],
            data: routeLedgerData(secondBps),
          }
          : {
            program: JUPITER.toBytes(),
            accounts: [TOKEN.toBytes(), pool.toBytes(), user.publicKey.toBytes(), wsolAta.toBytes(), pool.toBytes(), pool.toBytes(), out.toBytes(), wsol.toBytes(), out.toBytes(), fee.toBytes()],
            data: ledgerRouteData(secondBps),
          };
      const ledgerIx = { program: JUPITER.toBytes(), accounts: [ledger.toBytes(), wsolAta.toBytes()], data: setLedgerData() };
      const swaps = order === "paid-first" ? [ledgerIx, paid, unpaid] : [ledgerIx, unpaid, paid];
      return compileV1({
        signers: [payer.publicKey.toBytes(), user.publicKey.toBytes()],
        writableUnsigned: [vault.toBytes()],
        readonlyUnsigned: [
          SystemProgram.programId.toBytes(), PROGRAM.toBytes(), JUPITER.toBytes(), TOKEN.toBytes(),
          source.toBytes(), wsolAta.toBytes(), ledger.toBytes(), pool.toBytes(), wsol.toBytes(), fee.toBytes(), event.toBytes(), out.toBytes(),
        ],
        blockhash: Keypair.generate().publicKey.toBytes(),
        instructions: [
          { program: PROGRAM.toBytes(), accounts: [vault.toBytes(), user.publicKey.toBytes(), SystemProgram.programId.toBytes()], data: withdraw },
          ...swaps,
        ],
        computeUnitLimit: 1_400_000,
        loadedAccountsDataSizeLimit: 4 * 1024 * 1024,
      });
    };
    await holder.admit({ proof: null, vaults: [vault.toBase58()], bytes: hop(80, 0) });
    await holder.admit({ proof: null, vaults: [vault.toBase58()], bytes: hop(80, 0, "paid-first", undefined, true) });
    await expect(holder.admit({ proof: null, vaults: [vault.toBase58()], bytes: hop(0, 0) })).rejects.toThrow(HOLDER_COPY.feeMismatch);
    await expect(holder.admit({ proof: null, vaults: [vault.toBase58()], bytes: hop(0, 80) })).rejects.toThrow(HOLDER_COPY.feeMismatch);
    await expect(holder.admit({ proof: null, vaults: [vault.toBase58()], bytes: hop(80, 0, "unpaid-first") })).rejects.toThrow(HOLDER_COPY.feeMismatch);
    await expect(holder.admit({ proof: null, vaults: [vault.toBase58()], bytes: hop(80, 0, "paid-first", 1_001n) })).rejects.toThrow(HOLDER_COPY.feeMismatch);
    await expect(holder.admit({ proof: null, vaults: [vault.toBase58()], bytes: hop(80, 0, "paid-first", 1_000n) })).rejects.toThrow(HOLDER_COPY.feeMismatch);
    await expect(holder.admit({ proof: null, vaults: [vault.toBase58()], bytes: splitSwap(payer, user, vault, 0) })).rejects.toThrow(HOLDER_COPY.feeMismatch);
  });

  it("still sponsors a 0.3.4 swap that pays no fee or pays the output token", async () => {
    const payer = Keypair.generate();
    const user = Keypair.generate();
    const vault = Keypair.generate().publicKey;
    const holder = new HolderService({
      rpcUrl: null,
      programId: PROGRAM,
      balances: async () => ({ amounts: [], supply: SUPPLY }),
    });
    await holder.admit({ proof: null, vaults: [vault.toBase58()], bytes: splitSwap(payer, user, vault, 0) });
    const bonk = new PublicKey("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263");
    const fee = associatedTokenAddress(new PublicKey(DEFAULT_SWAP_FEE_WALLET), bonk, TOKEN);
    const source = Keypair.generate().publicKey;
    const mid = Keypair.generate().publicKey;
    const pool = Keypair.generate().publicKey;
    const event = Keypair.generate().publicKey;
    const withdraw = new Uint8Array(747 + 1 + 32 + 8);
    withdraw[0] = 1;
    withdraw[747] = 0;
    withdraw.set(user.publicKey.toBytes(), 748);
    new DataView(withdraw.buffer).setBigUint64(780, 1_000n, true);
    const legacyOut = compileV1({
      signers: [payer.publicKey.toBytes(), user.publicKey.toBytes()],
      writableUnsigned: [vault.toBytes()],
      readonlyUnsigned: [
        SystemProgram.programId.toBytes(), PROGRAM.toBytes(), JUPITER.toBytes(), TOKEN.toBytes(),
        source.toBytes(), mid.toBytes(), pool.toBytes(), bonk.toBytes(), fee.toBytes(), event.toBytes(),
      ],
      blockhash: Keypair.generate().publicKey.toBytes(),
      instructions: [
        { program: PROGRAM.toBytes(), accounts: [vault.toBytes(), user.publicKey.toBytes(), SystemProgram.programId.toBytes()], data: withdraw },
        {
          program: JUPITER.toBytes(),
          accounts: [TOKEN.toBytes(), user.publicKey.toBytes(), source.toBytes(), mid.toBytes(), pool.toBytes(), bonk.toBytes(), fee.toBytes(), event.toBytes(), JUPITER.toBytes()],
          data: routeData(80),
        },
      ],
      computeUnitLimit: 1_400_000,
      loadedAccountsDataSizeLimit: 4 * 1024 * 1024,
    });
    await holder.admit({ proof: null, vaults: [vault.toBase58()], bytes: legacyOut });
  });

  it("sponsors a 0% swap at exactly 0.5% and above, and keeps the standard fee when supply cannot be read", async () => {
    const now = Date.parse("2026-12-17T12:00:00.000Z");
    const payer = Keypair.generate();
    const user = Keypair.generate();
    const justUnder = Keypair.generate();
    const exact = Keypair.generate();
    const above = Keypair.generate();
    const book = new Map<string, bigint>([
      [justUnder.publicKey.toBase58(), rawTokens(5_000_000n) - 1n],
      [exact.publicKey.toBase58(), rawTokens(5_000_000n)],
      [above.publicKey.toBase58(), rawTokens(5_000_000n) + 1n],
    ]);
    let supply: bigint | null = SUPPLY;
    const holder = new HolderService({
      rpcUrl: null,
      programId: PROGRAM,
      now: () => now,
      allowLegacySwapFees: false,
      balances: async (owners) => {
        if (supply == null) throw new Error("supply rpc down");
        return { amounts: owners.map((owner) => book.get(owner) ?? 0n), supply };
      },
    });
    const underView = await holder.status(prove(Math.floor(now / 1000) + 120, [justUnder]));
    expect(underView.actionsFree).toBe(false);
    expect(underView.swapFeeBps).toBe(50);
    expect(underView.dailySponsored).toBeNull();
    await expect(holder.admit({
      proof: prove(Math.floor(now / 1000) + 120, [justUnder]),
      vaults: [justUnder.publicKey.toBase58()],
      bytes: splitSwap(payer, user, justUnder.publicKey, 0),
    })).rejects.toThrow(HOLDER_COPY.feeMismatch);
    await holder.admit({
      proof: prove(Math.floor(now / 1000) + 120, [justUnder]),
      vaults: [justUnder.publicKey.toBase58()],
      bytes: splitSwap(payer, user, justUnder.publicKey, 50),
    });

    const exactView = await holder.status(prove(Math.floor(now / 1000) + 150, [exact]));
    expect(exactView.actionsFree).toBe(true);
    expect(exactView.swapFeeBps).toBe(0);
    expect(exactView.feeLabel).toBe(HOLDER_COPY.freeFee);
    expect(exactView.dailySponsored).toBeNull();
    expect(exactView.tierShort).toBe("0.5% · Free");
    await holder.admit({
      proof: prove(Math.floor(now / 1000) + 150, [exact]),
      vaults: [exact.publicKey.toBase58()],
      bytes: splitSwap(payer, user, exact.publicKey, 0),
    });

    const freeView = await holder.status(prove(Math.floor(now / 1000) + 180, [above]));
    expect(freeView.actionsFree).toBe(true);
    expect(freeView.swapFeeBps).toBe(0);
    expect(freeView.feeLabel).toBe(HOLDER_COPY.freeFee);
    expect(freeView.dailySponsored).toBeNull();
    await holder.admit({
      proof: prove(Math.floor(now / 1000) + 180, [above]),
      vaults: [above.publicKey.toBase58()],
      bytes: splitSwap(payer, user, above.publicKey, 0),
    });

    supply = null;
    const down = new HolderService({
      rpcUrl: null,
      programId: PROGRAM,
      now: () => now,
      balances: async () => { throw new Error("supply rpc down"); },
    });
    const fallback = await down.status(prove(Math.floor(now / 1000) + 180, [above]));
    expect(fallback.actionsFree).toBe(false);
    expect(fallback.supplyKnown).toBe(false);
    expect(fallback.swapFeeBps).toBe(80);
    expect(fallback.statusLine).toBe(HOLDER_COPY.supplyFallback);
  });

  it("answers /v1/holder from the signed balances and sponsors only the tier fee", async () => {
    const payer = Keypair.generate();
    const user = Keypair.generate();
    const vault = Keypair.generate();
    const other = Keypair.generate();
    const book = new Map<string, bigint>([
      [vault.publicKey.toBase58(), rawTokens(600_000n)],
      [other.publicKey.toBase58(), rawTokens(400_000n)],
    ]);
    const holder = new HolderService({
      rpcUrl: "http://127.0.0.1:9",
      programId: PROGRAM,
      now: () => Date.parse("2026-12-17T12:00:00.000Z"),
      allowLegacySwapFees: false,
      balances: async (owners) => ({ amounts: owners.map((owner) => book.get(owner) ?? 0n), supply: SUPPLY }),
    });
    const server = createServer({
      cluster: "mainnet-beta",
      programId: VAULT_PROGRAM_ID,
      feePayer: payer,
      rpcUrl: "http://127.0.0.1:9",
      limits: new RateLimits(100, 100, 100, () => Date.parse("2026-12-17T12:00:00.000Z"), 100, 100),
      holder,
      send: async () => "sig",
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const base = `http://127.0.0.1:${address.port}`;
    try {
      const expires = Math.floor(Date.parse("2026-12-17T12:00:00.000Z") / 1000) + 120;
      const proof = prove(expires, [vault, other]);
      const status = await fetch(`${base}/v1/holder`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ proof }),
      });
      expect(status.status).toBe(200);
      const view = await status.json() as { tierId: string; swapFeeBps: number; balance: string };
      expect(view.tierId).toBe("holder");
      expect(view.swapFeeBps).toBe(50);
      expect(view.balance).toBe(rawTokens(1_000_000n).toString());

      const cheap = await fetch(`${base}/v1/relay`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ transaction: Buffer.from(splitSwap(payer, user, vault.publicKey, 50)).toString("base64"), holder: proof }),
      });
      expect(cheap.status).toBe(200);
      const free = await fetch(`${base}/v1/relay`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ transaction: Buffer.from(splitSwap(payer, user, vault.publicKey, 0)).toString("base64"), holder: proof }),
      });
      expect(free.status).toBe(400);
      expect((await free.json() as { error: string }).error).toBe(HOLDER_COPY.feeMismatch);
    } finally {
      server.close();
    }
  });
});
