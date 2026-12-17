// Move an imported Ed25519 wallet into the vault. The imported key signs transfers.
// The relayer is the fee payer and, when a vault token account is missing, funds it.
// This module plans and compiles. It does not hold keys.
import { ATA_PROGRAM, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "./solana-net.js";
import { associatedTokenAddress, b58decode } from "./solana-vault.js";
import { V1_COMPUTE_UNITS, V1_LOADED_DATA, V1_PACKET, compileV1 } from "./solana-v1.js";

export interface ProtectToken {
  mint: Uint8Array;
  /** Token account the imported key owns. */
  source: Uint8Array;
  amount: bigint;
  decimals: number;
  program: Uint8Array;
  /** Create the vault's associated token account in this transaction. The relayer pays the rent. */
  createAta: boolean;
}

export interface ProtectBatch {
  tokens: ProtectToken[];
  /** Native lamports. Only the last batch carries SOL, and only when it is above zero. */
  lamports: bigint;
}

export interface ProtectOutcome {
  signatures: string[];
  /** The batch that failed, then the batches that did not run. */
  remaining: ProtectBatch[];
  error?: string;
  done: boolean;
}

const TOKEN_2022_LOADED = 8 * 1024 * 1024;

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function pushUnique(list: Uint8Array[], key: Uint8Array, skip: Uint8Array[]) {
  if (skip.some((item) => same(item, key))) return;
  if (list.some((item) => same(item, key))) return;
  list.push(key);
}

/** Instructions for one protect transaction, before they are packed. Exported for tests. */
export function protectInstructions(args: {
  feePayer: Uint8Array;
  user: Uint8Array;
  vault: Uint8Array;
  tokens: ProtectToken[];
  lamports: bigint;
}): { program: Uint8Array; accounts: Uint8Array[]; data: Uint8Array }[] {
  const tokens = args.tokens.filter((row) => row.amount > 0n);
  const lamports = args.lamports > 0n ? args.lamports : 0n;
  if (!tokens.length && lamports === 0n) throw new Error("nothing to move");
  const system = b58decode(SYSTEM_PROGRAM);
  const ataProgram = b58decode(ATA_PROGRAM);
  const instructions: { program: Uint8Array; accounts: Uint8Array[]; data: Uint8Array }[] = [];
  for (const token of tokens) {
    if (!Number.isInteger(token.decimals) || token.decimals < 0 || token.decimals > 18) throw new Error("bad protect");
    if (token.amount <= 0n) continue;
    const dest = associatedTokenAddress(args.vault, token.mint, token.program);
    if (same(dest, token.source) || same(token.source, args.user) || same(token.source, args.feePayer) || same(token.source, args.vault)) {
      throw new Error("bad protect");
    }
    if (token.createAta) {
      instructions.push({
        program: ataProgram,
        accounts: [args.feePayer, dest, args.vault, token.mint, system, token.program],
        data: Uint8Array.of(1),
      });
    }
    const data = new Uint8Array(10);
    data[0] = 12;
    new DataView(data.buffer).setBigUint64(1, token.amount, true);
    data[9] = token.decimals;
    instructions.push({
      program: token.program,
      accounts: [token.source, token.mint, dest, args.user],
      data,
    });
  }
  if (lamports > 0n) {
    const data = new Uint8Array(12);
    const view = new DataView(data.buffer);
    view.setUint32(0, 2, true);
    view.setBigUint64(4, lamports, true);
    instructions.push({ program: system, accounts: [args.user, args.vault], data });
  }
  return instructions;
}

/**
 * One v1 transaction. Signer 0 is the relayer. Signer 1 is the imported key.
 * The imported key is the transfer authority and the SOL source. It is not the fee payer.
 */
export function compileProtectTransaction(args: {
  feePayer: Uint8Array;
  user: Uint8Array;
  vault: Uint8Array;
  blockhash: Uint8Array;
  tokens: ProtectToken[];
  lamports: bigint;
  /** Omitted unless a caller needs a priority fee. The relayer caps it. */
  priorityFeeLamports?: number;
}): Uint8Array {
  if (args.feePayer.length !== 32 || args.user.length !== 32 || args.vault.length !== 32) throw new Error("bad protect");
  if (same(args.feePayer, args.user) || same(args.vault, args.user) || same(args.vault, args.feePayer)) throw new Error("bad protect");
  const instructions = protectInstructions(args);
  const skip = [args.feePayer, args.user];
  const writable: Uint8Array[] = [];
  const readonly: Uint8Array[] = [];
  const sol = args.lamports > 0n;
  if (sol) pushUnique(writable, args.vault, skip);
  else pushUnique(readonly, args.vault, skip);
  for (const ix of instructions) {
    const id = ix.program;
    const tokenProgram = same(id, b58decode(TOKEN_PROGRAM)) || same(id, b58decode(TOKEN_2022_PROGRAM));
    const ata = same(id, b58decode(ATA_PROGRAM));
    if (ata) {
      pushUnique(writable, ix.accounts[1], skip);
      pushUnique(readonly, ix.accounts[3], skip);
      pushUnique(readonly, ix.accounts[4], skip);
      pushUnique(readonly, ix.accounts[5], skip);
      pushUnique(readonly, id, skip);
    } else if (tokenProgram) {
      pushUnique(writable, ix.accounts[0], skip);
      pushUnique(readonly, ix.accounts[1], skip);
      pushUnique(writable, ix.accounts[2], skip);
      pushUnique(readonly, id, skip);
    } else {
      pushUnique(readonly, id, skip);
    }
  }
  const token2022 = b58decode(TOKEN_2022_PROGRAM);
  const loaded = args.tokens.some((token) => same(token.program, token2022)) ? TOKEN_2022_LOADED : V1_LOADED_DATA;
  const bytes = compileV1({
    signers: [args.feePayer, args.user],
    writableUnsigned: writable,
    readonlyUnsigned: readonly,
    blockhash: args.blockhash,
    instructions,
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: loaded,
    priorityFeeLamports: args.priorityFeeLamports,
  });
  if (bytes.length > V1_PACKET || bytes[1] !== 2) throw new Error("this transaction is over the 4096-byte packet limit");
  return bytes;
}

function fits(bytes: Uint8Array): boolean {
  return bytes.length <= V1_PACKET && bytes[1] === 2;
}

/**
 * Split so each transaction stays within the packet limit.
 * Zero balances are dropped. SOL rides on the last batch. A batch that cannot
 * also carry SOL gets a following batch that is only the SOL transfer.
 */
export function batchProtect(
  tokens: ProtectToken[],
  lamports: bigint,
  compile: (tokens: ProtectToken[], lamports: bigint) => Uint8Array,
): ProtectBatch[] {
  const moving = tokens.filter((row) => row.amount > 0n);
  const sol = lamports > 0n ? lamports : 0n;
  if (!moving.length && sol === 0n) return [];
  const ok = (chunk: ProtectToken[], amount: bigint) => {
    try { return fits(compile(chunk, amount)); }
    catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (/4096|too many|does not fit|over the|packet limit/.test(message)) return false;
      throw e;
    }
  };
  if (!moving.length) {
    if (!ok([], sol)) throw new Error("A transfer does not fit in one transaction.");
    return [{ tokens: [], lamports: sol }];
  }
  const batches: ProtectBatch[] = [];
  let rest = moving;
  while (rest.length) {
    let take = 0;
    let withSol = false;
    for (let n = Math.min(4, rest.length); n >= 1; n--) {
      const last = rest.length === n;
      if (last && sol > 0n && ok(rest.slice(0, n), sol)) { take = n; withSol = true; break; }
      if (ok(rest.slice(0, n), 0n)) { take = n; withSol = last && sol === 0n; break; }
    }
    if (!take) throw new Error("A transfer does not fit in one transaction.");
    const lastTokens = rest.length === take;
    batches.push({ tokens: rest.slice(0, take), lamports: withSol ? sol : 0n });
    rest = rest.slice(take);
    if (lastTokens && !withSol && sol > 0n) {
      if (!ok([], sol)) throw new Error("A transfer does not fit in one transaction.");
      batches.push({ tokens: [], lamports: sol });
    }
  }
  return batches;
}

/** True when the imported wallet has no SOL and no token amount above zero. */
export function nothingToMove(sol: string, tokens: { amount: string }[]): boolean {
  try {
    if (BigInt(sol || "0") > 0n) return false;
    return tokens.every((row) => BigInt(row.amount || "0") === 0n);
  } catch {
    return false;
  }
}

/** Run batches in order. A failure stops the rest and keeps the signatures that landed. */
export async function runProtectBatches(
  batches: ProtectBatch[],
  submit: (batch: ProtectBatch) => Promise<string>,
): Promise<ProtectOutcome> {
  const signatures: string[] = [];
  for (let i = 0; i < batches.length; i++) {
    try {
      signatures.push(await submit(batches[i]));
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      return { signatures, remaining: batches.slice(i), error, done: false };
    }
  }
  return { signatures, remaining: [], done: true };
}
