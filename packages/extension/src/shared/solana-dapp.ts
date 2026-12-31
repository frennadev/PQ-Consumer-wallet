// What a dapp transaction can become inside the hybrid vault, and the sentence
// shown when it cannot. Parsing only. Signing stays in the background.
import { parseV2 } from "@pq-vault/kit";
import { ATA_PROGRAM, COMPUTE_BUDGET_PROGRAM, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "./solana-net.js";
import { associatedTokenAddress, b58decode, b58encode } from "./solana-vault.js";

/** What a connected Solana account must list. Jupiter will not call a wallet whose account omits these. */
export const SOLANA_ACCOUNT_FEATURES = Object.freeze([
  "solana:signAndSendTransaction",
  "solana:signTransaction",
  "solana:signMessage",
]);

/** Legacy, version 0, and version 1. Jupiter and Raydium build version 1 packets. */
export const SOLANA_TX_VERSIONS = Object.freeze(["legacy", 0, 1] as const);

export const WRAP_IX_LIMIT = 8;
export const WRAP_ACCOUNT_LIMIT = 64;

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
  version: "legacy" | "v0" | "v2";
  feePayer: Uint8Array;
  signers: Uint8Array[];
  instructions: ParsedIx[];
  /** Full account list, static keys then lookup-table loads, in message order. */
  keys: Uint8Array[];
  lookupTables: number;
  /** Recent blockhash or durable nonce. Missing only on hand-built test objects. */
  blockhash?: Uint8Array;
}

export type DappPlan =
  | { kind: "sol"; dest: Uint8Array; lamports: bigint }
  | { kind: "spl"; program: Uint8Array; source: Uint8Array; dest: Uint8Array; amount: bigint }
  | { kind: "cpi"; instructions: ParsedIx[] };

export interface LookupRef { key: Uint8Array; writable: number[]; readonly: number[] }
export type DappRead = { ok: true; tx: ParsedTx; plan: DappPlan } | { ok: false; message: string; lookupKeys?: Uint8Array[] };

const ALT = "This transaction uses an address lookup table that could not be loaded. The accounts in that table have to be named in the vault transaction.";
const FEE = "This transaction's fee payer is not your vault. Aetherbase only wraps transactions that spend from the connected vault, then the relayer pays the network fee.";
const EXTRA = "This transaction needs a signature from another account besides your vault. Aetherbase cannot add that signature.";
const V1 = "This version 1 transaction could not be read.";
const EMPTY = "This transaction has no instructions to run.";
const UNREADABLE = "This transaction could not be read.";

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

/** Version 1 packet (SIMD-0385). No lookup tables; the accounts are all listed. */
function parseV1Dapp(bytes: Uint8Array): { ok: true; tx: ParsedTx } | { ok: false; message: string } {
  try {
    if (bytes[0] !== 0x81 || bytes.length < 42) return { ok: false, message: V1 };
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const numRequired = bytes[1];
    const readonlySigned = bytes[2];
    const readonlyUnsigned = bytes[3];
    const mask = view.getUint32(4, true);
    const feeBits = mask & 0b11;
    if ((mask & ~0b11111) !== 0 || (feeBits !== 0 && feeBits !== 0b11)) return { ok: false, message: V1 };
    const nIx = bytes[40];
    const keyCount = bytes[41];
    if (numRequired < 1 || numRequired > 12 || keyCount < numRequired || keyCount > 64) return { ok: false, message: V1 };
    if (readonlySigned > numRequired || readonlyUnsigned > keyCount - numRequired) return { ok: false, message: V1 };
    let o = 42;
    const keys: Uint8Array[] = [];
    for (let i = 0; i < keyCount; i++) {
      if (o + 32 > bytes.length) return { ok: false, message: V1 };
      keys.push(bytes.slice(o, o + 32));
      o += 32;
    }
    if (feeBits === 0b11) o += 8;
    if (mask & 0b100) o += 4;
    if (mask & 0b1000) o += 4;
    if (mask & 0b10000) o += 4;
    if (o + nIx * 4 > bytes.length) return { ok: false, message: V1 };
    const headers: { program: number; accounts: number; dataLen: number }[] = [];
    for (let i = 0; i < nIx; i++) {
      headers.push({ program: bytes[o], accounts: bytes[o + 1], dataLen: view.getUint16(o + 2, true) });
      o += 4;
    }
    const writableSigners = numRequired - readonlySigned;
    const meta = (index: number): { signer: boolean; writable: boolean } => {
      if (index < writableSigners) return { signer: true, writable: true };
      if (index < numRequired) return { signer: true, writable: false };
      if (index >= keys.length - readonlyUnsigned) return { signer: false, writable: false };
      return { signer: false, writable: true };
    };
    const instructions: ParsedIx[] = [];
    for (const header of headers) {
      const program = keys[header.program];
      if (!program) return { ok: false, message: V1 };
      const accounts: ParsedAccount[] = [];
      for (let i = 0; i < header.accounts; i++) {
        const index = bytes[o++];
        const key = keys[index];
        if (!key) return { ok: false, message: V1 };
        accounts.push({ key, ...meta(index) });
      }
      if (o + header.dataLen > bytes.length) return { ok: false, message: V1 };
      instructions.push({ program, accounts, data: bytes.slice(o, o + header.dataLen) });
      o += header.dataLen;
    }
    if (o + numRequired * 64 !== bytes.length) return { ok: false, message: V1 };
    return {
      ok: true,
      tx: { version: "v0", feePayer: keys[0], signers: keys.slice(0, numRequired), instructions, keys, lookupTables: 0, blockhash: bytes.slice(8, 40) },
    };
  } catch {
    return { ok: false, message: V1 };
  }
}

const V2 = "This version 2 transaction could not be read.";

function parseV2Dapp(bytes: Uint8Array): { ok: true; tx: ParsedTx } | { ok: false; message: string } {
  try {
    const parsed = parseV2(bytes);
    const keys = parsed.addresses.map((key) => Uint8Array.from(key));
    const numRequired = parsed.numRequiredSignatures;
    const writableSigners = numRequired - parsed.numReadonlySigned;
    const meta = (index: number): { signer: boolean; writable: boolean } => {
      if (index < writableSigners) return { signer: true, writable: true };
      if (index < numRequired) return { signer: true, writable: false };
      if (index >= keys.length - parsed.numReadonlyUnsigned) return { signer: false, writable: false };
      return { signer: false, writable: true };
    };
    const instructions: ParsedIx[] = [];
    for (const ix of parsed.instructions) {
      const program = keys[ix.program];
      if (!program) return { ok: false, message: V2 };
      const accounts: ParsedAccount[] = [];
      for (const index of ix.accounts) {
        const key = keys[index];
        if (!key) return { ok: false, message: V2 };
        accounts.push({ key, ...meta(index) });
      }
      instructions.push({ program, accounts, data: Uint8Array.from(ix.data) });
    }
    return {
      ok: true,
      tx: {
        version: "v2",
        feePayer: keys[0]!,
        signers: keys.slice(0, numRequired),
        instructions,
        keys,
        lookupTables: 0,
        blockhash: Uint8Array.from(parsed.blockhash),
      },
    };
  } catch {
    return { ok: false, message: V2 };
  }
}

export interface ParseDappOptions {
  /**
   * Layerswap returns Solana deposits with a signature count of 0 and no
   * signature slots. The dApp-signing path still requires at least one slot.
   */
  allowUnsigned?: boolean;
}

/** Legacy, v0, v1, or v2 transaction. Pass the loaded lookup tables, in message order, to name those accounts. */
export function parseDappTransaction(bytes: Uint8Array, tables?: Uint8Array[][], options?: ParseDappOptions): { ok: true; tx: ParsedTx } | { ok: false; message: string; lookupKeys?: Uint8Array[] } {
  try {
    if (!bytes.length) return { ok: false, message: UNREADABLE };
    if (bytes[0] === 0x82) return parseV2Dapp(bytes);
    if (bytes[0] === 0x81) return parseV1Dapp(bytes);
    const sigs = bytes[0];
    const minSigs = options?.allowUnsigned ? 0 : 1;
    if (sigs < minSigs || sigs > 8) return { ok: false, message: UNREADABLE };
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
    const blockhash = bytes.slice(o, o + 32);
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
    const rawIx: { program: number; accounts: number[]; data: Uint8Array }[] = [];
    for (let i = 0; i < nIx.value; i++) {
      if (o >= bytes.length) return { ok: false, message: UNREADABLE };
      const program = bytes[o];
      o += 1;
      const nAcc = readCompact(bytes, o);
      o = nAcc.next;
      const accounts: number[] = [];
      for (let a = 0; a < nAcc.value; a++) {
        if (o >= bytes.length) return { ok: false, message: UNREADABLE };
        accounts.push(bytes[o]);
        o += 1;
      }
      const nData = readCompact(bytes, o);
      o = nData.next;
      if (o + nData.value > bytes.length) return { ok: false, message: UNREADABLE };
      rawIx.push({ program, accounts, data: bytes.slice(o, o + nData.value) });
      o += nData.value;
    }
    const lookups: LookupRef[] = [];
    if (versioned && o < bytes.length) {
      const nTables = readCompact(bytes, o);
      o = nTables.next;
      for (let t = 0; t < nTables.value; t++) {
        if (o + 32 > bytes.length) return { ok: false, message: tables ? UNREADABLE : ALT };
        const key = bytes.slice(o, o + 32);
        o += 32;
        const nWritable = readCompact(bytes, o);
        o = nWritable.next;
        const writable: number[] = [];
        for (let i = 0; i < nWritable.value; i++) {
          if (o >= bytes.length) return { ok: false, message: tables ? UNREADABLE : ALT, lookupKeys: [key] };
          writable.push(bytes[o]);
          o += 1;
        }
        const nReadonly = readCompact(bytes, o);
        o = nReadonly.next;
        const readonly: number[] = [];
        for (let i = 0; i < nReadonly.value; i++) {
          if (o >= bytes.length) return { ok: false, message: tables ? UNREADABLE : ALT, lookupKeys: [key] };
          readonly.push(bytes[o]);
          o += 1;
        }
        lookups.push({ key, writable, readonly });
      }
    }
    const staticLen = keys.length;
    const loadedWritable: Uint8Array[] = [];
    const loadedReadonly: Uint8Array[] = [];
    if (lookups.length) {
      if (!tables || tables.length !== lookups.length) {
        return { ok: false, message: ALT, lookupKeys: lookups.map((row) => row.key) };
      }
      for (let t = 0; t < lookups.length; t++) {
        const addrs = tables[t] ?? [];
        for (const index of lookups[t].writable) {
          const key = addrs[index];
          if (!key || key.length !== 32) return { ok: false, message: ALT };
          loadedWritable.push(key);
        }
      }
      for (let t = 0; t < lookups.length; t++) {
        const addrs = tables[t] ?? [];
        for (const index of lookups[t].readonly) {
          const key = addrs[index];
          if (!key || key.length !== 32) return { ok: false, message: ALT };
          loadedReadonly.push(key);
        }
      }
    }
    const full = [...keys, ...loadedWritable, ...loadedReadonly];
    const writableEnd = staticLen + loadedWritable.length;
    const meta = (index: number): { signer: boolean; writable: boolean } => {
      if (index < staticLen) return flags(index);
      if (index < writableEnd) return { signer: false, writable: true };
      return { signer: false, writable: false };
    };
    const instructions: ParsedIx[] = [];
    for (const ix of rawIx) {
      const program = full[ix.program];
      if (!program) return { ok: false, message: lookups.length ? ALT : UNREADABLE };
      const accounts: ParsedAccount[] = [];
      for (const index of ix.accounts) {
        const key = full[index];
        if (!key) return { ok: false, message: lookups.length && !tables ? ALT : UNREADABLE };
        accounts.push({ key, ...meta(index) });
      }
      instructions.push({ program, accounts, data: ix.data });
    }
    if (lookups.length && !tables) return { ok: false, message: ALT, lookupKeys: lookups.map((row) => row.key) };
    return {
      ok: true,
      tx: { version: versioned ? "v0" : "legacy", feePayer: keys[0], signers: keys.slice(0, numRequired), instructions, keys: full, lookupTables: lookups.length, blockhash },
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

/**
 * The vault has to sign. A foreign fee payer (Jupiter's) is dropped: the relayer
 * pays the fee instead, and that key is not left as a signer, so it cannot spend.
 * Any other signer is refused.
 */
function acceptSigners(tx: ParsedTx, vault: Uint8Array, body: ParsedIx[]): string | null {
  if (!tx.signers.some((key) => same(key, vault))) return FEE;
  const foreignPayer = !same(tx.feePayer, vault);
  for (const signer of tx.signers) {
    if (same(signer, vault)) continue;
    if (foreignPayer && same(signer, tx.feePayer)) continue;
    return EXTRA;
  }
  for (const ix of body) {
    for (const account of ix.accounts) {
      if (!account.signer) continue;
      if (same(account.key, vault)) continue;
      if (foreignPayer && same(account.key, tx.feePayer)) {
        account.signer = false;
        continue;
      }
      return EXTRA;
    }
  }
  return null;
}

function isProgram(account: ParsedAccount | undefined, id: string): boolean {
  return !!account && b58encode(account.key) === id;
}

function isTokenProgramAccount(account: ParsedAccount | undefined): boolean {
  return isProgram(account, TOKEN_PROGRAM) || isProgram(account, TOKEN_2022_PROGRAM);
}

/**
 * Associated Token create, at any offset in an outer account list:
 * payer, new account, owner, mint, System program, token program.
 * The payer funds the account. The owner stays the vault.
 */
function ataLayout(ix: ParsedIx, vault: Uint8Array): { payers: Set<number>; owners: Set<number> } {
  const payers = new Set<number>();
  const owners = new Set<number>();
  for (let i = 0; i + 5 < ix.accounts.length; i++) {
    if (!isProgram(ix.accounts[i + 4], SYSTEM_PROGRAM) || !isTokenProgramAccount(ix.accounts[i + 5])) continue;
    owners.add(i + 2);
    const payer = ix.accounts[i];
    if (payer && same(payer.key, vault) && payer.writable && payer.signer) payers.add(i);
  }
  return { payers, owners };
}

/**
 * Accounts this instruction uses to fund lamports. Direct System and ATA
 * calls use account 0. A token close pays rent to account 1. A nested call
 * hands the outer instruction's own accounts to System or ATA: a writable
 * signer followed by a writable destination, with the System program beside
 * that pair or with an earlier copy of the vault left as the owner.
 */
export function lamportSourceIndexes(ix: ParsedIx, vault: Uint8Array): number[] {
  const program = b58encode(ix.program);
  const sources = new Set<number>();
  const isVault = (index: number) => {
    const account = ix.accounts[index];
    return !!account && same(account.key, vault);
  };
  if (program === SYSTEM_PROGRAM) {
    if (isVault(0)) sources.add(0);
    return [...sources];
  }
  if (program === ATA_PROGRAM) {
    if (isVault(0)) sources.add(0);
    return [...sources];
  }
  if (program === TOKEN_PROGRAM || program === TOKEN_2022_PROGRAM) {
    if (ix.data[0] === 9 && isVault(1)) sources.add(1);
    return [...sources];
  }
  const layout = ataLayout(ix, vault);
  for (const index of layout.payers) sources.add(index);
  const hasSystem = ix.accounts.some((account) => isProgram(account, SYSTEM_PROGRAM));
  if (!hasSystem) return [...sources];
  const vaultIndexes: number[] = [];
  ix.accounts.forEach((account, index) => { if (same(account.key, vault)) vaultIndexes.push(index); });
  for (let i = 0; i + 1 < ix.accounts.length; i++) {
    if (layout.owners.has(i) || sources.has(i)) continue;
    const from = ix.accounts[i];
    const to = ix.accounts[i + 1];
    if (!from.writable || !from.signer || !same(from.key, vault)) continue;
    if (!to.writable || same(to.key, vault)) continue;
    const systemNear = ix.accounts.slice(i + 1, i + 6).some((account) => isProgram(account, SYSTEM_PROGRAM));
    const earlierVault = vaultIndexes.some((at) => at < i);
    if (systemNear || earlierVault) sources.add(i);
  }
  return [...sources];
}

/**
 * Associated-token accounts a route already names. Created beforehand, owned
 * by the vault, so the router's own create finds them and does not pay rent
 * from the vault. The payer is rewritten to the purse by `payWithPurse`.
 */
export function routeAtaOpens(instructions: ParsedIx[], vault: Uint8Array): ParsedIx[] {
  const opens: ParsedIx[] = [];
  const seen = new Set<string>();
  const programs = [b58decode(TOKEN_PROGRAM), b58decode(TOKEN_2022_PROGRAM)];
  for (const ix of instructions) {
    if (b58encode(ix.program) === ATA_PROGRAM) continue;
    const present = new Set(ix.accounts.map((account) => b58encode(account.key)));
    for (const account of ix.accounts) {
      for (const program of programs) {
        const ata = associatedTokenAddress(vault, account.key, program);
        const id = b58encode(ata);
        if (!present.has(id) || seen.has(id)) continue;
        seen.add(id);
        opens.push({
          program: b58decode(ATA_PROGRAM),
          data: Uint8Array.of(1),
          accounts: [
            { key: vault, signer: true, writable: true },
            { key: ata, signer: false, writable: true },
            { key: vault, signer: false, writable: false },
            { key: account.key, signer: false, writable: false },
            { key: b58decode(SYSTEM_PROGRAM), signer: false, writable: false },
            { key: program, signer: false, writable: false },
          ],
        });
      }
    }
  }
  return opens;
}

/**
 * The purse pays SOL. The vault stays the token owner and the user authority.
 * Funding slots are replaced at any depth: a top-level System or ATA payer,
 * and the outer account an inner program passes down to those programs.
 */
export function payWithPurse(instructions: ParsedIx[], vault: Uint8Array, purse: Uint8Array): ParsedIx[] {
  return instructions.map((ix) => {
    const sources = new Set(lamportSourceIndexes(ix, vault));
    const close = (b58encode(ix.program) === TOKEN_PROGRAM || b58encode(ix.program) === TOKEN_2022_PROGRAM) && ix.data[0] === 9;
    const accounts = ix.accounts.map((account, index) => {
      if (!sources.has(index)) return account;
      if (close) return { key: purse, signer: false, writable: true };
      return { key: purse, signer: true, writable: true };
    });
    return { ...ix, accounts };
  });
}

/** Classify a dapp transaction against the connected vault. */
export function readDappTransaction(bytes: Uint8Array, vault: Uint8Array, tables?: Uint8Array[][]): DappRead {
  const parsed = parseDappTransaction(bytes, tables);
  if (!parsed.ok) return parsed;
  const tx = parsed.tx;
  const body = tx.instructions.filter((ix) => b58encode(ix.program) !== COMPUTE_BUDGET_PROGRAM);
  if (!body.length) return { ok: false, message: EMPTY };
  const refused = acceptSigners(tx, vault, body);
  if (refused) return { ok: false, message: refused };
  if (body.length > WRAP_IX_LIMIT) {
    return { ok: false, message: `This transaction has ${body.length} instructions. The vault can run at most ${WRAP_IX_LIMIT}.` };
  }
  for (const ix of body) {
    if (ix.accounts.length > WRAP_ACCOUNT_LIMIT) {
      return { ok: false, message: `One instruction uses ${ix.accounts.length} accounts. The vault allows at most ${WRAP_ACCOUNT_LIMIT} in each instruction.` };
    }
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

function signatureCount(bytes: Uint8Array): { count: number; offset: number } | null {
  let count = 0;
  let shift = 0;
  for (let i = 0; i < bytes.length && i < 3; i++) {
    const byte = bytes[i];
    count |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { count, offset: i + 1 };
    shift += 7;
  }
  return null;
}

/**
 * Raydium's v1 packet (SIMD-0385, first byte 0x81). The message is the prefix
 * and the signatures sit at the tail, `count` of them, with no length prefix.
 */
function v1Tail(bytes: Uint8Array): { count: number; at: number } | null {
  if (bytes[0] !== 0x81 || bytes.length < 42) return null;
  const count = bytes[1];
  if (count < 1 || count > 12) return null;
  const at = bytes.length - count * 64;
  if (at < 42) return null;
  return { count, at };
}

function hexOf(bytes: Uint8Array, from: number, to: number): string {
  let hex = "";
  for (let i = from; i < to; i++) hex += bytes[i].toString(16).padStart(2, "0");
  return hex;
}

/** The message a page built. Legacy packets put it after the signatures; v1 puts the signatures after it. */
export function transactionMessage(bytes: Uint8Array): string {
  const v1 = v1Tail(bytes);
  if (v1) return hexOf(bytes, 0, v1.at);
  const head = signatureCount(bytes);
  if (!head || head.offset + head.count * 64 > bytes.length) return "";
  return hexOf(bytes, head.offset + head.count * 64, bytes.length);
}

/** Put a 64-byte signature in the fee-payer slot so the page can read one for its own account. */
export function stampFirstSignature(bytes: Uint8Array, signature: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes);
  const v1 = v1Tail(out);
  if (v1) {
    if (signature.length === 64) out.set(signature, v1.at);
    return out;
  }
  const head = signatureCount(out);
  if (!head || head.count < 1 || signature.length !== 64 || head.offset + 64 > out.length) return out;
  out.set(signature, head.offset);
  return out;
}

/**
 * A page that sends the transaction itself rejects a vault wrap, because that
 * is not the transaction it built. When it then simulates or sends its own
 * bytes, answer with the signature of the wrap that already landed.
 */
export function rpcStandIn(text: string, pending: { message: string; signature: string }[], loose = false): string | null {
  if (!pending.length) return null;
  let body: { id?: unknown; method?: string; params?: unknown[] };
  try { body = JSON.parse(text) as { id?: unknown; method?: string; params?: unknown[] }; }
  catch { return null; }
  if (body.method !== "sendTransaction" && body.method !== "simulateTransaction") return null;
  const raw = typeof body.params?.[0] === "string" ? body.params[0] : "";
  let hit = loose ? pending[pending.length - 1] : undefined;
  if (raw) {
    let bytes: Uint8Array | null = null;
    try { bytes = Uint8Array.from(atob(raw), (ch) => ch.charCodeAt(0)); }
    catch { bytes = null; }
    if (bytes) {
      const message = transactionMessage(bytes);
      const matched = pending.find((row) => row.message && row.message === message);
      if (matched) hit = matched;
      else if (!loose) hit = undefined;
    }
  }
  if (!hit) return null;
  const result = body.method === "sendTransaction"
    ? hit.signature
    : { context: { slot: 0 }, value: { err: null, logs: [] } };
  return JSON.stringify({ jsonrpc: "2.0", id: body.id ?? null, result });
}

/**
 * Raydium's swap page POSTs here with axios, which uses XMLHttpRequest, after
 * the wallet returns. The live call is `https://service-v1.raydium.io/check-tx`
 * with no query string. A vault wrap is not the bytes they built, and the swap
 * has already landed, so the page is told the check passed.
 */
export function raydiumCheckPass(url: string, pending: number): string | null {
  if (!pending) return null;
  try {
    const parsed = new URL(url, "https://raydium.io");
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.replace(/\/+$/, "");
    if (host !== "service-v1.raydium.io" || !path.endsWith("/check-tx")) return null;
  } catch {
    return null;
  }
  return JSON.stringify({ id: "", success: true });
}
