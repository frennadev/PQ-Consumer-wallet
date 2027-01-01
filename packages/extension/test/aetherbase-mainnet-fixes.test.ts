// Guards for the four mainnet issues: move-to-vault errors, silent vault create,
// Starknet RPC via the relayer only, and sponsored-deploy copy.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { friendlyError } from "../src/shared/errors.js";
import { DEFAULT_SETTINGS } from "../src/shared/types.js";
import {
  PREV_MAINNET_DEFAULTS,
  PREV_MAINNET_DEFAULTS_WITH_FALLBACK,
} from "../src/shared/rpc-defaults.js";

const src = (rel: string) => readFileSync(resolve(__dirname, rel), "utf8");

describe("imported account move", () => {
  const move = src("../src/ui/import-solana.tsx");
  const background = src("../src/background/solana.ts");

  it("does not create a vault account or send a create unless the user asks", () => {
    expect(move).toContain("Create vault account");
    expect(move).toContain('>("createAccount")');
    expect(move).toContain("Review vault creation");
    expect(move).not.toMatch(/solanaCreate[\s\S]{0,200}solanaSend/);
    const attach = move.slice(move.indexOf("const attach"), move.indexOf("const makeAccount"));
    expect(attach).not.toContain("createAccount");
    const ensure = move.slice(move.indexOf("const ensureVault"), move.indexOf("const reviewCreate"));
    expect(ensure).not.toContain("createAccount");
    expect(ensure).not.toContain("solanaSend");
    expect(ensure).toContain("pickMoveVault");
  });

  it("reuses a vault that is already on chain and maps a missing hold to a plain review message", () => {
    expect(background).toContain("export async function pickMoveVault");
    expect(background).toContain("This vault is already on chain. You can use it now.");
    expect(background).toContain("This review is no longer available. Go back and review the transaction again.");
    expect(background).not.toContain('throw new Error("review this again")');
    expect(background).toContain("Extra-strong vault rent is paid by you, not the relayer.");
  });
});

describe("Starknet RPC via relayer", () => {
  it("defaults mainnet to the relayer proxy and drops publicnode, zan and Alchemy hosts", () => {
    const types = src("../src/shared/types.ts");
    const build = src("../build.mjs");
    const store = src("../src/background/store.ts");
    const bridge = src("../src/shared/bridge-quote.ts");
    expect(types).toContain("/starknet/rpc");
    expect(types).toContain("aether-relayer.onrender.com");
    expect(types).not.toContain("MAINNET_RPC_FALLBACK");
    expect(types).not.toContain("starknet-rpc.publicnode.com");
    expect(types).not.toContain("api.zan.top/public/starknet-mainnet");
    expect(types).not.toContain("starknet-mainnet.g.alchemy.com");
    expect(build).not.toContain("https://starknet-mainnet.g.alchemy.com/*");
    expect(build).not.toContain("https://starknet-rpc.publicnode.com/*");
    expect(build).toContain("DEFAULT_STARKNET_RPC");
    expect(build).toContain("__PQ_DEFAULT_RPC_URLS__");
    expect(build).not.toContain("PQ_RPC_MAINNET");
    expect(build).not.toContain("__PQ_BUILTIN_RPC__");
    expect(store).toContain("isRetiredMainnetRpc");
    expect(store).not.toContain("PREV_MAINNET_DEFAULTS");
    expect(bridge).toContain("/starknet/rpc");
    expect(bridge).not.toContain("https://starknet-rpc.publicnode.com");
    expect(PREV_MAINNET_DEFAULTS).toEqual([
      "https://starknet-rpc.publicnode.com",
      "https://api.zan.top/public/starknet-mainnet/rpc/v0_10",
    ]);
    expect(PREV_MAINNET_DEFAULTS_WITH_FALLBACK).toContain(
      "https://starknet-mainnet.g.alchemy.com/starknet/version/rpc/v0_10/demo",
    );
    // Unit tests run as Sepolia, so DEFAULT_SETTINGS is the Sepolia list.
    expect(DEFAULT_SETTINGS.rpcUrls.length).toBeGreaterThanOrEqual(2);
  });
});

describe("sponsored deploy copy", () => {
  it("never shows relayer env names on Activate or in mapped errors", () => {
    const popup = src("../src/ui/popup.tsx");
    const wallet = src("../src/background/wallet.ts");
    expect(popup).not.toContain("PAYMASTER_API_KEY");
    expect(wallet).not.toContain("PAYMASTER_API_KEY");
    expect(popup).toContain("Sponsored deploy is not available right now. You can still deploy with STRK.");
    expect(popup).toContain('rpc<boolean>("paymasterAvailable")');
    const leaked = friendlyError("Sponsored transactions are not configured. Set PAYMASTER_API_KEY on the relayer. You can still pay with STRK.");
    expect(leaked.text).not.toMatch(/PAYMASTER|API_KEY|relayer/);
  });
});
