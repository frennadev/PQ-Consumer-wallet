import { describe, it, expect } from "vitest";
import { friendlyError } from "../src/shared/errors.js";
import { quotaMessage } from "../../relayer/src/tiers.js";

// Shortened copy of the real mainnet error (the calldata list is thousands of characters).
const REAL = `RPC: starknet_addInvokeTransaction with params { "invoke_transaction": { "type": "INVOKE", "sender_address": "0x717bb53016d25bd2b449659e0185b5fc3444196758db3ddcaa3cd40f667324d", "calldata": [ "0x2" ], "tip": "0xbaa58e341" } } 55: Account validation failed: "Resources bounds ({ l1_gas: { max_amount: 0, max_price_per_unit: 48855512936746 }, l2_gas: { max_amount: 206328480, max_price_per_unit: 25264859947 }, l1_data_gas: { max_amount: 4848, max_price_per_unit: 54696798175 } }) exceed balance (9961593674462715952).".`;

describe("friendly error messages", () => {
  it("the real 'exceed balance' error becomes one sentence with the balance, raw kept as details", () => {
    const f = friendlyError(REAL);
    expect(f.text).toBe("Not enough STRK to cover this transaction's fee limit (your balance was 9.9616 STRK at the time). Add STRK and try again. Nothing was sent and no fee was charged.");
    expect(f.details).toBe(REAL);
  });

  it("contract reverts show the contract's reason", () => {
    const f = friendlyError("RPC: starknet_estimateFee ... Execution failed. Failure reason:\n0x4d69... ('Migratable: invalid key proof').");
    expect(f.text).toBe("The contract refused this transaction: Migratable: invalid key proof. Nothing changed.");
  });

  it.each([
    ["RPC: starknet_call 429 Too Many Requests", /busy \(rate limited\)/],
    ["RPC: starknet_addInvokeTransaction {...} 52: Invalid transaction nonce", /still being processed/],
    ['RPC: starknet_addInvokeTransaction {...} 55: Account validation failed: "Account: invalid signature"', /rejected this account's signature.*no fee was charged/],
    ["Transaction TTL, evicted from the mempool, try to increase the tip", /dropped the transaction/],
    ["RPC: starknet_getNonce fetch failed", /Could not reach the Starknet network/],
    ["RPC: starknet_whatever {\"x\":1} 99: something odd", /Open Details/],
  ])("%s", (raw, want) => {
    const f = friendlyError(raw);
    expect(f.text).toMatch(want);
    expect(f.details).toBe(raw);
  });

  it("the wallet's own messages pass through unchanged", () => {
    const own = "Not enough STRK for this transaction's fee limit: the network requires a balance of at least 5.5600 STRK (you have 0.1000).";
    expect(friendlyError(own)).toEqual({ text: own, details: null });
    expect(friendlyError("Enter a valid Starknet address.")).toEqual({ text: "Enter a valid Starknet address.", details: null });
    const quota = quotaMessage(20, 1_000_000_000n * 1_000_000n);
    expect(friendlyError(quota)).toEqual({ text: quota, details: null });
    expect(quota).not.toMatch(/too many requests|rate limit|\b429\b/i);
  });

  it.each([
    ["locked", /locked itself.*Unlock/],
    ["wrong password", /^Incorrect password/],
    ["RPC: starknet_estimateFee ... ('u256_sub Overflow')", /don't have enough of this token/],
    ["RPC: starknet_estimateFee ... ('ERC20: insufficient balance')", /don't have enough of this token/],
    ["RPC: starknet_addInvokeTransaction {...} 53: The transaction's resources don't cover validation or the minimal transaction fee", /fees rose since your review/],
    ["Insufficient max L2Gas price: max price 1, actual 2", /fees rose/],
    ["Insufficient max fee: max_fee: 1, actual_fee: 2", /fees rose/],
    ["RPC: starknet_addInvokeTransaction {...} 54: Account balance is smaller than the transaction's maximal fee", /Not enough STRK.*Add STRK/],
    ["refusing to sign: this account is upgraded to hybrid, so it needs ECDSA and Falcon signatures. Remove it and add it again.", /just upgraded. Close this screen and open the wallet again/],
    ["RPC: starknet_getClassHashAt {...} 20: Contract not found", /No account is deployed at this address on Starknet/],
    ["RPC: starknet_call {...} Requested entrypoint does not exist in the contract", /isn't a token contract/],
  ])("%s", (raw, want) => {
    expect(friendlyError(raw).text).toMatch(want);
  });

  it("solana messages become a sentence, and the raw text stays in details", () => {
    expect(friendlyError("this vault is not on chain yet")).toEqual({
      text: "This vault is not on chain yet. Create it first.",
      details: "this vault is not on chain yet",
    });
    expect(friendlyError("enter an amount")).toEqual({ text: "Enter an amount.", details: "enter an amount" });
    expect(friendlyError("that is not a Solana address")).toEqual({
      text: "That is not a Solana address.",
      details: "that is not a Solana address",
    });
    const sim = 'Simulation: {"InstructionError":[0,"Custom"]}';
    expect(friendlyError(sim).text).toBe("The simulation failed, so nothing was signed.");
    expect(friendlyError(sim).details).toBe(sim);
    expect(friendlyError("Jupiter quote fetch failed").text).toMatch(/Could not reach Solana/);
    expect(friendlyError("rpc failed").text).toBe("Could not reach Solana. Try again.");
    expect(friendlyError('Transaction simulation failed: Error processing Instruction 0: custom program error: 0x4').text).toBe("This request expired. Try again.");
    expect(friendlyError('{"InstructionError":[0,{"Custom":4}]}').text).toBe("This request expired. Try again.");
    expect(friendlyError("review this again").text).toBe("This review is no longer available. Go back and review the transaction again.");
    expect(friendlyError('Simulation: {"InstructionError":[0,{"Custom":1}]}').text).toMatch(/Falcon check|relayer cannot pay/);
    expect(friendlyError("Simulation: The relayer cannot pay this vault's rent right now. Nothing was sent. Try again later.").text).toMatch(/relayer cannot pay this vault's rent/);
    expect(friendlyError("Sponsored transactions are not configured. Set PAYMASTER_API_KEY on the relayer. You can still pay with STRK.").text).toBe("Sponsored transactions are not available right now. You can still pay with STRK.");
    expect(friendlyError("Sponsored transactions are not configured. Set PAYMASTER_API_KEY on the relayer. You can still pay with STRK.").text).not.toMatch(/PAYMASTER|API_KEY/);
  });

  it("status codes inside hex do not count as HTTP errors", () => {
    const raw = "RPC: starknet_call {\"calldata\": [\"0xab4291\", \"0x5021\"]} 40: Contract error";
    expect(friendlyError(raw).text).not.toMatch(/rate limited|Could not reach/);
  });

  it("never returns raw JSON or long hex as the sentence", () => {
    for (const raw of [REAL, "RPC: x {\"a\": \"0x" + "ab".repeat(40) + "\"}"]) {
      const t = friendlyError(raw).text;
      expect(t).not.toMatch(/\{|0x[0-9a-f]{20,}|RPC:/i);
    }
  });
});
