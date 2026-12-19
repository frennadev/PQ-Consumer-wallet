import { describe, expect, it } from "vitest";
import {
  assembleActivityFeed,
  classifyPq,
  explorerUrl,
  filterActivity,
  mergeActivity,
  type ActivitySourceItem,
} from "../src/shared/activity.js";
import { SOLANA_PROGRAM_ID } from "../src/shared/solana-net.js";
import { MLDSA44_VERIFIER_ID } from "../src/shared/vector-mode.js";

const NOW = 1_700_000_000_000;

const sol = (p: Partial<ActivitySourceItem> & { id: string }): ActivitySourceItem => ({
  chain: "solana",
  cluster: "mainnet-beta",
  time: NOW - 60_000,
  status: "confirmed",
  action: "Send",
  ...p,
});

const sn = (p: Partial<ActivitySourceItem> & { id: string }): ActivitySourceItem => ({
  chain: "starknet",
  starknetNetwork: "mainnet",
  time: NOW - 30_000,
  status: "confirmed",
  action: "Send",
  ...p,
});

describe("activity merge and dedupe", () => {
  it("dedupes the same Solana signature from local and chain, newest first", () => {
    const local = [sol({ id: "SigA", time: NOW - 5_000, action: "Swap", summary: "1 SOL → USDC", local: true, vaultVerified: true, schemeHint: "falcon", signedByAccount: true, status: "pending" })];
    const chain = [
      sol({ id: "SigA", time: NOW - 4_000, action: "Send", summary: "Sent 1 SOL", programs: [SOLANA_PROGRAM_ID], status: "confirmed" }),
      sol({ id: "SigB", time: NOW - 90_000, action: "Receive", summary: "Received 2 SOL" }),
    ];
    const merged = mergeActivity([local, chain], NOW);
    expect(merged.map((row) => row.id)).toEqual(["SigA", "SigB"]);
    expect(merged[0]).toMatchObject({ action: "Swap", summary: "1 SOL → USDC", status: "confirmed", statusLabel: "Confirmed" });
  });

  it("dedupes Starknet hashes regardless of 0x padding and keeps newest first", () => {
    const local = [sn({ id: "0x0abc", time: NOW - 1_000, action: "Starknet Upgrade", local: true, signedByAccount: true, accountStatus: "hybrid" })];
    const chain = [
      sn({ id: "0xabc", time: NOW - 800, action: "Send" }),
      sn({ id: "0xdef", time: NOW - 120_000, action: "Receive" }),
    ];
    const merged = mergeActivity([local, chain], NOW);
    expect(merged).toHaveLength(2);
    expect(merged[0]!.action).toBe("Starknet Upgrade");
    expect(merged[1]!.id).toBe("0xdef");
  });

  it("sorts a mixed Solana and Starknet feed newest first", () => {
    const merged = mergeActivity([[
      sol({ id: "old", time: NOW - 10_000 }),
      sn({ id: "0x1", time: NOW - 1_000 }),
      sol({ id: "mid", time: NOW - 4_000 }),
    ]], NOW);
    expect(merged.map((row) => row.id)).toEqual(["0x1", "mid", "old"]);
  });
});

describe("PQ badge classification", () => {
  it("tags vault-verified Solana mainnet spends as Falcon-512", () => {
    expect(classifyPq(sol({ id: "1", vaultVerified: true, signedByAccount: true }))).toEqual({ badge: "Falcon-512", scheme: "Falcon-512" });
    expect(classifyPq(sol({ id: "2", programs: [SOLANA_PROGRAM_ID] }))).toEqual({ badge: "Falcon-512", scheme: "Falcon-512" });
    expect(classifyPq(sol({ id: "3", schemeHint: "falcon" }))).toEqual({ badge: "Falcon-512", scheme: "Falcon-512" });
  });

  it("does not invent a Falcon badge for a plain Ed25519 or incoming Solana transfer", () => {
    expect(classifyPq(sol({ id: "in", action: "Receive", signedByAccount: false }))).toEqual({ badge: null, scheme: "Solana" });
    expect(classifyPq(sol({ id: "protect", action: "Protect", schemeHint: "ed25519", signedByAccount: true, vaultVerified: false }))).toEqual({ badge: null, scheme: "Ed25519" });
  });

  it("tags Edgenet native v2 and post-migration Vector transfers as ML-DSA-44", () => {
    expect(classifyPq(sol({ id: "e", cluster: "edgenet", schemeHint: "mldsa", signedByAccount: true, local: true }))).toEqual({ badge: "ML-DSA-44", scheme: "ML-DSA-44" });
    expect(classifyPq(sol({ id: "v", cluster: "vector", schemeHint: "mldsa", action: "Send" }))).toEqual({ badge: "ML-DSA-44", scheme: "ML-DSA-44" });
    expect(classifyPq(sol({ id: "v2", cluster: "vector", programs: [MLDSA44_VERIFIER_ID], action: "Send" }))).toEqual({ badge: "ML-DSA-44", scheme: "ML-DSA-44" });
  });

  it("leaves Vector migrate and pre-migration Vector sends as Ed25519", () => {
    expect(classifyPq(sol({ id: "m", cluster: "vector", action: "Vector Migrate", schemeHint: "ed25519" }))).toEqual({ badge: null, scheme: "Ed25519" });
    expect(classifyPq(sol({ id: "pre", cluster: "vector", action: "Send", schemeHint: "ed25519" }))).toEqual({ badge: null, scheme: "Ed25519" });
  });

  it("tags hybrid Starknet account transactions as Starknet PQ and leaves classical or incoming ones unbadged", () => {
    expect(classifyPq(sn({ id: "0x1", signedByAccount: true, accountStatus: "hybrid" }))).toEqual({ badge: "Starknet PQ", scheme: "Starknet PQ" });
    expect(classifyPq(sn({ id: "0x2", signedByAccount: true, accountStatus: "classical" }))).toEqual({ badge: null, scheme: "Starknet" });
    expect(classifyPq(sn({ id: "0x3", action: "Receive", signedByAccount: false, accountStatus: "hybrid" }))).toEqual({ badge: null, scheme: "Starknet" });
  });
});

describe("explorer URLs", () => {
  it("builds the exact proof URL for each network", () => {
    expect(explorerUrl({ id: "MainSig", chain: "solana", cluster: "mainnet-beta" })).toBe("https://solscan.io/tx/MainSig");
    expect(explorerUrl({ id: "DevSig", chain: "solana", cluster: "devnet" })).toBe("https://explorer.solana.com/tx/DevSig?cluster=devnet");
    expect(explorerUrl({ id: "VecSig", chain: "solana", cluster: "vector" })).toBe("https://explorer.solana.com/tx/VecSig?cluster=devnet");
    expect(explorerUrl({ id: "EdgeSig", chain: "solana", cluster: "edgenet" })).toBe("https://explorer.solana.com/tx/EdgeSig?cluster=custom&customUrl=https%3A%2F%2Fedgenet.solana.com");
    expect(explorerUrl({ id: "0xabc", chain: "starknet", starknetNetwork: "mainnet" })).toBe("https://voyager.online/tx/0xabc");
    expect(explorerUrl({ id: "0xabc", chain: "starknet", starknetNetwork: "sepolia" })).toBe("https://sepolia.voyager.online/tx/0xabc");
  });
});

describe("filters and RPC fallback", () => {
  const local = [
    sol({ id: "loc-sol", local: true, vaultVerified: true, schemeHint: "falcon", signedByAccount: true, time: NOW - 2_000 }),
    sn({ id: "0xloc", local: true, signedByAccount: true, accountStatus: "hybrid", time: NOW - 3_000 }),
  ];
  const solana = [sol({ id: "chain-sol", time: NOW - 8_000, action: "Receive" })];
  const starknet = [sn({ id: "0xchain", time: NOW - 9_000, action: "Receive" })];

  it("filters All / Solana / Starknet", () => {
    const all = assembleActivityFeed({ local, solana, starknet, filter: "all", now: NOW });
    expect(all.items.map((row) => row.chain).sort()).toEqual(["solana", "solana", "starknet", "starknet"]);
    expect(assembleActivityFeed({ local, solana, starknet, filter: "solana", now: NOW }).items.every((row) => row.chain === "solana")).toBe(true);
    expect(assembleActivityFeed({ local, solana, starknet, filter: "starknet", now: NOW }).items.every((row) => row.chain === "starknet")).toBe(true);
    expect(filterActivity(all.items, "solana")).toHaveLength(2);
  });

  it("keeps the other chain and local history when one RPC fails", () => {
    const solDown = assembleActivityFeed({ local, solana: { error: "timeout" }, starknet, filter: "all", now: NOW });
    expect(solDown.items.some((row) => row.id === "loc-sol")).toBe(true);
    expect(solDown.items.some((row) => row.id === "0xchain")).toBe(true);
    expect(solDown.items.some((row) => row.id === "chain-sol")).toBe(false);
    expect(solDown.captions[0]).toMatch(/Solana/);

    const snDown = assembleActivityFeed({ local, solana, starknet: { error: "timeout" }, filter: "all", now: NOW });
    expect(snDown.items.some((row) => row.id === "0xloc")).toBe(true);
    expect(snDown.items.some((row) => row.id === "chain-sol")).toBe(true);
    expect(snDown.items.some((row) => row.id === "0xchain")).toBe(false);
    expect(snDown.captions[0]).toMatch(/Starknet/);
  });
});
