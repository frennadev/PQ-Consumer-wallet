// Token effects shown in the approval window ("You send / You receive / Allows").
import { describe, it, expect } from "vitest";
import { transfersInTrace, netChanges, allowancesInCalls, tokensReceived } from "../src/background/changes.js";
import { TRANSFER_KEY } from "../src/background/history.js";

const ME = "0xabc";
const POOL = "0xdef";
const STRK = "0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const USDC = "0x53c91253bc9682c04929ca02ed00b3e423f6710d2ee7e0d5ebb06f3ecf368a8";

describe("token effects", () => {
  it("finds transfers in nested calls, both event layouts", () => {
    const trace = {
      contract_address: "0x1", events: [],
      calls: [
        { contract_address: STRK, events: [{ keys: [TRANSFER_KEY, ME, POOL], data: ["0x64", "0x0"] }], calls: [] },
        { contract_address: "0x2", events: [], calls: [
          { contract_address: USDC, events: [{ keys: [TRANSFER_KEY], data: [POOL, ME, "0x32", "0x0"] }] },
        ] },
      ],
    };
    const t = transfersInTrace(trace);
    expect(t).toHaveLength(2);
    const net = netChanges(t, ME);
    expect(net.get(STRK)).toBe(-100n);
    expect(net.get(USDC)).toBe(50n);
  });

  it("ignores other events and nets out round trips", () => {
    const trace = { contract_address: STRK, events: [
      { keys: ["0x1234", ME, POOL], data: ["0x5", "0x0"] },
      { keys: [TRANSFER_KEY, ME, POOL], data: ["0x5", "0x0"] },
      { keys: [TRANSFER_KEY, POOL, ME], data: ["0x5", "0x0"] },
    ] };
    expect(netChanges(transfersInTrace(trace), ME).size).toBe(0);
  });

  it("reads approvals, flags unlimited", () => {
    const max = "0xffffffffffffffffffffffffffffffff";
    const a = allowancesInCalls([
      { contractAddress: STRK, entrypoint: "approve", calldata: [POOL, "0x64", "0x0"] },
      { contractAddress: USDC, entrypoint: "approve", calldata: [POOL, max, max] },
      { contractAddress: STRK, entrypoint: "transfer", calldata: [POOL, "0x1", "0x0"] },
    ]);
    expect(a).toHaveLength(2);
    expect(a[0]).toMatchObject({ amount: 100n, unlimited: false });
    expect(a[1].unlimited).toBe(true);
  });

  it("finds tokens received in receipts, both layouts", () => {
    const got = tokensReceived([
      { from_address: STRK, keys: [TRANSFER_KEY, ME, POOL], data: ["0x5", "0x0"] },
      { from_address: USDC, keys: [TRANSFER_KEY], data: [POOL, ME, "0x5", "0x0"] },
      { from_address: "0x77", keys: [TRANSFER_KEY, POOL, ME], data: ["0x5", "0x0"] },
      { from_address: "0x88", keys: ["0x1234", POOL, ME], data: [] },
    ], ME);
    expect(got).toEqual([USDC, "0x77"]);
  });
});
