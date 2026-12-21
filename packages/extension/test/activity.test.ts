import { describe, expect, it } from "vitest";
import {
  assembleActivityFeed,
  classifyPq,
  clusterOfLocalSolana,
  explorerUrl,
  filterActivity,
  inspectSolanaTransaction,
  isVectorMigrate,
  mergeActivity,
  starknetSchemeForNote,
  upgradeTimeFromStarknetHistory,
  VECTOR_MIGRATE_IX,
  type ActivitySourceItem,
} from "../src/shared/activity.js";
import { SOLANA_PROGRAM_ID } from "../src/shared/solana-net.js";
import { ED25519_VERIFIER_ID, MLDSA44_VERIFIER_ID, VECTOR_PROGRAM_ID } from "../src/shared/vector-mode.js";
import { b58encode } from "../src/shared/solana-vault.js";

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

  it("badges Vector migrate as Vector · ML-DSA-44 and leaves pre-migration Vector sends as Ed25519", () => {
    expect(classifyPq(sol({ id: "m", cluster: "vector", action: "Vector Migrate", schemeHint: "mldsa" }))).toEqual({ badge: "Vector · ML-DSA-44", scheme: "Vector · ML-DSA-44" });
    expect(classifyPq(sol({ id: "pre", cluster: "vector", action: "Send", schemeHint: "ed25519" }))).toEqual({ badge: null, scheme: "Ed25519" });
  });

  it("badges an on-chain Vector migrate as Vector · ML-DSA-44 even though Ed25519 signed the upgrade", () => {
    const migrate = sol({
      id: "mig-chain",
      cluster: "vector",
      action: "Send",
      programs: [VECTOR_PROGRAM_ID, ED25519_VERIFIER_ID, MLDSA44_VERIFIER_ID],
      vectorIxs: [0, VECTOR_MIGRATE_IX, 2],
      signedByAccount: true,
    });
    expect(isVectorMigrate(migrate)).toBe(true);
    expect(classifyPq(migrate)).toEqual({ badge: "Vector · ML-DSA-44", scheme: "Vector · ML-DSA-44" });
    const merged = mergeActivity([[migrate]], NOW);
    expect(merged[0]).toMatchObject({ action: "Vector Migrate", badge: "Vector · ML-DSA-44", scheme: "Vector · ML-DSA-44" });
    expect(merged[0]!.explorerUrl).toBe("https://explorer.solana.com/tx/mig-chain?cluster=devnet");
  });

  it("reads the Vector migrate discriminator from inner instructions and labels the row Vector Migrate", () => {
    const inspected = inspectSolanaTransaction({
      transaction: {
        message: {
          accountKeys: [VECTOR_PROGRAM_ID, ED25519_VERIFIER_ID, MLDSA44_VERIFIER_ID],
          instructions: [{ programId: VECTOR_PROGRAM_ID, data: b58encode(Uint8Array.of(0, 1, 2)) }],
        },
      },
      meta: {
        innerInstructions: [{
          instructions: [{ programId: VECTOR_PROGRAM_ID, data: b58encode(Uint8Array.of(VECTOR_MIGRATE_IX, 0, 0)) }],
        }],
      },
    });
    expect(inspected.vectorIxs).toContain(VECTOR_MIGRATE_IX);
    const row = sol({
      id: "mig-ix",
      cluster: "vector",
      action: inspected.vectorIxs.includes(VECTOR_MIGRATE_IX) ? "Vector Migrate" : "Send",
      programs: inspected.programs,
      vectorIxs: inspected.vectorIxs,
      signedByAccount: true,
    });
    expect(row.action).toBe("Vector Migrate");
    expect(classifyPq(row)).toEqual({ badge: "Vector · ML-DSA-44", scheme: "Vector · ML-DSA-44" });
  });

  it("still tags a post-migration Vector execute as ML-DSA-44", () => {
    expect(classifyPq(sol({
      id: "exec",
      cluster: "vector",
      action: "Send",
      programs: [VECTOR_PROGRAM_ID, MLDSA44_VERIFIER_ID],
      vectorIxs: [0, 1],
      signedByAccount: true,
    }))).toEqual({ badge: "ML-DSA-44", scheme: "ML-DSA-44" });
  });

  it("tags hybrid Starknet account transactions as Starknet PQ and leaves classical or incoming ones unbadged", () => {
    expect(classifyPq(sn({ id: "0x1", signedByAccount: true, accountStatus: "hybrid", schemeHint: "starknet-pq" }))).toEqual({ badge: "Starknet PQ", scheme: "Starknet PQ" });
    expect(classifyPq(sn({ id: "0x2", signedByAccount: true, accountStatus: "classical" }))).toEqual({ badge: null, scheme: "Starknet" });
    expect(classifyPq(sn({ id: "0x3", action: "Receive", signedByAccount: false, accountStatus: "hybrid" }))).toEqual({ badge: null, scheme: "Starknet" });
  });

  it("does not badge Starknet deploy, register, upgrade, or pre-upgrade sends after the account is hybrid", () => {
    const upgradedAt = NOW - 10_000;
    expect(classifyPq(sn({ id: "0xd", action: "Deploy", summary: "Deployed account", signedByAccount: true, accountStatus: "hybrid", time: NOW - 80_000, upgradedAt }))).toEqual({ badge: null, scheme: "Starknet" });
    expect(classifyPq(sn({ id: "0xr", action: "Register keys", summary: "Registered keys", signedByAccount: true, accountStatus: "hybrid", schemeHint: "starknet-pq", upgradedAt }))).toEqual({ badge: null, scheme: "Starknet" });
    expect(classifyPq(sn({ id: "0xu", action: "Starknet Upgrade", summary: "Hybrid upgrade", signedByAccount: true, accountStatus: "hybrid", schemeHint: "starknet-pq", time: upgradedAt, upgradedAt }))).toEqual({ badge: null, scheme: "Starknet" });
    expect(classifyPq(sn({ id: "0xpre", action: "Send", signedByAccount: true, accountStatus: "hybrid", time: NOW - 40_000, upgradedAt }))).toEqual({ badge: null, scheme: "Starknet" });
    expect(classifyPq(sn({ id: "0xpost", action: "Send", signedByAccount: true, accountStatus: "hybrid", schemeHint: "starknet-pq", time: NOW - 1_000, upgradedAt }))).toEqual({ badge: "Starknet PQ", scheme: "Starknet PQ" });
    expect(starknetSchemeForNote("Hybrid upgrade", "hybrid")).toBe("starknet-classical");
    expect(starknetSchemeForNote("Deployed account", "classical")).toBe("starknet-classical");
    expect(starknetSchemeForNote("Sent 1 STRK", "hybrid")).toBe("starknet-pq");
    expect(upgradeTimeFromStarknetHistory([
      { label: "Sent 1 STRK", time: Math.floor((NOW - 1_000) / 1000) },
      { label: "Hybrid upgrade", time: Math.floor(upgradedAt / 1000) },
    ])).toBe(upgradedAt);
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

  it("keeps a local Solana send on the network saved with the record after the selected cluster changes", () => {
    const saved = clusterOfLocalSolana("devnet", "mainnet-beta");
    expect(saved).toBe("devnet");
    expect(explorerUrl({ id: "SavedDev", chain: "solana", cluster: saved })).toBe("https://explorer.solana.com/tx/SavedDev?cluster=devnet");
    expect(explorerUrl({ id: "SavedEdge", chain: "solana", cluster: clusterOfLocalSolana("edgenet", "vector") })).toBe("https://explorer.solana.com/tx/SavedEdge?cluster=custom&customUrl=https%3A%2F%2Fedgenet.solana.com");
    expect(explorerUrl({ id: "SavedVec", chain: "solana", cluster: clusterOfLocalSolana("vector", "mainnet-beta") })).toBe("https://explorer.solana.com/tx/SavedVec?cluster=devnet");
    expect(clusterOfLocalSolana(undefined, "devnet")).toBe("devnet");
    const merged = mergeActivity([[
      sol({ id: "SavedMain", cluster: clusterOfLocalSolana("mainnet-beta", "devnet"), local: true, vaultVerified: true, schemeHint: "falcon", signedByAccount: true }),
    ]], NOW);
    expect(merged[0]!.explorerUrl).toBe("https://solscan.io/tx/SavedMain");
  });
});

describe("filters and RPC fallback", () => {
  const local = [
    sol({ id: "loc-sol", local: true, vaultVerified: true, schemeHint: "falcon", signedByAccount: true, time: NOW - 2_000 }),
    sn({ id: "0xloc", local: true, signedByAccount: true, accountStatus: "hybrid", schemeHint: "starknet-pq", time: NOW - 3_000 }),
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
