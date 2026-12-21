import { describe, expect, it } from "vitest";
import { splitSolSend } from "../src/shared/solana-vault.js";

describe("where a SOL send is paid from", () => {
  it("uses the purse alone when it covers the send", () => {
    expect(splitSolSend(5n, 100n, 5n)).toEqual([{ amount: 5n, fromPurse: true }]);
  });
  it("uses the vault account alone when the purse is empty", () => {
    expect(splitSolSend(5n, 5n, 0n)).toEqual([{ amount: 5n, fromPurse: false }]);
  });
  it("takes the rest from the vault account first, before the purse spend sweeps it", () => {
    expect(splitSolSend(8n, 10n, 3n)).toEqual([{ amount: 5n, fromPurse: false }, { amount: 3n, fromPurse: true }]);
  });
  it("refuses more than both hold", () => {
    expect(splitSolSend(14n, 10n, 3n)).toBeNull();
  });
});
