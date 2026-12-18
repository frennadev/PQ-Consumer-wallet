import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { bytesToHex } from "@noble/hashes/utils";
import {
  EDGENET_COMPUTE_UNITS, EDGENET_LOADED_DATA, EDGENET_PACKET, ML_DSA_44_SCHEME,
  buildMlDsaTransfer, compileV2Message, formatTxSize, mldsa44FromWalletSeed,
  splitMlDsaTransaction, systemTransferData, transactionIdHex, typedSignerAddress, verifyMlDsa44,
} from "../src/edgenet.js";

const LIVE_ID = "66a1d858a2d023dd64f71dfe62b4895b746c940f1cc98399a6d0fd3be065b8bb";
const fixture = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "fixtures/edgenet-mldsa-tx.bin"));

function u16(bytes: Uint8Array, at: number): number {
  return bytes[at] | (bytes[at + 1] << 8);
}
function u32(bytes: Uint8Array, at: number): number {
  return bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24);
}

describe("Edgenet ML-DSA-44 v2", () => {
  const raw = new Uint8Array(fixture);
  const parts = splitMlDsaTransaction(raw);
  const message = parts.message;

  it("matches the confirmed Edgenet transaction's message, address, and id", () => {
    expect(raw.length).toBe(3898);
    expect(raw[0]).toBe(0x82);
    expect(parts.scheme).toBe(ML_DSA_44_SCHEME);
    expect(parts.bump).toBe(254);
    expect(parts.publicKey.length).toBe(1312);
    expect(parts.signature.length).toBe(2420);
    expect(verifyMlDsa44(parts.signature, message, parts.publicKey, message.subarray(42, 74))).toBe(true);
    expect(verifyMlDsa44(parts.signature, message, parts.publicKey, new Uint8Array(32))).toBe(false);

    let i = 1;
    const signers = message[i];
    const readonlySigned = message[i + 1];
    const readonlyUnsigned = message[i + 2];
    i += 3;
    const mask = u32(message, i);
    i += 4;
    const blockhash = message.subarray(i, i + 32);
    i += 32;
    const nIns = message[i];
    const nKeys = message[i + 1];
    i += 2;
    const keys: Uint8Array[] = [];
    for (let k = 0; k < nKeys; k++) {
      keys.push(message.subarray(i, i + 32));
      i += 32;
    }
    expect(mask & 0b100).toBe(0b100);
    const compute = u32(message, i);
    i += 4;
    expect(mask & 0b1000).toBe(0b1000);
    const loaded = u32(message, i);
    i += 4;
    const headers: { program: number; accounts: number; data: number }[] = [];
    for (let n = 0; n < nIns; n++) {
      headers.push({ program: message[i], accounts: message[i + 1], data: u16(message, i + 2) });
      i += 4;
    }
    const instructions = headers.map((header) => {
      const accounts: Uint8Array[] = [];
      for (let n = 0; n < header.accounts; n++) accounts.push(keys[message[i++]]);
      const data = message.subarray(i, i + header.data);
      i += header.data;
      return { program: keys[header.program], accounts, data };
    });
    expect(i).toBe(message.length);
    expect(signers).toBe(1);
    expect(readonlySigned).toBe(0);
    expect(readonlyUnsigned).toBe(1);
    expect(compute).toBe(10_000);
    expect(loaded).toBe(65_536);

    const rebuilt = compileV2Message({
      signers: keys.slice(0, signers),
      writableUnsigned: keys.slice(signers, keys.length - readonlyUnsigned),
      readonlyUnsigned: keys.slice(keys.length - readonlyUnsigned),
      blockhash,
      instructions,
      computeUnitLimit: compute,
      loadedAccountsDataSizeLimit: loaded,
    });
    expect(bytesToHex(rebuilt)).toBe(bytesToHex(message));
    expect(transactionIdHex(message)).toBe(LIVE_ID);

    const derived = typedSignerAddress(ML_DSA_44_SCHEME, parts.publicKey);
    expect(derived.bump).toBe(254);
    expect(bytesToHex(derived.address)).toBe(bytesToHex(keys[0]));
    expect(formatTxSize(raw.length)).toBe("3.9 KB (3,898 bytes)");
  });

  it("derives a stable address per account and signs a transfer the same way", () => {
    const wallet = new Uint8Array(64);
    for (let i = 0; i < wallet.length; i++) wallet[i] = (i * 13 + 5) & 0xff;
    const first = mldsa44FromWalletSeed(wallet, 0);
    const again = mldsa44FromWalletSeed(wallet, 0);
    const second = mldsa44FromWalletSeed(wallet, 1);
    expect(bytesToHex(first.publicKey)).toBe(bytesToHex(again.publicKey));
    expect(bytesToHex(first.publicKey)).not.toBe(bytesToHex(second.publicKey));

    const to = typedSignerAddress(ML_DSA_44_SCHEME, second.publicKey).address;
    const blockhash = new Uint8Array(32).fill(9);
    const signed = buildMlDsaTransfer({
      publicKey: first.publicKey,
      secretKey: first.secretKey,
      to,
      lamports: 1_000_000n,
      blockhash,
    });
    expect(signed.transaction[0]).toBe(0x82);
    expect(signed.transaction[signed.message.length]).toBe(ML_DSA_44_SCHEME);
    expect(signed.bytes).toBeLessThan(EDGENET_PACKET);
    expect(signed.bytes).toBe(signed.message.length + 3734);
    expect(verifyMlDsa44(
      signed.transaction.subarray(signed.message.length + 2 + 1312),
      signed.message,
      first.publicKey,
      signed.address,
    )).toBe(true);
    expect(transactionIdHex(signed.message)).toBe(signed.id);
    expect(signed.id).toMatch(/^[0-9a-f]{64}$/);
    expect(systemTransferData(1_000_000n)[0]).toBe(2);
    expect(EDGENET_COMPUTE_UNITS).toBe(10_000);
    expect(EDGENET_LOADED_DATA).toBe(65_536);

    first.secretKey.fill(0);
    again.secretKey.fill(0);
    second.secretKey.fill(0);
  });
});
