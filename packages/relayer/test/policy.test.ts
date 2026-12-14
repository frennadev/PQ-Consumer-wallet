import { describe, expect, it } from "vitest";
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { inspect, MAX_INIT_LAMPORTS, RelayRefuse, VAULT_PROGRAM_ID, VAULT_RENT } from "../src/policy.js";
import { RateLimits } from "../src/limits.js";
import { createServer } from "../src/server.js";
import http from "node:http";

const program = new PublicKey(VAULT_PROGRAM_ID);

function bytesOf(tx: Transaction, payer: Keypair): Uint8Array {
  tx.feePayer = payer.publicKey;
  tx.recentBlockhash = Keypair.generate().publicKey.toBase58();
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false });
}

describe("relayer policy", () => {
  const payer = Keypair.generate();

  it("sponsors a vault spend and nothing else", () => {
    const vault = Keypair.generate().publicKey;
    const tx = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [{ pubkey: vault, isSigner: false, isWritable: true }],
      data: Buffer.from([1, 0]),
    }));
    const seen = inspect(bytesOf(tx, payer), payer.publicKey);
    expect(seen.vaults).toEqual([vault.toBase58()]);
    expect(seen.inits).toEqual([]);
  });

  it("refuses a transfer that is not the vault program", () => {
    const tx = new Transaction().add(SystemProgram.transfer({
      fromPubkey: payer.publicKey,
      toPubkey: Keypair.generate().publicKey,
      lamports: 1,
    }));
    expect(() => inspect(bytesOf(tx, payer), payer.publicKey)).toThrow(RelayRefuse);
  });

  it("refuses an init that asks for more than rent", () => {
    const data = Buffer.alloc(1010);
    data[0] = 0;
    data.writeBigUInt64LE(BigInt(MAX_INIT_LAMPORTS + 1), 938);
    const tx = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true },
      ],
      data,
    }));
    expect(() => inspect(bytesOf(tx, payer), payer.publicKey)).toThrow(/more than vault rent/);
  });

  it("allows an init at the rent amount", () => {
    const data = Buffer.alloc(1010);
    data[0] = 0;
    data[1] = 7;
    data.writeBigUInt64LE(BigInt(VAULT_RENT), 938);
    const vault = Keypair.generate().publicKey;
    const tx = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: vault, isSigner: false, isWritable: true },
      ],
      data,
    }));
    const seen = inspect(bytesOf(tx, payer), payer.publicKey);
    expect(seen.initLamports).toBe(VAULT_RENT);
    expect(seen.vaults).toEqual([vault.toBase58()]);
  });
});

describe("rate limits", () => {
  it("stops a vault after its budget and still allows another vault", () => {
    let now = 1_000_000;
    const limits = new RateLimits(2, 10, 2, () => now);
    limits.hit(["vault-a"], []);
    limits.hit(["vault-a"], []);
    expect(() => limits.hit(["vault-a"], [])).toThrow(/this vault/);
    expect(() => limits.hit(["vault-b"], [])).not.toThrow();
  });
});

describe("http", () => {
  it("answers /health before a key is configured and does not add a fee instruction", async () => {
    const payer = Keypair.generate();
    const sent: Uint8Array[] = [];
    const server = createServer({
      cluster: "devnet",
      programId: VAULT_PROGRAM_ID,
      feePayer: payer,
      rpcUrl: "http://127.0.0.1:9",
      limits: new RateLimits(),
      send: async (bytes) => { sent.push(bytes); return "sig"; },
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const health = await fetch(`http://127.0.0.1:${address.port}/health`);
    expect(health.status).toBe(200);
    const info = await health.json() as { configured: boolean; programId: string };
    expect(info.configured).toBe(true);
    expect(info.programId).toBe(VAULT_PROGRAM_ID);
    const vault = Keypair.generate().publicKey;
    const tx = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [{ pubkey: vault, isSigner: false, isWritable: true }],
      data: Buffer.from([4]),
    }));
    const raw = bytesOf(tx, payer);
    const res = await fetch(`http://127.0.0.1:${address.port}/v1/relay`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ transaction: Buffer.from(raw).toString("base64") }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { signature: string };
    expect(body.signature).toBe("sig");
    const signed = Transaction.from(sent[0]);
    expect(signed.instructions).toHaveLength(1);
    expect(signed.instructions[0].programId.toBase58()).toBe(VAULT_PROGRAM_ID);
    expect(signed.instructions[0].data[0]).toBe(4);
    server.close();
  });

  it("health stays up when the key is missing", async () => {
    const server = createServer({
      cluster: "mainnet-beta",
      programId: VAULT_PROGRAM_ID,
      feePayer: null,
      rpcUrl: null,
      limits: new RateLimits(),
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const health = await fetch(`http://127.0.0.1:${address.port}/health`);
    expect((await health.json() as { configured: boolean }).configured).toBe(false);
    const relay = await fetch(`http://127.0.0.1:${address.port}/v1/relay`, { method: "POST", body: "{}" });
    expect(relay.status).toBe(503);
    server.close();
  });
});

void http;
