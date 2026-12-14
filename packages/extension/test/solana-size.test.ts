// The go-live create failed before this existed. Swap tests compiled a v0 route and
// asserted 1232 bytes. close and stage checked the limit after they compiled.
// createVault used a legacy compiler that did not, and nothing serialized the
// real 1010-byte init. The cluster rejected it first: 1247 raw bytes, 1664 base64,
// over the 1232 / 1644 limit. The browser e2e never submits that transaction.
// Create is a v1 transaction (4,096-byte limit). Spends are v1 too, even when the
// bytes would fit in a legacy packet: the legacy default of 200,000 compute units
// is not enough to verify a Falcon signature.
import { describe, expect, it } from "vitest";
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { SOLANA_PROGRAM_ID, TOKEN_PROGRAM } from "../src/shared/solana-net.js";
import { CLOSE_VAULT, FALCON_SIG, FALCON_WIRE, VAULT_RENT, solTransferAction, stageInstruction } from "../src/shared/solana-vault.js";
import { PACKET_DATA_SIZE, compileLegacy } from "../src/shared/solana-tx.js";
import { LEGACY_KEEP_UNDER, V1_COMPUTE_UNITS, V1_LOADED_DATA, V1_PACKET, compileFitting, compileV1 } from "../src/shared/solana-v1.js";

function initData(): Uint8Array {
  const data = new Uint8Array(1 + 32 + FALCON_WIRE + 8 + 8 + 64);
  data[0] = 0;
  data.fill(2, 1, 33);
  data.fill(3, 33, 33 + FALCON_WIRE);
  const view = new DataView(data.buffer);
  view.setBigUint64(1 + 32 + FALCON_WIRE + 8, BigInt(VAULT_RENT), true);
  data.fill(4, data.length - 64);
  return data;
}

function spend(tag: number, action: Uint8Array): Uint8Array {
  const out = new Uint8Array(1 + 8 + 8 + 64 + FALCON_SIG + action.length);
  out[0] = tag;
  out.set(action, out.length - action.length);
  return out;
}

const budget = { computeUnitLimit: V1_COMPUTE_UNITS, loadedAccountsDataSizeLimit: V1_LOADED_DATA };

describe("Solana transaction sizes", () => {
  const payer = Keypair.generate();
  const vault = Keypair.generate().publicKey;
  const blockhash = Keypair.generate().publicKey;
  const program = new PublicKey(SOLANA_PROGRAM_ID);
  const data = initData();
  const createAccounts = {
    signers: [payer.publicKey.toBytes()],
    writableUnsigned: [vault.toBytes()],
    readonlyUnsigned: [SystemProgram.programId.toBytes(), program.toBytes()],
    blockhash: blockhash.toBytes(),
    instructions: [{
      program: program.toBytes(),
      accounts: [payer.publicKey.toBytes(), vault.toBytes(), SystemProgram.programId.toBytes()],
      data,
    }],
  };

  it("serializes the real create transaction as v1, at or under 4096 bytes", () => {
    expect(data.length).toBe(1010);
    const legacy = compileLegacy(createAccounts);
    // web3.js refuses to serialize this, with "Transaction too large: 1247 > 1232".
    // That check is what the old create path never ran. The bytes are the same layout.
    expect(() => new Transaction({ feePayer: payer.publicKey, recentBlockhash: blockhash.toBase58() }).add(
      new TransactionInstruction({
        programId: program,
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
          { pubkey: vault, isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data: Buffer.from(data),
      }),
    ).serialize({ requireAllSignatures: false, verifySignatures: false })).toThrow(/1247 > 1232/);
    // What mainnet returned as "base64 encoded data too large: 1664 bytes".
    expect(legacy.length).toBe(1247);
    expect(legacy.length).toBeGreaterThan(PACKET_DATA_SIZE);
    expect(Buffer.from(legacy).toString("base64").length).toBe(1664);

    const v1 = compileV1({ ...createAccounts, ...budget });
    expect(v1.length).toBe(1259);
    expect(v1.length).toBeLessThanOrEqual(V1_PACKET);
    expect(v1[0]).toBe(0x81);
    expect(v1[1]).toBe(1);
    const view = new DataView(v1.buffer, v1.byteOffset, v1.byteLength);
    // Config mask: compute unit limit and loaded-accounts data size. No priority fee.
    expect(view.getUint32(4, true)).toBe(0b1100);
    const configAt = 42 + 4 * 32;
    expect(view.getUint32(configAt, true)).toBe(V1_COMPUTE_UNITS);
    expect(view.getUint32(configAt + 4, true)).toBe(V1_LOADED_DATA);
    // Instruction header, then 3 account indexes, then the 1010-byte init.
    const dataAt = configAt + 8 + 4 + 3;
    expect(v1[dataAt]).toBe(0);
    expect(dataAt + 1010 + 64).toBe(v1.length);
    const signature = v1.subarray(v1.length - 64);
    expect(signature.every((byte) => byte === 0)).toBe(true);
    expect(Buffer.from(v1).toString("base64").length).toBe(1680);
  });

  it("keeps each vault transaction on the format that fits", () => {
    const dest = Keypair.generate().publicKey;
    const token = Keypair.generate().publicKey;
    const tokenProgram = new PublicKey(TOKEN_PROGRAM);
    const hash = blockhash.toBytes();
    const sendAccounts = {
      signers: [payer.publicKey.toBytes()],
      writableUnsigned: [vault.toBytes(), dest.toBytes()],
      readonlyUnsigned: [SystemProgram.programId.toBytes(), program.toBytes()],
      blockhash: hash,
      instructions: [{
        program: program.toBytes(),
        accounts: [vault.toBytes(), dest.toBytes(), SystemProgram.programId.toBytes()],
        data: spend(1, solTransferAction(dest.toBytes(), 1n)),
      }],
    };
    const stage = stageInstruction(Keypair.generate().publicKey.toBytes(), new Uint8Array(FALCON_WIRE), new Uint8Array(64));
    const stageAccounts = {
      signers: [payer.publicKey.toBytes()],
      writableUnsigned: [vault.toBytes()],
      readonlyUnsigned: [program.toBytes()],
      blockhash: hash,
      instructions: [{ program: program.toBytes(), accounts: [vault.toBytes()], data: stage }],
    };
    const closeData = spend(6, CLOSE_VAULT);
    const closeEmptyAccounts = {
      signers: [payer.publicKey.toBytes()],
      writableUnsigned: [vault.toBytes()],
      readonlyUnsigned: [program.toBytes()],
      blockhash: hash,
      instructions: [{
        program: program.toBytes(),
        accounts: [vault.toBytes(), payer.publicKey.toBytes()],
        data: closeData,
      }],
    };
    const closeTokenAccounts = {
      signers: [payer.publicKey.toBytes()],
      writableUnsigned: [vault.toBytes(), token.toBytes()],
      readonlyUnsigned: [program.toBytes(), tokenProgram.toBytes()],
      blockhash: hash,
      instructions: [{
        program: program.toBytes(),
        accounts: [vault.toBytes(), payer.publicKey.toBytes(), tokenProgram.toBytes(), token.toBytes()],
        data: closeData,
      }],
    };
    const extraTokens = Array.from({ length: 4 }, () => Keypair.generate().publicKey);
    const manyKeys = [vault.toBytes(), payer.publicKey.toBytes(), tokenProgram.toBytes(), token.toBytes()];
    for (const extra of extraTokens) manyKeys.push(tokenProgram.toBytes(), extra.toBytes());
    const closeManyAccounts = {
      signers: [payer.publicKey.toBytes()],
      writableUnsigned: [vault.toBytes(), token.toBytes(), ...extraTokens.map((key) => key.toBytes())],
      readonlyUnsigned: [program.toBytes(), tokenProgram.toBytes()],
      blockhash: hash,
      instructions: [{ program: program.toBytes(), accounts: manyKeys, data: closeData }],
    };

    const sendLegacy = compileLegacy(sendAccounts);
    const stageLegacy = compileLegacy(stageAccounts);
    const closeEmptyLegacy = compileLegacy(closeEmptyAccounts);
    const closeTokenLegacy = compileLegacy(closeTokenAccounts);
    const closeManyLegacy = compileLegacy(closeManyAccounts);
    expect(sendLegacy.length).toBe(1057);
    expect(stageLegacy.length).toBe(1197);
    expect(closeEmptyLegacy.length).toBe(952);
    expect(closeTokenLegacy.length).toBe(1018);
    expect(stageLegacy.length).toBeGreaterThan(LEGACY_KEEP_UNDER);
    expect(closeManyLegacy.length).toBeGreaterThan(LEGACY_KEEP_UNDER);

    const send = compileFitting({ ...sendAccounts, ...budget });
    const stageTx = compileFitting({ ...stageAccounts, ...budget });
    const closeEmpty = compileFitting({ ...closeEmptyAccounts, ...budget });
    const closeToken = compileFitting({ ...closeTokenAccounts, ...budget });
    const closeMany = compileFitting({ ...closeManyAccounts, ...budget });
    // Falcon spends are v1 so the message config carries the compute budget.
    // The legacy lengths above are what a 200,000-CU packet would have been.
    for (const tx of [send, stageTx, closeEmpty, closeToken, closeMany]) {
      expect(tx[0]).toBe(0x81);
      expect(tx.length).toBeLessThanOrEqual(V1_PACKET);
      expect(tx[tx.length - 1]).toBe(0);
    }
    const sendView = new DataView(send.buffer, send.byteOffset, send.byteLength);
    expect(sendView.getUint32(4, true)).toBe(0b1100);
    const sendKeys = 1 + 2 + 2;
    expect(sendView.getUint32(42 + sendKeys * 32, true)).toBe(V1_COMPUTE_UNITS);
    expect(stageTx.length).toBe(1209);
  });
});
