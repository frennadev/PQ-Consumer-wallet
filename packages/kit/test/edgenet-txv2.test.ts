import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import {
  ED25519_ENTRY, ED25519_SCHEME, EDGENET_LOADED_DATA, EDGENET_TOKEN_LOADED_DATA, MLDSA_ENTRY, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID,
  V2_PACKET, V2_PREFIX, associatedTokenAddress, b58decode, b58encode, compileEdgenetMigration,
  compileEdgenetTransfer, compileV2, edgenetKeypair, edgenetTxId, edgenetTxIdFromPacket,
  isEdgenetTxId, migrationFeeLamports, migrationInstructions, normalizeEdgenetTxId, ownerIsOffCurve,
  parseV2, rejectSignatureAsTxId, signEdgenetTransfer, signV2, solanaEd25519, v2Message,
} from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const live = JSON.parse(readFileSync(resolve(here, "fixtures/edgenet-transfer.json"), "utf8")) as {
  messageHex: string;
  txid: string;
  bump: number;
  publicKeyHex: string;
  feePayerHex: string;
  recipientHex: string;
  blockhashHex: string;
  lamports: number;
  packetBytes: number;
};

const USDC = b58decode("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");

function signedTransfer(): Uint8Array {
  const packet = compileEdgenetTransfer({
    feePayer: hexToBytes(live.feePayerHex),
    recipient: hexToBytes(live.recipientHex),
    lamports: BigInt(live.lamports),
    blockhash: hexToBytes(live.blockhashHex),
    bump: live.bump,
    publicKey: hexToBytes(live.publicKeyHex),
  });
  return packet;
}

describe("TxV2 transaction ids", () => {
  it("names a v2 packet by the message hash, not signatures[0]", () => {
    const unsigned = signedTransfer();
    const parsed = parseV2(unsigned);
    expect(unsigned[0]).toBe(V2_PREFIX);
    expect(parsed.signatures).toHaveLength(1);
    expect(parsed.blockhash).toEqual(hexToBytes(live.blockhashHex));
    expect(parsed.signatures[0]!.scheme).toBe(0x01);
    expect(1 + 1 + parsed.signatures[0]!.publicKey!.length + parsed.signatures[0]!.signature.length).toBe(MLDSA_ENTRY);
    expect(MLDSA_ENTRY).toBe(3734);
    expect(edgenetTxId(parsed.message)).toBe(live.txid);
    expect(edgenetTxIdFromPacket(unsigned)).toBe(live.txid);
    expect(bytesToHex(v2Message(unsigned))).toBe(live.messageHex);
    expect(() => rejectSignatureAsTxId(unsigned)).toThrow(/typed signature, not the transaction id/);
    const fakeId = b58encode(unsigned.subarray(unsigned.length - MLDSA_ENTRY));
    expect(fakeId.length).toBeGreaterThan(88);
    expect(isEdgenetTxId(fakeId)).toBe(false);
    expect(() => normalizeEdgenetTxId(fakeId)).toThrow(/typed signature/);
  });

  it("accepts the hex id and the base58 index key, and keeps a classic signature", () => {
    expect(normalizeEdgenetTxId(live.txid.toUpperCase())).toBe(live.txid);
    const index = b58encode(Uint8Array.from([...hexToBytes(live.txid), ...new Uint8Array(32).fill(0xff)]));
    expect(index.length).toBeGreaterThan(80);
    expect(normalizeEdgenetTxId(index)).toBe(live.txid);
    const classic = "4oAXkXkC1cirYNSBquXdv4hM97Hfy6aE9JTgjmsjrP5DSSigNja4yHywqKM86jnhtRoLsxYsPLRg5BoFgUiNJEQY";
    expect(b58decode(classic).length).toBe(64);
    expect(normalizeEdgenetTxId(classic)).toBe(classic);
  });

  it("reproduces the confirmed transfer through the general v2 compiler", () => {
    const compiled = compileV2({
      feePayer: hexToBytes(live.feePayerHex),
      blockhash: hexToBytes(live.blockhashHex),
      signerSchemes: [{
        address: hexToBytes(live.feePayerHex),
        scheme: 0x01,
        bump: live.bump,
        publicKey: hexToBytes(live.publicKeyHex),
      }],
      instructions: [{
        programId: new Uint8Array(32),
        keys: [
          { pubkey: hexToBytes(live.feePayerHex), isSigner: true, isWritable: true },
          { pubkey: hexToBytes(live.recipientHex), isSigner: false, isWritable: true },
        ],
        data: (() => {
          const data = new Uint8Array(12);
          const view = new DataView(data.buffer);
          view.setUint32(0, 2, true);
          view.setBigUint64(4, BigInt(live.lamports), true);
          return data;
        })(),
      }],
    });
    expect(bytesToHex(compiled.message)).toBe(live.messageHex);
    expect(compiled.packet.length).toBe(live.packetBytes);
    expect(parsedLimits(compiled.packet)).toEqual({ cu: 10_000, data: EDGENET_LOADED_DATA });
  });
});

function parsedLimits(packet: Uint8Array) {
  const parsed = parseV2(packet);
  return { cu: parsed.computeUnitLimit, data: parsed.loadedAccountsDataSizeLimit };
}

describe("off-curve ATA derivation", () => {
  it("derives the same ATA for an ML-DSA-44 owner with allowOwnerOffCurve true", () => {
    const seed = new Uint8Array(64);
    seed[0] = 9;
    const key = edgenetKeypair(seed, 0);
    expect(ownerIsOffCurve(key.address)).toBe(true);
    const allowed = associatedTokenAddress({ owner: key.address, mint: USDC, allowOwnerOffCurve: true });
    const implied = associatedTokenAddress({ owner: key.address, mint: USDC });
    expect(bytesToHex(allowed)).toBe(bytesToHex(implied));
    expect(() => associatedTokenAddress({ owner: key.address, mint: USDC, allowOwnerOffCurve: false })).toThrow(/off curve/);
    const token2022 = associatedTokenAddress({
      owner: key.address,
      mint: USDC,
      tokenProgram: b58decode(TOKEN_2022_PROGRAM_ID),
      allowOwnerOffCurve: true,
    });
    expect(bytesToHex(token2022)).not.toBe(bytesToHex(allowed));
    key.secretKey.fill(0);
  });

  it("keeps the classic USDC ATA for an on-curve owner", () => {
    const owner = new Uint8Array(32).fill(1);
    expect(ownerIsOffCurve(owner)).toBe(false);
    const ata = associatedTokenAddress({ owner, mint: USDC, tokenProgram: b58decode(TOKEN_PROGRAM_ID), allowOwnerOffCurve: false });
    expect(b58encode(ata)).toBe("Gs6NxmndAL3PULGZeYUHCknpMdDVbL46eFCBh856p5z6");
  });
});

describe("Edgenet one-click migration builder", () => {
  it("packs SOL, SPL, and Token-2022 into one v2 packet under 8192 bytes", () => {
    const seed = new Uint8Array(64);
    seed[0] = 3;
    const source = solanaEd25519(seed, 0);
    const dest = edgenetKeypair(seed, 0);
    const mint = USDC;
    const token2022Mint = new Uint8Array(32).fill(7);
    const sourceAta = associatedTokenAddress({ owner: source.publicKey, mint, allowOwnerOffCurve: true });
    const source2022 = associatedTokenAddress({
      owner: source.publicKey,
      mint: token2022Mint,
      tokenProgram: b58decode(TOKEN_2022_PROGRAM_ID),
      allowOwnerOffCurve: true,
    });
    const destAta = associatedTokenAddress({ owner: dest.address, mint, allowOwnerOffCurve: true });
    expect(ownerIsOffCurve(dest.address)).toBe(true);
    const plan = {
      feePayer: source.publicKey,
      source: source.publicKey,
      dest: dest.address,
      destBump: dest.bump,
      destPublicKey: dest.publicKey,
      sourcePaysFee: true,
      lamports: 1_000_000n,
      tokens: [
        { mint, source: sourceAta, amount: 25n, decimals: 6, program: b58decode(TOKEN_PROGRAM_ID), createAta: true },
        { mint: token2022Mint, source: source2022, amount: 9n, decimals: 2, program: b58decode(TOKEN_2022_PROGRAM_ID), createAta: true },
      ],
      blockhash: new Uint8Array(32).fill(4),
    };
    const ixs = migrationInstructions(plan);
    expect(ixs).toHaveLength(5);
    expect(ixs[0]!.data[0]).toBe(1);
    expect(bytesToHex(ixs[0]!.keys[2]!.pubkey)).toBe(bytesToHex(dest.address));
    expect(bytesToHex(ixs[0]!.keys[1]!.pubkey)).toBe(bytesToHex(destAta));
    const compiled = compileEdgenetMigration(plan);
    expect(compiled.packet[0]).toBe(V2_PREFIX);
    expect(compiled.packet.length).toBeLessThanOrEqual(V2_PACKET);
    const parsed = parseV2(compiled.packet);
    expect(parsed.numRequiredSignatures).toBe(1);
    expect(parsed.signatures[0]!.scheme).toBe(ED25519_SCHEME);
    expect(parsed.loadedAccountsDataSizeLimit).toBe(EDGENET_TOKEN_LOADED_DATA);
    expect(parsed.instructions).toHaveLength(5);
    expect(parsed.instructions[0]!.accounts.length).toBe(6);
    const signed = signV2(compiled.packet, [{ address: source.publicKey, scheme: ED25519_SCHEME, secretKey: source.secretKey }]);
    const id = edgenetTxIdFromPacket(signed);
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(id).toBe(edgenetTxId(v2Message(signed)));
    expect(signed.length).toBe(compiled.message.length + ED25519_ENTRY);
    expect(migrationFeeLamports(true)).toBe(5_000);
    source.secretKey.fill(0);
    dest.secretKey.fill(0);
  });

  it("asks ML-DSA-44 to pay when the Ed25519 wallet cannot, and still fits the 8 KB packet", () => {
    const seed = new Uint8Array(64);
    seed[1] = 5;
    const source = solanaEd25519(seed, 0);
    const dest = edgenetKeypair(seed, 0);
    const compiled = compileEdgenetMigration({
      feePayer: dest.address,
      source: source.publicKey,
      dest: dest.address,
      destBump: dest.bump,
      destPublicKey: dest.publicKey,
      sourcePaysFee: false,
      lamports: 50_000n,
      tokens: [],
      blockhash: new Uint8Array(32).fill(8),
    });
    const parsed = parseV2(compiled.packet);
    expect(parsed.numRequiredSignatures).toBe(2);
    expect(parsed.signatures[0]!.scheme).toBe(0x01);
    expect(parsed.signatures[1]!.scheme).toBe(ED25519_SCHEME);
    expect(compiled.packet.length).toBeLessThanOrEqual(V2_PACKET);
    expect(parsed.loadedAccountsDataSizeLimit).toBe(EDGENET_LOADED_DATA);
    expect(migrationFeeLamports(false)).toBe(10_000);
    const signed = signV2(compiled.packet, [
      { address: dest.address, scheme: 0x01, secretKey: dest.secretKey },
      { address: source.publicKey, scheme: ED25519_SCHEME, secretKey: source.secretKey },
    ]);
    expect(edgenetTxIdFromPacket(signed)).toMatch(/^[0-9a-f]{64}$/);
    expect(() => rejectSignatureAsTxId(signed)).toThrow(/3734-byte typed signature/);
    source.secretKey.fill(0);
    dest.secretKey.fill(0);
  });
});

describe("Edgenet token loaded-accounts data limit", () => {
  it("requests 1,048,576 bytes when a v2 packet invokes SPL Token, Token-2022, or ATA", () => {
    const seed = new Uint8Array(64);
    seed[4] = 2;
    const source = solanaEd25519(seed, 0);
    const dest = new Uint8Array(32).fill(9);
    const mint = USDC;
    const sourceAta = associatedTokenAddress({ owner: source.publicKey, mint, allowOwnerOffCurve: true });
    const destAta = associatedTokenAddress({ owner: dest, mint, allowOwnerOffCurve: true });
    const compiled = compileV2({
      feePayer: source.publicKey,
      blockhash: new Uint8Array(32).fill(3),
      signerSchemes: [{ address: source.publicKey, scheme: ED25519_SCHEME }],
      instructions: [{
        programId: b58decode(TOKEN_PROGRAM_ID),
        keys: [
          { pubkey: sourceAta, isSigner: false, isWritable: true },
          { pubkey: mint, isSigner: false, isWritable: false },
          { pubkey: destAta, isSigner: false, isWritable: true },
          { pubkey: source.publicKey, isSigner: true, isWritable: false },
        ],
        data: (() => {
          const data = new Uint8Array(10);
          data[0] = 12;
          new DataView(data.buffer).setBigUint64(1, 5n, true);
          data[9] = 6;
          return data;
        })(),
      }],
    });
    expect(parseV2(compiled.packet).loadedAccountsDataSizeLimit).toBe(EDGENET_TOKEN_LOADED_DATA);
    expect(EDGENET_TOKEN_LOADED_DATA).toBe(1_048_576);
    source.secretKey.fill(0);
  });
});

describe("legacy transfer signing still verifies after the parser change", () => {
  it("signs the confirmed layout with one ML-DSA-44 entry", () => {
    const seed = new Uint8Array(64);
    seed[0] = 7;
    const key = edgenetKeypair(seed, 0);
    const recipient = new Uint8Array(32);
    recipient[0] = 4;
    const packet = compileEdgenetTransfer({
      feePayer: key.address,
      recipient,
      lamports: 1_000_000n,
      blockhash: new Uint8Array(32).fill(9),
      bump: key.bump,
      publicKey: key.publicKey,
    });
    const signed = signEdgenetTransfer(packet, key.secretKey, key.address);
    expect(parseV2(signed).signatures[0]!.signature.length).toBe(2420);
    expect(edgenetTxIdFromPacket(signed)).toBe(edgenetTxId(v2Message(signed)));
    key.secretKey.fill(0);
  });
});
