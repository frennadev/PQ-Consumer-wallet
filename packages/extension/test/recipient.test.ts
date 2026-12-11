import { describe, expect, it } from "vitest";
import { CORE_TOKENS, checkAddressInput } from "../src/shared/tokens.js";
import { TOKENS } from "@pq-vault/kit";

const ME = "0x05f1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f";
const tokens = Object.entries(CORE_TOKENS).map(([symbol, address]) => ({ symbol, address }));

describe("send: recipient input checks (popup, before asking the chain)", () => {
  it("the popup's STRK and ETH addresses equal the kit's", () => {
    expect(BigInt(CORE_TOKENS.STRK)).toBe(BigInt(TOKENS.STRK.address));
    expect(BigInt(CORE_TOKENS.ETH)).toBe(BigInt(TOKENS.ETH.address));
  });
  it("blocks an Ethereum address", () => expect(checkAddressInput("0x" + "ab".repeat(20), ME, tokens)).toMatchObject({ level: "block", text: /Ethereum/ }));
  it("blocks junk and spaces", () => {
    expect(checkAddressInput("hello", ME, tokens).level).toBe("block");
    expect(checkAddressInput("0x12 34", ME, tokens).level).toBe("block");
    expect(checkAddressInput("0x" + "f".repeat(64), ME, tokens).level).toBe("block"); // above the field prime
  });
  it("blocks a token contract, by value (padding does not matter)", () => {
    expect(checkAddressInput(CORE_TOKENS.STRK.replace("0x0", "0x"), ME, tokens)).toMatchObject({ level: "block", text: /STRK token contract/ });
  });
  it("warns about the account's own address but lets it through", () => expect(checkAddressInput(ME.toUpperCase().replace("0X", "0x"), ME, tokens).level).toBe("warn"));
  it("accepts a normal address and ignores empty input", () => {
    expect(checkAddressInput("0x0213c67ed78bc280887234fe5ed5e77272465317978ae86c25a71531d9332a2d", ME, tokens).level).toBe("ok");
    expect(checkAddressInput("  ", ME, tokens).level).toBe("empty");
  });
});
