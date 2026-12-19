// A swap an app asks for can carry the AetherBase fee. The approval window must be able to say so.
import { describe, expect, it } from "vitest";
import { sha256 } from "@noble/hashes/sha256";
import { DEFAULT_SWAP_FEE_WALLET, JUPITER_PROGRAM, SYSTEM_PROGRAM, WSOL } from "../src/shared/solana-net.js";
import { aetherFeeInRequest, swapFeeAccount } from "../src/shared/solana-swap.js";
import { b58decode } from "../src/shared/solana-vault.js";

const other = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const route = (name: string, bps: number, accounts: string[], program = JUPITER_PROGRAM) => ({
  program: b58decode(program),
  accounts: accounts.map((key) => ({ key: b58decode(key) })),
  data: Uint8Array.from([...sha256(new TextEncoder().encode(`global:${name}`)).slice(0, 8), 1, 2, 3, bps]),
});

describe("AetherBase fee in an app's swap", () => {
  const fee = swapFeeAccount(DEFAULT_SWAP_FEE_WALLET, WSOL);

  it("names the rate, even when the input mint is not in the instruction", () => {
    expect(aetherFeeInRequest([route("route", 80, [other, fee])], DEFAULT_SWAP_FEE_WALLET)).toEqual({ label: "Aetherbase fee 0.8%", value: "Included in this swap" });
    expect(aetherFeeInRequest([route("shared_accounts_route", 25, [fee])], DEFAULT_SWAP_FEE_WALLET)?.label).toBe("Aetherbase fee 0.25%");
  });

  it("still reports the fee when the rate cannot be read", () => {
    expect(aetherFeeInRequest([route("route_v2", 7, [fee])], DEFAULT_SWAP_FEE_WALLET)?.label).toBe("Aetherbase fee");
  });

  it("says nothing when the fee wallet is not paid", () => {
    expect(aetherFeeInRequest([route("route", 80, [other])], DEFAULT_SWAP_FEE_WALLET)).toBeNull();
    expect(aetherFeeInRequest([route("route", 0, [fee])], DEFAULT_SWAP_FEE_WALLET)).toBeNull();
    expect(aetherFeeInRequest([route("route", 80, [fee], SYSTEM_PROGRAM)], DEFAULT_SWAP_FEE_WALLET)).toBeNull();
  });
});
