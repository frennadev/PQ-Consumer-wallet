// Versioned (v0) transaction compiler. Byte layout matches @solana/web3.js
// MessageV0 so a relayer can deserialize it. Address lookup tables shrink the
// account keys; they do not shrink instruction data. The packet limit is 1232.
import { b58encode } from "./solana-vault.js";

export const PACKET_DATA_SIZE = 1232;
const LOOKUP_TABLE_META_SIZE = 56;

export interface TxAccount { pubkey: Uint8Array; isSigner: boolean; isWritable: boolean }
export interface TxInstruction { programId: Uint8Array; keys: TxAccount[]; data: Uint8Array }
export interface AddressLookup { key: Uint8Array; addresses: Uint8Array[] }

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function id(bytes: Uint8Array): string {
  return b58encode(bytes);
}

function compact(n: number): number[] {
  const out: number[] = [];
  let rem = n;
  for (;;) {
    let elem = rem & 0x7f;
    rem >>= 7;
    if (rem === 0) { out.push(elem); break; }
    out.push(elem | 0x80);
  }
  return out;
}

interface KeyMeta { isSigner: boolean; isWritable: boolean; isInvoked: boolean }

/** Addresses stored in a lookup-table account, starting at byte 56. */
export function lookupAddresses(data: Uint8Array): Uint8Array[] {
  if (data.length < LOOKUP_TABLE_META_SIZE || (data.length - LOOKUP_TABLE_META_SIZE) % 32 !== 0) {
    throw new Error("address lookup table is not valid");
  }
  const out: Uint8Array[] = [];
  for (let i = LOOKUP_TABLE_META_SIZE; i < data.length; i += 32) out.push(data.slice(i, i + 32));
  return out;
}

export function compileV0(args: {
  payer: Uint8Array;
  blockhash: Uint8Array;
  instructions: TxInstruction[];
  lookups?: AddressLookup[];
}): Uint8Array {
  if (args.blockhash.length !== 32 || args.payer.length !== 32) throw new Error("bad transaction header");
  const metas = new Map<string, KeyMeta>();
  const touch = (key: Uint8Array): KeyMeta => {
    const name = id(key);
    let meta = metas.get(name);
    if (!meta) {
      meta = { isSigner: false, isWritable: false, isInvoked: false };
      metas.set(name, meta);
    }
    return meta;
  };
  const payerMeta = touch(args.payer);
  payerMeta.isSigner = true;
  payerMeta.isWritable = true;
  for (const ix of args.instructions) {
    touch(ix.programId).isInvoked = true;
    for (const key of ix.keys) {
      const meta = touch(key.pubkey);
      meta.isSigner ||= key.isSigner;
      meta.isWritable ||= key.isWritable;
    }
  }

  const lookups: { key: Uint8Array; writable: number[]; readonly: number[] }[] = [];
  const writableFromLookup: Uint8Array[] = [];
  const readonlyFromLookup: Uint8Array[] = [];
  for (const table of args.lookups ?? []) {
    const drain = (wantWritable: boolean) => {
      const indexes: number[] = [];
      const drained: Uint8Array[] = [];
      for (const [name, meta] of metas) {
        if (meta.isSigner || meta.isInvoked) continue;
        if (meta.isWritable !== wantWritable) continue;
        const index = table.addresses.findIndex((entry) => id(entry) === name);
        if (index < 0) continue;
        if (index > 255) throw new Error("lookup table index is too large");
        indexes.push(index);
        const key = table.addresses[index];
        drained.push(key);
        metas.delete(name);
      }
      return { indexes, drained };
    };
    const writable = drain(true);
    const readonly = drain(false);
    if (!writable.indexes.length && !readonly.indexes.length) continue;
    lookups.push({ key: table.key, writable: writable.indexes, readonly: readonly.indexes });
    writableFromLookup.push(...writable.drained);
    readonlyFromLookup.push(...readonly.drained);
  }
  if (lookups.length > 3) throw new Error("too many address lookup tables");

  const entries = [...metas.entries()];
  const writableSigners = entries.filter(([, m]) => m.isSigner && m.isWritable);
  const readonlySigners = entries.filter(([, m]) => m.isSigner && !m.isWritable);
  const writableNonSigners = entries.filter(([, m]) => !m.isSigner && m.isWritable);
  const readonlyNonSigners = entries.filter(([, m]) => !m.isSigner && !m.isWritable);
  if (!writableSigners.length || writableSigners[0][0] !== id(args.payer)) throw new Error("the fee payer must sign");
  const staticKeys = [...writableSigners, ...readonlySigners, ...writableNonSigners, ...readonlyNonSigners].map(([name]) => {
    const found = findKey(name, args);
    if (!found) throw new Error("missing account");
    return found;
  });
  const all = [...staticKeys, ...writableFromLookup, ...readonlyFromLookup];
  if (all.length > 256) throw new Error("too many accounts");
  const indexOf = (key: Uint8Array) => {
    const name = id(key);
    const i = all.findIndex((k) => id(k) === name);
    if (i < 0) throw new Error("an instruction account was lost while compiling");
    return i;
  };

  const header = [
    writableSigners.length + readonlySigners.length,
    readonlySigners.length,
    readonlyNonSigners.length,
  ];
  const body: number[] = [0x80, ...header, ...compact(staticKeys.length)];
  for (const key of staticKeys) body.push(...key);
  body.push(...args.blockhash);
  body.push(...compact(args.instructions.length));
  for (const ix of args.instructions) {
    body.push(indexOf(ix.programId));
    body.push(...compact(ix.keys.length));
    for (const key of ix.keys) body.push(indexOf(key.pubkey));
    body.push(...compact(ix.data.length));
    body.push(...ix.data);
  }
  body.push(...compact(lookups.length));
  for (const lookup of lookups) {
    body.push(...lookup.key);
    body.push(...compact(lookup.writable.length), ...lookup.writable);
    body.push(...compact(lookup.readonly.length), ...lookup.readonly);
  }
  const message = Uint8Array.from(body);
  const tx = new Uint8Array(1 + 64 + message.length);
  tx[0] = 1;
  tx.set(message, 1 + 64);
  if (tx.length > PACKET_DATA_SIZE) throw new Error("this transaction is over the 1232-byte packet limit");
  return tx;
}

/**
 * Legacy transaction. The fee payer is the only signer. This does not enforce the
 * packet limit: a 1010-byte init is 1247 bytes, which the cluster rejects.
 * Create, and any other vault transaction near that limit, uses `compileV1`.
 */
export function compileLegacy(tx: {
  signers: Uint8Array[];
  writableUnsigned: Uint8Array[];
  readonlyUnsigned: Uint8Array[];
  blockhash: Uint8Array;
  instructions: { program: Uint8Array; accounts: Uint8Array[]; data: Uint8Array }[];
}): Uint8Array {
  if (tx.blockhash.length !== 32 || !tx.signers.length) throw new Error("bad transaction header");
  const keys = [...tx.signers, ...tx.writableUnsigned, ...tx.readonlyUnsigned];
  const indexOf = (key: Uint8Array) => {
    const i = keys.findIndex((item) => same(item, key));
    if (i < 0) throw new Error("an instruction account was lost while compiling");
    return i;
  };
  const body: number[] = [tx.signers.length, 0, tx.readonlyUnsigned.length, ...compact(keys.length)];
  for (const key of keys) body.push(...key);
  body.push(...tx.blockhash, ...compact(tx.instructions.length));
  for (const ix of tx.instructions) {
    body.push(indexOf(ix.program), ...compact(ix.accounts.length));
    for (const account of ix.accounts) body.push(indexOf(account));
    body.push(...compact(ix.data.length), ...ix.data);
  }
  const out = new Uint8Array(1 + tx.signers.length * 64 + body.length);
  out[0] = tx.signers.length;
  out.set(body, 1 + tx.signers.length * 64);
  return out;
}

function findKey(name: string, args: { payer: Uint8Array; instructions: TxInstruction[]; lookups?: AddressLookup[] }): Uint8Array | null {
  if (id(args.payer) === name) return args.payer;
  for (const ix of args.instructions) {
    if (id(ix.programId) === name) return ix.programId;
    for (const key of ix.keys) if (id(key.pubkey) === name) return key.pubkey;
  }
  for (const table of args.lookups ?? []) {
    if (id(table.key) === name) return table.key;
    for (const entry of table.addresses) if (id(entry) === name) return entry;
  }
  return null;
}

export function setComputeUnitLimit(units: number): Uint8Array {
  const data = new Uint8Array(5);
  data[0] = 2;
  new DataView(data.buffer).setUint32(1, units, true);
  return data;
}

export function setComputeUnitPrice(microLamports: bigint): Uint8Array {
  const data = new Uint8Array(9);
  data[0] = 3;
  new DataView(data.buffer).setBigUint64(1, microLamports, true);
  return data;
}
