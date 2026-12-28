import { describe, expect, it } from "vitest";
import {
  AddressLookupTableAccount, ComputeBudgetProgram, Keypair, PublicKey, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import { ATA_PROGRAM, COMPUTE_BUDGET_PROGRAM, DEFAULT_SWAP_FEE_WALLET, SOLANA_PROGRAM_ID, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, WSOL, configuredRelayerUrl, configuredSolanaRpc, configuredSwapFeeWallet, solanaRpcFromBuild } from "../src/shared/solana-net.js";
import { CLOSE_VAULT, OFF_RENT_PAYER, STAGE_DOMAIN, VAULT_LEN, b58encode, describeAction, isVaultDomain, pendingHash, readRentPayer, stageMessage } from "../src/shared/solana-vault.js";
import { compileV0, lookupAddresses, setComputeUnitLimit, setComputeUnitPrice } from "../src/shared/solana-tx.js";
import { CASH_MINT, JUPUSD_MINT, PYUSD_MINT, USDC_MINT, USDG_MINT, USDT_MINT, aetherFeeLine, assembleHopInstructions, combinedPriceImpact, compileQuotedSwap, compileSplitSwap, compileVaultSwap, feeCharge, feeMintForSwap, formatAmount, guaranteedPrice, hopSwapLegs, innerSwapInstructions, isJupiterHost, jupiterOrderIsBlocked, jupiterOrderIsOurs, jupiterOrderQuery, jupiterOrderResponse, jupiterQuotePath, jupiterWillAcceptSignedBytes, loadedAccountsMessage, quotedCosts, rentExemptLamports, rfqRouteMessage, settledSwapInstructions, swapCpiAction, swapFeeAccount, swapFeeRaw, swapNeedsSolHop, swapPreviewLines, swapWithdrawLamports, unwrapVaultSol, vaultPaidAtaOpens, withSolUnwrap, withoutRepeatedAtaCreates, withoutVaultAtaCreates, JUPITERZ_MESSAGE, JUPITERZ_PROGRAM, type JupiterInstruction } from "../src/shared/solana-swap.js";

describe("Solana swap transaction", () => {
  it("compiles a v0 transaction the same way as web3.js", () => {
    const payer = Keypair.generate();
    const vault = Keypair.generate().publicKey;
    const pooled = Array.from({ length: 12 }, () => Keypair.generate().publicKey);
    const tableKey = Keypair.generate().publicKey;
    const blockhash = Keypair.generate().publicKey;
    const data = Uint8Array.from([1, 2, 3, 4]);
    const table = new AddressLookupTableAccount({
      key: tableKey,
      state: {
        deactivationSlot: BigInt("0xffffffffffffffff"),
        lastExtendedSlot: 0,
        lastExtendedSlotStartIndex: 0,
        authority: undefined,
        addresses: pooled,
      },
    });
    const message = new TransactionMessage({
      payerKey: payer.publicKey,
      recentBlockhash: blockhash.toBase58(),
      instructions: [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000 }),
        {
          programId: new PublicKey(SOLANA_PROGRAM_ID),
          keys: [
            { pubkey: vault, isSigner: false, isWritable: true },
            ...pooled.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })),
          ],
          data: Buffer.from(data),
        },
      ],
    }).compileToV0Message([table]);
    const expected = new VersionedTransaction(message).serialize();
    const ours = compileV0({
      payer: payer.publicKey.toBytes(),
      blockhash: blockhash.toBytes(),
      lookups: [{ key: tableKey.toBytes(), addresses: pooled.map((k) => k.toBytes()) }],
      instructions: [
        { programId: new PublicKey(COMPUTE_BUDGET_PROGRAM).toBytes(), keys: [], data: setComputeUnitLimit(1_400_000) },
        { programId: new PublicKey(COMPUTE_BUDGET_PROGRAM).toBytes(), keys: [], data: setComputeUnitPrice(1_000n) },
        {
          programId: new PublicKey(SOLANA_PROGRAM_ID).toBytes(),
          data,
          keys: [
            { pubkey: vault.toBytes(), isSigner: false, isWritable: true },
            ...pooled.map((k) => ({ pubkey: k.toBytes(), isSigner: false, isWritable: true })),
          ],
        },
      ],
    });
    expect(Buffer.from(ours)).toEqual(Buffer.from(expected));
    expect(ours.length).toBeLessThanOrEqual(1232);
  });

  it("wraps a direct route in one vault instruction that fits a packet", () => {
    const payer = Keypair.generate().publicKey.toBytes();
    const vault = Keypair.generate().publicKey;
    const pools = Array.from({ length: 24 }, () => Keypair.generate().publicKey);
    const programs = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"].map((s) => new PublicKey(s));
    const accounts = (n: number, writable: boolean) => pools.slice(0, n).map((key) => ({
      pubkey: key.toBase58(), isSigner: false, isWritable: writable,
    }));
    const ix = (program: PublicKey, n: number, data: string): JupiterInstruction => ({
      programId: program.toBase58(),
      accounts: [{ pubkey: vault.toBase58(), isSigner: true, isWritable: true }, ...accounts(n, true)],
      data,
    });
    const inner = [
      ix(programs[1], 4, "AQ=="),
      ix(programs[0], 2, "AQ=="),
      ix(programs[2], 24, Buffer.from(new Uint8Array(4)).toString("base64")),
      ix(programs[0], 2, "AQ=="),
      ix(programs[1], 4, "AQ=="),
      ix(programs[0], 1, "AQ=="),
    ];
    expect(innerSwapInstructions({ swapInstruction: inner[2], setupInstructions: inner.slice(0, 2), cleanupInstruction: inner[3], otherInstructions: inner.slice(4) })).toHaveLength(6);
    const tableKey = Keypair.generate().publicKey;
    const lookups = [{ key: tableKey.toBytes(), addresses: [...pools, ...programs, vault].map((k) => k.toBytes()) }];
    const action = swapCpiAction(vault.toBytes(), inner);
    const spend = new Uint8Array(747 + action.length);
    spend[0] = 1;
    spend.set(action, 747);
    const bytes = compileVaultSwap({
      feePayer: payer,
      vault: vault.toBytes(),
      blockhash: Keypair.generate().publicKey.toBytes(),
      spendData: spend,
      inner,
      lookups,
    });
    expect(bytes.length).toBeLessThanOrEqual(4096);
    expect(bytes.length).toBeGreaterThan(1232);
    expect(bytes[0]).toBe(0x81);
    // The live route does not fit, and the system program will not debit the vault.
    // The swap withdraws to the signing key and Jupiter runs from there.
    const user = Keypair.generate().publicKey;
    const wide = compileSplitSwap({
      feePayer: payer,
      user: user.toBytes(),
      vault: vault.toBytes(),
      blockhash: Keypair.generate().publicKey.toBytes(),
      withdrawData: spend,
      outputMint: new PublicKey(USDC_MINT).toBytes(),
      inner: [{
        programId: programs[2].toBase58(),
        accounts: [{ pubkey: user.toBase58(), isSigner: true, isWritable: true }],
        data: Buffer.from([1]).toString("base64"),
      }],
    });
    expect(wide[0]).toBe(0x81);
    expect(wide[1]).toBe(2);
    expect(wide.length).toBeLessThanOrEqual(4096);
    const mask = new DataView(wide.buffer, wide.byteOffset, wide.byteLength).getUint32(4, true);
    expect(mask & 0b1111).toBe(0b1111);
  });

  it("pays token-account rent from the signing key, not the vault", () => {
    const payer = Keypair.generate().publicKey.toBytes();
    const user = Keypair.generate().publicKey;
    const vault = Keypair.generate().publicKey;
    const mint = new PublicKey(USDC_MINT);
    const ata = Keypair.generate().publicKey;
    const tokenProgram = new PublicKey(TOKEN_PROGRAM);
    const create = Buffer.from([1]).toString("base64");
    const inner: JupiterInstruction[] = [{
      programId: ATA_PROGRAM,
      data: create,
      accounts: [
        { pubkey: vault.toBase58(), isSigner: true, isWritable: true },
        { pubkey: ata.toBase58(), isSigner: false, isWritable: true },
        { pubkey: vault.toBase58(), isSigner: false, isWritable: false },
        { pubkey: mint.toBase58(), isSigner: false, isWritable: false },
        { pubkey: "11111111111111111111111111111111", isSigner: false, isWritable: false },
        { pubkey: tokenProgram.toBase58(), isSigner: false, isWritable: false },
      ],
    }, {
      programId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
      data: Buffer.from([9]).toString("base64"),
      accounts: [{ pubkey: vault.toBase58(), isSigner: true, isWritable: true }],
    }];
    expect(vaultPaidAtaOpens(vault.toBase58(), inner)[0]).toMatchObject({ ata: ata.toBase58(), idempotent: true });
    const destructive = [{ ...inner[0], data: Buffer.from([0]).toString("base64") }, inner[1]];
    expect(withoutVaultAtaCreates(vault.toBase58(), destructive)).toHaveLength(1);
    const wsolAta = Keypair.generate().publicKey;
    const outAta = Keypair.generate().publicKey;
    const createAta = (ata: PublicKey, mint: PublicKey): JupiterInstruction => ({
      programId: ATA_PROGRAM,
      data: Buffer.from([1]).toString("base64"),
      accounts: [
        { pubkey: vault.toBase58(), isSigner: true, isWritable: true },
        { pubkey: ata.toBase58(), isSigner: false, isWritable: true },
        { pubkey: vault.toBase58(), isSigner: false, isWritable: false },
        { pubkey: mint.toBase58(), isSigner: false, isWritable: false },
        { pubkey: "11111111111111111111111111111111", isSigner: false, isWritable: false },
        { pubkey: tokenProgram.toBase58(), isSigner: false, isWritable: false },
      ],
    });
    const hopCreates = [
      createAta(wsolAta, new PublicKey(WSOL)),
      inner[1]!,
      createAta(wsolAta, new PublicKey(WSOL)),
      createAta(outAta, mint),
      inner[1]!,
    ];
    expect(vaultPaidAtaOpens(vault.toBase58(), hopCreates).map((row) => row.ata)).toEqual([wsolAta.toBase58(), outAta.toBase58()]);
    expect(withoutRepeatedAtaCreates(hopCreates.slice(0, 2), hopCreates.slice(2)).map((row) => row.accounts[1]?.pubkey ?? row.programId)).toEqual([
      outAta.toBase58(),
      inner[1]!.programId,
    ]);
    expect(assembleHopInstructions(
      { setupInstructions: [createAta(wsolAta, new PublicKey(WSOL))], swapInstruction: inner[1]! },
      { setupInstructions: [createAta(wsolAta, new PublicKey(WSOL)), createAta(outAta, mint)], swapInstruction: inner[1]!, tokenLedgerInstruction: inner[1]! },
    ).filter((row) => row.programId === ATA_PROGRAM).map((row) => row.accounts[1]?.pubkey)).toEqual([wsolAta.toBase58(), outAta.toBase58()]);
    const action = swapCpiAction(vault.toBytes(), inner);
    const spend = new Uint8Array(747 + action.length);
    spend[0] = 1;
    spend.set(action, 747);
    const bytes = compileVaultSwap({
      feePayer: payer,
      vault: vault.toBytes(),
      blockhash: Keypair.generate().publicKey.toBytes(),
      spendData: spend,
      inner,
      lookups: [],
      user: user.toBytes(),
      rentData: spend,
      opens: [{ ata: ata.toBytes(), owner: vault.toBytes(), mint: mint.toBytes(), tokenProgram: tokenProgram.toBytes() }],
    });
    expect(bytes[0]).toBe(0x81);
    expect(bytes[1]).toBe(2);
    expect(bytes.length).toBeLessThanOrEqual(4096);
  });

  it("withdraws the swap input and closes temporary accounts back to the vault", () => {
    const raw = new Uint8Array(17);
    const view = new DataView(raw.buffer);
    view.setBigUint64(0, 2575n, true);
    view.setFloat64(8, 1, true);
    expect(rentExemptLamports(raw, 165)).toBe(754_475n);
    const rent = 754_475n;
    const input = 10_000_000n;
    expect(swapWithdrawLamports({
      input, rent, vaultAtaExists: true, userAtaExists: false, wsolAtaExists: false,
    })).toEqual({ withdraw: input + rent + rent, net: input });
    expect(swapWithdrawLamports({
      input, rent, vaultAtaExists: false, userAtaExists: true, wsolAtaExists: true,
    })).toEqual({ withdraw: input + rent, net: input + rent });
    const user = Keypair.generate().publicKey;
    const vault = Keypair.generate().publicKey;
    const wsol = Keypair.generate().publicKey;
    const settled = settledSwapInstructions({
      user: user.toBytes(),
      vault: vault.toBytes(),
      outputMint: new PublicKey(USDC_MINT).toBytes(),
      closeUserAta: true,
      sweepLamports: 5_491_050n,
      inner: [{
        programId: TOKEN_PROGRAM,
        accounts: [
          { pubkey: wsol.toBase58(), isSigner: false, isWritable: true },
          { pubkey: user.toBase58(), isSigner: false, isWritable: true },
          { pubkey: user.toBase58(), isSigner: true, isWritable: true },
        ],
        data: Buffer.from([9]).toString("base64"),
      }],
    });
    expect(Buffer.from(settled[0].accounts[1].key)).toEqual(Buffer.from(vault.toBytes()));
    expect(settled[1].data[0]).toBe(9);
    expect(Buffer.from(settled[1].accounts[1].key)).toEqual(Buffer.from(vault.toBytes()));
    expect(Buffer.from(settled[1].accounts[2].key)).toEqual(Buffer.from(user.toBytes()));
    const sweep = settled[2];
    expect(sweep.data[0]).toBe(2);
    expect(new DataView(sweep.data.buffer, sweep.data.byteOffset, sweep.data.byteLength).getBigUint64(4, true)).toBe(5_491_050n);
    expect(Buffer.from(sweep.accounts[1].key)).toEqual(Buffer.from(vault.toBytes()));
    const lines = swapPreviewLines(
      { symbol: "SOL", amount: input.toString(), decimals: 9, mint: WSOL },
      { symbol: "USDC", amount: "552588", decimals: 6, mint: USDC_MINT },
      6,
      { amount: "80000", decimals: 9, symbol: "SOL" },
    );
    expect(lines[0].value).toBe("0.01 SOL");
    expect(lines.find((line) => line.label === "Aetherbase fee 0.8%")?.value).toBe("0.00008 SOL");
  });

  it("refuses a route with too many instructions", () => {
    const ix = { programId: SOLANA_PROGRAM_ID, accounts: [{ pubkey: Keypair.generate().publicKey.toBase58(), isSigner: false, isWritable: true }], data: "AQ==" };
    expect(() => innerSwapInstructions({
      swapInstruction: ix,
      setupInstructions: [ix, ix, ix, ix],
      otherInstructions: [ix, ix, ix, ix],
    })).toThrow(/8 instructions/);
  });

  it("reads lookup-table addresses from byte 56 and describes the amounts", () => {
    const key = Keypair.generate().publicKey.toBytes();
    const data = new Uint8Array(56 + 32);
    data.set(key, 56);
    expect(Array.from(lookupAddresses(data)[0])).toEqual(Array.from(key));
    expect(formatAmount("5646580", 6)).toBe("5.64658");
    expect(formatAmount("100000000", 9)).toBe("0.1");
  });

  it("keeps the stage message on its own domain and leaves RPC config empty", () => {
    const message = stageMessage(new Uint8Array(32).fill(1), new Uint8Array(32).fill(2), new Uint8Array(32).fill(3), new Uint8Array(897));
    expect(new TextDecoder().decode(message.subarray(0, STAGE_DOMAIN.length))).toBe(STAGE_DOMAIN);
    expect(isVaultDomain(message)).toBe(true);
    expect(pendingHash(new Uint8Array(32), new Uint8Array(4)).length).toBe(32);
    expect(configuredSolanaRpc()).toBe("");
    expect(solanaRpcFromBuild("http://localhost:8787/v1/rpc")).toBe("http://localhost:8787/v1/rpc");
    expect(solanaRpcFromBuild("http://127.0.0.1:8787/v1/rpc")).toBe("http://127.0.0.1:8787/v1/rpc");
    expect(solanaRpcFromBuild("https://rpc.example")).toBe("https://rpc.example");
    expect(solanaRpcFromBuild("http://evil.example/v1/rpc")).toBe("");
    expect(configuredRelayerUrl()).toBe("");
    expect(configuredSwapFeeWallet()).toBe(DEFAULT_SWAP_FEE_WALLET);
  });

  it("adds an 80 bps platform fee only when a fee wallet is configured", () => {
    const usdc = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
    const withFee = jupiterQuotePath(WSOL, usdc, "1000000000", 80);
    expect(withFee).toContain("platformFeeBps=80");
    expect(jupiterQuotePath(WSOL, usdc, "1000000000", null)).not.toContain("platformFee");
    expect(swapFeeRaw("9920")).toBe("80");
    expect(swapFeeRaw("100", "42")).toBe("42");
    const wallet = Keypair.generate().publicKey;
    const mint = new PublicKey(usdc);
    const [ata] = PublicKey.findProgramAddressSync(
      [wallet.toBuffer(), new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA").toBuffer(), mint.toBuffer()],
      new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"),
    );
    expect(swapFeeAccount(wallet.toBase58(), usdc)).toBe(ata.toBase58());
    expect(swapFeeAccount(DEFAULT_SWAP_FEE_WALLET, "So11111111111111111111111111111111111111112")).toBe("BtjezxYtPDFxmEbLBXRxZngLoSjw9rvq5MyEAc1KPcCH");
    expect(swapFeeAccount(DEFAULT_SWAP_FEE_WALLET, usdc)).toBe("9XguCjdcWdeXoqqcjKxgHz3BP1a95wAps8LrxNaRZmqZ");
    expect(swapFeeAccount(DEFAULT_SWAP_FEE_WALLET, "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB")).toBe("3NBqN9385VGjsawXw25V9xeSa2b2H1RKjq4641FwHJhf");
    const lines = swapPreviewLines(
      { symbol: "SOL", amount: "1000000000", decimals: 9, mint: WSOL },
      { symbol: "USDC", amount: "99200000", decimals: 6, mint: usdc },
      2,
      { amount: "800000", decimals: 6, symbol: "USDC" },
    );
    expect(lines.find((line) => line.label === "Aetherbase fee 0.8%")?.value).toBe("0.8 USDC");
    expect(aetherFeeLine("800000", 6, "USDC").label).toBe("Aetherbase fee 0.8%");
    expect(aetherFeeLine("500000", 6, "USDC", 50).label).toBe("Aetherbase fee 0.5%");
    expect(aetherFeeLine("250000", 6, "USDC", 25).label).toBe("Aetherbase fee 0.25%");
    expect(aetherFeeLine("0", 6, "USDC", 0).label).toBe("Aetherbase fee 0%");
    expect(swapPreviewLines(
      { symbol: "SOL", amount: "1000000000", decimals: 9, mint: WSOL },
      { symbol: "USDC", amount: "100000000", decimals: 6, mint: usdc },
      1,
      { amount: "0", decimals: 6, symbol: "USDC", bps: 0 },
    ).find((line) => line.label === "Aetherbase fee 0%")?.value).toBe("0 USDC");
    const plain = swapPreviewLines(
      { symbol: "SOL", amount: "1000000000", decimals: 9, mint: WSOL },
      { symbol: "USDC", amount: "100000000", decimals: 6, mint: usdc },
      2,
    );
    expect(plain.some((line) => /fee/i.test(line.label))).toBe(false);
    const withRent = swapPreviewLines(
      { symbol: "SOL", amount: "20000000", decimals: 9, mint: WSOL },
      { symbol: "USDC", amount: "1000000", decimals: 6, mint: usdc },
      2,
      undefined,
      2_039_280n,
    );
    expect(withRent.find((line) => line.label === "You pay")?.value).toBe("0.02 SOL");
    expect(withRent.find((line) => line.label === "Token account rent")?.value).toBe("0.00203928 SOL");
    expect(jupiterQuotePath(WSOL, usdc, "1", 80, "V2")).toContain("instructionVersion=V2");
    expect(jupiterQuotePath(WSOL, usdc, "1", 80)).not.toContain("instructionVersion");
    expect(jupiterQuotePath(WSOL, usdc, "1", null, "V2")).not.toContain("instructionVersion");
    expect(jupiterQuotePath(WSOL, usdc, "1", null)).toContain("excludeDexes=Whirlpool");
    expect(jupiterQuotePath(WSOL, usdc, "1", null)).toContain("JupiterRfqV2");
    expect(jupiterQuotePath(WSOL, usdc, "1", null, null, 50, [], 64)).toContain("maxAccounts=64");
    expect(jupiterQuotePath(WSOL, usdc, "1", null, null, 50, [])).not.toContain("excludeDexes");
    expect(isJupiterHost("https://jup.ag")).toBe(true);
    expect(isJupiterHost("https://app.kamino.finance")).toBe(false);
    const order = jupiterOrderQuery("https://api.jup.ag/swap/v2a/order?inputMint=" + WSOL + "&outputMint=" + usdc + "&amount=1000&taker=vault");
    expect(order).toMatchObject({ inputMint: WSOL, outputMint: usdc, amount: "1000", taker: "vault" });
    expect(jupiterOrderQuery("https://api.jup.ag/swap/v1/quote?inputMint=a&outputMint=b&amount=1")).toBeNull();
    expect(rfqRouteMessage([JUPITERZ_PROGRAM])).toBe(JUPITERZ_MESSAGE);
    expect(rfqRouteMessage([TOKEN_PROGRAM])).toBeNull();
    const quotedVault = new Uint8Array(32).fill(4);
    const quoted = compileQuotedSwap({
      vault: quotedVault,
      blockhash: new Uint8Array(32).fill(7),
      instructions: [{
        programId: TOKEN_PROGRAM,
        data: btoa("x"),
        accounts: [
          { pubkey: b58encode(quotedVault), isSigner: true, isWritable: true },
          { pubkey: b58encode(new Uint8Array(32).fill(8)), isSigner: true, isWritable: false },
        ],
      }],
    });
    expect(quoted[0]).toBe(1);
    expect(quoted[1 + 64]).toBe(0x80);
    const limit = new Uint8Array(5);
    limit[0] = 2;
    new DataView(limit.buffer).setUint32(1, 1_000_000, true);
    const price = new Uint8Array(9);
    price[0] = 3;
    new DataView(price.buffer).setBigUint64(1, 1_000n, true);
    const costs = quotedCosts([
      { programId: COMPUTE_BUDGET_PROGRAM, accounts: [], data: btoa(String.fromCharCode(...limit)) },
      { programId: COMPUTE_BUDGET_PROGRAM, accounts: [], data: btoa(String.fromCharCode(...price)) },
    ]);
    expect(costs.prioritizationFeeLamports).toBe(1000);
    expect(guaranteedPrice("50", "100")).toBe("0.5");
    const orderBody = jupiterOrderResponse({
      inputMint: WSOL,
      outputMint: usdc,
      taker: "vault",
      slippageBps: 50,
      quote: { inAmount: "1000", outAmount: "2000", otherAmountThreshold: "1900", priceImpactPct: 0.001, swapUsdValue: 1.25, timeTaken: 0.004, routePlan: [] },
      transaction: "abcd",
      transactionVersion: 0,
      lastValidBlockHeight: "99",
      inUsdValue: 1.2,
      outUsdValue: 1.19,
      signatureFeeLamports: 5000,
      prioritizationFeeLamports: 1,
      rentFeeLamports: 0,
      requestId: "req",
    });
    for (const field of ["feeMint", "feeBps", "platformFee", "jitOptimized", "signatureFeeLamports", "signatureFeePayer", "prioritizationFeeLamports", "prioritizationFeePayer", "rentFeeLamports", "rentFeePayer", "lastValidBlockHeight", "guaranteedPrice", "inUsdValue", "outUsdValue", "swapUsdValue", "priceImpact", "transactionVersion", "totalTime"]) {
      expect(orderBody[field]).not.toBeUndefined();
    }
    expect(orderBody.transactionVersion).toBe(0);
    expect(orderBody.lastValidBlockHeight).toBe("99");
    expect(orderBody.priceImpact).toBeCloseTo(0.1);
    expect(orderBody.jitOptimized).toBe(false);
    expect(orderBody.rentFeePayer).toBeNull();
    expect(orderBody.signatureFeePayer).toBe("vault");
    expect(orderBody.totalTime).toBe(4);
    expect(orderBody.guaranteedPrice).toBe(false);
    expect(jupiterOrderIsBlocked(JSON.stringify(orderBody))).toBe(false);
    expect(jupiterOrderIsBlocked(JSON.stringify({ router: "jupiterz", transaction: "abcd" }))).toBe(true);
    expect(jupiterOrderIsBlocked(JSON.stringify({ router: "metis", transaction: JUPITERZ_PROGRAM }))).toBe(true);
    expect(jupiterWillAcceptSignedBytes("Your wallet changed this transaction before signing it, so it was not sent.")).toBe(true);
    expect(jupiterWillAcceptSignedBytes("Clean wallet returned an invalid transaction signature for the vault")).toBe(true);
    expect(jupiterWillAcceptSignedBytes("Clean wallet returned different transaction message bytes")).toBe(true);
    expect(jupiterWillAcceptSignedBytes("User refused the operation")).toBe(false);
    expect(typeof orderBody.feeBps).toBe("number");
    expect(typeof orderBody.feeMint).toBe("string");
    expect(typeof orderBody.lastValidBlockHeight).toBe("string");
    expect(typeof orderBody.priceImpactPct).toBe("string");
    expect(typeof orderBody.transactionVersion).toBe("number");
    expect((orderBody.platformFee as { feeBps: unknown }).feeBps).toEqual(expect.any(Number));
    expect(loadedAccountsMessage({ InstructionError: [0, "MaxLoadedAccountsDataSizeExceeded"] })).toMatch(/8 MiB/);
    expect(loadedAccountsMessage("ok")).toBeNull();
    const vaultKey = Keypair.generate().publicKey;
    const once = withSolUnwrap(vaultKey.toBase58(), [{
      programId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
      data: Buffer.from([1]).toString("base64"),
      accounts: [{ pubkey: vaultKey.toBase58(), isSigner: true, isWritable: true }],
    }]);
    expect(once).toHaveLength(2);
    expect(once[1]).toEqual(unwrapVaultSol(vaultKey.toBase58()));
    expect(withSolUnwrap(vaultKey.toBase58(), once)).toHaveLength(2);
    const action = swapCpiAction(vaultKey.toBytes(), once);
    expect(action[0]).toBe(2);
    expect(swapFeeRaw("1000000000", "999", 80, "input")).toBe("8000000");
  });

  it("charges SOL, then USDC, then USDT, then the other base tokens, and never a hop pair", () => {
    const other = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
    const otherOut = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    expect(feeMintForSwap(WSOL, USDC_MINT)).toEqual({ mint: WSOL, side: "input" });
    expect(feeMintForSwap(USDC_MINT, WSOL)).toEqual({ mint: WSOL, side: "output" });
    expect(feeMintForSwap(WSOL, USDT_MINT)).toEqual({ mint: WSOL, side: "input" });
    expect(feeMintForSwap(USDT_MINT, USDC_MINT)).toEqual({ mint: USDC_MINT, side: "output" });
    expect(feeMintForSwap(USDC_MINT, USDT_MINT)).toEqual({ mint: USDC_MINT, side: "input" });
    expect(feeMintForSwap(USDT_MINT, other)).toEqual({ mint: USDT_MINT, side: "input" });
    expect(feeMintForSwap(other, USDT_MINT)).toEqual({ mint: USDT_MINT, side: "output" });
    expect(feeMintForSwap(PYUSD_MINT, other)).toEqual({ mint: PYUSD_MINT, side: "input" });
    expect(feeMintForSwap(other, CASH_MINT)).toEqual({ mint: CASH_MINT, side: "output" });
    expect(feeMintForSwap(JUPUSD_MINT, USDG_MINT)).toEqual({ mint: JUPUSD_MINT, side: "input" });
    expect(feeMintForSwap(other, otherOut)).toBeNull();
    expect(swapNeedsSolHop(other, otherOut)).toBe(true);
    expect(swapNeedsSolHop(other, USDC_MINT)).toBe(false);
    expect(swapNeedsSolHop(PYUSD_MINT, other)).toBe(false);

    const wallet = Keypair.generate().publicKey;
    const mint = new PublicKey(PYUSD_MINT);
    const [token2022Ata] = PublicKey.findProgramAddressSync(
      [wallet.toBuffer(), new PublicKey(TOKEN_2022_PROGRAM).toBuffer(), mint.toBuffer()],
      new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"),
    );
    const [classicAta] = PublicKey.findProgramAddressSync(
      [wallet.toBuffer(), new PublicKey(TOKEN_PROGRAM).toBuffer(), mint.toBuffer()],
      new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"),
    );
    expect(swapFeeAccount(wallet.toBase58(), PYUSD_MINT, TOKEN_2022_PROGRAM)).toBe(token2022Ata.toBase58());
    expect(swapFeeAccount(wallet.toBase58(), PYUSD_MINT)).toBe(classicAta.toBase58());
    expect(token2022Ata.toBase58()).not.toBe(classicAta.toBase58());

    const present = feeCharge({
      inputMint: other,
      outputMint: PYUSD_MINT,
      feeWallet: wallet.toBase58(),
      tokenProgram: TOKEN_2022_PROGRAM,
      ataExists: true,
    });
    expect(present).toMatchObject({
      mint: PYUSD_MINT,
      side: "output",
      account: token2022Ata.toBase58(),
      tokenProgram: TOKEN_2022_PROGRAM,
      instructionVersion: "V2",
    });
    expect(feeCharge({
      inputMint: other,
      outputMint: otherOut,
      feeWallet: wallet.toBase58(),
      tokenProgram: TOKEN_PROGRAM,
      ataExists: true,
    })).toBeNull();
    expect(feeCharge({
      inputMint: WSOL,
      outputMint: USDC_MINT,
      feeWallet: DEFAULT_SWAP_FEE_WALLET,
      tokenProgram: TOKEN_PROGRAM,
      ataExists: true,
    })).toMatchObject({
      mint: WSOL,
      side: "input",
      account: "BtjezxYtPDFxmEbLBXRxZngLoSjw9rvq5MyEAc1KPcCH",
      instructionVersion: null,
    });
    expect(feeCharge({
      inputMint: WSOL,
      outputMint: USDC_MINT,
      feeWallet: DEFAULT_SWAP_FEE_WALLET,
      tokenProgram: TOKEN_PROGRAM,
      ataExists: false,
    })).toBeNull();
    expect(feeCharge({
      inputMint: other,
      outputMint: PYUSD_MINT,
      feeWallet: wallet.toBase58(),
      tokenProgram: "11111111111111111111111111111111",
      ataExists: true,
    })).toBeNull();
    const ix = (n: number): JupiterInstruction => ({
      programId: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
      data: Buffer.from([n]).toString("base64"),
      accounts: [{ pubkey: Keypair.generate().publicKey.toBase58(), isSigner: false, isWritable: true }],
    });
    expect(hopSwapLegs([ix(1), ix(2)], [ix(3)])).toHaveLength(1);
    expect(hopSwapLegs([ix(1), ix(2), ix(3), ix(4), ix(5)], [ix(6), ix(7), ix(8), ix(9)])).toHaveLength(2);
    expect(combinedPriceImpact("0.01", "0.02")).toBe(String(1 - 0.99 * 0.98));
    expect(assembleHopInstructions(
      { setupInstructions: [ix(4)], swapInstruction: ix(1) },
      { swapInstruction: ix(2), tokenLedgerInstruction: ix(3) },
    ).map((row) => row.data)).toEqual([ix(4).data, ix(3).data, ix(1).data, ix(2).data]);
    const wide = ix(10);
    wide.accounts = Array.from({ length: 33 }, () => ({ pubkey: Keypair.generate().publicKey.toBase58(), isSigner: false, isWritable: true }));
    expect(() => hopSwapLegs([wide], [ix(11)])).toThrow(/8 instructions/);
  });

  it("reads the rent payer from the end of the vault and describes a close", () => {
    const data = new Uint8Array(VAULT_LEN);
    data.set([9], OFF_RENT_PAYER);
    expect(readRentPayer(data)[0]).toBe(9);
    expect(describeAction(CLOSE_VAULT)[0]?.value).toBe("Close the vault and return its rent");
  });
});

describe("jupiterOrderIsOurs", () => {
  const VAULT = "Vau1tAddress1111111111111111111111111111111";
  const PHANTOM = "Phant0mAddress11111111111111111111111111111";
  const order = (taker?: string) =>
    `https://jup.ag/api/ultra/v1/order?inputMint=${USDC_MINT}&outputMint=${WSOL}&amount=100000${taker ? `&taker=${taker}` : ""}`;

  it("lets every order through when Aetherbase is not connected on the page", () => {
    expect(jupiterOrderIsOurs(order(PHANTOM), "", null)).toBe(false);
    expect(jupiterOrderIsOurs(order(), "", null)).toBe(false);
    expect(jupiterOrderIsOurs(order(VAULT), "", null)).toBe(false);
  });

  it("lets another wallet's order through while Aetherbase is connected", () => {
    expect(jupiterOrderIsOurs(order(PHANTOM), "", VAULT)).toBe(false);
    expect(jupiterOrderIsOurs("https://jup.ag/api/ultra/v1/order", JSON.stringify({ inputMint: USDC_MINT, outputMint: WSOL, amount: "1", taker: PHANTOM }), VAULT)).toBe(false);
  });

  it("rebuilds the vault's own order, and one with no taker or one it cannot read", () => {
    expect(jupiterOrderIsOurs(order(VAULT), "", VAULT)).toBe(true);
    expect(jupiterOrderIsOurs(order(), "", VAULT)).toBe(true);
    expect(jupiterOrderIsOurs("https://jup.ag/api/ultra/v1/order", "", VAULT)).toBe(true);
  });
});
