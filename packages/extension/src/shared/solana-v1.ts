// Solana v1 transactions (SIMD-0385). The first byte is 0x81 and the signatures
// sit at the tail with no length prefix. Compute limits live in the message
// config, not in ComputeBudget instructions. There are no address lookup tables.
// The packet limit is 4,096 bytes (SIMD-0296). @solana/web3.js 1.98 can read
// legacy and v0 only, so this is the encoder the wallet uses.

export const V1_PACKET = 4096;
/** Legacy packets at or under this used to stay legacy. Falcon spends no longer do: 200,000 CU is not enough. */
export const LEGACY_KEEP_UNDER = 1152;
/** Matches the relayer's signing cap. v1 treats an omitted limit as zero. */
export const V1_COMPUTE_UNITS = 1_400_000;
/** The vault program is about 152 KiB. 512 KiB leaves a page of headroom. */
export const V1_LOADED_DATA = 512 * 1024;

const V1_PREFIX = 0x81;
const MAX_ADDRESSES = 64;
const MAX_INSTRUCTIONS = 64;
const MAX_SIGNATURES = 12;

export interface CompiledAccounts {
  signers: Uint8Array[];
  writableUnsigned: Uint8Array[];
  readonlyUnsigned: Uint8Array[];
  blockhash: Uint8Array;
  instructions: { program: Uint8Array; accounts: Uint8Array[]; data: Uint8Array }[];
}

export interface V1Budget {
  computeUnitLimit: number;
  loadedAccountsDataSizeLimit: number;
  /** Total lamports, not micro-lamports per compute unit. Omit for zero. */
  priorityFeeLamports?: number;
  /** Heap frame, 32–256 KB and a multiple of 1024. Omit to keep the default heap. */
  heapSize?: number;
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function keyId(key: Uint8Array): string {
  let out = "";
  for (const byte of key) out += byte.toString(16).padStart(2, "0");
  return out;
}

function pushU16(out: number[], value: number) {
  out.push(value & 0xff, (value >>> 8) & 0xff);
}

function pushU32(out: number[], value: number) {
  out.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
}

/** v1 packet. Signatures are 64 zero bytes at the tail; the relayer fills the fee payer's. */
export function compileV1(tx: CompiledAccounts & V1Budget): Uint8Array {
  if (tx.blockhash.length !== 32) throw new Error("bad transaction header");
  if (tx.signers.length < 1 || tx.signers.length > MAX_SIGNATURES) throw new Error("bad transaction header");
  if (tx.instructions.length < 1 || tx.instructions.length > MAX_INSTRUCTIONS) throw new Error("too many instructions");
  const keys = [...tx.signers, ...tx.writableUnsigned, ...tx.readonlyUnsigned];
  if (keys.length < 1 || keys.length > MAX_ADDRESSES) throw new Error("too many addresses");
  const seen = new Set<string>();
  for (const key of keys) {
    if (key.length !== 32) throw new Error("bad transaction header");
    const id = keyId(key);
    if (seen.has(id)) throw new Error("duplicate address");
    seen.add(id);
  }
  const indexOf = (key: Uint8Array) => {
    const i = keys.findIndex((item) => same(item, key));
    if (i < 0) throw new Error("an instruction account was lost while compiling");
    return i;
  };

  // Bits 0–1 priority fee (u64, both bits), bit 2 compute units (u32), bit 3 loaded data (u32).
  let mask = 0;
  const config: number[] = [];
  if (tx.priorityFeeLamports) {
    if (!Number.isSafeInteger(tx.priorityFeeLamports) || tx.priorityFeeLamports < 0) throw new Error("bad priority fee");
    mask |= 0b11;
    let fee = BigInt(tx.priorityFeeLamports);
    for (let i = 0; i < 8; i++) {
      config.push(Number(fee & 0xffn));
      fee >>= 8n;
    }
  }
  if (!Number.isInteger(tx.computeUnitLimit) || tx.computeUnitLimit < 1 || tx.computeUnitLimit > 0xffffffff) {
    throw new Error("compute unit limit is not set");
  }
  mask |= 0b100;
  pushU32(config, tx.computeUnitLimit);
  if (!Number.isInteger(tx.loadedAccountsDataSizeLimit) || tx.loadedAccountsDataSizeLimit < 1 || tx.loadedAccountsDataSizeLimit > 0xffffffff) {
    throw new Error("loaded accounts data size is not set");
  }
  mask |= 0b1000;
  pushU32(config, tx.loadedAccountsDataSizeLimit);
  if (tx.heapSize != null) {
    if (tx.heapSize < 32 * 1024 || tx.heapSize > 256 * 1024 || tx.heapSize % 1024 !== 0) {
      throw new Error("heap size is not allowed");
    }
    mask |= 0b10000;
    pushU32(config, tx.heapSize);
  }

  const body: number[] = [V1_PREFIX, tx.signers.length, 0, tx.readonlyUnsigned.length];
  pushU32(body, mask);
  body.push(...tx.blockhash, tx.instructions.length, keys.length);
  for (const key of keys) body.push(...key);
  body.push(...config);
  for (const ix of tx.instructions) {
    if (ix.accounts.length > 255 || ix.data.length > 65535) throw new Error("instruction does not fit");
    body.push(indexOf(ix.program), ix.accounts.length);
    pushU16(body, ix.data.length);
  }
  for (const ix of tx.instructions) {
    for (const account of ix.accounts) body.push(indexOf(account));
    body.push(...ix.data);
  }
  const out = new Uint8Array(body.length + tx.signers.length * 64);
  out.set(body);
  if (out.length > V1_PACKET) throw new Error("this transaction is over the 4096-byte packet limit");
  return out;
}

/**
 * Always v1. A legacy packet that still has room would drop this budget, and the
 * runtime then allows 200,000 compute units. Verifying a Falcon signature uses
 * about 300,000, so that spend dies with ProgramFailedToComplete.
 */
export function compileFitting(tx: CompiledAccounts & V1Budget): Uint8Array {
  return compileV1(tx);
}
