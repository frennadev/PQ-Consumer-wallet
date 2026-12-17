import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { batchProtect, compileProtectTransaction, nothingToMove, protectInstructions, runProtectBatches, type ProtectToken } from "../src/shared/solana-protect.js";
import { ATA_PROGRAM, SYSTEM_PROGRAM, TOKEN_PROGRAM } from "../src/shared/solana-net.js";
import { associatedTokenAddress, b58decode } from "../src/shared/solana-vault.js";

const key = () => randomBytes(32);
const feePayer = key();
const user = key();
const vault = key();
const blockhash = key();
const tokenProgram = b58decode(TOKEN_PROGRAM);

function token(amount: bigint, create = false, decimals = 6): ProtectToken {
  return {
    mint: key(),
    source: key(),
    amount,
    decimals,
    program: tokenProgram,
    createAta: create,
  };
}

describe("protect transaction", () => {
  it("moves the full balance, lets the relayer fund the token account, and leaves the imported key as the transfer signer", () => {
    const row = token(1_500_000n, true);
    const bytes = compileProtectTransaction({
      feePayer, user, vault, blockhash, tokens: [row], lamports: 42n,
    });
    expect(bytes[0]).toBe(0x81);
    expect(bytes[1]).toBe(2);
    const ixs = protectInstructions({ feePayer, user, vault, tokens: [row], lamports: 42n });
    expect(ixs).toHaveLength(3);
    expect(ixs[0].program).toEqual(b58decode(ATA_PROGRAM));
    expect(ixs[0].accounts[0]).toEqual(feePayer);
    expect(ixs[0].accounts[2]).toEqual(vault);
    expect(ixs[0].data).toEqual(Uint8Array.of(1));
    const dest = associatedTokenAddress(vault, row.mint, tokenProgram);
    expect(ixs[0].accounts[1]).toEqual(dest);
    expect(ixs[1].data[0]).toBe(12);
    expect(new DataView(ixs[1].data.buffer).getBigUint64(1, true)).toBe(1_500_000n);
    expect(ixs[1].accounts[3]).toEqual(user);
    expect(ixs[1].accounts[2]).toEqual(dest);
    expect(ixs[1].accounts.some((account) => account.every((byte, i) => byte === feePayer[i]))).toBe(false);
    expect(ixs[2].program).toEqual(b58decode(SYSTEM_PROGRAM));
    expect(ixs[2].accounts).toEqual([user, vault]);
    expect(new DataView(ixs[2].data.buffer).getBigUint64(4, true)).toBe(42n);
  });

  it("drops zero balances, keeps dust, and puts SOL on the last batch", () => {
    const rows = [token(0n), token(1n), token(2n), token(3n), token(4n), token(5n)];
    const compile = (chunk: ProtectToken[], lamports: bigint) => {
      if (chunk.length > 2) throw new Error("packet limit");
      return compileProtectTransaction({ feePayer, user, vault, blockhash, tokens: chunk, lamports });
    };
    const batches = batchProtect(rows, 9n, compile);
    expect(batches.map((batch) => batch.tokens.length)).toEqual([2, 2, 1]);
    expect(batches.map((batch) => batch.lamports)).toEqual([0n, 0n, 9n]);
    expect(batches.flatMap((batch) => batch.tokens.map((row) => row.amount))).toEqual([1n, 2n, 3n, 4n, 5n]);
    expect(batchProtect([], 0n, compile)).toEqual([]);
    expect(batchProtect([token(0n)], 1n, compile)).toEqual([{ tokens: [], lamports: 1n }]);
  });

  it("splits SOL into its own transaction when it does not fit with the tokens", () => {
    const row = token(5n);
    const compile = (chunk: ProtectToken[], lamports: bigint) => {
      if (chunk.length && lamports > 0n) throw new Error("over the 4096-byte packet limit");
      return compileProtectTransaction({ feePayer, user, vault, blockhash, tokens: chunk, lamports });
    };
    const batches = batchProtect([row], 8n, compile);
    expect(batches).toHaveLength(2);
    expect(batches[0].lamports).toBe(0n);
    expect(batches[1]).toEqual({ tokens: [], lamports: 8n });
  });

  it("keeps signatures that landed and stops on the batch that failed", async () => {
    const batches = [
      { tokens: [token(1n)], lamports: 0n },
      { tokens: [token(2n)], lamports: 0n },
      { tokens: [], lamports: 3n },
    ];
    const outcome = await runProtectBatches(batches, async (batch) => {
      if (batch.tokens[0]?.amount === 2n) throw new Error("the relayer refused the transfer");
      return `sig-${batch.tokens[0]?.amount ?? batch.lamports}`;
    });
    expect(outcome.done).toBe(false);
    expect(outcome.signatures).toEqual(["sig-1"]);
    expect(outcome.remaining).toHaveLength(2);
    expect(outcome.error).toMatch(/refused/);
    const done = await runProtectBatches(batches.slice(0, 1), async () => "ok");
    expect(done).toEqual({ signatures: ["ok"], remaining: [], done: true });
  });

  it("shows the protect review copy and still offers the existing move", () => {
    const ui = readFileSync(resolve(__dirname, "../src/ui/multichain.tsx"), "utf8");
    expect(ui).toContain("Protect with post-quantum");
    expect(ui).toContain("Network fee: paid by Aetherbase");
    expect(ui).toContain("Not now");
    expect(ui).toContain("Move into the vault");
    expect(ui).toContain("solanaImportRun");
    expect(ui).toContain("View on Solscan");
    expect(ui).not.toMatch(/treasury|fee-share|payout/i);
  });

  it("treats a zero balance as nothing to move, and keeps dust", () => {
    expect(nothingToMove("0", [])).toBe(true);
    expect(nothingToMove("0", [{ amount: "0" }, { amount: "0" }])).toBe(true);
    expect(nothingToMove("1", [])).toBe(false);
    expect(nothingToMove("0", [{ amount: "1" }])).toBe(false);
    expect(nothingToMove("nope", [])).toBe(false);
    const ui = readFileSync(resolve(__dirname, "../src/ui/multichain.tsx"), "utf8");
    const look = ui.slice(ui.indexOf("const look = async"), ui.indexOf("const notNow"));
    expect(look).toContain("nothingToMove(row.sol, row.tokens)");
    expect(look.indexOf('setPhase("empty")')).toBeLessThan(look.indexOf("setPreview(row)"));
  });
});
