import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ed25519 } from "@noble/curves/ed25519";
import { parseDappTransaction, type ParsedIx, type ParsedTx } from "../src/shared/solana-dapp.js";
import { COMPUTE_BUDGET_PROGRAM, SOLANA_CLUSTERS, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "../src/shared/solana-net.js";
import {
  NO_BALANCE_CHANGES,
  SIM_REVERT_TEXT,
  SIM_UNAVAILABLE_TEXT,
  decodeInnerInstructions,
  inspectInstructions,
  networkFee,
  previewTransactions,
  simulationParams,
  watchedAccounts,
  type PreviewAccount,
  type TxSimulation,
} from "../src/shared/solana-preview.js";
import { compileLegacy, compileV0 } from "../src/shared/solana-tx.js";
import { b58decode, b58encode, findPursePda } from "../src/shared/solana-vault.js";

const owner = ed25519.getPublicKey(new Uint8Array(32).fill(4));
const other = ed25519.getPublicKey(new Uint8Array(32).fill(5));
const hash = new Uint8Array(32).fill(9);
const ownerId = b58encode(owner);
const otherId = b58encode(other);
const purse = findPursePda(owner).address;
const purseId = b58encode(purse);
const usdc = b58decode(SOLANA_CLUSTERS["mainnet-beta"].usdc);
const MAX_U64 = (1n << 64n) - 1n;

function mustParse(bytes: Uint8Array): ParsedTx {
  const read = parseDappTransaction(bytes);
  if (!read.ok) throw new Error(read.message);
  return read.tx;
}

function legacy(ixs: { program: Uint8Array; accounts: Uint8Array[]; data: Uint8Array }[], signers: Uint8Array[] = [owner]) {
  const writable = new Map<string, Uint8Array>();
  const readonly = new Map<string, Uint8Array>();
  for (const ix of ixs) {
    readonly.set(b58encode(ix.program), ix.program);
    for (const account of ix.accounts) {
      if (signers.some((signer) => b58encode(signer) === b58encode(account))) continue;
      writable.set(b58encode(account), account);
    }
  }
  return mustParse(compileLegacy({
    signers,
    writableUnsigned: [...writable.values()],
    readonlyUnsigned: [...readonly.values()].filter((key) => !writable.has(b58encode(key))),
    blockhash: hash,
    instructions: ixs,
  }));
}

function v0(ixs: { program: Uint8Array; keys: { pubkey: Uint8Array; isSigner: boolean; isWritable: boolean }[]; data: Uint8Array }[]) {
  return mustParse(compileV0({
    payer: owner,
    blockhash: hash,
    instructions: ixs.map((ix) => ({ programId: ix.program, keys: ix.keys, data: ix.data })),
  }));
}

function solTransfer(lamports: bigint): Uint8Array {
  const data = new Uint8Array(12);
  new DataView(data.buffer).setUint32(0, 2, true);
  new DataView(data.buffer).setBigUint64(4, lamports, true);
  return data;
}

function u64le(op: number, amount: bigint, extra?: number): Uint8Array {
  const data = new Uint8Array(extra === undefined ? 9 : 10);
  data[0] = op;
  new DataView(data.buffer).setBigUint64(1, amount, true);
  if (extra !== undefined) data[9] = extra;
  return data;
}

function cuLimit(units: number): Uint8Array {
  const data = new Uint8Array(5);
  data[0] = 2;
  new DataView(data.buffer).setUint32(1, units, true);
  return data;
}

function cuPrice(micro: bigint): Uint8Array {
  const data = new Uint8Array(9);
  data[0] = 3;
  new DataView(data.buffer).setBigUint64(1, micro, true);
  return data;
}

function tokenData(mint: Uint8Array, wallet: Uint8Array, amount: bigint, extended = false): Uint8Array {
  const data = new Uint8Array(extended ? 168 : 165);
  data.set(mint, 0);
  data.set(wallet, 32);
  new DataView(data.buffer).setBigUint64(64, amount, true);
  if (extended) data[165] = 2;
  return data;
}

function solAccount(lamports: bigint): PreviewAccount {
  return { lamports, program: SYSTEM_PROGRAM, data: null };
}

function run(txs: ParsedTx[], pre: Record<string, PreviewAccount | null>, posts: (Record<string, PreviewAccount | null> | { err: unknown } | { unavailable: true })[], mints?: Record<string, { symbol?: string; decimals?: number }>, inner?: ParsedIx[][]) {
  const watch = watchedAccounts(ownerId, txs, pre);
  const simulations: TxSimulation[] = posts.map((post, index) => {
    if ("unavailable" in post) return { unavailable: true, inner: inner?.[index] };
    if ("err" in post) return { err: post.err, inner: inner?.[index] };
    const filled: Record<string, PreviewAccount | null> = {};
    for (const address of watch) filled[address] = Object.prototype.hasOwnProperty.call(post, address) ? post[address] : (pre[address] ?? null);
    return { err: null, post: filled, inner: inner?.[index] };
  });
  return previewTransactions({ owner: ownerId, transactions: txs, pre, simulations, mints });
}

describe("pre-sign balance changes", () => {
  it("separates the network fee from a legacy SOL send", () => {
    const tx = legacy([{ program: b58decode(SYSTEM_PROGRAM), accounts: [owner, other], data: solTransfer(1_000_000_000n) }]);
    expect(tx.version).toBe("legacy");
    const pre = { [ownerId]: solAccount(2_000_000_000n) };
    const preview = run([tx], pre, [{ [ownerId]: solAccount(2_000_000_000n - 1_000_000_000n - 5_000n) }]);
    expect(preview.status).toBe("ok");
    expect(preview.changes).toEqual([expect.objectContaining({ mint: "SOL", symbol: "SOL", direction: "out", delta: -1_000_000_000n, text: "1 SOL" })]);
    expect(preview.feeLamports).toBe(5_000n);
    expect(preview.feeText).toBe("0.000005 SOL");
    expect(preview.feeNote).toContain("Shown apart from the SOL balance change.");
    expect(preview.priorityFee).toBe(false);
  });

  it("prices a versioned v0 transaction with a priority fee", () => {
    const tx = v0([
      { program: b58decode(COMPUTE_BUDGET_PROGRAM), keys: [], data: cuPrice(2_000_000n) },
      { program: b58decode(COMPUTE_BUDGET_PROGRAM), keys: [], data: cuLimit(400_000) },
      {
        program: b58decode(SYSTEM_PROGRAM),
        keys: [
          { pubkey: owner, isSigner: true, isWritable: true },
          { pubkey: other, isSigner: false, isWritable: true },
        ],
        data: solTransfer(1_000_000_000n),
      },
    ]);
    expect(tx.version).toBe("v0");
    expect(networkFee(tx)).toEqual({ lamports: 805_000n, priorityLamports: 800_000n });
    const preLamports = 3_000_000_000n;
    const preview = run([tx], { [ownerId]: solAccount(preLamports) }, [{ [ownerId]: solAccount(preLamports - 1_000_000_000n - 805_000n) }]);
    expect(preview.changes[0]).toEqual(expect.objectContaining({ direction: "out", delta: -1_000_000_000n, text: "1 SOL" }));
    expect(preview.feeText).toBe("0.000805 SOL");
    expect(preview.priorityFee).toBe(true);
    expect(preview.feeNote).toContain("Includes a priority fee.");
  });

  it("uses the default compute budget when a price is set without a limit", () => {
    const tx = legacy([{ program: b58decode(COMPUTE_BUDGET_PROGRAM), accounts: [], data: cuPrice(1_000_000n) }]);
    expect(networkFee(tx)).toEqual({ lamports: 205_000n, priorityLamports: 200_000n });
  });

  it("diffs an SPL send and a Token-2022 receive", () => {
    const mint = ed25519.getPublicKey(new Uint8Array(32).fill(8));
    const source = ed25519.getPublicKey(new Uint8Array(32).fill(6));
    const dest = ed25519.getPublicKey(new Uint8Array(32).fill(7));
    const spl = legacy([{
      program: b58decode(TOKEN_PROGRAM),
      accounts: [source, dest, owner],
      data: u64le(3, 15n),
    }]);
    const token2022 = v0([{
      program: b58decode(TOKEN_2022_PROGRAM),
      keys: [
        { pubkey: other, isSigner: false, isWritable: true },
        { pubkey: dest, isSigner: false, isWritable: true },
        { pubkey: owner, isSigner: true, isWritable: false },
      ],
      data: u64le(3, 4n),
    }]);
    const mintId = b58encode(mint);
    const sourceId = b58encode(source);
    const destId = b58encode(dest);
    const pre = {
      [ownerId]: solAccount(1_000_000_000n),
      [sourceId]: { lamports: 2_000_000n, program: TOKEN_PROGRAM, data: tokenData(mint, owner, 40n) },
      [destId]: { lamports: 2_000_000n, program: TOKEN_2022_PROGRAM, data: tokenData(usdc, owner, 1_000_000n, true) },
    };
    const splPreview = run([spl], pre, [{
      [ownerId]: solAccount(1_000_000_000n - 5_000n),
      [sourceId]: { lamports: 2_000_000n, program: TOKEN_PROGRAM, data: tokenData(mint, owner, 25n) },
    }], { [mintId]: { symbol: "BONK", decimals: 0 } });
    expect(splPreview.changes).toEqual([expect.objectContaining({ mint: mintId, symbol: "BONK", direction: "out", delta: -15n, text: "15 BONK" })]);

    const next = run([token2022], pre, [{
      [ownerId]: solAccount(1_000_000_000n - 5_000n),
      [destId]: { lamports: 2_000_000n, program: TOKEN_2022_PROGRAM, data: tokenData(usdc, owner, 1_250_000n, true) },
    }]);
    expect(next.changes).toEqual([expect.objectContaining({ symbol: "USDC", direction: "in", delta: 250_000n, text: "0.25 USDC" })]);
  });

  it("shows both sides of a swap and does not call it a drain", () => {
    const dest = ed25519.getPublicKey(new Uint8Array(32).fill(7));
    const destId = b58encode(dest);
    const tx = v0([
      {
        program: b58decode(SYSTEM_PROGRAM),
        keys: [
          { pubkey: owner, isSigner: true, isWritable: true },
          { pubkey: other, isSigner: false, isWritable: true },
        ],
        data: solTransfer(950_000_000n),
      },
      {
        program: b58decode(TOKEN_PROGRAM),
        keys: [
          { pubkey: other, isSigner: false, isWritable: true },
          { pubkey: dest, isSigner: false, isWritable: true },
          { pubkey: other, isSigner: false, isWritable: false },
        ],
        data: u64le(3, 2_000_000n),
      },
    ]);
    const pre = {
      [ownerId]: solAccount(1_000_000_000n),
      [destId]: { lamports: 2_000_000n, program: TOKEN_PROGRAM, data: tokenData(usdc, owner, 0n) },
    };
    const preview = run([tx], pre, [{
      [ownerId]: solAccount(1_000_000_000n - 950_000_000n - 5_000n),
      [destId]: { lamports: 2_000_000n, program: TOKEN_PROGRAM, data: tokenData(usdc, owner, 2_000_000n) },
    }]);
    expect(preview.changes.map((change) => `${change.direction}:${change.text}`)).toEqual(["out:0.95 SOL", "in:2 USDC"]);
    expect(preview.warnings.map((warning) => warning.code)).not.toContain("high-outflow");
  });

  it("reports no balance change when the only movement is the fee", () => {
    const tx = legacy([{ program: b58decode(SYSTEM_PROGRAM), accounts: [owner, other], data: solTransfer(0n) }]);
    const pre = { [ownerId]: solAccount(2_000_000_000n) };
    const preview = run([tx], pre, [{ [ownerId]: solAccount(2_000_000_000n - 5_000n) }]);
    expect(preview.status).toBe("ok");
    expect(preview.changes).toEqual([]);
    expect(preview.feeText).toBe("0.000005 SOL");
    expect(NO_BALANCE_CHANGES).toBe("No balance changes");
  });

  it("sums a multi-transaction batch", () => {
    const first = legacy([{ program: b58decode(SYSTEM_PROGRAM), accounts: [owner, other], data: solTransfer(1_000_000_000n) }]);
    const second = legacy([{ program: b58decode(SYSTEM_PROGRAM), accounts: [owner, other], data: solTransfer(500_000_000n) }]);
    const preLamports = 5_000_000_000n;
    const pre = { [ownerId]: solAccount(preLamports) };
    const preview = run([first, second], pre, [
      { [ownerId]: solAccount(preLamports - 1_000_000_000n - 5_000n) },
      { [ownerId]: solAccount(preLamports - 500_000_000n - 5_000n) },
    ]);
    expect(preview.changes).toEqual([expect.objectContaining({ direction: "out", delta: -1_500_000_000n, text: "1.5 SOL" })]);
    expect(preview.feeLamports).toBe(10_000n);
    expect(preview.feeText).toBe("0.00001 SOL");
  });
});

describe("purse-funded SOL preview", () => {
  it("watches the derived purse when that account is present", () => {
    const tx = legacy([{ program: b58decode(SYSTEM_PROGRAM), accounts: [purse, other], data: solTransfer(1_000_000_000n) }]);
    const pre = { [ownerId]: solAccount(1_000_000_000n), [purseId]: solAccount(2_000_000_000n) };
    expect(watchedAccounts(ownerId, [tx], pre)).toContain(purseId);
  });

  it("nets an internal vault-to-purse sweep to zero and keeps the fee apart", () => {
    const tx = legacy([{ program: b58decode(SYSTEM_PROGRAM), accounts: [owner, purse], data: solTransfer(1_000_000_000n) }]);
    const pre = { [ownerId]: solAccount(2_000_000_000n), [purseId]: solAccount(500_000_000n) };
    const preview = run([tx], pre, [{
      [ownerId]: solAccount(2_000_000_000n - 1_000_000_000n - 5_000n),
      [purseId]: solAccount(500_000_000n + 1_000_000_000n),
    }]);
    expect(preview.status).toBe("ok");
    expect(preview.changes).toEqual([]);
    expect(preview.feeText).toBe("0.000005 SOL");
    expect(preview.feeNote).toContain("Shown apart from the SOL balance change.");
    expect(preview.warnings.map((warning) => warning.code)).not.toContain("high-outflow");
  });

  it("shows an external purse spend as the exact SOL outflow", () => {
    const tx = legacy([{ program: b58decode(SYSTEM_PROGRAM), accounts: [purse, other], data: solTransfer(1_000_000_000n) }], [owner]);
    const pre = { [ownerId]: solAccount(1_000_000_000n), [purseId]: solAccount(2_500_000_000n) };
    const preview = run([tx], pre, [{
      [ownerId]: solAccount(1_000_000_000n - 5_000n),
      [purseId]: solAccount(2_500_000_000n - 1_000_000_000n),
    }]);
    expect(preview.status).toBe("ok");
    expect(preview.changes).toEqual([expect.objectContaining({ mint: "SOL", direction: "out", delta: -1_000_000_000n, text: "1 SOL" })]);
    expect(preview.feeLamports).toBe(5_000n);
    expect(preview.feeNote).toContain("Shown apart from the SOL balance change.");
  });

  it("judges a 90% drain against vault and purse SOL together", () => {
    const send = (lamports: bigint) => legacy([{ program: b58decode(SYSTEM_PROGRAM), accounts: [purse, other], data: solTransfer(lamports) }]);
    const pre = { [ownerId]: solAccount(100_000_000n), [purseId]: solAccount(900_000_000n) };
    const drain = run([send(900_000_000n)], pre, [{
      [ownerId]: solAccount(100_000_000n - 5_000n),
      [purseId]: solAccount(0n),
    }]);
    expect(drain.changes).toEqual([expect.objectContaining({ direction: "out", delta: -900_000_000n, text: "0.9 SOL" })]);
    expect(drain.warnings.some((warning) => warning.code === "high-outflow" && warning.text.includes("90% of your SOL"))).toBe(true);

    const milder = run([send(800_000_000n)], pre, [{
      [ownerId]: solAccount(100_000_000n - 5_000n),
      [purseId]: solAccount(100_000_000n),
    }]);
    expect(milder.warnings.map((warning) => warning.code)).not.toContain("high-outflow");
  });
});

describe("static risk warnings", () => {
  const source = ed25519.getPublicKey(new Uint8Array(32).fill(6));
  const sourceId = b58encode(source);

  function tokenPre(amount = 5_000_000n): Record<string, PreviewAccount | null> {
    return {
      [ownerId]: solAccount(1_000_000_000n),
      [sourceId]: { lamports: 2_000_000n, program: TOKEN_PROGRAM, data: tokenData(usdc, owner, amount) },
    };
  }

  it("warns on Approve and ApproveChecked, including the delegate and amount", () => {
    const approve = legacy([{ program: b58decode(TOKEN_PROGRAM), accounts: [source, other, owner], data: u64le(4, 1_500_000n) }]);
    const checked = legacy([{ program: b58decode(TOKEN_2022_PROGRAM), accounts: [source, usdc, other, owner], data: u64le(13, MAX_U64, 6) }]);
    const limited = run([approve], tokenPre(), [{ unavailable: true }]);
    const unlimited = run([checked], tokenPre(), [{ unavailable: true }]);
    expect(limited.needsAck).toBe(true);
    expect(limited.changes).toEqual([]);
    expect(limited.status).toBe("unavailable");
    expect(limited.warnings.some((warning) => warning.code === "delegate-approval" && warning.highSeverity && warning.text.includes(otherId) && warning.text.includes("1.5 USDC"))).toBe(true);
    expect(limited.warnings.some((warning) => warning.text === SIM_UNAVAILABLE_TEXT)).toBe(true);
    expect(unlimited.warnings.some((warning) => warning.code === "delegate-approval" && warning.text.includes("maximum amount of USDC") && warning.text.includes(otherId))).toBe(true);
  });

  it("flags SetAuthority and System assign as authority transfers", () => {
    const authority = new Uint8Array(35);
    authority[0] = 6;
    authority[1] = 2;
    authority[2] = 1;
    authority.set(other, 3);
    const assign = new Uint8Array(36);
    new DataView(assign.buffer).setUint32(0, 1, true);
    assign.set(other, 4);
    const setTx = legacy([{ program: b58decode(TOKEN_PROGRAM), accounts: [source, owner], data: authority }]);
    const assignTx = legacy([{ program: b58decode(SYSTEM_PROGRAM), accounts: [owner], data: assign }]);
    const setPreview = run([setTx], tokenPre(), [{ err: null, post: {} } as never]);
    // A successful simulation still needs every watched account. This one is complete below.
    const watched = watchedAccounts(ownerId, [setTx], tokenPre());
    const post: Record<string, PreviewAccount | null> = {};
    for (const address of watched) post[address] = tokenPre()[address] ?? null;
    const flagged = run([setTx], tokenPre(), [post]);
    expect(flagged.needsAck).toBe(true);
    expect(flagged.warnings.some((warning) => warning.code === "authority-transfer" && warning.highSeverity && warning.text.includes(otherId) && warning.text.includes("account owner"))).toBe(true);
    const assigned = run([assignTx], { [ownerId]: solAccount(1_000_000_000n) }, [{ [ownerId]: solAccount(1_000_000_000n - 5_000n) }]);
    expect(assigned.warnings.some((warning) => warning.code === "authority-transfer" && warning.text.includes("assigns account ownership") && warning.text.includes(otherId))).toBe(true);
    expect(assigned.needsAck).toBe(true);
    expect(setPreview.status).toBe("unavailable");

    const packed = new Uint8Array(38);
    packed[0] = 6;
    packed[1] = 0;
    new DataView(packed.buffer).setUint32(2, 1, true);
    packed.set(other, 6);
    const mintTx = legacy([{ program: b58decode(TOKEN_2022_PROGRAM), accounts: [source, owner], data: packed }]);
    const minted = run([mintTx], tokenPre(), [{ unavailable: true }]);
    expect(minted.warnings.some((warning) => warning.code === "authority-transfer" && warning.text.includes(otherId) && warning.text.includes("mint"))).toBe(true);
  });

  it("warns when a close sweeps rent to another address", () => {
    const close = legacy([{ program: b58decode(TOKEN_PROGRAM), accounts: [source, other, owner], data: Uint8Array.of(9) }]);
    const home = legacy([{ program: b58decode(TOKEN_PROGRAM), accounts: [source, owner, owner], data: Uint8Array.of(9) }]);
    const swept = run([close], tokenPre(), [{ unavailable: true }]);
    const returned = run([home], tokenPre(), [{ unavailable: true }]);
    expect(swept.warnings.some((warning) => warning.code === "close-account" && !warning.highSeverity && warning.text.includes("sweeps the rent") && warning.text.includes(otherId))).toBe(true);
    expect(returned.warnings.some((warning) => warning.code === "close-account" && warning.text.includes("returns the rent in SOL to this wallet"))).toBe(true);
    expect(swept.needsAck).toBe(false);
  });

  it("reads a nested close from compiled inner instructions", () => {
    const tx = legacy([{ program: b58decode(SYSTEM_PROGRAM), accounts: [owner, other], data: solTransfer(1n) }]);
    const keys = tx.keys;
    const programIndex = keys.findIndex((key) => b58encode(key) === TOKEN_PROGRAM);
    const source = ed25519.getPublicKey(new Uint8Array(32).fill(6));
    const withSource = legacy([{ program: b58decode(TOKEN_PROGRAM), accounts: [source, other, owner], data: Uint8Array.of(9) }]);
    const inner = decodeInnerInstructions(withSource.keys, [{
      instructions: [{
        programIdIndex: withSource.keys.findIndex((key) => b58encode(key) === TOKEN_PROGRAM),
        accounts: [0, 1, 2].map((offset) => withSource.keys.findIndex((key) => b58encode(key) === b58encode([source, other, owner][offset]))),
        data: b58encode(Uint8Array.of(9)),
      }],
    }]);
    expect(programIndex).toBe(-1);
    expect(inspectInstructions(inner, { owner: ownerId }).map((warning) => warning.code)).toEqual(["close-account"]);
    const preview = run(
      [tx],
      { [ownerId]: solAccount(1_000_000_000n) },
      [{ [ownerId]: solAccount(1_000_000_000n - 1n - 5_000n) }],
      undefined,
      [inner],
    );
    expect(preview.warnings.some((warning) => warning.code === "close-account")).toBe(true);
  });

  it("warns at 90% outflow and stays quiet below that, or when something comes back", () => {
    const send = (lamports: bigint) => legacy([{ program: b58decode(SYSTEM_PROGRAM), accounts: [owner, other], data: solTransfer(lamports) }]);
    const pre = { [ownerId]: solAccount(1_000_000_000n) };
    const at = run([send(900_000_000n)], pre, [{ [ownerId]: solAccount(1_000_000_000n - 900_000_000n - 5_000n) }]);
    const below = run([send(890_000_000n)], pre, [{ [ownerId]: solAccount(1_000_000_000n - 890_000_000n - 5_000n) }]);
    expect(at.warnings.some((warning) => warning.code === "high-outflow" && warning.text.includes("90% of your SOL") && warning.text.includes("no asset comes back"))).toBe(true);
    expect(below.warnings.map((warning) => warning.code)).not.toContain("high-outflow");

    const mint = ed25519.getPublicKey(new Uint8Array(32).fill(8));
    const held = ed25519.getPublicKey(new Uint8Array(32).fill(6));
    const heldId = b58encode(held);
    const mintId = b58encode(mint);
    const tokenTx = legacy([{ program: b58decode(TOKEN_PROGRAM), accounts: [held, other, owner], data: u64le(3, 900n) }]);
    const tokenPre = {
      [ownerId]: solAccount(1_000_000_000n),
      [heldId]: { lamports: 2_000_000n, program: TOKEN_PROGRAM, data: tokenData(mint, owner, 1_000n) },
    };
    const drained = run([tokenTx], tokenPre, [{
      [ownerId]: solAccount(1_000_000_000n - 5_000n),
      [heldId]: { lamports: 2_000_000n, program: TOKEN_PROGRAM, data: tokenData(mint, owner, 100n) },
    }], { [mintId]: { symbol: "DUST", decimals: 0 } });
    expect(drained.warnings.some((warning) => warning.code === "high-outflow" && warning.text.includes("90% of your DUST"))).toBe(true);
  });
});

describe("simulation failures", () => {
  it("says the transaction is likely to fail and keeps the error summary", () => {
    const tx = legacy([{ program: b58decode(SYSTEM_PROGRAM), accounts: [owner, other], data: solTransfer(1n) }]);
    const preview = previewTransactions({
      owner: ownerId,
      transactions: [tx],
      pre: { [ownerId]: solAccount(1_000_000_000n) },
      simulations: [{ err: { InstructionError: [0, { Custom: 1 }] } }],
    });
    expect(preview.status).toBe("reverted");
    expect(preview.needsAck).toBe(true);
    expect(preview.changes).toEqual([]);
    expect(preview.warnings.some((warning) => warning.code === "simulation-revert" && warning.text.startsWith(SIM_REVERT_TEXT) && warning.text.includes("custom program error 1"))).toBe(true);
  });

  it("keeps static warnings when the RPC is unavailable", () => {
    const source = ed25519.getPublicKey(new Uint8Array(32).fill(6));
    const tx = legacy([{ program: b58decode(TOKEN_PROGRAM), accounts: [source, other, owner], data: u64le(4, 1n) }]);
    const preview = run([tx], {
      [ownerId]: solAccount(1_000_000_000n),
      [b58encode(source)]: { lamports: 2_000_000n, program: TOKEN_PROGRAM, data: tokenData(usdc, owner, 5n) },
    }, [{ unavailable: true }]);
    expect(preview.status).toBe("unavailable");
    expect(preview.changes).toEqual([]);
    expect(preview.warnings.map((warning) => warning.code).sort()).toEqual(["delegate-approval", "simulation-unavailable"]);
    expect(preview.warnings.some((warning) => warning.text === SIM_UNAVAILABLE_TEXT)).toBe(true);
    expect(SIM_UNAVAILABLE_TEXT).toBe("Simulation unavailable. Review carefully.");
    expect(preview.feeText).toBe("0.000005 SOL");
  });

  it("asks for an unsigned simulation with post-account state", () => {
    const [tx, config] = simulationParams("AQID", [ownerId]);
    expect(tx).toBe("AQID");
    expect(config).toMatchObject({
      encoding: "base64",
      sigVerify: false,
      replaceRecentBlockhash: true,
      innerInstructions: true,
      accounts: { encoding: "base64", addresses: [ownerId] },
    });
  });

  it("never calls a transaction safe", () => {
    const src = readFileSync(resolve(__dirname, "../src/shared/solana-preview.ts"), "utf8");
    const ui = readFileSync(resolve(__dirname, "../src/ui/approve.tsx"), "utf8");
    const card = readFileSync(resolve(__dirname, "../src/ui/sign-preview.tsx"), "utf8");
    expect(src.toLowerCase()).not.toMatch(/\bsafe\b/);
    expect(card).toContain("You send");
    expect(card).toContain("You receive");
    expect(card).toContain("{NO_BALANCE_CHANGES}");
    expect(card).toContain("Estimated network fee");
    expect(card).toContain("Expires");
    expect(ui).toContain("I have read this warning and still want to approve.");
    expect(ui).toContain("solanaTxPreview");
    expect(ui).toContain("SolanaSignCard");
  });
});
