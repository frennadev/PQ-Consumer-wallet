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
    expect(items).toEqual([{ hash: "0x1", block: 10, kind: "send", token: "STRK", amount: "100", counterparty: BOB, fee: "3", label: undefined }]);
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
  it("tokens both out and in (a swap) is a call, not a send", () => {
    const items = summarize([ev({ value: 5n }), ev({ token: "ETH", from: BOB, to: ME, value: 1n })], ME);
    expect(items[0].kind).toBe("call");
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
