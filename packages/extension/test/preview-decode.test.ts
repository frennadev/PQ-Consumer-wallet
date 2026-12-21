import { afterAll, describe, expect, it } from "vitest";
import { ed25519 } from "@noble/curves/ed25519";
import {
  compileEdgenetMigration, compileEdgenetTransfer, edgenetKeypair, solanaEd25519,
} from "@pq-vault/kit";
import { PublicKey } from "@solana/web3.js";
import { parseDappTransaction } from "../src/shared/solana-dapp.js";
import { decodePacket, decodeParsedTx, isEdgenetMigrationPacket } from "../src/shared/solana-decode.js";
import {
  BLOCKHASH_EXPIRY_LABEL, DURABLE_NONCE_LABEL, inspectExpiry, inspectExpiryBatch,
} from "../src/shared/solana-expiry.js";
import { localPacketPreview, previewTransactions } from "../src/shared/solana-preview.js";
import { compileLegacy } from "../src/shared/solana-tx.js";
import { b58decode, b58encode } from "../src/shared/solana-vault.js";
import { compileV1 } from "../src/shared/solana-v1.js";
import {
  buildVectorMigrate, compileVectorTransaction, deriveVectorKeys, ed25519VectorAccount,
  mldsa44Signer, signVectorEd25519,
} from "../src/shared/vector.js";
import { vectorMigrateReview } from "../src/shared/vector-review.js";
import { SYSTEM_PROGRAM, TOKEN_PROGRAM } from "../src/shared/solana-net.js";
import { VECTOR_PROGRAM_ID } from "../src/shared/vector-mode.js";

const owner = ed25519.getPublicKey(new Uint8Array(32).fill(4));
const other = ed25519.getPublicKey(new Uint8Array(32).fill(5));
const hash = new Uint8Array(32).fill(9);
const nonceAccount = ed25519.getPublicKey(new Uint8Array(32).fill(8));
const recentSysvar = b58decode("SysvarRecentB1ockHashes11111111111111111111");

function mustParse(bytes: Uint8Array) {
  const read = parseDappTransaction(bytes);
  if (!read.ok) throw new Error(read.message);
  return read.tx;
}

function solTransfer(lamports: bigint): Uint8Array {
  const data = new Uint8Array(12);
  new DataView(data.buffer).setUint32(0, 2, true);
  new DataView(data.buffer).setBigUint64(4, lamports, true);
  return data;
}

describe("expiry display and durable-nonce warnings", () => {
  it("labels a recent blockhash as about 60 seconds", () => {
    const bytes = compileLegacy({
      signers: [owner],
      writableUnsigned: [other],
      readonlyUnsigned: [b58decode(SYSTEM_PROGRAM)],
      blockhash: hash,
      instructions: [{ program: b58decode(SYSTEM_PROGRAM), accounts: [owner, other], data: solTransfer(1_000n) }],
    });
    const tx = mustParse(bytes);
    expect(tx.blockhash).toEqual(hash);
    const expiry = inspectExpiry(tx);
    expect(expiry).toMatchObject({ kind: "blockhash", expires: true, durableNonce: false, highSeverity: false, label: BLOCKHASH_EXPIRY_LABEL });
    const preview = previewTransactions({
      owner: b58encode(owner),
      purse: null,
      transactions: [tx],
      pre: {},
      simulations: [{ unavailable: true }],
    });
    expect(preview.expiry.label).toBe("~60s blockhash expiry");
    expect(preview.needsAck).toBe(false);
  });

  it("flags a durable-nonce transaction with a high-severity warning", () => {
    const advance = new Uint8Array(4);
    new DataView(advance.buffer).setUint32(0, 4, true);
    const bytes = compileLegacy({
      signers: [owner],
      writableUnsigned: [nonceAccount, other],
      readonlyUnsigned: [b58decode(SYSTEM_PROGRAM), recentSysvar],
      blockhash: hash,
      instructions: [
        { program: b58decode(SYSTEM_PROGRAM), accounts: [nonceAccount, recentSysvar, owner], data: advance },
        { program: b58decode(SYSTEM_PROGRAM), accounts: [owner, other], data: solTransfer(1_000n) },
      ],
    });
    const tx = mustParse(bytes);
    const expiry = inspectExpiry(tx);
    expect(expiry.kind).toBe("durable-nonce");
    expect(expiry.expires).toBe(false);
    expect(expiry.highSeverity).toBe(true);
    expect(expiry.label).toBe(DURABLE_NONCE_LABEL);
    expect(expiry.badge).toBe("Does not expire");
    const preview = previewTransactions({
      owner: b58encode(owner),
      purse: null,
      transactions: [tx],
      pre: {},
      simulations: [{ unavailable: true }],
    });
    expect(preview.needsAck).toBe(true);
    expect(preview.warnings.some((warning) => warning.code === "non-expiring" && warning.highSeverity && /durable nonce/i.test(warning.text))).toBe(true);
    expect(preview.decoded.some((row) => row.title === "Advance durable nonce")).toBe(true);
  });

  it("flags a missing or zero lifetime as non-expiring", () => {
    const bytes = compileLegacy({
      signers: [owner],
      writableUnsigned: [other],
      readonlyUnsigned: [b58decode(SYSTEM_PROGRAM)],
      blockhash: new Uint8Array(32),
      instructions: [{ program: b58decode(SYSTEM_PROGRAM), accounts: [owner, other], data: solTransfer(1n) }],
    });
    const expiry = inspectExpiry(mustParse(bytes));
    expect(expiry.expires).toBe(false);
    expect(expiry.highSeverity).toBe(true);
    expect(inspectExpiryBatch([mustParse(bytes)]).badge).toBe("Does not expire");
  });
});

describe("client-side TxV2 decoding", () => {
  it("decodes an Edgenet ML-DSA-44 SOL send from the v2 packet", () => {
    const seed = new Uint8Array(64);
    seed[0] = 3;
    const keys = edgenetKeypair(seed, 0);
    const packet = compileEdgenetTransfer({
      feePayer: keys.address,
      recipient: other,
      lamports: 25_000n,
      blockhash: hash,
      bump: keys.bump,
      publicKey: keys.publicKey,
    });
    const tx = mustParse(packet);
    expect(tx.version).toBe("v2");
    expect(tx.blockhash).toEqual(hash);
    const decoded = decodeParsedTx(tx);
    expect(decoded[0]?.title).toBe("TxV2 packet");
    expect(decoded.some((row) => row.title === "SOL transfer" && row.detail.includes("SOL"))).toBe(true);
    const preview = localPacketPreview(packet, b58encode(keys.address));
    expect(preview.expiry.label).toBe(BLOCKHASH_EXPIRY_LABEL);
    expect(preview.decoded.some((row) => row.title === "SOL transfer")).toBe(true);
    keys.secretKey.fill(0);
  });

  it("decodes ATA creation, SPL and Token-2022 transfers, and an Edgenet migration packet", () => {
    const seed = new Uint8Array(64);
    seed[1] = 7;
    const dest = edgenetKeypair(seed, 0);
    const source = solanaEd25519(seed, 0);
    const mint = b58decode("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
    const token2022 = b58decode("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
    const compiled = compileEdgenetMigration({
      feePayer: source.publicKey,
      source: source.publicKey,
      dest: dest.address,
      destBump: dest.bump,
      destPublicKey: dest.publicKey,
      sourcePaysFee: true,
      lamports: 50_000n,
      tokens: [
        { mint, source: other, amount: 12n, decimals: 6, program: b58decode(TOKEN_PROGRAM), createAta: true },
        { mint, source: nonceAccount, amount: 4n, decimals: 6, program: token2022, createAta: true },
      ],
      blockhash: hash,
    });
    expect(isEdgenetMigrationPacket(compiled.packet)).toBe(true);
    const decoded = decodePacket(compiled.packet);
    expect(decoded.some((row) => row.title === "TxV2 packet")).toBe(true);
    expect(decoded.some((row) => /associated token account/i.test(row.title))).toBe(true);
    expect(decoded.some((row) => row.title === "SPL Token transfer")).toBe(true);
    expect(decoded.some((row) => row.title === "Token-2022 transfer")).toBe(true);
    expect(decoded.some((row) => row.title === "SOL transfer")).toBe(true);
    dest.secretKey.fill(0);
    source.secretKey.fill(0);
  });
});

describe("client-side Vector decoding and one-tap migrate review", () => {
  const seed = new Uint8Array(32);
  seed.set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const keys = deriveVectorKeys(seed, 0);
  const nonce = new Uint8Array(32).fill(4);

  it("decodes migrate, verifier updates, and keeps the same address in the confirmation", async () => {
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
    const payer = new PublicKey(keys.ed25519.publicKey);
    const tx = compileVectorTransaction({
      feePayer: payer,
      instructions: built.instructions,
      recentBlockhash: new PublicKey(hash).toBase58(),
      kind: "migrate",
    });
    const bytes = tx.serialize();
    const parsed = mustParse(bytes);
    expect(parsed.blockhash?.length).toBe(32);
    const decoded = decodeParsedTx(parsed);
    expect(decoded.some((row) => row.title === "Vector migrate" && /address stays the same/i.test(row.detail))).toBe(true);
    expect(decoded.some((row) => /verifier update/i.test(row.title))).toBe(true);
    expect(decoded.some((row) => row.title === "Vector initialize")).toBe(true);
    expect(inspectExpiry(parsed).label).toBe(BLOCKHASH_EXPIRY_LABEL);
    const review = vectorMigrateReview(bytes, current.address.toBase58(), current.systemAddress.toBase58(), payer.toBase58());
    expect(review.sameAddress).toBe(true);
    expect(review.addressBefore).toBe(review.addressAfter);
    expect(review.systemAddressBefore).toBe(review.systemAddressAfter);
    expect(review.verifierBefore).toBe("Ed25519");
    expect(review.verifierAfter).toBe("ML-DSA-44");
    expect(review.preview.decoded.some((row) => row.title === "Vector migrate")).toBe(true);
    expect(review.preview.expiry.label).toBe(BLOCKHASH_EXPIRY_LABEL);
  });

  it("decodes a Vector transfer passthrough", async () => {
    const { buildVectorSolTransfer } = await import("../src/shared/vector.js");
    const account = ed25519VectorAccount(keys.ed25519.publicKey);
    const built = await buildVectorSolTransfer({
      account,
      sign: signVectorEd25519(keys.ed25519.secretKey),
      nonce,
      feePayer: new PublicKey(keys.ed25519.publicKey),
      to: new PublicKey(other),
      lamports: 1_234n,
      validUntil: 40_000n,
    });
    const tx = compileVectorTransaction({
      feePayer: new PublicKey(keys.ed25519.publicKey),
      instructions: built.instructions,
      recentBlockhash: new PublicKey(hash).toBase58(),
      kind: "ed25519",
    });
    const decoded = decodePacket(tx.serialize());
    expect(decoded.some((row) => row.title === "Vector transfer" || row.title === "Vector advance" || row.title === "Vector passthrough")).toBe(true);
    expect(decoded.some((row) => row.title === "SOL transfer")).toBe(true);
    expect(decoded.some((row) => row.program === VECTOR_PROGRAM_ID)).toBe(true);
  });

  it("reads a v1 packet blockhash used by Vector", () => {
    const bytes = compileV1({
      signers: [owner],
      writableUnsigned: [other],
      readonlyUnsigned: [b58decode(SYSTEM_PROGRAM)],
      blockhash: hash,
      instructions: [{ program: b58decode(SYSTEM_PROGRAM), accounts: [owner, other], data: solTransfer(9n) }],
      computeUnitLimit: 200_000,
      loadedAccountsDataSizeLimit: 65_536,
    });
    const tx = mustParse(bytes);
    expect(tx.blockhash).toEqual(hash);
    expect(inspectExpiry(tx).label).toBe(BLOCKHASH_EXPIRY_LABEL);
  });

  afterAll(() => {
    keys.ed25519.secretKey.fill(0);
    keys.mldsa44.secretKey.fill(0);
  });
});
