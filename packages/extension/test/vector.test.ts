import { ed25519 } from "@noble/curves/ed25519";
import { sha256 } from "@noble/hashes/sha2";
import { concatBytes } from "@noble/hashes/utils";
import { solanaEd25519 } from "@pq-vault/kit";
import { vector } from "@blueshift-gg/vector";
import { Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mldsaVerify } from "../src/shared/mldsa.js";
import { chainMainnetUsd, combinePortfolio, type ChainSnapshot, type PortfolioAsset } from "../src/shared/portfolio.js";
import { clusterEntersMainnetUsd } from "../src/shared/solana-net.js";
import {
  accountForVerifier,
  atAddress,
  buildVectorMigrate,
  buildVectorSolTransfer,
  deriveVectorKeys,
  ed25519Signer,
  ed25519VectorAccount,
  initialize,
  migrate,
  mldsa44Signer,
  signVectorEd25519,
  signVectorMldsa,
  type VectorKeys,
} from "../src/shared/vector.js";
import {
  COMPUTE_BUDGET_PROGRAM_ID,
  ED25519_VERIFIER_ID,
  MIGRATE_CU,
  MLDSA44_VERIFIER_ID,
  MLDSA_EXECUTE_CU,
  VECTOR_PROGRAM_ID,
  VECTOR_PROTOTYPE_LABEL,
  vectorDevnetSnapshot,
} from "../src/shared/vector-mode.js";

const seed = new Uint8Array(32);
seed.set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
const nonce = new Uint8Array(32).fill(4);
const LAMPORTS = 1_234_567n;

let keys: VectorKeys;

beforeAll(() => {
  keys = deriveVectorKeys(seed, 0);
});

afterAll(() => {
  keys.ed25519.secretKey.fill(0);
  keys.mldsa44.secretKey.fill(0);
});

function chain(partial: Partial<ChainSnapshot> & Pick<ChainSnapshot, "chain">): ChainSnapshot {
  return { network: "mainnet", phase: "ready", prices: "ready", assets: [], ...partial };
}

function asset(partial: Partial<PortfolioAsset> & Pick<PortfolioAsset, "id" | "chain" | "symbol">): PortfolioAsset {
  return { raw: "1", decimals: 9, usd: null, native: false, address: "x", ...partial };
}

function units(ix: TransactionInstruction): number {
  const data = Uint8Array.from(ix.data);
  expect(data[0]).toBe(2);
  expect(data.length).toBe(5);
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(1, true);
}

function containsLamports(instructions: TransactionInstruction[], lamports: bigint): boolean {
  const needle = new Uint8Array(8);
  new DataView(needle.buffer).setBigUint64(0, lamports, true);
  return instructions.some((ix) => {
    const raw = Uint8Array.from(ix.data);
    for (let i = 0; i + needle.length <= raw.length; i++) {
      let same = true;
      for (let j = 0; j < needle.length; j++) if (raw[i + j] !== needle[j]) same = false;
      if (same) return true;
    }
    return false;
  });
}

describe("Vector key derivation and signer wiring", () => {
  it("derives a stable Ed25519 key and a separate ML-DSA-44 key from the wallet seed", async () => {
    const again = deriveVectorKeys(seed, 0);
    const other = deriveVectorKeys(seed, 1);
    const vault = solanaEd25519(seed, 0);
    try {
      expect(again.ed25519.publicKey).toEqual(keys.ed25519.publicKey);
      expect(again.mldsa44.publicKey).toEqual(keys.mldsa44.publicKey);
      expect(other.ed25519.publicKey).not.toEqual(keys.ed25519.publicKey);
      expect(other.mldsa44.publicKey).not.toEqual(keys.mldsa44.publicKey);
      expect(keys.ed25519.publicKey).not.toEqual(vault.publicKey);
      expect(keys.ed25519.publicKey.length).toBe(32);
      expect(keys.mldsa44.publicKey.length).toBe(1312);
      expect(keys.ed25519.secretKey.length).toBe(32);
      const payer = await Keypair.fromSeed(keys.ed25519.secretKey);
      try {
        expect(Uint8Array.from(payer.publicKey.toBytes())).toEqual(keys.ed25519.publicKey);
      } finally {
        payer.secretKey.fill(0);
      }
    } finally {
      again.ed25519.secretKey.fill(0);
      again.mldsa44.secretKey.fill(0);
      other.ed25519.secretKey.fill(0);
      other.mldsa44.secretKey.fill(0);
      vault.secretKey.fill(0);
    }
  });

  it("wires Ed25519 and ML-DSA-44 signers to the deployed verifier programs", () => {
    const edKey = ed25519Signer(keys.ed25519.publicKey);
    const mlKey = mldsa44Signer(keys.mldsa44.publicKey);
    expect(edKey.verifier.toBase58()).toBe(ED25519_VERIFIER_ID);
    expect(edKey.signatureLength).toBe(64);
    expect(edKey.identity.length).toBe(32);
    expect(mlKey.verifier.toBase58()).toBe(MLDSA44_VERIFIER_ID);
    expect(mlKey.signatureLength).toBe(2420);
    expect(mlKey.identity.length).toBe(1312);
    expect(mlKey.identityLength).toBe(21856);
    expect(VECTOR_PROTOTYPE_LABEL).toBe("Prototype · Devnet (Verifiers in audit)");
  });

  it("keeps the fee payer on curve and the Vector account off curve", () => {
    const account = ed25519VectorAccount(keys.ed25519.publicKey);
    const fee = new PublicKey(keys.ed25519.publicKey);
    expect(PublicKey.isOnCurve(fee.toBytes())).toBe(true);
    expect(PublicKey.isOnCurve(account.address.toBytes())).toBe(false);
    expect(PublicKey.isOnCurve(account.systemAddress.toBytes())).toBe(false);
    expect(account.address.equals(account.systemAddress)).toBe(false);
    expect(account.address.equals(fee)).toBe(false);
  });
});

describe("migrate keeps the address", () => {
  it("names the migrated account with atAddress at the original address", () => {
    const current = ed25519VectorAccount(keys.ed25519.publicKey);
    const nextKey = mldsa44Signer(keys.mldsa44.publicKey);
    const moved = atAddress(current.address, nextKey);
    const derived = vector(nextKey);
    expect(moved.address.equals(current.address)).toBe(true);
    expect(moved.systemAddress.equals(current.systemAddress)).toBe(true);
    expect(moved.address.equals(derived.address)).toBe(false);
    expect(accountForVerifier("ML-DSA-44", keys.ed25519.publicKey, keys.mldsa44.publicKey).address.equals(current.address)).toBe(true);
    expect(accountForVerifier("Ed25519", keys.ed25519.publicKey, keys.mldsa44.publicKey).address.equals(current.address)).toBe(true);
  });

  it("builds migrate for the same address and the ML-DSA-44 verifier", () => {
    const current = ed25519VectorAccount(keys.ed25519.publicKey);
    const nextKey = mldsa44Signer(keys.mldsa44.publicKey);
    const fee = new PublicKey(keys.ed25519.publicKey);
    const instructions = migrate(fee, current, nextKey);
    expect(instructions.length).toBeGreaterThan(1);
    const first = instructions[0];
    expect(first.programId.toBase58()).toBe(VECTOR_PROGRAM_ID);
    expect(first.data[0]).toBe(7);
    expect(first.keys[0].pubkey.equals(current.address)).toBe(true);
    expect(first.keys[0].isSigner).toBe(true);
    expect(first.keys[1].pubkey.toBase58()).toBe(MLDSA44_VERIFIER_ID);
    const hashed = sha256(concatBytes(nextKey.verifier.toBytes(), nextKey.identity));
    expect(Uint8Array.from(first.data.slice(3))).toEqual(hashed);
    for (const ix of instructions.slice(1)) {
      expect(ix.data[0]).toBe(2);
      expect(ix.keys[1].pubkey.equals(current.address)).toBe(true);
      expect(ix.keys[3].pubkey.toBase58()).toBe(MLDSA44_VERIFIER_ID);
    }
    const init = initialize(fee, current);
    expect(init).toHaveLength(1);
    expect(init[0].data[0]).toBe(2);
    expect(init[0].keys[1].pubkey.equals(current.address)).toBe(true);
    expect(init[0].keys[3].pubkey.toBase58()).toBe(ED25519_VERIFIER_ID);
  });

  it("signs migrate with Ed25519 and still names the original address", async () => {
    const current = ed25519VectorAccount(keys.ed25519.publicKey);
    const built = await buildVectorMigrate({
      current,
      nextKey: mldsa44Signer(keys.mldsa44.publicKey),
      sign: signVectorEd25519(keys.ed25519.secretKey),
      nonce,
      feePayer: new PublicKey(keys.ed25519.publicKey),
      validUntil: 50_000n,
    });
    expect(built.address.equals(current.address)).toBe(true);
    expect(built.systemAddress.equals(current.systemAddress)).toBe(true);
    expect(built.next.address.equals(current.address)).toBe(true);
    const budget = built.instructions.find((ix) => ix.programId.toBase58() === COMPUTE_BUDGET_PROGRAM_ID);
    expect(budget).toBeTruthy();
    expect(units(budget!)).toBe(MIGRATE_CU);
    // Migrate itself is inside the signed passthrough. The initialize steps that
    // finish the new key stay top-level and still name the original address.
    const finishes = built.instructions.filter((ix) => ix.programId.toBase58() === VECTOR_PROGRAM_ID && ix.data[0] === 2);
    expect(finishes.length).toBeGreaterThan(0);
    for (const ix of finishes) expect(ix.keys[1].pubkey.equals(current.address)).toBe(true);
    expect(built.instructions.some((ix) => ix.programId.toBase58() === ED25519_VERIFIER_ID)).toBe(true);
    expect(built.instructions.some((ix) => ix.keys.some((key) => key.pubkey.equals(current.address)))).toBe(true);
  });
});

describe("Vector execute", () => {
  const to = () => new PublicKey(ed25519.getPublicKey(new Uint8Array(32).fill(9)));

  it("sends SOL with the Ed25519 verifier and no ML-DSA compute budget", async () => {
    const account = ed25519VectorAccount(keys.ed25519.publicKey);
    const built = await buildVectorSolTransfer({
      account,
      sign: signVectorEd25519(keys.ed25519.secretKey),
      nonce,
      feePayer: new PublicKey(keys.ed25519.publicKey),
      to: to(),
      lamports: LAMPORTS,
      validUntil: 50_000n,
    });
    expect(built.instructions.some((ix) => ix.programId.toBase58() === COMPUTE_BUDGET_PROGRAM_ID)).toBe(false);
    expect(built.instructions.some((ix) => ix.programId.toBase58() === ED25519_VERIFIER_ID)).toBe(true);
    expect(built.instructions.some((ix) => ix.keys.some((key) => key.pubkey.equals(account.systemAddress)))).toBe(true);
    expect(containsLamports(built.instructions, LAMPORTS)).toBe(true);
    expect(built.digest.length).toBe(32);
  });

  it("sends SOL with ML-DSA-44 from the same address and sets a 600K compute budget", async () => {
    const current = ed25519VectorAccount(keys.ed25519.publicKey);
    const account = atAddress(current.address, mldsa44Signer(keys.mldsa44.publicKey));
    let signed: Uint8Array | null = null;
    const built = await buildVectorSolTransfer({
      account,
      sign: (message) => {
        signed = Uint8Array.from(message);
        return signVectorMldsa(keys.mldsa44.secretKey)(message);
      },
      nonce,
      feePayer: new PublicKey(keys.ed25519.publicKey),
      to: to(),
      lamports: LAMPORTS,
      computeUnits: MLDSA_EXECUTE_CU,
      validUntil: 50_000n,
    });
    expect(account.address.equals(current.address)).toBe(true);
    expect(account.systemAddress.equals(current.systemAddress)).toBe(true);
    const budgetAt = built.instructions.findIndex((ix) => ix.programId.toBase58() === COMPUTE_BUDGET_PROGRAM_ID);
    const verifyAt = built.instructions.findIndex((ix) => ix.programId.toBase58() === MLDSA44_VERIFIER_ID);
    expect(budgetAt).toBeGreaterThanOrEqual(0);
    expect(verifyAt).toBeGreaterThan(budgetAt);
    expect(units(built.instructions[budgetAt])).toBe(MLDSA_EXECUTE_CU);
    expect(MLDSA_EXECUTE_CU).toBeGreaterThan(260_000);
    expect(built.instructions.some((ix) => ix.keys.some((key) => key.pubkey.equals(account.systemAddress)))).toBe(true);
    expect(containsLamports(built.instructions, LAMPORTS)).toBe(true);
    const verify = built.instructions[verifyAt];
    expect(verify.keys[0].pubkey.equals(current.address)).toBe(true);
    expect(verify.data.length).toBe(2420);
    expect(signed).toBeTruthy();
    expect(mldsaVerify(Uint8Array.from(verify.data), signed!, keys.mldsa44.publicKey)).toBe(true);
  });
});

describe("Vector devnet SOL stays out of the mainnet total", () => {
  it("drops a priced Vector balance from the homepage USD total", () => {
    expect(clusterEntersMainnetUsd("vector")).toBe(false);
    expect(clusterEntersMainnetUsd("devnet")).toBe(false);
    expect(clusterEntersMainnetUsd("edgenet")).toBe(false);
    expect(clusterEntersMainnetUsd("mainnet-beta")).toBe(true);

    const vectorSide = vectorDevnetSnapshot("5000000000");
    expect(vectorSide.network).toBe("testnet");
    expect(vectorSide.assets[0]?.raw).toBe("5000000000");
    expect(vectorSide.assets[0]?.usd).toBeNull();
    expect(chainMainnetUsd(vectorSide)).toBeNull();

    const stuffed: ChainSnapshot = {
      ...vectorSide,
      assets: vectorSide.assets.map((row) => ({ ...row, usd: 999_999 })),
    };
    const starknet = chain({
      chain: "starknet",
      assets: [asset({ id: "strk", chain: "starknet", symbol: "STRK", usd: 12, native: true, raw: "1" })],
    });
    const totals = combinePortfolio(stuffed, starknet);
    expect(chainMainnetUsd(stuffed)).toBeNull();
    expect(totals.solanaUsd).toBeNull();
    expect(totals.totalUsd).toBe(12);
    expect(totals.partial).toBe(false);
  });
});
