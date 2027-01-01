// The pre-sign preview must simulate the vault transaction the wallet will send, not the app's own.
import { describe, expect, it } from "vitest";
import { ed25519 } from "@noble/curves/ed25519";
import { parseDappTransaction, type ParsedTx } from "../src/shared/solana-dapp.js";
import { SOLANA_CLUSTERS, SOLANA_PROGRAM_ID, SYSTEM_PROGRAM, TOKEN_PROGRAM } from "../src/shared/solana-net.js";
import { previewWrapped, type PreviewCall } from "../src/shared/solana-preview-run.js";
import { compileLegacy, compileV0 } from "../src/shared/solana-tx.js";
import { b58decode, b58encode, findPursePda } from "../src/shared/solana-vault.js";

const k = (n: number) => ed25519.getPublicKey(new Uint8Array(32).fill(n));
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const system = b58decode(SYSTEM_PROGRAM);
const token = b58decode(TOKEN_PROGRAM);
const program = b58decode(SOLANA_PROGRAM_ID);
const usdc = b58decode(SOLANA_CLUSTERS["mainnet-beta"].usdc);
const [feePayer, vault, dest, ata, table] = [k(1), k(2), k(3), k(4), k(5)];
const purse = findPursePda(vault).address;
const id = { vault: b58encode(vault), purse: b58encode(purse), ata: b58encode(ata), usdc: b58encode(usdc) };
const blockhash = new Uint8Array(32).fill(9);
const SEED = 890_880n;

type Row = { lamports: number; owner: string; data: [string, string] } | null;
const sol = (lamports: number, owner = SYSTEM_PROGRAM): Row => ({ lamports, owner, data: ["", "base64"] });
function held(amount: bigint, owner = vault, mint = usdc): Row {
  const data = new Uint8Array(165);
  data.set(mint, 0);
  data.set(owner, 32);
  new DataView(data.buffer).setBigUint64(64, amount, true);
  return { lamports: 2_039_280, owner: TOKEN_PROGRAM, data: [b64(data), "base64"] };
}
function mint(decimals: number): Row {
  const data = new Uint8Array(82);
  data[44] = decimals;
  data[45] = 1;
  return { lamports: 1, owner: TOKEN_PROGRAM, data: [b64(data), "base64"] };
}
function transfer(lamports: bigint): Uint8Array {
  const data = new Uint8Array(12);
  data[0] = 2;
  new DataView(data.buffer).setBigUint64(4, lamports, true);
  return data;
}

const meta = (pubkey: Uint8Array, isWritable = true, isSigner = false) => ({ pubkey, isWritable, isSigner });
/** Falcon execute header (747) plus a vault SOL-transfer action (41). Length matches the on-chain layout. */
function vaultExecuteData(destKey: Uint8Array, lamports = 1_000_000n, nonce = 0): Uint8Array {
  const header = new Uint8Array(747);
  header[0] = 1;
  new DataView(header.buffer).setBigUint64(1, BigInt(nonce), true);
  const action = new Uint8Array(41);
  action[0] = 0;
  action.set(destKey, 1);
  new DataView(action.buffer).setBigUint64(33, lamports, true);
  const data = new Uint8Array(header.length + action.length);
  data.set(header);
  data.set(action, header.length);
  return data;
}
function wrap(extra: Uint8Array[] = [], opts: { seed?: boolean; lookup?: Uint8Array[]; nonce?: number } = {}): Uint8Array {
  return compileV0({
    payer: feePayer, blockhash,
    instructions: [
      ...(opts.seed ? [{ programId: system, keys: [meta(feePayer, true, true), meta(purse)], data: transfer(SEED) }] : []),
      { programId: program, keys: [meta(vault), meta(purse), ...extra.map((key) => meta(key))], data: vaultExecuteData(extra[0] ?? dest, 1_000_000n, opts.nonce ?? 0) },
    ],
    lookups: opts.lookup ? [{ key: table, addresses: opts.lookup }] : [],
  });
}

function appTx(ix: { program: Uint8Array; accounts: Uint8Array[]; data: Uint8Array }): ParsedTx {
  const read = parseDappTransaction(compileLegacy({
    signers: [vault], writableUnsigned: ix.accounts.filter((key) => b58encode(key) !== id.vault), readonlyUnsigned: [ix.program], blockhash, instructions: [ix],
  }));
  if (!read.ok) throw new Error(read.message);
  return read.tx;
}

/** A node whose accounts read `pre` before the run and `post` after it. */
function node(pre: Record<string, Row>, post: Record<string, Row>, opts: { err?: (bytes: string) => unknown; accounts?: Record<string, string>; down?: string } = {}) {
  const simulated: string[] = [];
  const asked: string[][] = [];
  const call: PreviewCall = async (method, params) => {
    if (method === opts.down) throw new Error("method is not allowed");
    if (method === "getMultipleAccounts") {
      asked.push(params[0] as string[]);
      return { value: (params[0] as string[]).map((address) => pre[address] ?? null) } as never;
    }
    if (method === "getAccountInfo") {
      const data = opts.accounts?.[params[0] as string];
      return { value: data ? { lamports: 1, owner: "", data: [data, "base64"] } : null } as never;
    }
    if (method !== "simulateTransaction") throw new Error(`unexpected ${method}`);
    simulated.push(params[0] as string);
    const err = opts.err?.(params[0] as string) ?? null;
    const watch = (params[1] as { accounts: { addresses: string[] } }).accounts.addresses;
    return { value: { err, unitsConsumed: 400_000, accounts: watch.map((address) => (address in post ? post[address] : pre[address]) ?? null), innerInstructions: [] } } as never;
  };
  return { call, simulated, asked };
}

const run = (wrapped: Uint8Array, call: PreviewCall, requested: ParsedTx[] = [], rebuild?: () => Promise<Uint8Array>) =>
  previewWrapped({ owner: id.vault, purse: id.purse, wrapped, requested, call, rebuild });

describe("pre-sign preview of a vault request", () => {
  it("simulates the wrapped transaction and counts vault and purse as one balance", async () => {
    // The sweep moves 5 SOL from the vault to its purse while 0.001 SOL leaves.
    const rpc = node(
      { [id.vault]: sol(5_023_858_880, SOLANA_PROGRAM_ID), [id.purse]: sol(1_000_000_000) },
      { [id.vault]: sol(23_858_880, SOLANA_PROGRAM_ID), [id.purse]: sol(5_999_000_000) },
    );
    const wrapped = wrap([dest]);
    const p = await run(wrapped, rpc.call, [appTx({ program: system, accounts: [vault, dest], data: transfer(1_000_000n) })]);
    expect(rpc.simulated).toEqual([b64(wrapped)]);
    expect(p.status).toBe("ok");
    expect(p.changes.map((c) => [c.mint, c.delta])).toEqual([["SOL", -1_000_000n]]);
    expect(p.warnings).toEqual([]);
    expect(p.feeLamports).toBe(0n);
    expect(p.feeText).toBe("Paid by the relayer");
  });

  it("does not show the relayer's purse top-up as money received", async () => {
    const rpc = node({ [id.vault]: sol(30_000_000, SOLANA_PROGRAM_ID) }, { [id.purse]: sol(Number(SEED)) });
    const p = await run(wrap([], { seed: true }), rpc.call);
    expect(p.status).toBe("ok");
    expect(p.changes).toEqual([]);
  });

  it("finds a token account the request opens through a lookup table", async () => {
    const list = new Uint8Array(56 + 32);
    list.set(ata, 56);
    const wrapped = wrap([ata], { lookup: [ata] });
    expect(parseDappTransaction(wrapped).ok).toBe(false);
    const rpc = node(
      { [id.vault]: sol(30_000_000, SOLANA_PROGRAM_ID), [id.purse]: sol(1_000_000_000), [id.usdc]: mint(6) },
      { [id.ata]: held(2_500_000n), [id.purse]: sol(990_000_000) },
      { accounts: { [b58encode(table)]: b64(list) } },
    );
    const p = await run(wrapped, rpc.call);
    expect(p.status).toBe("ok");
    expect(p.changes.map((c) => [c.direction, c.text])).toEqual([["out", "0.01 SOL"], ["in", "2.5 USDC"]]);
  });

  it("ignores token accounts that belong to somebody else", async () => {
    const rpc = node(
      { [id.vault]: sol(30_000_000, SOLANA_PROGRAM_ID), [id.ata]: held(0n, dest), [id.usdc]: mint(6) },
      { [id.ata]: held(9_000_000n, dest) },
    );
    expect((await run(wrap([ata]), rpc.call)).changes).toEqual([]);
  });

  it("signs again once when the held signature has expired", async () => {
    const old = wrap([dest]);
    const fresh = wrap([dest], { nonce: 1 });
    const expired = { InstructionError: [0, { Custom: 4 }] };
    const pre = { [id.vault]: sol(30_000_000, SOLANA_PROGRAM_ID), [id.purse]: sol(1_000_000_000) };
    const rpc = node(pre, { [id.purse]: sol(999_000_000) }, { err: (tx) => tx === b64(old) ? expired : null });
    const p = await run(old, rpc.call, [], async () => fresh);
    expect(rpc.simulated).toEqual([b64(old), b64(fresh)]);
    expect(p.status).toBe("ok");
    expect(p.changes[0].delta).toBe(-1_000_000n);

    const stuck = node(pre, {}, { err: () => expired });
    const q = await run(old, stuck.call, [], async () => fresh);
    expect(stuck.simulated).toHaveLength(2);
    expect(q.status).toBe("reverted");
    expect(q.needsAck).toBe(true);
  });

  it("keeps the warnings from the app's request when the node cannot answer", async () => {
    const approve = new Uint8Array(9);
    approve[0] = 4;
    approve.fill(255, 1);
    const requested = [appTx({ program: token, accounts: [ata, dest, vault], data: approve })];
    for (const down of ["getMultipleAccounts", "simulateTransaction"]) {
      const rpc = node({ [id.vault]: sol(30_000_000, SOLANA_PROGRAM_ID) }, {}, { down });
      const p = await run(wrap([ata]), rpc.call, requested);
      expect(p.status).toBe("unavailable");
      expect(p.needsAck).toBe(true);
      expect(p.warnings.some((w) => w.text.includes(b58encode(dest)))).toBe(true);
    }
  });

  it("does not guess an amount when the token's decimals cannot be read", async () => {
    const other = k(8);
    const rpc = node({ [id.vault]: sol(30_000_000, SOLANA_PROGRAM_ID), [id.ata]: held(5n, vault, other) }, { [id.ata]: held(0n, vault, other) });
    let reads = 0;
    const p = await run(wrap([ata]), async (method, params) => {
      if (method === "getMultipleAccounts" && ++reads === 2) throw new Error("timeout");
      return rpc.call(method, params);
    });
    expect(p.status).toBe("unavailable");
    expect(p.changes).toEqual([]);
  });
});
