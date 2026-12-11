// Reading a dapp's calls in the approval window (shared/calls.ts): security review finding 2.
import { describe, it, expect } from "vitest";
import { callsNeedCare, decodeCall, isUnlimited } from "../src/shared/calls.js";

const STRK = "0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const NFT = "0x7777";
const MAX = "0xffffffffffffffffffffffffffffffff";
const tokens = { [STRK]: { symbol: "STRK", decimals: 18 }, [NFT]: null };
const call = (contractAddress: string, entrypoint: string, calldata: string[]) => ({ contractAddress, entrypoint, calldata });

describe("decodeCall", () => {
  it("transfer: recipient and amount with the token's decimals", () => {
    expect(decodeCall(call("0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d", "transfer", ["0xb0b", "0xde0b6b3a7640000", "0x0"]), tokens))
      .toEqual({ kind: "transfer", to: "0xb0b", amount: 10n ** 18n, token: { symbol: "STRK", decimals: 18 } });
    // Unknown token: the raw amount, no guessed decimals.
    expect(decodeCall(call("0x5555", "transfer", ["0xb0b", "0x5", "0x0"]), tokens)).toMatchObject({ kind: "transfer", amount: 5n, token: undefined });
  });

  it("ERC-20 approve and increase_allowance: spender, amount, unlimited", () => {
    expect(decodeCall(call(STRK, "approve", ["0x99", "0x5", "0x0"]), tokens)).toMatchObject({ kind: "approve", spender: "0x99", amount: 5n, unlimited: false, increase: false });
    expect(decodeCall(call(STRK, "increase_allowance", ["0x99", MAX, MAX]), tokens)).toMatchObject({ kind: "approve", unlimited: true, increase: true });
    expect(isUnlimited((1n << 256n) - 1n)).toBe(true);
  });

  it("an ERC-721 approve(to, id_lo, id_hi) is never shown as an ERC-20 allowance", () => {
    expect(decodeCall(call(NFT, "approve", ["0x99", "0x2a", "0x0"]), tokens)).toEqual({ kind: "approveUnknown", spender: "0x99", value: 42n, checked: true });
    expect(decodeCall(call("0x8888", "approve", ["0x99", "0x2a", "0x0"]), tokens)).toMatchObject({ kind: "approveUnknown", checked: false });
  });

  it.each(["set_approval_for_all", "setApprovalForAll", "transfer_ownership", "transferOwnership", "upgrade", "change_owner", "changeOwner", "replace_class", "set_public_key", "change_guardian"])("%s is flagged", (ep) => {
    expect(decodeCall(call("0x1234", ep, ["0x99", "0x1"]), tokens).kind).toBe("danger");
  });

  it("revoking set_approval_for_all is not flagged", () => {
    expect(decodeCall(call(NFT, "set_approval_for_all", ["0x99", "0x0"]), tokens).kind).toBe("other");
  });

  it("anything else is shown raw; unreadable calldata does not throw", () => {
    expect(decodeCall(call("0x1", "swap", ["0x1"]), tokens).kind).toBe("other");
    expect(decodeCall(call(STRK, "transfer", ["0xb0b", "zz", "0x0"]), tokens).kind).toBe("other");
  });

  it("callsNeedCare: dangerous permissions and unreadable approvals need the extra confirmation", () => {
    expect(callsNeedCare([call(STRK, "transfer", ["0xb0b", "0x1", "0x0"])], tokens)).toBe(false);
    expect(callsNeedCare([call(NFT, "approve", ["0x99", "0x1", "0x0"])], tokens)).toBe(true);
    expect(callsNeedCare([call(NFT, "setApprovalForAll", ["0x99", "0x1"])], tokens)).toBe(true);
  });
});
