import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import {
  EDGENET_FEE_LAMPORTS, MLDSA_ENTRY, MLDSA_PK, MLDSA_SIG, V2_PREFIX,
  compileEdgenetTransfer, edgenetExplorerTx, edgenetKeypair, edgenetMlDsaSeed, edgenetTxId,
  formatTxBytes, signEdgenetTransfer, typedSignerAddress, v2Message,
} from "../src/edgenet.js";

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

describe("Edgenet ML-DSA-44", () => {
  it("derives the typed-signer address from the confirmed Edgenet public key", () => {
    const publicKey = hexToBytes(live.publicKeyHex);
    expect(publicKey.length).toBe(MLDSA_PK);
    const found = typedSignerAddress(publicKey);
    expect(found.bump).toBe(live.bump);
    expect(bytesToHex(found.address)).toBe(live.feePayerHex);
  });

  it("reproduces the confirmed v2 message, limits, and transaction id", () => {
    const packet = compileEdgenetTransfer({
      feePayer: hexToBytes(live.feePayerHex),
      recipient: hexToBytes(live.recipientHex),
      lamports: BigInt(live.lamports),
      blockhash: hexToBytes(live.blockhashHex),
      bump: live.bump,
      publicKey: hexToBytes(live.publicKeyHex),
    });
    expect(packet[0]).toBe(V2_PREFIX);
    expect(packet.length).toBe(live.packetBytes);
    expect(packet.length - v2Message(packet).length).toBe(MLDSA_ENTRY);
    expect(bytesToHex(v2Message(packet))).toBe(live.messageHex);
    expect(edgenetTxId(v2Message(packet))).toBe(live.txid);
    expect(formatTxBytes(packet.length)).toBe("3.9 KB");
    expect(edgenetExplorerTx(live.txid)).toBe(
      `https://explorer.solana.com/tx/${live.txid}?cluster=custom&customUrl=https%3A%2F%2Fedgenet.solana.com`,
    );
  });

  it("signs a transfer with the address as the ML-DSA context", () => {
    const seed = new Uint8Array(64);
    seed[0] = 7;
    const first = edgenetMlDsaSeed(seed, 0);
    const again = edgenetMlDsaSeed(seed, 0);
    expect(bytesToHex(first)).toBe(bytesToHex(again));
    expect(bytesToHex(edgenetMlDsaSeed(seed, 1))).not.toBe(bytesToHex(first));
    const key = edgenetKeypair(seed, 0);
    const other = edgenetKeypair(seed, 0);
    expect(bytesToHex(key.address)).toBe(bytesToHex(other.address));
    expect(key.bump).toBe(typedSignerAddress(key.publicKey).bump);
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
    const message = v2Message(signed);
    const sig = signed.subarray(message.length + 2 + MLDSA_PK);
    expect(sig.length).toBe(MLDSA_SIG);
    expect(ml_dsa44.verify(sig, message, key.publicKey, { context: key.address })).toBe(true);
    expect(ml_dsa44.verify(sig, message, key.publicKey, { context: recipient })).toBe(false);
    expect(signed.length).toBeLessThanOrEqual(8192);
    expect(EDGENET_FEE_LAMPORTS).toBe(5_000);
    key.secretKey.fill(0);
    other.secretKey.fill(0);
  });
});
