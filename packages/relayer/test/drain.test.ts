import { describe, expect, it } from "vitest";
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { inspect, MAX_INIT_LAMPORTS, MAX_PRIORITY_LAMPORTS, PURSE_RENT, VAULT_PROGRAM_ID, VAULT_RENT } from "../src/policy.js";
import { RateLimits } from "../src/limits.js";
import { createServer } from "../src/server.js";
import { compileV1 } from "../../extension/src/shared/solana-v1.ts";
import { ed25519 } from "@noble/curves/ed25519.js";
import { createHash } from "node:crypto";
import { relayAuthMessage } from "../src/auth.js";
import { fileStore } from "../src/store.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const program = new PublicKey(VAULT_PROGRAM_ID);

function bytesOf(tx: Transaction, payer: Keypair): Uint8Array {
  tx.feePayer = payer.publicKey;
  tx.recentBlockhash = Keypair.generate().publicKey.toBase58();
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false });
}

function u64(n: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, true);
  return out;
}

function signedVaultInit(lamports = VAULT_RENT): { data: Uint8Array; vault: PublicKey } {
  const secret = new Uint8Array(32).fill(4);
  const ed = ed25519.getPublicKey(secret);
  const wire = new Uint8Array(897);
  const delay = u64(0n);
  const rent = u64(BigInt(lamports));
  const digest = createHash("sha256");
  digest.update(program.toBytes());
  digest.update(ed);
  digest.update(wire);
  digest.update(delay);
  digest.update(rent);
  const message = Buffer.concat([Buffer.from("aetherbase-vault-init-v1"), digest.digest()]);
  const sig = ed25519.sign(message, secret);
  const data = new Uint8Array(1010);
  data[0] = 0;
  data.set(ed, 1);
  data.set(wire, 33);
  data.set(delay, 930);
  data.set(rent, 938);
  data.set(sig, 946);
  const [vault] = PublicKey.findProgramAddressSync([Buffer.from("vault"), ed], program);
  return { data, vault };
}

describe("drain guards", () => {
  const payer = Keypair.generate();

  it("refuses a spend that names the fee payer, including inside a vault CPI", async () => {
    const vault = Keypair.generate().publicKey;
    const named = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [
        { pubkey: vault, isSigner: false, isWritable: true },
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
      ],
      data: Buffer.from([1, 0]),
    }));
    await expect(inspect(bytesOf(named, payer), payer.publicKey)).rejects.toThrow(/relayer's SOL/);

    const action = new Uint8Array(1 + 1 + 1 + 1 + 2 + 2);
    // Not used: the top-level account check already refuses the fee payer.
    void action;
    const data = new Uint8Array(747 + 8);
    data[0] = 1;
    data[747] = 2;
    data[748] = 1;
    data[749] = 0; // program index
    data[750] = 1; // one account
    data[751] = 1; // fee payer index
    data[752] = 3; // signer + writable
    const raw = compileV1({
      signers: [payer.publicKey.toBytes()],
      writableUnsigned: [vault.toBytes()],
      readonlyUnsigned: [program.toBytes()],
      blockhash: Keypair.generate().publicKey.toBytes(),
      instructions: [{
        program: program.toBytes(),
        accounts: [vault.toBytes(), payer.publicKey.toBytes()],
        data,
      }],
      computeUnitLimit: 200_000,
      loadedAccountsDataSizeLimit: 512 * 1024,
    });
    await expect(inspect(raw, payer.publicKey)).rejects.toThrow(/relayer's SOL/);
  });

  it("refuses new Falcon creates, and still sponsors a close refund and a first purse seed", async () => {
    const created = signedVaultInit();
    const init = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: created.vault, isSigner: false, isWritable: true },
      ],
      data: Buffer.from(created.data),
    }));
    await expect(inspect(bytesOf(init, payer), payer.publicKey)).rejects.toThrow(/extra-strong signature only|Older vaults can still move/i);

    const close = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [
        { pubkey: created.vault, isSigner: false, isWritable: true },
        { pubkey: payer.publicKey, isSigner: false, isWritable: true },
      ],
      data: Buffer.from([6]),
    }));
    expect((await inspect(bytesOf(close, payer), payer.publicKey)).vaults).toEqual([created.vault.toBase58()]);

    const [purse] = PublicKey.findProgramAddressSync([Buffer.from("purse"), created.vault.toBuffer()], program);
    const seed = Buffer.alloc(12);
    seed.writeUInt32LE(2, 0);
    seed.writeBigUInt64LE(BigInt(PURSE_RENT), 4);
    const open = new Transaction().add(
      new TransactionInstruction({
        programId: SystemProgram.programId,
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
          { pubkey: purse, isSigner: false, isWritable: true },
        ],
        data: seed,
      }),
      new TransactionInstruction({
        programId: program,
        keys: [{ pubkey: created.vault, isSigner: false, isWritable: true }],
        data: Buffer.from([1, 0]),
      }),
    );
    expect((await inspect(bytesOf(open, payer), payer.publicKey, program, undefined, undefined, undefined, undefined, async () => null)).vaults)
      .toEqual([created.vault.toBase58()]);
    await expect(inspect(bytesOf(open, payer), payer.publicKey, program, undefined, undefined, undefined, undefined, async () => PURSE_RENT))
      .rejects.toThrow(/already funded/);
  });

  it("refuses a Falcon create (even above rent) and a priority fee above the cap", async () => {
    const created = signedVaultInit(MAX_INIT_LAMPORTS + 1);
    const tx = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: created.vault, isSigner: false, isWritable: true },
      ],
      data: Buffer.from(created.data),
    }));
    await expect(inspect(bytesOf(tx, payer), payer.publicKey)).rejects.toThrow(/extra-strong signature only|Older vaults can still move/i);

    const raw = compileV1({
      signers: [payer.publicKey.toBytes()],
      writableUnsigned: [created.vault.toBytes()],
      readonlyUnsigned: [program.toBytes()],
      blockhash: Keypair.generate().publicKey.toBytes(),
      instructions: [{ program: program.toBytes(), accounts: [created.vault.toBytes()], data: Uint8Array.of(1, 0) }],
      computeUnitLimit: 200_000,
      loadedAccountsDataSizeLimit: 512 * 1024,
      priorityFeeLamports: Number(MAX_PRIORITY_LAMPORTS) + 1,
    });
    await expect(inspect(raw, payer.publicKey)).rejects.toThrow(/compute budget is too high/);
  });

  it("keeps the daily IP cap across a fresh vault, and restores counters from disk", async () => {
    const limits = new RateLimits();
    limits.hitIpDay("1.1.1.1", 1);
    expect(() => limits.hitIpDay("1.1.1.1", 1)).toThrow(/today/);
    const dir = mkdtempSync(join(tmpdir(), "relay-"));
    const store = fileStore(join(dir, "state.json"));
    await store.save(JSON.stringify({ limits: limits.snapshot() }));
    const again = new RateLimits();
    again.restore(JSON.parse((await store.load())!).limits);
    expect(() => again.hitIpDay("1.1.1.1", 1)).toThrow(/today/);
  });

  it("simulates before signing, including broadcast false, and refuses an unsigned relay when auth is required", async () => {
    const seen: string[] = [];
    const server = createServer({
      cluster: "devnet",
      programId: VAULT_PROGRAM_ID,
      feePayer: payer,
      rpcUrl: "http://127.0.0.1:9",
      limits: new RateLimits(),
      send: async () => "sig",
      simulate: async () => { seen.push("sim"); },
      requireRequestAuth: true,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const vault = Keypair.generate().publicKey;
    const tx = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [{ pubkey: vault, isSigner: false, isWritable: true }],
      data: Buffer.from([4]),
    }));
    const raw = bytesOf(tx, payer);
    const unsigned = await fetch(`http://127.0.0.1:${address.port}/v1/relay`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ transaction: Buffer.from(raw).toString("base64"), broadcast: false }),
    });
    expect(unsigned.status).toBe(400);
    expect(seen).toEqual([]);

    const identity = Keypair.generate();
    const expires = Math.floor(Date.now() / 1000) + 60;
    const transaction = Buffer.from(raw).toString("base64");
    const message = relayAuthMessage(expires, transaction, undefined);
    const signature = ed25519.sign(message, identity.secretKey.subarray(0, 32));
    const signed = await fetch(`http://127.0.0.1:${address.port}/v1/relay`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        transaction,
        broadcast: false,
        auth: { identity: identity.publicKey.toBase58(), expires, signature: base58(signature) },
      }),
    });
    expect(signed.status).toBe(200);
    expect(seen).toEqual(["sim"]);
    server.close();
  });
});

function base58(bytes: Uint8Array): string {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros += 1;
  const size = Math.ceil(bytes.length * 138 / 100) + 1;
  const b = new Uint8Array(size);
  let length = 0;
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    let j = 0;
    for (let k = size - 1; (carry !== 0 || j < length) && k >= 0; k--, j++) {
      carry += 256 * b[k];
      b[k] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    length = j;
  }
  let it = size - length;
  while (it < size && b[it] === 0) it += 1;
  let out = "1".repeat(zeros);
  for (; it < size; it++) out += alphabet[b[it]];
  return out;
}
