import { describe, it, expect } from "vitest";
import { FEE_RECIPIENT, TRANSFER_KEY, parseTransfer, pendingFromNotes, summarize, type RawEvent } from "../src/background/history.js";

const ME = "0x58e5e8b31fa0313ada7244478f630331924b029d1dbceb2e77b4d41a030";
const BOB = "0xb0b";
const ev = (p: Partial<RawEvent>): RawEvent => ({ token: "STRK", from: ME, to: BOB, value: 1n, hash: "0x1", block: 10, ...p });

describe("history: parsing Transfer events", () => {
  it("reads the current layout (from and to in keys, u256 in data)", () => {
    const t = parseTransfer("STRK", { keys: [TRANSFER_KEY, ME, BOB], data: ["0x5", "0x1"], transaction_hash: "0x00ab", block_number: 7 });
    expect(t).toEqual({ token: "STRK", from: ME, to: BOB, value: 5n + (1n << 128n), hash: "0xab", block: 7 });
  });
  it("reads the legacy layout (everything in data)", () => {
    const t = parseTransfer("ETH", { keys: [TRANSFER_KEY], data: [ME, BOB, "0x2", "0x0"], transaction_hash: "0xcd", block_number: 3 });
    expect(t?.value).toBe(2n);
    expect(t?.to).toBe(BOB);
  });
  it("ignores other events and events without a block", () => {
    expect(parseTransfer("STRK", { keys: ["0x1234", ME, BOB], data: ["0x1", "0x0"], transaction_hash: "0x1", block_number: 1 })).toBeNull();
    expect(parseTransfer("STRK", { keys: [TRANSFER_KEY, ME, BOB], data: ["0x1", "0x0"], transaction_hash: "0x1" })).toBeNull();
  });
});

describe("history: one line per transaction", () => {
  it("a transfer out plus its fee is one send, with the fee separate", () => {
    const items = summarize([ev({ value: 100n }), ev({ to: FEE_RECIPIENT, value: 3n })], ME);
    expect(items).toEqual([{ hash: "0x1", block: 10, kind: "send", status: "confirmed", token: "STRK", amount: "100", counterparty: BOB, fee: "3" }]);
  });
  it("a transfer in is a receive with no fee", () => {
    const [it0] = summarize([ev({ token: "ETH", from: BOB, to: ME, value: 9n })], ME);
    expect(it0).toMatchObject({ kind: "receive", token: "ETH", amount: "9", counterparty: BOB });
    expect(it0.fee).toBeUndefined();
  });
  it("only a fee (deploy, upgrade, dapp call) is a call, labelled from the wallet's own note", () => {
    const [it0] = summarize([ev({ to: FEE_RECIPIENT, value: 4n, hash: "0x0abc" })], ME, [{ hash: "0xabc", accountId: "a", label: "Upgraded to hybrid", at: 0 }]);
    expect(it0).toMatchObject({ kind: "call", fee: "4", label: "Upgraded to hybrid" });
  });
  it("tokens both out and in is a swap: what left and what came in", () => {
    const items = summarize([ev({ value: 5n }), ev({ token: "ETH", from: BOB, to: ME, value: 1n })], ME);
    expect(items[0]).toMatchObject({ kind: "swap", token: "STRK", amount: "5", in: { token: "ETH", amount: "1" } });
  });
  it("two identical transfers in one transaction are both counted (event index or per-filter count)", () => {
    const a = ev({ value: 5n, to: BOB });
    expect(summarize([{ ...a, idx: 1 }, { ...a, idx: 2 }, { ...a, idx: 1 }], ME)[0]!.amount).toBe("10");
    // Without an index: the STRK filter saw it twice, the any-token filter once -> two transfers.
    expect(summarize([{ ...a, src: 0 }, { ...a, src: 0 }, { ...a, src: 2 }], ME)[0]!.amount).toBe("10");
  });

  it("the same event from the from-scan and the to-scan counts once", () => {
    const self = ev({ to: ME, value: 7n });
    expect(summarize([self, { ...self }], ME)).toHaveLength(1);
  });
  it("addresses compare as numbers, not strings (padding and case)", () => {
    const [it0] = summarize([ev({ from: "0x0" + ME.slice(2).toUpperCase(), value: 2n })], ME);
    expect(it0.kind).toBe("send");
  });
  it("newest block first", () => {
    const items = summarize([ev({ hash: "0xa", block: 5 }), ev({ hash: "0xb", block: 9 }), ev({ hash: "0xc", block: 7 })], ME);
    expect(items.map((i) => i.block)).toEqual([9, 7, 5]);
  });
});

describe("history: pending lines from the wallet's own notes", () => {
  const now = 1_000_000_000;
  it("shows a recent send the chain has not returned yet", () => {
    const p = pendingFromNotes([{ hash: "0x9", accountId: "a", label: "Sent", at: now - 1000, token: "STRK", amount: "5", to: BOB }], [], now);
    expect(p).toMatchObject([{ pending: true, kind: "send", amount: "5" }]);
  });
  it("drops it once the chain has it, or after 30 minutes", () => {
    expect(pendingFromNotes([{ hash: "0x09", accountId: "a", label: "Sent", at: now }], summarize([ev({ hash: "0x9" })], ME), now)).toEqual([]);
    expect(pendingFromNotes([{ hash: "0x9", accountId: "a", label: "Sent", at: now - 31 * 60_000 }], [], now)).toEqual([]);
  });
});

describe("labelFromTx", async () => {
  const { labelFromTx, normHash } = await import("../src/background/history.js");
  const { hash } = await import("starknet");
  const names = new Map(["upgrade", "migrate", "finish_rollback", "rotate_ecdsa_public_key", "rotate_falcon_public_key", "transfer", "approve"].map((n) => [normHash(hash.getSelectorFromName(n)), n] as const));
  const sel = (n: string) => hash.getSelectorFromName(n);
  const me = "0x0abc";
  const multicall = (...calls: [string, string, string[]][]) => ["0x" + calls.length.toString(16), ...calls.flatMap(([to, name, data]) => [to, sel(name), "0x" + data.length.toString(16), ...data])];
  it("deploys", () => expect(labelFromTx({ type: "DEPLOY_ACCOUNT" }, me, names)).toBe("Deployed account"));
  it("upgrade + migrate is the hybrid upgrade", () => expect(labelFromTx({ type: "INVOKE", calldata: multicall([me, "upgrade", ["0x1"]], [me, "migrate", ["0x2", "0x3"]]) }, me, names)).toBe("Hybrid upgrade"));
  it("migrate alone registers keys", () => expect(labelFromTx({ type: "INVOKE", calldata: multicall([me, "migrate", []]) }, me, names)).toBe("Registered keys"));
  it("a 1-unit transfer to itself is the test transfer", () => expect(labelFromTx({ type: "INVOKE", calldata: multicall(["0x4718", "transfer", ["0xabc", "0x1", "0x0"]]) }, me, names)).toBe("Test transfer"));
  it("rotation and rollback", () => {
    expect(labelFromTx({ type: "INVOKE", calldata: multicall([me, "rotate_ecdsa_public_key", ["0x5"]], [me, "rotate_falcon_public_key", ["0x6"]]) }, me, names)).toBe("Rotated keys");
    expect(labelFromTx({ type: "INVOKE", calldata: multicall([me, "upgrade", ["0x1"]], [me, "finish_rollback", []]) }, me, names)).toBe("Returned to classical");
  });
  it("unknown calls and junk stay unlabelled", () => {
    expect(labelFromTx({ type: "INVOKE", calldata: multicall(["0x9", "swap", ["0x1"]]) }, me, names)).toBeNull();
    expect(labelFromTx({ type: "INVOKE", calldata: ["0xzz"] }, me, names)).toBeNull();
    expect(labelFromTx(null, me, names)).toBeNull();
  });
});

describe("history: receipts, other tokens and status", async () => {
  const { movesFromReceipt, shortReason } = await import("../src/background/history.js");
  const USDC = "0x53c91253bc9682c04929ca02ed00b3e423f6710d2ee7e0d5ebb06f3ecf368a8";
  const fee = ev({ to: FEE_RECIPIENT, value: 3n, hash: "0x5" });

  it("a receipt replaces the scanned events: a USDC to ETH swap shows both sides", () => {
    // The scan sees only the STRK fee and ETH coming in; the receipt shows USDC leaving.
    const scanned = [fee, ev({ token: "ETH", from: BOB, to: ME, value: 9n, hash: "0x5" })];
    expect(summarize(scanned, ME)[0].kind).toBe("receive");
    const moves = [
      { token: "STRK", from: ME, to: FEE_RECIPIENT, value: "3" },
      { token: USDC, from: ME, to: BOB, value: "5000000" },
      { token: "ETH", from: BOB, to: ME, value: "9" },
    ];
    const [it0] = summarize(scanned, ME, [], { "0x5": { ok: true, moves } });
    expect(it0).toMatchObject({ kind: "swap", token: USDC, amount: "5000000", in: { token: "ETH", amount: "9" }, fee: "3", status: "confirmed" });
  });

  it("a reverted transaction says so, with a short reason, and what it tried to send", () => {
    const note = { hash: "0x5", accountId: "a", label: "Sent 1 STRK", at: 0, kind: "send" as const, token: "STRK", amount: "100", to: BOB };
    const reason = "Transaction execution has failed:\n0: Error in the called contract (0x123):\nError at pc=0:1234:\nExecution failed. Failure reason: 0x753235365f737562204f766572666c6f77 ('u256_sub Overflow').";
    const [it0] = summarize([fee], ME, [note], { "0x5": { ok: false, reason } });
    expect(it0).toMatchObject({ status: "reverted", kind: "send", token: "STRK", amount: "100", counterparty: BOB, reason: "u256_sub Overflow", fee: "3" });
    expect(shortReason("x".repeat(300))!.length).toBeLessThanOrEqual(120);
  });

  it("any token coming in is a receive; zero-value transfers (address poisoning) are ignored", () => {
    const items = summarize([ev({ token: USDC, from: BOB, to: ME, value: 7n, hash: "0x6" }), ev({ token: USDC, from: "0xbad", to: ME, value: 0n, hash: "0x7" })], ME);
    expect(items).toHaveLength(2);
    expect(items.find((i) => i.hash === "0x6")).toMatchObject({ kind: "receive", token: USDC, amount: "7" });
    expect(items.find((i) => i.hash === "0x7")).toMatchObject({ kind: "call" });
    expect(items.find((i) => i.hash === "0x7")!.amount).toBeUndefined();
  });

  it("reads token moves touching the account from receipt events", () => {
    const moves = movesFromReceipt([
      { from_address: USDC, keys: [TRANSFER_KEY, ME, BOB], data: ["0x5", "0x0"] },
      { from_address: USDC, keys: [TRANSFER_KEY, BOB, "0xc0ffee"], data: ["0x5", "0x0"] },
      { from_address: "0x9", keys: ["0x1234"], data: [] },
    ], ME, (a) => a);
    expect(moves).toEqual([{ token: USDC, from: ME, to: BOB, value: "5" }]);
  });

  it("pending lines show what the node said: reverted and dropped ones stay a day, as failures", () => {
    const now = 2_000_000_000;
    const notes = [
      { hash: "0x10", accountId: "a", label: "Sent 1 STRK", at: now - 40 * 60_000, kind: "send" as const, token: "STRK", amount: "1", to: BOB },
      { hash: "0x11", accountId: "a", label: "Sent 2 STRK", at: now - 10 * 60_000, kind: "send" as const, token: "STRK", amount: "2", to: BOB },
      { hash: "0x12", accountId: "a", label: "Sent 3 STRK", at: now - 1000, kind: "send" as const, token: "STRK", amount: "3", to: BOB },
      { hash: "0x12", accountId: "a", label: "Sent 3 STRK", at: now - 1000, kind: "send" as const, token: "STRK", amount: "3", to: BOB },
    ];
    const p = pendingFromNotes(notes, [], now, { "0x10": { state: "reverted", reason: "boom" }, "0x11": { state: "unknown" } });
    expect(p.map((i) => [i.hash, i.status])).toEqual([["0x12", "pending"], ["0x11", "failed"], ["0x10", "reverted"]]);
    expect(p[1].reason).toMatch(/did not pick it up/);
    expect(p[1].pending).toBeUndefined();
  });
});

describe("history: the fee comes from the receipt on any network", () => {
  it("a devnet-style fee (paid to another address) is not shown as a send", () => {
    const DEVNET_FEE = "0x1000";
    const scanned = [ev({ to: DEVNET_FEE, value: 140n, hash: "0x9" }), ev({ to: ME, value: 1n, hash: "0x9" })];
    const rc = { ok: true, moves: [{ token: "STRK", from: ME, to: ME, value: "1" }, { token: "STRK", from: ME, to: DEVNET_FEE, value: "140" }], fee: { token: "STRK", amount: "140" } };
    const [it0] = summarize(scanned, ME, [{ hash: "0x9", accountId: "a", label: "Hybrid test transfer", at: 0 }], { "0x9": rc });
    expect(it0).toMatchObject({ kind: "call", fee: "140", label: "Hybrid test transfer", status: "confirmed" });
  });
  it("a note the node reports as landed but outside the scanned blocks is confirmed, not pending", () => {
    const [p] = pendingFromNotes([{ hash: "0x1", accountId: "a", label: "Deployed account", at: 1000 }], [], 2000, { "0x1": { state: "succeeded" } });
    expect(p).toMatchObject({ status: "confirmed" });
    expect(p.pending).toBeUndefined();
  });
});
