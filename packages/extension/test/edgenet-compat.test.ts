import { describe, expect, it } from "vitest";
import {
  ED25519_SCHEME, EDGENET_TOKEN_LOADED_DATA, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, V2_PACKET,
  compileEdgenetMigration, edgenetExplorerTx, edgenetKeypair, edgenetTxIdFromPacket,
  normalizeEdgenetTxId, parseV2, solanaEd25519,
} from "@pq-vault/kit";
import { associatedTokenAddress, b58decode, b58encode, onCurve } from "../src/shared/solana-vault.js";
import { classifyPq, explorerUrl } from "../src/shared/activity.js";
import { parseSignatureList } from "../src/shared/solana-history.js";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const HEX = "66a1d858a2d023dd64f71dfe62b4895b746c940f1cc98399a6d0fd3be065b8bb";

function indexKey(hex: string): string {
  const padded = new Uint8Array(64);
  padded.set(Uint8Array.from(hex.match(/../g)!.map((byte) => parseInt(byte, 16))));
  padded.fill(0xff, 32);
  return b58encode(padded);
}

describe("Edgenet TxV2 ids", () => {
  it("builds explorer links from the hex id, including the base58 index key", () => {
    expect(edgenetExplorerTx(HEX)).toBe(`https://explorer.solana.com/tx/${HEX}?cluster=custom&customUrl=https%3A%2F%2Fedgenet.solana.com`);
    const key = indexKey(HEX);
    expect(normalizeEdgenetTxId(key)).toBe(HEX);
    expect(explorerUrl({ id: key, chain: "solana", cluster: "edgenet" })).toBe(
      `https://explorer.solana.com/tx/${HEX}?cluster=custom&customUrl=https%3A%2F%2Fedgenet.solana.com`,
    );
    expect(explorerUrl({ id: HEX, chain: "solana", cluster: "edgenet" })).toContain(`/tx/${HEX}?`);
  });

  it("keeps a hex history id and does not treat a long typed signature as an id", () => {
    expect(parseSignatureList([{ signature: HEX.toUpperCase(), slot: 1, err: null }])).toEqual([{ signature: HEX, slot: 1, err: false }]);
    const seed = new Uint8Array(64);
    seed[0] = 1;
    const dest = edgenetKeypair(seed, 0);
    const source = solanaEd25519(seed, 0);
    const compiled = compileEdgenetMigration({
      feePayer: dest.address,
      source: source.publicKey,
      dest: dest.address,
      destBump: dest.bump,
      destPublicKey: dest.publicKey,
      sourcePaysFee: false,
      lamports: 10_000n,
      tokens: [],
      blockhash: new Uint8Array(32).fill(2),
    });
    const parsed = parseV2(compiled.packet);
    expect(parsed.signatures[0]!.signature.length).toBe(2420);
    expect(edgenetTxIdFromPacket(compiled.packet)).toMatch(/^[0-9a-f]{64}$/);
    dest.secretKey.fill(0);
    source.secretKey.fill(0);
  });

  it("records an Edgenet migration with an ML-DSA-44 badge", () => {
    expect(classifyPq({
      id: HEX,
      chain: "solana",
      cluster: "edgenet",
      time: Date.now(),
      status: "pending",
      action: "Migrate",
      schemeHint: "mldsa",
      signedByAccount: true,
      local: true,
    })).toEqual({ badge: "ML-DSA-44", scheme: "ML-DSA-44" });
  });
});

describe("off-curve ATA derivation", () => {
  it("derives ML-DSA-44 ATAs with allowOwnerOffCurve and rejects them when the flag is false", () => {
    const seed = new Uint8Array(64);
    seed[2] = 4;
    const owner = edgenetKeypair(seed, 0).address;
    expect(onCurve(owner)).toBe(false);
    const mint = b58decode(USDC);
    const ata = associatedTokenAddress(owner, mint, undefined, true);
    const token2022 = associatedTokenAddress(owner, mint, b58decode(TOKEN_2022_PROGRAM_ID), true);
    expect(b58encode(ata)).not.toBe(b58encode(token2022));
    expect(() => associatedTokenAddress(owner, mint, b58decode(TOKEN_PROGRAM_ID), false)).toThrow(/off curve/);
    expect(b58encode(associatedTokenAddress(new Uint8Array(32).fill(1), mint))).toBe("Gs6NxmndAL3PULGZeYUHCknpMdDVbL46eFCBh856p5z6");
  });
});

describe("Edgenet migration builder", () => {
  it("builds one v2 packet that creates the off-curve destination ATA and stays under 8192 bytes", () => {
    const seed = new Uint8Array(64);
    seed[3] = 8;
    const source = solanaEd25519(seed, 0);
    const dest = edgenetKeypair(seed, 0);
    const mint = b58decode(USDC);
    const sourceAta = associatedTokenAddress(source.publicKey, mint);
    const compiled = compileEdgenetMigration({
      feePayer: source.publicKey,
      source: source.publicKey,
      dest: dest.address,
      destBump: dest.bump,
      destPublicKey: dest.publicKey,
      sourcePaysFee: true,
      lamports: 100_000n,
      tokens: [{
        mint,
        source: sourceAta,
        amount: 5n,
        decimals: 6,
        program: b58decode(TOKEN_PROGRAM_ID),
        createAta: true,
      }],
      blockhash: new Uint8Array(32).fill(6),
    });
    const parsed = parseV2(compiled.packet);
    expect(compiled.packet.length).toBeLessThanOrEqual(V2_PACKET);
    expect(parsed.signatures[0]!.scheme).toBe(ED25519_SCHEME);
    expect(parsed.instructions.length).toBe(3);
    expect(parsed.loadedAccountsDataSizeLimit).toBe(EDGENET_TOKEN_LOADED_DATA);
    expect(EDGENET_TOKEN_LOADED_DATA).toBe(1_048_576);
    source.secretKey.fill(0);
    dest.secretKey.fill(0);
  });
});
