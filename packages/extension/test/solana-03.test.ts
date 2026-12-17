import { describe, expect, it } from "vitest";
import { ed25519 } from "@noble/curves/ed25519";
import { compileLegacy, compileV0, lookupAddresses } from "../src/shared/solana-tx.js";
import { associatedTokenAddress, b58decode, b58encode, findPursePda, solTransferAction } from "../src/shared/solana-vault.js";
import { SOLANA_ACCOUNT_FEATURES, SOLANA_TX_VERSIONS, payWithPurse, raydiumCheckPass, readDappTransaction, routeAtaOpens, rpcStandIn, stampFirstSignature, transactionMessage } from "../src/shared/solana-dapp.js";
import { dappHardBlock, flagsForDeltas, flagsForInstructions, mergeFlags } from "../src/shared/solana-risk.js";
import { parseChainTransaction, parseSignatureList } from "../src/shared/solana-history.js";
import { keyFromMnemonic, keyFromPrivate, planSweep, publicFromSecret, QUANTUM_EXPOSURE } from "../src/shared/solana-import.js";
import { bodyMentionsSecret, paymasterHost, sponsoredDeploy, sponsoredInvoke } from "../src/shared/paymaster.js";
import { mldsaFromSeed, mldsaSign, mldsaVerify, MLDSA_PK, MLDSA_SIG } from "../src/shared/mldsa.js";
import { ATA_PROGRAM, COMPUTE_BUDGET_PROGRAM, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "../src/shared/solana-net.js";
import { compileDappWrap } from "../src/shared/solana-swap.js";
import { compileV1 } from "../src/shared/solana-v1.js";

const vault = ed25519.getPublicKey(new Uint8Array(32).fill(4));
const other = ed25519.getPublicKey(new Uint8Array(32).fill(5));
const hash = new Uint8Array(32).fill(9);

function legacy(payer: Uint8Array, ix: { program: Uint8Array; accounts: Uint8Array[]; data: Uint8Array }, signers: Uint8Array[] = [payer]) {
  return compileLegacy({
    signers,
    writableUnsigned: ix.accounts.filter((key) => !signers.some((s) => b58encode(s) === b58encode(key))),
    readonlyUnsigned: [ix.program],
    blockhash: hash,
    instructions: [ix],
  });
}

describe("dapp wrap", () => {
  it("wraps a SOL transfer from the vault", () => {
    const data = new Uint8Array(12);
    new DataView(data.buffer).setUint32(0, 2, true);
    new DataView(data.buffer).setBigUint64(4, 1_500_000n, true);
    const tx = legacy(vault, { program: b58decode(SYSTEM_PROGRAM), accounts: [vault, other], data });
    const read = readDappTransaction(tx, vault);
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.plan).toEqual({ kind: "sol", dest: other, lamports: 1_500_000n });
  });

  it("wraps an SPL transfer the vault authorises", () => {
    const data = new Uint8Array(9);
    data[0] = 3;
    new DataView(data.buffer).setBigUint64(1, 42n, true);
    const source = new Uint8Array(32).fill(6);
    const dest = new Uint8Array(32).fill(7);
    const tx = legacy(vault, { program: b58decode(TOKEN_PROGRAM), accounts: [source, dest, vault], data });
    const read = readDappTransaction(tx, vault);
    expect(read.ok).toBe(true);
    if (read.ok && read.plan.kind === "spl") expect(read.plan.amount).toBe(42n);
  });

  it("refuses a lookup table, the wrong fee payer, another signer, and v1", () => {
    const table = new Uint8Array(32).fill(3);
    const v0 = compileV0({
      payer: vault,
      blockhash: hash,
      lookups: [{ key: table, addresses: [other] }],
      instructions: [{ programId: b58decode(SYSTEM_PROGRAM), keys: [{ pubkey: vault, isSigner: true, isWritable: true }, { pubkey: other, isSigner: false, isWritable: true }], data: solTransferAction(other, 1n).slice(0, 0) }],
    });
    // compileV0 drops the lookup when the address is also static. Force the message bit by using a tx whose only extra account is looked up.
    const looked = readDappTransaction(v0, vault);
    expect(looked.ok).toBe(false);
    if (!looked.ok) expect(looked.message).toMatch(/lookup table/);
    const wrong = legacy(other, { program: b58decode(SYSTEM_PROGRAM), accounts: [other, vault], data: new Uint8Array(12) });
    const refused = readDappTransaction(wrong, vault);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.message).toMatch(/fee payer/);
    const two = legacy(vault, { program: b58decode(TOKEN_PROGRAM), accounts: [vault], data: Uint8Array.of(1) }, [vault, other]);
    const extra = readDappTransaction(two, vault);
    expect(extra.ok).toBe(false);
    if (!extra.ok) expect(extra.message).toMatch(/another account/);
    expect(readDappTransaction(Uint8Array.of(0x81, 1), vault).ok).toBe(false);
  });

  it("names an address lookup table when the message has one", () => {
    // Minimal v0: prefix, one signature slot, versioned header, one key, empty ix, one lookup.
    const body = [
      0x80, 1, 0, 0, 1, ...vault, ...hash, 0, 1, ...new Uint8Array(32).fill(8), 1, 1, 2,
    ];
    const tx = new Uint8Array(1 + 64 + body.length);
    tx[0] = 1;
    tx.set(body, 65);
    const read = readDappTransaction(tx, vault);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.message).toMatch(/lookup table/);
  });

  it("uses a loaded lookup table and still blocks a dangerous instruction", () => {
    expect([...SOLANA_ACCOUNT_FEATURES]).toEqual([
      "solana:signAndSendTransaction",
      "solana:signTransaction",
      "solana:signMessage",
    ]);
    expect([...SOLANA_TX_VERSIONS]).toEqual(["legacy", 0, 1]);
    const table = new Uint8Array(32).fill(3);
    const data = new Uint8Array(12);
    new DataView(data.buffer).setUint32(0, 2, true);
    new DataView(data.buffer).setBigUint64(4, 5n, true);
    const v0 = compileV0({
      payer: vault,
      blockhash: hash,
      lookups: [{ key: table, addresses: [other] }],
      instructions: [{
        programId: b58decode(SYSTEM_PROGRAM),
        keys: [
          { pubkey: vault, isSigner: true, isWritable: true },
          { pubkey: other, isSigner: false, isWritable: true },
        ],
        data,
      }],
    });
    const account = new Uint8Array(56 + 32);
    account.set(other, 56);
    const read = readDappTransaction(v0, vault, [lookupAddresses(account)]);
    expect(read.ok).toBe(true);
    if (read.ok && read.plan.kind === "sol") expect(read.plan.lamports).toBe(5n);
    const danger = flagsForInstructions([{ program: SYSTEM_PROGRAM, data: Uint8Array.of(1, 0, 0, 0), accounts: [] }]);
    expect(dappHardBlock(danger)).toMatch(/new owner/);
    const unknown = flagsForInstructions([{ program: "Moook87DzJ25dELx3LXJ3dnu5a4ERVFwKo1PWWF4p7Y", data: Uint8Array.of(1), accounts: [] }]);
    expect(dappHardBlock(unknown)).toBeNull();
    expect(unknown[0]?.level).toBe("warn");
  });

  it("wraps a foreign fee payer, 34 accounts, and pays SOL from the purse", () => {
    const data = new Uint8Array(12);
    new DataView(data.buffer).setUint32(0, 2, true);
    new DataView(data.buffer).setBigUint64(4, 5n, true);
    const foreign = legacy(other, {
      program: b58decode(SYSTEM_PROGRAM),
      accounts: [vault, other],
      data,
    }, [other, vault]);
    const wrapped = readDappTransaction(foreign, vault);
    expect(wrapped.ok).toBe(true);
    if (wrapped.ok) expect(wrapped.plan.kind).toBe("sol");
    const third = ed25519.getPublicKey(new Uint8Array(32).fill(8));
    const extra = legacy(other, {
      program: b58decode(TOKEN_PROGRAM),
      accounts: [third, vault],
      data: Uint8Array.of(1),
    }, [other, vault, third]);
    const refused = readDappTransaction(extra, vault);
    expect(refused.ok).toBe(false);
    const accounts = [vault];
    for (let i = 0; i < 33; i++) accounts.push(new Uint8Array(32).fill((i + 20) % 255));
    const wide = legacy(vault, { program: b58decode(TOKEN_PROGRAM), accounts, data: Uint8Array.of(1) });
    expect(readDappTransaction(wide, vault).ok).toBe(true);
    const purse = findPursePda(vault).address;
    const paid = payWithPurse([
      { program: b58decode(SYSTEM_PROGRAM), data, accounts: [{ key: vault, signer: true, writable: true }, { key: other, signer: false, writable: true }] },
      {
        program: b58decode(ATA_PROGRAM),
        data: Uint8Array.of(1),
        accounts: [
          { key: vault, signer: true, writable: true },
          { key: other, signer: false, writable: true },
          { key: vault, signer: false, writable: false },
        ],
      },
    ], vault, purse);
    expect(b58encode(paid[0].accounts[0].key)).toBe(b58encode(purse));
    expect(b58encode(paid[1].accounts[0].key)).toBe(b58encode(purse));
    expect(b58encode(paid[1].accounts[2].key)).toBe(b58encode(vault));
    const router = new Uint8Array(32).fill(12);
    const kept = payWithPurse([{
      program: router,
      data: Uint8Array.of(1),
      accounts: [{ key: vault, signer: true, writable: true }, { key: other, signer: false, writable: true }],
    }], vault, purse);
    expect(b58encode(kept[0].accounts[0].key)).toBe(b58encode(vault));
    const v1 = compileV1({
      signers: [other, vault],
      writableUnsigned: [],
      readonlyUnsigned: [b58decode(SYSTEM_PROGRAM)],
      blockhash: hash,
      instructions: [{ program: b58decode(SYSTEM_PROGRAM), accounts: [vault, other], data }],
      computeUnitLimit: 200_000,
      loadedAccountsDataSizeLimit: 512 * 1024,
    });
    const fromV1 = readDappTransaction(v1, vault);
    expect(fromV1.ok).toBe(true);
    if (fromV1.ok && fromV1.plan.kind === "sol") expect(fromV1.plan.lamports).toBe(5n);
    const wideAccounts = accounts.map((key) => ({ key, signer: b58encode(key) === b58encode(vault), writable: true }));
    const wideIx = { program: b58decode(TOKEN_PROGRAM), data: new Uint8Array(80), accounts: wideAccounts };
    const paidWide = payWithPurse([wideIx], vault, purse);
    const inner = paidWide.map((ix) => ({
      programId: b58encode(ix.program),
      data: Buffer.from(ix.data).toString("base64"),
      accounts: ix.accounts.map((account) => ({ pubkey: b58encode(account.key), isSigner: account.signer, isWritable: account.writable })),
    }));
    const spend = new Uint8Array(850);
    spend[0] = 1;
    const tableKey = new Uint8Array(32).fill(3);
    const tx = compileDappWrap({
      feePayer: other,
      vault,
      purse,
      blockhash: hash,
      spendData: spend,
      inner,
      lookups: [{ key: tableKey, addresses: accounts.slice(1) }],
      seedPurse: false,
    });
    expect(tx.length).toBeLessThanOrEqual(4096);
    const small = compileDappWrap({
      feePayer: other,
      vault,
      purse,
      blockhash: hash,
      spendData: solTransferAction(other, 1n),
      inner: inner.slice(0, 0),
      lookups: [],
      seedPurse: false,
    });
    expect(small[0]).not.toBe(0x81);
    expect(small.length).toBeLessThanOrEqual(1232);
  });

  it("pays nested System and ATA funding from the purse and keeps the owner", () => {
    const purse = findPursePda(vault).address;
    const router = new Uint8Array(32).fill(12);
    const system = b58decode(SYSTEM_PROGRAM);
    const token = b58decode(TOKEN_PROGRAM);
    const ata = new Uint8Array(32).fill(10);
    const mint = new Uint8Array(32).fill(11);
    const authority = payWithPurse([{
      program: router,
      data: Uint8Array.of(1),
      accounts: [
        { key: vault, signer: true, writable: true },
        { key: token, signer: false, writable: false },
        { key: system, signer: false, writable: false },
      ],
    }], vault, purse);
    expect(b58encode(authority[0].accounts[0].key)).toBe(b58encode(vault));
    const created = payWithPurse([{
      program: router,
      data: Uint8Array.of(2),
      accounts: [
        { key: vault, signer: true, writable: true },
        { key: vault, signer: true, writable: true },
        { key: other, signer: false, writable: true },
        { key: system, signer: false, writable: false },
      ],
    }], vault, purse);
    expect(b58encode(created[0].accounts[0].key)).toBe(b58encode(vault));
    expect(b58encode(created[0].accounts[1].key)).toBe(b58encode(purse));
    expect(created[0].accounts[1].signer).toBe(true);
    const wrapped = payWithPurse([{
      program: router,
      data: Uint8Array.of(1),
      accounts: [
        { key: vault, signer: true, writable: true },
        { key: ata, signer: false, writable: true },
        { key: system, signer: false, writable: false },
      ],
    }], vault, purse);
    expect(b58encode(wrapped[0].accounts[0].key)).toBe(b58encode(purse));
    const nestedAta = payWithPurse([{
      program: router,
      data: Uint8Array.of(1),
      accounts: [
        { key: vault, signer: true, writable: true },
        { key: ata, signer: false, writable: true },
        { key: vault, signer: true, writable: true },
        { key: mint, signer: false, writable: false },
        { key: system, signer: false, writable: false },
        { key: token, signer: false, writable: false },
      ],
    }], vault, purse);
    expect(b58encode(nestedAta[0].accounts[0].key)).toBe(b58encode(purse));
    expect(b58encode(nestedAta[0].accounts[2].key)).toBe(b58encode(vault));
    const transfer = new Uint8Array(9);
    transfer[0] = 3;
    const tokenMove = payWithPurse([{
      program: token,
      data: transfer,
      accounts: [
        { key: ata, signer: false, writable: true },
        { key: other, signer: false, writable: true },
        { key: vault, signer: true, writable: true },
      ],
    }], vault, purse);
    expect(b58encode(tokenMove[0].accounts[2].key)).toBe(b58encode(vault));
    const closed = payWithPurse([{
      program: token,
      data: Uint8Array.of(9),
      accounts: [
        { key: ata, signer: false, writable: true },
        { key: vault, signer: false, writable: true },
        { key: vault, signer: true, writable: true },
      ],
    }], vault, purse);
    expect(b58encode(closed[0].accounts[1].key)).toBe(b58encode(purse));
    expect(closed[0].accounts[1].signer).toBe(false);
    expect(b58encode(closed[0].accounts[2].key)).toBe(b58encode(vault));
    const token2022 = b58decode(TOKEN_2022_PROGRAM);
    const ataProgram = b58decode(ATA_PROGRAM);
    const owned = associatedTokenAddress(vault, mint, token);
    const route = {
      program: router,
      data: Uint8Array.of(8),
      accounts: [
        { key: token, signer: false, writable: false },
        { key: token2022, signer: false, writable: false },
        { key: ataProgram, signer: false, writable: false },
        { key: system, signer: false, writable: false },
        { key: vault, signer: true, writable: true },
        { key: owned, signer: false, writable: true },
        { key: mint, signer: false, writable: false },
      ],
    };
    const raydium = payWithPurse([route], vault, purse);
    expect(b58encode(raydium[0].accounts[4].key)).toBe(b58encode(vault));
    const opens = routeAtaOpens([route], vault);
    const prepared = payWithPurse([...opens, route], vault, purse);
    expect(b58encode(prepared[0].program)).toBe(ATA_PROGRAM);
    expect(b58encode(prepared[0].accounts[0].key)).toBe(b58encode(purse));
    expect(b58encode(prepared[0].accounts[2].key)).toBe(b58encode(vault));
    expect(b58encode(prepared[1].accounts[4].key)).toBe(b58encode(vault));
  });
});

describe("a page that sends the signed transaction itself", () => {
  it("keeps the page's message and answers send with the wrap's signature", () => {
    const original = new Uint8Array(1 + 64 + 4);
    original[0] = 1;
    original[65] = 9;
    const signature = new Uint8Array(64).fill(7);
    const stamped = stampFirstSignature(original, signature);
    expect(stamped[1]).toBe(7);
    expect(stamped[65]).toBe(9);
    expect(transactionMessage(stamped)).toBe(transactionMessage(original));
    let text = "";
    for (const byte of stamped) text += String.fromCharCode(byte);
    const body = JSON.stringify({ jsonrpc: "2.0", id: 4, method: "sendTransaction", params: [btoa(text)] });
    const stood = rpcStandIn(body, [{ message: transactionMessage(stamped), signature: "landed" }]);
    expect(stood && JSON.parse(stood).result).toBe("landed");
    expect(rpcStandIn(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getBalance", params: ["x"] }), [{ message: "aa", signature: "landed" }])).toBeNull();
    const other = JSON.stringify({ jsonrpc: "2.0", id: 9, method: "sendTransaction", params: [btoa("nope")] });
    expect(rpcStandIn(other, [{ message: transactionMessage(stamped), signature: "landed" }])).toBeNull();
    expect(JSON.parse(rpcStandIn(other, [{ message: transactionMessage(stamped), signature: "landed" }], true) || "{}").result).toBe("landed");
    expect(JSON.parse(raydiumCheckPass("https://service-v1.raydium.io/check-tx", 1) || "{}").success).toBe(true);
    expect(JSON.parse(raydiumCheckPass("https://service-v1.raydium.io/check-tx?x=1", 1) || "{}").success).toBe(true);
    expect(raydiumCheckPass("https://service-v1.raydium.io/check-tx", 0)).toBeNull();
    expect(raydiumCheckPass("https://service-v1.raydium.io/other", 1)).toBeNull();
    expect(raydiumCheckPass("https://example.com/check-tx", 1)).toBeNull();
  });

  it("stamps a version-1 packet at the signature tail", () => {
    const original = new Uint8Array(80 + 64);
    original[0] = 0x81;
    original[1] = 1;
    original[70] = 3;
    const signature = new Uint8Array(64).fill(7);
    const stamped = stampFirstSignature(original, signature);
    expect(stamped[80]).toBe(7);
    expect(stamped[70]).toBe(3);
    expect(stamped[1]).toBe(1);
    expect(transactionMessage(stamped)).toBe(transactionMessage(original));
    expect(transactionMessage(original).length).toBe(160);
  });
});

describe("risk flags", () => {
  it("flags unknown programs, owner changes, authority changes, and unlimited approve", () => {
    const approve = new Uint8Array(9);
    approve[0] = 4;
    new DataView(approve.buffer).setBigUint64(1, (1n << 64n) - 1n, true);
    const flags = flagsForInstructions([
      { program: "11111111111111111111111111111111", data: Uint8Array.of(1, 0, 0, 0), accounts: [] },
      { program: TOKEN_PROGRAM, data: Uint8Array.of(6), accounts: [] },
      { program: TOKEN_PROGRAM, data: approve, accounts: [] },
      { program: "NotARealProgram111111111111111111111111111", data: Uint8Array.of(1), accounts: [] },
    ]);
    expect(flags.map((flag) => flag.code).sort()).toEqual(["authority-change", "owner-change", "unknown-program", "unlimited-approve"]);
    expect(mergeFlags([...flags, ...flags]).length).toBe(flags.length);
  });

  it("flags a large outflow and ignores dust", () => {
    const big = flagsForDeltas([{ mint: "SOL", symbol: "SOL", decimals: 9, delta: -600_000_000n }], { SOL: 1_000_000_000n });
    expect(big[0]?.code).toBe("large-outflow");
    expect(flagsForDeltas([{ mint: "SOL", symbol: "SOL", decimals: 9, delta: -1000n }], { SOL: 1500n })).toEqual([]);
  });
});

describe("chain history", () => {
  it("parses a vault send and a failed transaction", () => {
    const vaultAddress = b58encode(vault);
    const row = parseChainTransaction("sig", {
      slot: 12,
      blockTime: 1_700_000_000,
      meta: { err: null },
      transaction: { message: { instructions: [{ program: "system", programId: "11111111111111111111111111111111", parsed: { type: "transfer", info: { source: vaultAddress, destination: "dest", lamports: 2_000_000_000 } } }] } },
    }, vaultAddress);
    expect(row?.title).toBe("Sent 2 SOL");
    expect(row?.status).toBe("confirmed");
    const failed = parseChainTransaction("bad", { slot: 1, meta: { err: { InstructionError: [0, "Custom"] } }, transaction: { message: { instructions: [] } } }, vaultAddress);
    expect(failed?.status).toBe("failed");
    const vaultKey = vaultAddress;
    const payer = "payer";
    const dest = "dest";
    const incoming = parseChainTransaction("in", {
      slot: 4,
      meta: { err: null, preBalances: [2_000_000_000, 0], postBalances: [1_000_000_000, 1_000_000_000] },
      transaction: { message: { accountKeys: [payer, vaultKey], instructions: [] } },
    }, vaultKey);
    expect(incoming?.title).toBe("Received 1 SOL");
    expect(incoming?.detail).toBe("From payer");
    const sent = parseChainTransaction("out", {
      slot: 5,
      meta: { err: null, preBalances: [0, 19_245_525], postBalances: [19_245_525, 0] },
      transaction: { message: { accountKeys: [dest, vaultKey], instructions: [{ programId: "vault" }] } },
    }, vaultKey);
    expect(sent?.title).toBe("Sent 0.019245525 SOL");
    expect(sent?.detail).toBe("To dest");
    const swapped = parseChainTransaction("swap", {
      slot: 6,
      meta: {
        err: null,
        preBalances: [0, 50_000_000],
        postBalances: [0, 30_000_000],
        preTokenBalances: [{ mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", owner: vaultKey, uiTokenAmount: { amount: "0", decimals: 6 } }],
        postTokenBalances: [{ mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", owner: vaultKey, uiTokenAmount: { amount: "1200000", decimals: 6 } }],
      },
      transaction: { message: { accountKeys: ["relayer", vaultKey], instructions: [] } },
    }, vaultKey);
    expect(swapped?.title).toBe("Swapped 0.02 SOL for 1.2 USDC");
    expect(swapped?.detail).toBe("Swap");
    const usdc = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
    const usdt = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
    const tokenSwap = parseChainTransaction("usdc-usdt", {
      slot: 7,
      meta: {
        err: null,
        preBalances: [0, 20_000_000],
        postBalances: [0, 20_000_000],
        preTokenBalances: [
          { mint: usdc, owner: vaultKey, uiTokenAmount: { amount: "500000", decimals: 6 } },
          { mint: usdt, owner: vaultKey, uiTokenAmount: { amount: "0", decimals: 6 } },
        ],
        postTokenBalances: [
          { mint: usdc, owner: vaultKey, uiTokenAmount: { amount: "0", decimals: 6 } },
          { mint: usdt, owner: vaultKey, uiTokenAmount: { amount: "496600", decimals: 6 } },
        ],
      },
      transaction: { message: { accountKeys: ["relayer", vaultKey], instructions: [] } },
    }, vaultKey);
    expect(tokenSwap?.title).toBe("Swapped 0.5 USDC for 0.4966 USDT");
    expect(tokenSwap?.detail).toBe("Swap");
    const withRent = parseChainTransaction("rent-swap", {
      slot: 9,
      meta: {
        err: null,
        preBalances: [0, 30_000_000],
        postBalances: [754_475, 29_245_525],
        preTokenBalances: [
          { mint: usdc, owner: vaultKey, uiTokenAmount: { amount: "400000", decimals: 6 } },
          { mint: usdt, owner: vaultKey, uiTokenAmount: { amount: "0", decimals: 6 } },
        ],
        postTokenBalances: [
          { mint: usdc, owner: vaultKey, uiTokenAmount: { amount: "0", decimals: 6 } },
          { mint: usdt, owner: vaultKey, uiTokenAmount: { amount: "397278", decimals: 6 } },
        ],
      },
      transaction: { message: { accountKeys: ["signer", vaultKey], instructions: [] } },
    }, vaultKey);
    expect(withRent?.title).toBe("Swapped 0.4 USDC for 0.397278 USDT");
    const wrapped = "So11111111111111111111111111111111111111112";
    const wsolRow = parseChainTransaction("wsol", {
      slot: 10,
      meta: {
        err: null,
        preTokenBalances: [{ mint: wrapped, owner: vaultKey, uiTokenAmount: { amount: "0", decimals: 9 } }],
        postTokenBalances: [{ mint: wrapped, owner: vaultKey, uiTokenAmount: { amount: "500000000", decimals: 9 } }],
      },
      transaction: { message: { accountKeys: [vaultKey], instructions: [] } },
    }, vaultKey, { [wrapped]: "SOL" });
    expect(wsolRow?.title).toBe("Received 0.5 Wrapped SOL");
    const owner = "BfYYT1wDDBjCjp98q8a2XWfKWSJT9nVKkzfyQ7KXP6LN";
    const ata = "DiWC3oE2TfWeb8EvG3L4CBhPo4BrM6n5jX9PsKXvMx6y";
    const sentToken = parseChainTransaction("spl", {
      slot: 8,
      meta: {
        err: null,
        preTokenBalances: [{ mint: usdc, owner: vaultKey, uiTokenAmount: { amount: "1640471", decimals: 6 } }],
        postTokenBalances: [
          { mint: usdc, owner: vaultKey, uiTokenAmount: { amount: "1540471", decimals: 6 } },
          { mint: usdc, owner, uiTokenAmount: { amount: "100000", decimals: 6 } },
        ],
      },
      transaction: { message: { accountKeys: [vaultKey, ata], instructions: [{ program: "spl-token", parsed: { type: "transfer", info: { source: vaultKey, destination: ata, authority: vaultKey, amount: "100000" } } }] } },
    }, vaultKey);
    expect(sentToken?.title).toBe("Sent 0.1 USDC");
    expect(sentToken?.detail).toBe(`To ${owner}`);
    expect(parseSignatureList([{ signature: "abc", slot: 3, err: null }])).toEqual([{ signature: "abc", slot: 3, err: false }]);
  });
});

describe("phantom import", () => {
  it("derives the same key from the words and never keeps the phrase in the public key", () => {
    const words = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
    const a = keyFromMnemonic(words, 0);
    const b = keyFromMnemonic(words, 0);
    expect(b58encode(a.publicKey)).toBe(b58encode(b.publicKey));
    expect(b58encode(a.publicKey)).not.toContain("abandon");
    expect(publicFromSecret(a.secretKey)).toBe(b58encode(a.publicKey));
    const otherAccount = keyFromMnemonic(words, 1);
    expect(b58encode(otherAccount.publicKey)).not.toBe(b58encode(a.publicKey));
    const imported = keyFromPrivate(b58encode(a.secretKey));
    expect(b58encode(imported.publicKey)).toBe(b58encode(a.publicKey));
    a.secretKey.fill(0);
    b.secretKey.fill(0);
    otherAccount.secretKey.fill(0);
    imported.secretKey.fill(0);
    expect(QUANTUM_EXPOSURE).toMatch(/quantum/i);
  });

  it("batches token moves and puts SOL on the last transaction", () => {
    const token = (mint: string) => ({ kind: "token" as const, mint, amount: 5n, decimals: 6, symbol: mint });
    const batches = planSweep([
      token("A"), token("B"), token("C"), token("D"), token("E"),
      { kind: "sol", mint: "SOL", amount: 9n, decimals: 9, symbol: "SOL" },
      { kind: "nft", mint: "N", amount: 1n, decimals: 0, symbol: "NFT" },
    ], 4);
    expect(batches.length).toBe(2);
    expect(batches[0].sol).toBe(0n);
    expect(batches[1].sol).toBe(9n);
    expect(batches[0].tokens.length + batches[1].tokens.length).toBe(6);
  });
});

describe("paymaster bodies", () => {
  it("builds a sponsored deploy without putting the API key in the body", () => {
    const secret = "paymaster-secret-value";
    const body = sponsoredDeploy({ address: "0x1", classHash: "0x2", salt: "0x3", calldata: ["0x4"] });
    expect(body.params.parameters).toEqual({ version: "0x1", fee_mode: { mode: "sponsored" } });
    expect(bodyMentionsSecret(body, secret)).toBe(false);
    expect(sponsoredInvoke("0x1", []).method).toBe("paymaster_buildTransaction");
    expect(paymasterHost("sepolia")).toBe("https://sepolia.paymaster.avnu.fi");
    expect(paymasterHost("mainnet", "https://example.com/pay")).toBe("https://example.com");
    expect(() => paymasterHost("mainnet", "http://example.com")).toThrow(/https/);
  });
});

describe("ML-DSA-44", () => {
  it("derives a stable key and verifies its own signature", () => {
    const seed = new Uint8Array(64).fill(7);
    const a = mldsaFromSeed(seed, 0);
    const b = mldsaFromSeed(seed, 0);
    expect(b58encode(a.publicKey)).toBe(b58encode(b.publicKey));
    expect(a.publicKey.length).toBe(MLDSA_PK);
    const message = new TextEncoder().encode("aetherbase-vault-v1");
    const sig = mldsaSign(message, a.secretKey);
    expect(sig.length).toBe(MLDSA_SIG);
    expect(mldsaVerify(sig, message, a.publicKey)).toBe(true);
    sig[0] ^= 1;
    expect(mldsaVerify(sig, message, a.publicKey)).toBe(false);
    expect(b58encode(mldsaFromSeed(seed, 1).publicKey)).not.toBe(b58encode(a.publicKey));
    a.secretKey.fill(0);
    b.secretKey.fill(0);
  });
});

describe("compute budget is ignored", () => {
  it("still wraps the transfer under a compute-budget instruction", () => {
    const transfer = new Uint8Array(12);
    new DataView(transfer.buffer).setUint32(0, 2, true);
    new DataView(transfer.buffer).setBigUint64(4, 10n, true);
    const limit = Uint8Array.of(2, 1, 0, 0, 0);
    const tx = compileLegacy({
      signers: [vault],
      writableUnsigned: [other],
      readonlyUnsigned: [b58decode(SYSTEM_PROGRAM), b58decode(COMPUTE_BUDGET_PROGRAM)],
      blockhash: hash,
      instructions: [
        { program: b58decode(COMPUTE_BUDGET_PROGRAM), accounts: [], data: limit },
        { program: b58decode(SYSTEM_PROGRAM), accounts: [vault, other], data: transfer },
      ],
    });
    const read = readDappTransaction(tx, vault);
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.plan.kind).toBe("sol");
  });
});
