// What a dapp transaction can become inside the hybrid vault, and the sentence
// shown when it cannot. Parsing only. Signing stays in the background.
import { COMPUTE_BUDGET_PROGRAM, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "./solana-net.js";
import { b58encode } from "./solana-vault.js";

export const WRAP_IX_LIMIT = 8;
export const WRAP_ACCOUNT_LIMIT = 32;

export interface ParsedAccount {
  key: Uint8Array;
  signer: boolean;
  writable: boolean;
}

export interface ParsedIx {
  program: Uint8Array;
  accounts: ParsedAccount[];
  data: Uint8Array;
}

export interface ParsedTx {
  version: "legacy" | "v0";
  feePayer: Uint8Array;
  signers: Uint8Array[];
  instructions: ParsedIx[];
  lookupTables: number;
}

export type DappPlan =
  | { kind: "sol"; dest: Uint8Array; lamports: bigint }
  | { kind: "spl"; program: Uint8Array; source: Uint8Array; dest: Uint8Array; amount: bigint }
  | { kind: "cpi"; instructions: ParsedIx[] };

export type DappRead = { ok: true; tx: ParsedTx; plan: DappPlan } | { ok: false; message: string };

const ALT = "This transaction uses an address lookup table. Aetherbase cannot wrap it: the vault has to name every account in the transaction, and a lookup table hides them. The app needs to send a transaction without lookup tables.";
const FEE = "This transaction's fee payer is not your vault. Aetherbase only wraps transactions that spend from the connected vault, then the relayer pays the network fee.";
const EXTRA = "This transaction needs a signature from another account besides your vault. Aetherbase cannot add that signature.";
const V1 = "This transaction uses the v1 packet format. Apps should send a standard legacy or v0 transaction; Aetherbase wraps that into the vault.";
const EMPTY = "This transaction has no instructions to run.";
const UNREADABLE = "This transaction could not be read.";
const SYSTEM_MIX = "This transaction debits the vault with the System program alongside other instructions. Solana will not debit a vault that holds data. A plain SOL send can be wrapped; this mix cannot.";

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function readCompact(bytes: Uint8Array, offset: number): { value: number; next: number } {
  let value = 0;
  let size = 0;
  let shift = 0;
  for (;;) {
    if (offset + size >= bytes.length || size > 2) throw new Error(UNREADABLE);
    const elem = bytes[offset + size];
    size += 1;
    value |= (elem & 0x7f) << shift;
    if ((elem & 0x80) === 0) return { value, next: offset + size };
    shift += 7;
  }
}

function u32(data: Uint8Array, offset: number): number {
  return new DataView(data.buffer, data.byteOffset + offset, 4).getUint32(0, true);
}

function u64(data: Uint8Array, offset: number): bigint {
  return new DataView(data.buffer, data.byteOffset + offset, 8).getBigUint64(0, true);
}

/** Legacy or v0 transaction. v1 and lookup tables come back as a reason, not a throw. */
export function parseDappTransaction(bytes: Uint8Array): { ok: true; tx: ParsedTx } | { ok: false; message: string } {
  try {
    if (!bytes.length) return { ok: false, message: UNREADABLE };
    if (bytes[0] === 0x81) return { ok: false, message: V1 };
    const sigs = bytes[0];
    if (sigs < 1 || sigs > 8) return { ok: false, message: UNREADABLE };
    let o = 1 + sigs * 64;
    if (o >= bytes.length) return { ok: false, message: UNREADABLE };
    const versioned = (bytes[o] & 0x80) !== 0;
    if (versioned) o += 1;
    const numRequired = bytes[o];
    const readonlySigned = bytes[o + 1];
    const readonlyUnsigned = bytes[o + 2];
    o += 3;
    const keyCount = readCompact(bytes, o);
    o = keyCount.next;
    if (numRequired < 1 || keyCount.value < numRequired || keyCount.value > 64) return { ok: false, message: UNREADABLE };
    const keys: Uint8Array[] = [];
    for (let i = 0; i < keyCount.value; i++) {
      if (o + 32 > bytes.length) return { ok: false, message: UNREADABLE };
      keys.push(bytes.slice(o, o + 32));
      o += 32;
    }
    if (o + 32 > bytes.length) return { ok: false, message: UNREADABLE };
    o += 32;
    const nIx = readCompact(bytes, o);
    o = nIx.next;
    const writableSigners = numRequired - readonlySigned;
    const flags = (index: number): { signer: boolean; writable: boolean } => {
      if (index < writableSigners) return { signer: true, writable: true };
      if (index < numRequired) return { signer: true, writable: false };
      if (index >= keys.length - readonlyUnsigned) return { signer: false, writable: false };
      return { signer: false, writable: true };
    };
    const instructions: ParsedIx[] = [];
    for (let i = 0; i < nIx.value; i++) {
      if (o >= bytes.length) return { ok: false, message: UNREADABLE };
      const program = keys[bytes[o]];
      if (!program) return { ok: false, message: UNREADABLE };
      o += 1;
      const nAcc = readCompact(bytes, o);
      o = nAcc.next;
      const accounts: ParsedAccount[] = [];
      for (let a = 0; a < nAcc.value; a++) {
        if (bytes[o] >= keys.length) return { ok: false, message: ALT };
        const key = keys[bytes[o]];
        if (!key) return { ok: false, message: UNREADABLE };
        accounts.push({ key, ...flags(bytes[o]) });
        o += 1;
      }
      const nData = readCompact(bytes, o);
      o = nData.next;
      if (o + nData.value > bytes.length) return { ok: false, message: UNREADABLE };
      instructions.push({ program, accounts, data: bytes.slice(o, o + nData.value) });
      o += nData.value;
    }
    let lookups = 0;
    if (versioned) {
      const nTables = readCompact(bytes, o);
      lookups = nTables.value;
      if (lookups > 0) return { ok: false, message: ALT };
    }
    return {
      ok: true,
      tx: { version: versioned ? "v0" : "legacy", feePayer: keys[0], signers: keys.slice(0, numRequired), instructions, lookupTables: lookups },
    };
  } catch (e) {
    return { ok: false, message: e instanceof Error && e.message.startsWith("This transaction") ? e.message : UNREADABLE };
  }
}

function isSystemTransfer(ix: ParsedIx, vault: Uint8Array): { dest: Uint8Array; lamports: bigint } | null {
  if (b58encode(ix.program) !== SYSTEM_PROGRAM || ix.data.length !== 12 || u32(ix.data, 0) !== 2) return null;
  if (ix.accounts.length < 2 || !same(ix.accounts[0].key, vault)) return null;
  return { dest: ix.accounts[1].key, lamports: u64(ix.data, 4) };
}

function isSplTransfer(ix: ParsedIx, vault: Uint8Array): { program: Uint8Array; source: Uint8Array; dest: Uint8Array; amount: bigint } | null {
  const program = b58encode(ix.program);
  if (program !== TOKEN_PROGRAM && program !== TOKEN_2022_PROGRAM) return null;
  if (ix.data[0] === 3 && ix.data.length === 9 && ix.accounts.length >= 3 && same(ix.accounts[2].key, vault)) {
    return { program: ix.program, source: ix.accounts[0].key, dest: ix.accounts[1].key, amount: u64(ix.data, 1) };
  }
  if (ix.data[0] === 12 && ix.data.length === 10 && ix.accounts.length >= 4 && same(ix.accounts[3].key, vault)) {
    return { program: ix.program, source: ix.accounts[0].key, dest: ix.accounts[2].key, amount: u64(ix.data, 1) };
  }
  return null;
}

/** Classify a dapp transaction against the connected vault. */
export function readDappTransaction(bytes: Uint8Array, vault: Uint8Array): DappRead {
  const parsed = parseDappTransaction(bytes);
  if (!parsed.ok) return parsed;
  const tx = parsed.tx;
  if (!same(tx.feePayer, vault)) return { ok: false, message: FEE };
  if (tx.signers.length !== 1 || !same(tx.signers[0], vault)) return { ok: false, message: EXTRA };
  const body = tx.instructions.filter((ix) => b58encode(ix.program) !== COMPUTE_BUDGET_PROGRAM);
  if (!body.length) return { ok: false, message: EMPTY };
  if (body.length > WRAP_IX_LIMIT) {
    return { ok: false, message: `This transaction has ${body.length} instructions. The vault can run at most ${WRAP_IX_LIMIT}.` };
  }
  for (const ix of body) {
    if (ix.accounts.length > WRAP_ACCOUNT_LIMIT) {
      return { ok: false, message: `One instruction uses ${ix.accounts.length} accounts. The vault allows at most ${WRAP_ACCOUNT_LIMIT} in each instruction.` };
    }
    if (ix.accounts.some((account) => account.signer && !same(account.key, vault))) return { ok: false, message: EXTRA };
  }
  if (body.length === 1) {
    const sol = isSystemTransfer(body[0], vault);
    if (sol) {
      if (sol.lamports <= 0n) return { ok: false, message: "This transaction sends no SOL." };
      return { ok: true, tx, plan: { kind: "sol", ...sol } };
    }
    const spl = isSplTransfer(body[0], vault);
    if (spl) {
      if (spl.amount <= 0n) return { ok: false, message: "This transaction sends no tokens." };
      return { ok: true, tx, plan: { kind: "spl", ...spl } };
    }
  }
  if (body.some((ix) => isSystemTransfer(ix, vault))) return { ok: false, message: SYSTEM_MIX };
  return { ok: true, tx, plan: { kind: "cpi", instructions: body } };
}

export function programsIn(plan: DappPlan): Uint8Array[] {
  if (plan.kind === "sol") return [];
  if (plan.kind === "spl") return [plan.program];
  const out: Uint8Array[] = [];
  for (const ix of plan.instructions) {
    if (!out.some((have) => same(have, ix.program))) out.push(ix.program);
  }
  return out;
}
