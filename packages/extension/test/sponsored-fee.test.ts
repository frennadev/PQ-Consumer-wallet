import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const feeBox = readFileSync(resolve(__dirname, "../src/ui/components.tsx"), "utf8");
const mobile = readFileSync(resolve(__dirname, "../../mobile/src/chain/starknet.ts"), "utf8");
const dapp = readFileSync(resolve(__dirname, "../src/background/dapp.ts"), "utf8");

describe("sponsored fee copy", () => {
  it("FeeBox shows Network fee covered when the quote is sponsored", () => {
    expect(feeBox).toContain("quote.sponsored");
    expect(feeBox).toMatch(/<span>Network fee<\/span>[\s\S]*covered/);
    expect(feeBox).toContain("about {formatUnits(quote.overallFee)} STRK");
  });

  it("mobile Starknet spend uses covered when the quote is sponsored", () => {
    expect(mobile).toContain('quote.sponsored ? "covered"');
  });

  it("dapps still cannot request outside-execution signatures", () => {
    expect(dapp).toContain("OutsideExecution");
    expect(dapp).toContain("does not sign those");
  });
});
