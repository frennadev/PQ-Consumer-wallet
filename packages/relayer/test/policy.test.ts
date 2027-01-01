import { describe, expect, it } from "vitest";
import {
  AddressLookupTableAccount, ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction,
  TransactionInstruction, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import { inspect, MAX_COMPUTE_UNITS, MAX_FALCON_INIT_LAMPORTS, MAX_INIT_LAMPORTS, MAX_LOADED_ACCOUNTS_DATA, MLDSA_RENT, PURSE_RENT, RelayRefuse, VAULT_PROGRAM_ID, VAULT_RENT } from "../src/policy.js";
import { RateLimits } from "../src/limits.js";
import { createServer } from "../src/server.js";
import { parseV1, signV1Untouched } from "../src/v1.js";
import { compileV1 } from "../../extension/src/shared/solana-v1.ts";
import { compileSignerSweep } from "../../extension/src/shared/solana-swap.ts";
import { ed25519 } from "@noble/curves/ed25519.js";
import { createHash } from "node:crypto";
import http from "node:http";

const program = new PublicKey(VAULT_PROGRAM_ID);

function bytesOf(tx: Transaction, payer: Keypair): Uint8Array {
  tx.feePayer = payer.publicKey;
  tx.recentBlockhash = Keypair.generate().publicKey.toBase58();
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false });
}

describe("relayer policy", () => {
  const payer = Keypair.generate();

  it("sponsors a vault spend and nothing else", async () => {
    const vault = Keypair.generate().publicKey;
    const tx = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [{ pubkey: vault, isSigner: false, isWritable: true }],
      data: Buffer.from([1, 0]),
    }));
    const seen = await inspect(bytesOf(tx, payer), payer.publicKey);
    expect(seen.vaults).toEqual([vault.toBase58()]);
    expect(seen.inits).toEqual([]);
  });

  it("refuses a transfer that is not the vault program", async () => {
    const tx = new Transaction().add(SystemProgram.transfer({
      fromPubkey: payer.publicKey,
      toPubkey: Keypair.generate().publicKey,
      lamports: 1,
    }));
    await expect(inspect(bytesOf(tx, payer), payer.publicKey)).rejects.toBeInstanceOf(RelayRefuse);
  });

  it("refuses an init that asks for more than rent", async () => {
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
    await expect(inspect(bytesOf(tx, payer), payer.publicKey)).rejects.toThrow(/more than vault rent/);
  });

  it("allows an init at the rent amount and refuses one that is not a vault create", async () => {
    const created = signedVaultInit();
    const tx = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: created.vault, isSigner: false, isWritable: true },
      ],
      data: Buffer.from(created.data),
    }));
    const seen = await inspect(bytesOf(tx, payer), payer.publicKey);
    expect(seen.initLamports).toBe(VAULT_RENT);
    expect(seen.vaults).toEqual([created.vault.toBase58()]);
    expect(seen.inits).toEqual([Buffer.from(created.ed).toString("hex")]);

    const stranger = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true },
      ],
      data: Buffer.from(created.data),
    }));
    await expect(inspect(bytesOf(stranger, payer), payer.publicKey)).rejects.toThrow(/not an aetherbase vault create/);

    const flipped = Uint8Array.from(created.data);
    flipped[946] ^= 0xff;
    const badSig = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: created.vault, isSigner: false, isWritable: true },
      ],
      data: Buffer.from(flipped),
    }));
    await expect(inspect(bytesOf(badSig, payer), payer.publicKey)).rejects.toThrow(/not an aetherbase vault create/);
  });

  it("sponsors a versioned swap once the lookup table is loaded, and caps compute", async () => {
    const vault = Keypair.generate().publicKey;
    const pooled = Keypair.generate().publicKey;
    const tableKey = Keypair.generate().publicKey;
    const table = new AddressLookupTableAccount({
      key: tableKey,
      state: {
        deactivationSlot: BigInt("0xffffffffffffffff"),
        lastExtendedSlot: 0,
        lastExtendedSlotStartIndex: 0,
        authority: undefined,
        addresses: [pooled],
      },
    });
    const message = new TransactionMessage({
      payerKey: payer.publicKey,
      recentBlockhash: Keypair.generate().publicKey.toBase58(),
      instructions: [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000 }),
        new TransactionInstruction({
          programId: program,
          keys: [
            { pubkey: vault, isSigner: false, isWritable: true },
            { pubkey: pooled, isSigner: false, isWritable: true },
          ],
          data: Buffer.from([1, 2]),
        }),
      ],
    }).compileToV0Message([table]);
    const bytes = new VersionedTransaction(message).serialize();
    const data = lookupTableData([pooled]);
    const seen = await inspect(bytes, payer.publicKey, program, async (key) => key.equals(tableKey) ? data : null);
    expect(seen.vaults).toEqual([vault.toBase58()]);

    const huge = new TransactionMessage({
      payerKey: payer.publicKey,
      recentBlockhash: Keypair.generate().publicKey.toBase58(),
      instructions: [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_001 }),
        new TransactionInstruction({
          programId: program,
          keys: [{ pubkey: vault, isSigner: false, isWritable: true }],
          data: Buffer.from([5]),
        }),
      ],
    }).compileToV0Message();
    await expect(inspect(new VersionedTransaction(huge).serialize(), payer.publicKey)).rejects.toThrow(/compute unit limit/);
  });
});

function lookupTableData(addresses: PublicKey[]): Uint8Array {
  const data = Buffer.alloc(56 + addresses.length * 32);
  data.writeUInt32LE(1, 0);
  data.writeBigUInt64LE(BigInt("0xffffffffffffffff"), 4);
  addresses.forEach((key, i) => data.set(key.toBytes(), 56 + i * 32));
  return data;
}

describe("rate limits", () => {
  it("stops a vault after its budget and still allows another vault", () => {
    let now = 1_000_000;
    const limits = new RateLimits(2, 10, 2, () => now);
    limits.hit(["vault-a"], []);
    limits.hit(["vault-a"], []);
    expect(() => limits.hit(["vault-a"], [])).toThrow(/this vault/);
    expect(() => limits.hit(["vault-b"], [])).not.toThrow();
  });

  it("caps relays per IP, inits per address, and the hourly create budget", () => {
    let now = 1_000_000;
    const limits = new RateLimits(5, 10, 5, () => now, 60, 2, 1, 100);
    limits.hitRelay("1.1.1.1", ["vault-a"], [], 0);
    limits.hitRelay("1.1.1.1", ["vault-b"], [], 0);
    expect(() => limits.hitRelay("1.1.1.1", ["vault-c"], [], 0)).toThrow(/from this address/);
    expect(() => limits.hitRelay("8.8.8.8", ["vault-c"], [], 0)).not.toThrow();

    const creates = new RateLimits(5, 10, 1, () => now, 60, 10, 1, 1_000);
    creates.hitRelay("1.1.1.1", ["vault-a"], ["aa"], 40);
    expect(() => creates.hitRelay("1.1.1.1", ["vault-b"], ["bb"], 40)).toThrow(/new vaults from this address/);
    expect(() => creates.hitRelay("8.8.8.8", ["vault-b"], ["aa"], 40)).toThrow(/this key/);

    const budget = new RateLimits(5, 10, 5, () => now, 60, 10, 5, 100);
    budget.hitRelay("1.1.1.1", ["vault-a"], ["aa"], 60);
    expect(() => budget.hitRelay("8.8.8.8", ["vault-b"], ["bb"], 60)).toThrow(/budget is spent/);
    now += 3_600_001;
    expect(() => budget.hitRelay("8.8.8.8", ["vault-b"], ["bb"], 60)).not.toThrow();
  });

  it("caps RPC calls per IP and leaves another IP alone", () => {
    let now = 1_000_000;
    const limits = new RateLimits(2, 10, 2, () => now, 2);
    limits.hitIp("9.9.9.9", 2);
    expect(() => limits.hitIp("9.9.9.9", 1)).toThrow(/too many requests/);
    expect(() => limits.hitIp("8.8.8.8", 1)).not.toThrow();
    now += 60_001;
    expect(() => limits.hitIp("9.9.9.9", 1)).not.toThrow();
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

  it("sponsors a close when token accounts are empty; ML-DSA may refund the user rent payer", async () => {
    const payer = Keypair.generate();
    const vault = Keypair.generate().publicKey;
    const token = Keypair.generate().publicKey;
    const close = (dest: PublicKey, extra: PublicKey[] = []) => new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [
        { pubkey: vault, isSigner: false, isWritable: true },
        { pubkey: dest, isSigner: false, isWritable: true },
        ...extra.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })),
      ],
      data: Buffer.from([6]),
    }));
    // User-paid ML-DSA rent may return to a non-fee-payer account; on-chain rent_payer still enforces the destination.
    const userRefund = await inspect(bytesOf(close(Keypair.generate().publicKey), payer), payer.publicKey);
    expect(userRefund.vaults).toEqual([vault.toBase58()]);
    const open = [{ address: token, amount: 0n }];
    await expect(inspect(bytesOf(close(payer.publicKey), payer), payer.publicKey, program, undefined, async () => open)).rejects.toThrow(/still open/);
    const withToken = await inspect(
      bytesOf(close(payer.publicKey, [token]), payer),
      payer.publicKey,
      program,
      undefined,
      async () => open,
    );
    expect(withToken.vaults).toEqual([vault.toBase58()]);
    await expect(inspect(
      bytesOf(close(payer.publicKey, [token]), payer),
      payer.publicKey,
      program,
      undefined,
      async () => [{ address: token, amount: 1n }],
    )).rejects.toThrow(/withdraw tokens/);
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
    const rpc = await fetch(`http://127.0.0.1:${address.port}/v1/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: ["11111111111111111111111111111111"] }),
    });
    expect(rpc.status).toBe(503);
    expect(await rpc.text()).not.toMatch(/https?:\/\//);
    server.close();
  });
});

const EXTENSION_ORIGIN = "chrome-extension://fpdpncdcckpddippjlpgdiefoojmfchf";
const UPSTREAM = "http://127.0.0.1:9/upstream-secret";

describe("rpc proxy", () => {
  async function listen(opts: { limits?: RateLimits; forward?: (body: string) => Promise<string>; rpcUrl?: string | null }) {
    const forwarded: string[] = [];
    const server = createServer({
      cluster: "mainnet-beta",
      programId: VAULT_PROGRAM_ID,
      feePayer: null,
      rpcUrl: opts.rpcUrl === undefined ? UPSTREAM : opts.rpcUrl,
      limits: opts.limits ?? new RateLimits(),
      rpcForward: opts.forward ?? (async (body) => {
        forwarded.push(body);
        return JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } });
      }),
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const url = `http://127.0.0.1:${address.port}/v1/rpc`;
    return {
      forwarded,
      url,
      close: () => server.close(),
      post: (body: unknown, headers: Record<string, string> = {}) => fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      }),
    };
  }

  it("forwards the reads the wallet uses, including the full token-account scan", async () => {
    const rpc = await listen({});
    const one = await rpc.post({ jsonrpc: "2.0", id: 7, method: "getAccountInfo", params: ["vault", { encoding: "base64" }] });
    expect(one.status).toBe(200);
    expect(JSON.parse(rpc.forwarded[0]).method).toBe("getAccountInfo");
    const balance = await rpc.post({ jsonrpc: "2.0", id: 9, method: "getBalance", params: ["vault"] });
    expect(balance.status).toBe(200);
    expect(JSON.parse(rpc.forwarded[1]).method).toBe("getBalance");
    const tokens = await rpc.post({
      jsonrpc: "2.0", id: 8, method: "getTokenAccountsByOwner",
      params: ["vault", { programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" }, { encoding: "jsonParsed" }],
    });
    expect(tokens.status).toBe(200);
    expect(JSON.parse(rpc.forwarded[2]).method).toBe("getTokenAccountsByOwner");
    const batch = await rpc.post([
      { jsonrpc: "2.0", id: 1, method: "getLatestBlockhash", params: [{ commitment: "confirmed" }] },
      { jsonrpc: "2.0", id: 2, method: "simulateTransaction", params: ["AQID", { encoding: "base64", sigVerify: false }] },
    ]);
    expect(batch.status).toBe(200);
    const sent = JSON.parse(rpc.forwarded[3]) as { method: string }[];
    expect(sent.map((call) => call.method)).toEqual(["getLatestBlockhash", "simulateTransaction"]);
    const v1 = Buffer.from(Uint8Array.of(0x81, 1, 2, 3)).toString("base64");
    const simulated = await rpc.post({
      jsonrpc: "2.0", id: 3, method: "simulateTransaction",
      params: [v1, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true }],
    });
    expect(simulated.status).toBe(200);
    const forwarded = JSON.parse(rpc.forwarded[4]) as { method: string; params: [string, { encoding: string }] };
    expect(forwarded.method).toBe("simulateTransaction");
    expect(forwarded.params[0]).toBe(v1);
    expect(forwarded.params[1].encoding).toBe("base64");
    const many = await rpc.post({ jsonrpc: "2.0", id: 4, method: "getMultipleAccounts", params: [["vault", "purse"], { encoding: "base64" }] });
    expect(many.status).toBe(200);
    expect(JSON.parse(rpc.forwarded[5]).method).toBe("getMultipleAccounts");
    rpc.close();
  });

  it("refuses sendTransaction and any other method without calling upstream", async () => {
    const rpc = await listen({});
    for (const method of ["sendTransaction", "requestAirdrop"]) {
      const res = await rpc.post({ jsonrpc: "2.0", id: 1, method, params: [] });
      expect(res.status).toBe(400);
      const body = await res.json() as { error: { message: string } };
      expect(body.error.message).toBe("method is not allowed");
    }
    expect(rpc.forwarded).toEqual([]);
    const mixed = await rpc.post([
      { jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [] },
      { jsonrpc: "2.0", id: 2, method: "sendTransaction", params: [] },
    ]);
    expect(mixed.status).toBe(400);
    expect(rpc.forwarded).toEqual([]);
    rpc.close();
  });

  it("caps a batch and a request body", async () => {
    const rpc = await listen({});
    const big = Array.from({ length: 9 }, (_, id) => ({ jsonrpc: "2.0", id, method: "getAccountInfo", params: [] }));
    expect((await rpc.post(big)).status).toBe(400);
    const wide = await fetch(rpc.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: `{"jsonrpc":"2.0","id":1,"method":"getAccountInfo","params":["${"a".repeat(40_000)}"]}`,
    });
    expect(wide.status).toBe(400);
    expect(await wide.text()).not.toContain(UPSTREAM);
    expect(rpc.forwarded).toEqual([]);
    rpc.close();
  });

  it("rate limits an IP and does not put the upstream URL in an error", async () => {
    let now = 5_000;
    const rpc = await listen({
      limits: new RateLimits(6, 60, 3, () => now, 2),
      forward: async () => { throw new Error(`connect failed ${UPSTREAM}`); },
    });
    const first = await rpc.post({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [] });
    expect(first.status).toBe(400);
    const text = await first.text();
    expect(text).not.toContain(UPSTREAM);
    expect(text).not.toContain("127.0.0.1");
    expect(text).toContain("rpc failed");
    const headers = { "x-forwarded-for": "1.1.1.1, 9.9.9.9" };
    expect((await rpc.post({ jsonrpc: "2.0", id: 1, method: "getLatestBlockhash", params: [] }, headers)).status).toBe(400);
    expect((await rpc.post({ jsonrpc: "2.0", id: 1, method: "getLatestBlockhash", params: [] }, headers)).status).toBe(400);
    const blocked = await rpc.post({ jsonrpc: "2.0", id: 1, method: "getLatestBlockhash", params: [] }, { "x-forwarded-for": "8.8.8.8, 9.9.9.9" });
    expect(blocked.status).toBe(429);
    const other = await rpc.post({ jsonrpc: "2.0", id: 1, method: "getLatestBlockhash", params: [] }, { "x-forwarded-for": "9.9.9.9, 8.8.8.8" });
    expect(other.status).toBe(400);
    rpc.close();
  });

  it("scrubs an upstream error and answers the extension origin", async () => {
    let calls = 0;
    const rpc = await listen({
      forward: async () => {
        calls += 1;
        return JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -1, message: `down ${UPSTREAM}` } });
      },
    });
    const res = await rpc.post(
      { jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [] },
      { origin: EXTENSION_ORIGIN },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe(EXTENSION_ORIGIN);
    const body = await res.json() as { error: { message: string } };
    expect(body.error.message).toBe("down [rpc]");
    expect(JSON.stringify(body)).not.toContain(UPSTREAM);
    const preflight = await fetch(rpc.url, { method: "OPTIONS", headers: { origin: EXTENSION_ORIGIN, "access-control-request-method": "POST" } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(EXTENSION_ORIGIN);
    const evil = await rpc.post({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [] }, { origin: "https://evil.example" });
    expect(evil.status).toBe(403);
    expect(calls).toBe(1);
    rpc.close();
  });
});

function u64(n: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, true);
  return out;
}

/** A Falcon create the program would accept: PDA of the Ed25519 identity, signed init message. */
function signedVaultInit(lamports = VAULT_RENT): { data: Uint8Array; vault: PublicKey; ed: Uint8Array } {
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
  return { data, vault, ed };
}

/** An ML-DSA create the program would accept: 1312-byte key, tag 7, signed init message. */
function signedMldsaInit(lamports = MLDSA_RENT): { data: Uint8Array; vault: PublicKey; ed: Uint8Array } {
  const secret = new Uint8Array(32).fill(5);
  const ed = ed25519.getPublicKey(secret);
  const wire = new Uint8Array(1312);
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
  const data = new Uint8Array(1425);
  data[0] = 7;
  data.set(ed, 1);
  data.set(wire, 33);
  data.set(delay, 1345);
  data.set(rent, 1353);
  data.set(sig, 1361);
  const [vault] = PublicKey.findProgramAddressSync([Buffer.from("vault"), ed], program);
  return { data, vault, ed };
}

function v1Init(payer: Keypair, vault: PublicKey, extra?: { computeUnitLimit?: number; loadedAccountsDataSizeLimit?: number; priorityFeeLamports?: number; program?: Uint8Array; data?: Uint8Array }) {
  const data = new Uint8Array(1010);
  data[0] = 0;
  const view = new DataView(data.buffer);
  view.setBigUint64(938, BigInt(VAULT_RENT), true);
  const programId = extra?.program ?? program.toBytes();
  return compileV1({
    signers: [payer.publicKey.toBytes()],
    writableUnsigned: [vault.toBytes()],
    readonlyUnsigned: [SystemProgram.programId.toBytes(), programId],
    blockhash: Keypair.generate().publicKey.toBytes(),
    instructions: [{
      program: programId,
      accounts: [payer.publicKey.toBytes(), vault.toBytes(), SystemProgram.programId.toBytes()],
      data: extra?.data ?? data,
    }],
    computeUnitLimit: extra?.computeUnitLimit ?? 200_000,
    loadedAccountsDataSizeLimit: extra?.loadedAccountsDataSizeLimit ?? 512 * 1024,
    priorityFeeLamports: extra?.priorityFeeLamports,
  });
}

describe("v1 transactions", () => {
  const payer = Keypair.generate();
  const created = signedVaultInit();
  const vault = created.vault;

  it("reads a v1 create, caps its config, and co-signs without changing the message", async () => {
    const raw = v1Init(payer, vault, { data: created.data });
    expect(raw[0]).toBe(0x81);
    expect(raw.length).toBeLessThanOrEqual(4096);
    const seen = await inspect(raw, payer.publicKey);
    expect(seen.vaults).toEqual([vault.toBase58()]);
    expect(seen.initLamports).toBe(VAULT_RENT);
    const parsed = parseV1(raw);
    expect(parsed.computeUnitLimit).toBe(200_000);
    expect(parsed.loadedAccountsDataSizeLimit).toBe(512 * 1024);
    expect(parsed.priorityFeeLamports).toBeNull();
    expect(parsed.instructions[0].data.length).toBe(1010);
    expect(parsed.instructions[0].programId.toBase58()).toBe(VAULT_PROGRAM_ID);

    const sent: Uint8Array[] = [];
    const server = createServer({
      cluster: "mainnet-beta",
      programId: VAULT_PROGRAM_ID,
      feePayer: payer,
      rpcUrl: "http://127.0.0.1:9",
      limits: new RateLimits(),
      send: async (bytes) => { sent.push(bytes); return "sig"; },
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const res = await fetch(`http://127.0.0.1:${address.port}/v1/relay`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ transaction: Buffer.from(raw).toString("base64") }),
    });
    expect(res.status).toBe(200);
    expect(sent[0][0]).toBe(0x81);
    expect(Buffer.from(sent[0].subarray(0, parsed.message.length))).toEqual(Buffer.from(parsed.message));
    const signature = sent[0].subarray(parsed.message.length);
    expect(ed25519.verify(signature, parsed.message, payer.publicKey.toBytes())).toBe(true);
    server.close();
  });

  it("still refuses a program outside the vault allowlist, and a config over the cap", async () => {
    const other = Keypair.generate().publicKey;
    await expect(inspect(v1Init(payer, vault, { program: other.toBytes() }), payer.publicKey)).rejects.toThrow(/only the vault program/);
    await expect(inspect(v1Init(payer, vault, { computeUnitLimit: MAX_COMPUTE_UNITS + 1 }), payer.publicKey)).rejects.toThrow(/compute unit limit is too high/);
    await expect(inspect(v1Init(payer, vault, { loadedAccountsDataSizeLimit: MAX_LOADED_ACCOUNTS_DATA + 1 }), payer.publicKey)).rejects.toThrow(/loaded accounts data size is too high/);
    await expect(inspect(v1Init(payer, vault, { priorityFeeLamports: 2_000_000 }), payer.publicKey)).rejects.toThrow(/compute budget is too high/);
    const wrongPayer = Keypair.generate();
    await expect(inspect(v1Init(wrongPayer, vault), payer.publicKey)).rejects.toThrow(/not the fee payer/);
  });

  it("co-signs a swap that withdraws to the second signer and does not touch that signature", async () => {
    const user = Keypair.generate();
    const jupiter = new PublicKey("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
    const withdraw = new Uint8Array(747 + 1 + 32 + 8);
    withdraw[0] = 1;
    withdraw[747] = 0;
    withdraw.set(user.publicKey.toBytes(), 748);
    const raw = compileV1({
      signers: [payer.publicKey.toBytes(), user.publicKey.toBytes()],
      writableUnsigned: [vault.toBytes()],
      readonlyUnsigned: [SystemProgram.programId.toBytes(), program.toBytes(), jupiter.toBytes()],
      blockhash: Keypair.generate().publicKey.toBytes(),
      instructions: [
        { program: program.toBytes(), accounts: [vault.toBytes(), user.publicKey.toBytes(), SystemProgram.programId.toBytes()], data: withdraw },
        { program: jupiter.toBytes(), accounts: [user.publicKey.toBytes()], data: Uint8Array.of(1) },
      ],
      computeUnitLimit: 1_400_000,
      loadedAccountsDataSizeLimit: 4 * 1024 * 1024,
      priorityFeeLamports: 1_400,
    });
    raw.set(new Uint8Array(64).fill(7), raw.length - 64);
    const seen = await inspect(raw, payer.publicKey);
    expect(seen.vaults).toEqual([vault.toBase58()]);
    const signed = signV1Untouched(raw, payer);
    expect(Buffer.from(signed.subarray(signed.length - 64))).toEqual(Buffer.from(new Uint8Array(64).fill(7)));
    expect(signed.subarray(signed.length - 128, signed.length - 64).some((byte) => byte !== 0)).toBe(true);
    const paid = Uint8Array.from(withdraw);
    withdraw.set(Keypair.generate().publicKey.toBytes(), 748);
    const elsewhere = compileV1({
      signers: [payer.publicKey.toBytes(), user.publicKey.toBytes()],
      writableUnsigned: [vault.toBytes()],
      readonlyUnsigned: [SystemProgram.programId.toBytes(), program.toBytes(), jupiter.toBytes()],
      blockhash: Keypair.generate().publicKey.toBytes(),
      instructions: [
        { program: program.toBytes(), accounts: [vault.toBytes(), user.publicKey.toBytes(), SystemProgram.programId.toBytes()], data: withdraw },
        { program: jupiter.toBytes(), accounts: [user.publicKey.toBytes()], data: Uint8Array.of(1) },
      ],
      computeUnitLimit: 1_400_000,
      loadedAccountsDataSizeLimit: 4 * 1024 * 1024,
    });
    await expect(inspect(elsewhere, payer.publicKey)).rejects.toThrow(/withdraw must pay/);
    const spendsPayer = compileV1({
      signers: [payer.publicKey.toBytes(), user.publicKey.toBytes()],
      writableUnsigned: [vault.toBytes()],
      readonlyUnsigned: [SystemProgram.programId.toBytes(), program.toBytes(), jupiter.toBytes()],
      blockhash: Keypair.generate().publicKey.toBytes(),
      instructions: [
        { program: program.toBytes(), accounts: [vault.toBytes(), user.publicKey.toBytes(), SystemProgram.programId.toBytes()], data: paid },
        { program: jupiter.toBytes(), accounts: [payer.publicKey.toBytes()], data: Uint8Array.of(1) },
      ],
      computeUnitLimit: 1_400_000,
      loadedAccountsDataSizeLimit: 4 * 1024 * 1024,
    });
    await expect(inspect(spendsPayer, payer.publicKey)).rejects.toThrow(/spend the relayer/);
  });

  it("co-signs a token swap that withdraws rent to the signing key and then runs the route", async () => {
    const user = Keypair.generate();
    const ata = Keypair.generate().publicKey;
    const mint = Keypair.generate().publicKey;
    const token = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
    const ataProgram = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
    const rent = new Uint8Array(747 + 1 + 32 + 8);
    rent[0] = 1;
    rent[747] = 0;
    rent.set(user.publicKey.toBytes(), 748);
    new DataView(rent.buffer).setBigUint64(748 + 32, 754_475n, true);
    const route = new Uint8Array(747 + 2);
    route[0] = 1;
    route[747] = 2;
    const raw = compileV1({
      signers: [payer.publicKey.toBytes(), user.publicKey.toBytes()],
      writableUnsigned: [vault.toBytes(), ata.toBytes()],
      readonlyUnsigned: [SystemProgram.programId.toBytes(), program.toBytes(), ataProgram.toBytes(), mint.toBytes(), token.toBytes()],
      blockhash: Keypair.generate().publicKey.toBytes(),
      instructions: [
        { program: program.toBytes(), accounts: [vault.toBytes(), user.publicKey.toBytes(), SystemProgram.programId.toBytes()], data: rent },
        { program: ataProgram.toBytes(), accounts: [user.publicKey.toBytes(), ata.toBytes(), vault.toBytes(), mint.toBytes(), SystemProgram.programId.toBytes(), token.toBytes()], data: Uint8Array.of(1) },
        { program: program.toBytes(), accounts: [vault.toBytes()], data: route },
      ],
      computeUnitLimit: 1_400_000,
      loadedAccountsDataSizeLimit: 8 * 1024 * 1024,
      priorityFeeLamports: 1_400,
    });
    const seen = await inspect(raw, payer.publicKey);
    expect(seen.vaults).toEqual([vault.toBase58()]);
    expect(seen.inits).toEqual([]);
    const [purse] = PublicKey.findProgramAddressSync([Buffer.from("purse"), vault.toBuffer()], program);
    const sweep = new Uint8Array(rent);
    new DataView(sweep.buffer).setBigUint64(748 + 32, 0n, true);
    const withSweep = compileV1({
      signers: [payer.publicKey.toBytes(), user.publicKey.toBytes()],
      writableUnsigned: [vault.toBytes(), ata.toBytes(), purse.toBytes()],
      readonlyUnsigned: [SystemProgram.programId.toBytes(), program.toBytes(), ataProgram.toBytes(), mint.toBytes(), token.toBytes()],
      blockhash: Keypair.generate().publicKey.toBytes(),
      instructions: [
        { program: program.toBytes(), accounts: [vault.toBytes(), vault.toBytes(), SystemProgram.programId.toBytes(), purse.toBytes()], data: sweep },
        { program: program.toBytes(), accounts: [vault.toBytes(), user.publicKey.toBytes(), SystemProgram.programId.toBytes()], data: rent },
        { program: ataProgram.toBytes(), accounts: [user.publicKey.toBytes(), ata.toBytes(), vault.toBytes(), mint.toBytes(), SystemProgram.programId.toBytes(), token.toBytes()], data: Uint8Array.of(1) },
        { program: program.toBytes(), accounts: [vault.toBytes()], data: route },
      ],
      computeUnitLimit: 1_400_000,
      loadedAccountsDataSizeLimit: 8 * 1024 * 1024,
      priorityFeeLamports: 1_400,
    });
    expect((await inspect(withSweep, payer.publicKey)).vaults).toEqual([vault.toBase58()]);
    const tokenSend = Uint8Array.from(route);
    tokenSend[747] = 1;
    const asSend = compileV1({
      signers: [payer.publicKey.toBytes(), user.publicKey.toBytes()],
      writableUnsigned: [vault.toBytes(), ata.toBytes()],
      readonlyUnsigned: [SystemProgram.programId.toBytes(), program.toBytes(), token.toBytes()],
      blockhash: Keypair.generate().publicKey.toBytes(),
      instructions: [
        { program: program.toBytes(), accounts: [vault.toBytes(), user.publicKey.toBytes(), SystemProgram.programId.toBytes()], data: rent },
        { program: program.toBytes(), accounts: [vault.toBytes(), ata.toBytes()], data: tokenSend },
      ],
      computeUnitLimit: 1_400_000,
      loadedAccountsDataSizeLimit: 512 * 1024,
    });
    const sent = await inspect(asSend, payer.publicKey);
    expect(sent.vaults).toEqual([vault.toBase58()]);
    const over = Uint8Array.from(rent);
    new DataView(over.buffer).setBigUint64(748 + 32, 20_000_001n, true);
    const tooMuch = compileV1({
      signers: [payer.publicKey.toBytes(), user.publicKey.toBytes()],
      writableUnsigned: [vault.toBytes(), ata.toBytes()],
      readonlyUnsigned: [SystemProgram.programId.toBytes(), program.toBytes(), ataProgram.toBytes(), mint.toBytes(), token.toBytes()],
      blockhash: Keypair.generate().publicKey.toBytes(),
      instructions: [
        { program: program.toBytes(), accounts: [vault.toBytes(), user.publicKey.toBytes(), SystemProgram.programId.toBytes()], data: over },
        { program: ataProgram.toBytes(), accounts: [user.publicKey.toBytes(), ata.toBytes(), vault.toBytes(), mint.toBytes(), SystemProgram.programId.toBytes(), token.toBytes()], data: Uint8Array.of(1) },
        { program: program.toBytes(), accounts: [vault.toBytes()], data: route },
      ],
      computeUnitLimit: 1_400_000,
      loadedAccountsDataSizeLimit: 8 * 1024 * 1024,
    });
    await expect(inspect(tooMuch, payer.publicKey)).rejects.toThrow(/rent withdrawn/);
    const stranger = Keypair.generate();
    const paidElsewhere = Uint8Array.from(rent);
    paidElsewhere.set(stranger.publicKey.toBytes(), 748);
    const wrongDest = compileV1({
      signers: [payer.publicKey.toBytes(), user.publicKey.toBytes()],
      writableUnsigned: [vault.toBytes(), ata.toBytes(), stranger.publicKey.toBytes()],
      readonlyUnsigned: [SystemProgram.programId.toBytes(), program.toBytes(), ataProgram.toBytes(), mint.toBytes(), token.toBytes()],
      blockhash: Keypair.generate().publicKey.toBytes(),
      instructions: [
        { program: program.toBytes(), accounts: [vault.toBytes(), stranger.publicKey.toBytes(), SystemProgram.programId.toBytes()], data: paidElsewhere },
        { program: ataProgram.toBytes(), accounts: [user.publicKey.toBytes(), ata.toBytes(), vault.toBytes(), mint.toBytes(), SystemProgram.programId.toBytes(), token.toBytes()], data: Uint8Array.of(1) },
        { program: program.toBytes(), accounts: [vault.toBytes()], data: route },
      ],
      computeUnitLimit: 1_400_000,
      loadedAccountsDataSizeLimit: 8 * 1024 * 1024,
    });
    await expect(inspect(wrongDest, payer.publicKey)).rejects.toThrow(/must pay the swap signer/);
  });

  it("co-signs a sweep of the signing key back to its vault and refuses any other destination", async () => {
    const user = Keypair.generate();
    const ata = Keypair.generate().publicKey;
    const token = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
    const raw = compileSignerSweep({
      feePayer: payer.publicKey.toBytes(),
      user: user.publicKey.toBytes(),
      vault: vault.toBytes(),
      blockhash: Keypair.generate().publicKey.toBytes(),
      lamports: 5_491_050n,
      emptyAtas: [{ address: ata.toBytes(), program: token.toBytes() }],
    });
    raw.set(new Uint8Array(64).fill(7), raw.length - 64);
    const owner = async (key: PublicKey) => key.equals(vault) ? VAULT_PROGRAM_ID : "11111111111111111111111111111111";
    const seen = await inspect(raw, payer.publicKey, program, undefined, undefined, owner);
    expect(seen.vaults).toEqual([vault.toBase58()]);
    expect(seen.inits).toEqual([]);
    const signed = signV1Untouched(raw, payer);
    expect(Buffer.from(signed.subarray(signed.length - 64))).toEqual(Buffer.from(new Uint8Array(64).fill(7)));
    expect(signed.subarray(signed.length - 128, signed.length - 64).some((byte) => byte !== 0)).toBe(true);
    const elsewhere = compileSignerSweep({
      feePayer: payer.publicKey.toBytes(),
      user: user.publicKey.toBytes(),
      vault: Keypair.generate().publicKey.toBytes(),
      blockhash: Keypair.generate().publicKey.toBytes(),
      lamports: 1n,
      emptyAtas: [],
    });
    await expect(inspect(elsewhere, payer.publicKey, program, undefined, undefined, owner)).rejects.toThrow(/return to the vault/);
    await expect(inspect(raw, payer.publicKey)).rejects.toThrow(/was not checked/);
  });

  it("opens a vault purse once and will not send the relayer's SOL anywhere else", async () => {
    const vault = Keypair.generate().publicKey;
    const [purse] = PublicKey.findProgramAddressSync([Buffer.from("purse"), vault.toBuffer()], program);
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
        keys: [{ pubkey: vault, isSigner: false, isWritable: true }],
        data: Buffer.from([1, 0]),
      }),
    );
    const seen = await inspect(bytesOf(open, payer), payer.publicKey);
    expect(seen.vaults).toEqual([vault.toBase58()]);
    seed.writeBigUInt64LE(329_600n, 4);
    const atRent = new Transaction().add(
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
        keys: [{ pubkey: vault, isSigner: false, isWritable: true }],
        data: Buffer.from([1, 0]),
      }),
    );
    expect((await inspect(bytesOf(atRent, payer), payer.publicKey)).vaults).toEqual([vault.toBase58()]);
    seed.writeBigUInt64LE(BigInt(PURSE_RENT) + 1n, 4);
    const tooMuch = new Transaction().add(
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
        keys: [{ pubkey: vault, isSigner: false, isWritable: true }],
        data: Buffer.from([1, 0]),
      }),
    );
    await expect(inspect(bytesOf(tooMuch, payer), payer.publicKey)).rejects.toThrow(/only the vault program/);
    const elsewhere = new Transaction().add(
      new TransactionInstruction({
        programId: SystemProgram.programId,
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
          { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true },
        ],
        data: seed,
      }),
      new TransactionInstruction({
        programId: program,
        keys: [{ pubkey: vault, isSigner: false, isWritable: true }],
        data: Buffer.from([1, 0]),
      }),
    );
    await expect(inspect(bytesOf(elsewhere, payer), payer.publicKey)).rejects.toThrow(/only the vault program/);
  });

  it("refuses an ML-DSA create on mainnet and refuses to sponsor its rent on Devnet", async () => {
    const created = signedMldsaInit();
    const sponsored = compileV1({
      signers: [payer.publicKey.toBytes()],
      writableUnsigned: [created.vault.toBytes()],
      readonlyUnsigned: [SystemProgram.programId.toBytes(), program.toBytes()],
      blockhash: Keypair.generate().publicKey.toBytes(),
      instructions: [{
        program: program.toBytes(),
        accounts: [payer.publicKey.toBytes(), created.vault.toBytes(), SystemProgram.programId.toBytes()],
        data: created.data,
      }],
      computeUnitLimit: 200_000,
      loadedAccountsDataSizeLimit: 512 * 1024,
    });
    await expect(inspect(sponsored, payer.publicKey)).rejects.toThrow(/not available/);
    await expect(inspect(sponsored, payer.publicKey, program, undefined, undefined, undefined, undefined, undefined, "devnet"))
      .rejects.toThrow(/must be paid by you|will not cover/i);
  });

  it("accepts a user-paid ML-DSA create on Devnet without sponsoring rent", async () => {
    const created = signedMldsaInit();
    const user = Keypair.generate();
    const raw = compileV1({
      signers: [payer.publicKey.toBytes(), user.publicKey.toBytes()],
      writableUnsigned: [created.vault.toBytes()],
      readonlyUnsigned: [SystemProgram.programId.toBytes(), program.toBytes()],
      blockhash: Keypair.generate().publicKey.toBytes(),
      instructions: [{
        program: program.toBytes(),
        accounts: [user.publicKey.toBytes(), created.vault.toBytes(), SystemProgram.programId.toBytes()],
        data: created.data,
      }],
      computeUnitLimit: 200_000,
      loadedAccountsDataSizeLimit: 512 * 1024,
    });
    const seen = await inspect(raw, payer.publicKey, program, undefined, undefined, undefined, undefined, undefined, "devnet");
    expect(seen.initLamports).toBe(0);
    expect(seen.vaults).toEqual([created.vault.toBase58()]);
    expect(MLDSA_RENT).toBe((128 + 24712) * 6960);
    expect(MAX_INIT_LAMPORTS).toBe(MAX_FALCON_INIT_LAMPORTS);
  });
});

void http;
