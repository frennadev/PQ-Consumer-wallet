// A chain in memory for the shared-vault tests: account bytes as the program writes them,
// behind the few RPC methods the wallet reads. The phone app's tests use it too.
import { ed25519 } from "@noble/curves/ed25519";
import { SOLANA_PROGRAM_ID, SYSTEM_PROGRAM, TOKEN_PROGRAM } from "../src/shared/solana-net.js";
import {
  FALCON_SIG, ML_OFF_PK, ML_OFF_PREPARED_READY, MLDSA_PK_LEN, MLDSA_SIG_LEN, MSIG_DISC, MSIG_LEN, MSIG_LEN_ML, MSIG_SLOT_LEN, MSIG_VERSION_MLDSA, OFF_MODE, OFF_MSIG_EPOCH, OFF_MSIG_EPOCH_ML, OFF_MSIG_GENERATION, OFF_MSIG_GENERATION_ML, OFF_MSIG_SLOTS, OFF_MSIG_SLOTS_ML, OFF_PROP_ACTION, OFF_PROP_ACTION_LEN, OFF_PROP_EPOCH, OFF_PROP_GENERATION, OFF_PROP_ID, OFF_PROP_MASK,
  OFF_PROP_RENT_PAYER, OFF_PROP_THRESHOLD, OFF_READY, PROP_DISC, PROP_LEN, SCHEME_MLDSA, SLOT_ACTIVE, SLOT_INVITED, SLOT_LEN_ML, VAULT_LEN, VAULT_LEN_MLDSA,
  b58decode, b58encode, bytesToHex, findMsigPda, findProposalPda, findVaultPda, mldsaPendingHash, mldsaVaultId, pendingHash,
} from "../src/shared/solana-vault.js";
import type { SharedRpc } from "../src/shared/shared-vault.js";

const text = (value: string) => new TextEncoder().encode(value);
export const FEE_PAYER = new Uint8Array(32).fill(201);
/** Slot at which the test vaults were shared. */
export const GENERATION = 900n;
export const GENESIS = b58encode(new Uint8Array(32).fill(77));

export function person(n: number) {
  const secret = new Uint8Array(32).fill(n);
  const ed = ed25519.getPublicKey(secret);
  const falcon = new Uint8Array(897).fill(n);
  const messages: Uint8Array[] = [];
  return {
    ed, falcon, messages, address: b58encode(ed), falconHash: bytesToHex(pendingHash(ed, falcon)),
    vault: findVaultPda(ed).address,
    sign: (message: Uint8Array) => { messages.push(message); return { edSig: ed25519.sign(message, secret), falcon: new Uint8Array(FALCON_SIG).fill(n) }; },
  };
}
export type Person = ReturnType<typeof person>;

/** A pure ML-DSA member. The public key is 1312 bytes; the member id is sha256(pk). */
export function mldsaPerson(n: number) {
  const mldsa = new Uint8Array(MLDSA_PK_LEN).fill(n);
  const hash = mldsaPendingHash(mldsa);
  const messages: Uint8Array[] = [];
  return {
    ed: hash, falcon: mldsa, mldsa, messages, address: b58encode(hash), falconHash: bytesToHex(hash),
    vault: findVaultPda(mldsaVaultId(mldsa)).address,
    sign: (message: Uint8Array) => { messages.push(message); return { edSig: new Uint8Array(64), falcon: new Uint8Array(MLDSA_SIG_LEN).fill(n) }; },
  };
}
export type MldsaPerson = ReturnType<typeof mldsaPerson>;

export interface Chain {
  rpc: SharedRpc;
  slot: number;
  accounts: Map<string, { data: Uint8Array; owner: string; lamports: number }>;
  put(address: Uint8Array, data: Uint8Array, owner?: string, lamports?: number): void;
  tokens: { pubkey: string; owner: string; mint: string; amount: string; decimals: number }[];
}

export function chain(): Chain {
  const accounts: Chain["accounts"] = new Map();
  const state: Chain = {
    slot: 1000, accounts, tokens: [],
    put(address, data, owner = SOLANA_PROGRAM_ID, lamports = 1_000_000_000) { accounts.set(b58encode(address), { data, owner, lamports }); },
    rpc: (async (method: string, params: any[]) => {
      switch (method) {
        case "getSlot": return state.slot;
        case "getGenesisHash": return GENESIS;
        case "getLatestBlockhash": return { value: { blockhash: b58encode(new Uint8Array(32).fill(5)) } };
        case "getMinimumBalanceForRentExemption": return (128 + params[0]) * 6960;
        case "getMultipleAccounts": return { value: params[0].map((key: string) => {
          const row = accounts.get(key);
          return row ? { data: [Buffer.from(row.data).toString("base64"), "base64"], owner: row.owner, lamports: row.lamports, executable: false } : null;
        }) };
        case "getTokenAccountsByOwner": return { value: params[1].programId !== TOKEN_PROGRAM ? [] : state.tokens.filter((row) => row.owner === params[0]).map((row) => ({
          pubkey: row.pubkey, account: { data: { parsed: { info: { mint: row.mint, tokenAmount: { amount: row.amount, decimals: row.decimals } } } } },
        })) };
        case "getAccountInfo": {
          const row = accounts.get(params[0]);
          return { value: row ? { data: [Buffer.from(row.data).toString("base64"), "base64"], owner: row.owner, lamports: row.lamports, executable: false } : null };
        }
        default: throw new Error(`unexpected ${method}`);
      }
    }) as SharedRpc,
  };
  return state;
}

export function putWallet(c: Chain, address: Uint8Array, lamports = 1_000_000_000) {
  c.put(address, new Uint8Array(), SYSTEM_PROGRAM, lamports);
}

/** `members` are slots 0..4; a null leaves a hole, as a removed member does. */
export function putShared(c: Chain, owner: Person, members: ({ who: Person; invited?: boolean } | null)[], opts: { threshold?: number; next?: number; ready?: number; lamports?: number; epoch?: number } = {}) {
  const vault = new Uint8Array(VAULT_LEN);
  vault.set(text("AETHRVT1"));
  vault[OFF_MODE] = 1;
  new DataView(vault.buffer).setBigUint64(OFF_READY, BigInt(opts.ready ?? 0), true);
  c.put(owner.vault, vault, SOLANA_PROGRAM_ID, opts.lamports ?? 2_000_000_000);
  const msig = new Uint8Array(MSIG_LEN);
  msig.set(text(MSIG_DISC));
  msig[10] = opts.threshold ?? 2;
  msig[11] = members.filter((row) => row && !row.invited).length;
  new DataView(msig.buffer).setBigUint64(48, BigInt(opts.next ?? 0), true);
  new DataView(msig.buffer).setBigUint64(OFF_MSIG_GENERATION, GENERATION, true);
  new DataView(msig.buffer).setBigUint64(OFF_MSIG_EPOCH, BigInt(opts.epoch ?? 0), true);
  members.forEach((row, i) => {
    if (!row) return;
    const at = OFF_MSIG_SLOTS + i * MSIG_SLOT_LEN;
    msig.set(row.who.ed, at);
    msig[at + 32] = row.invited ? SLOT_INVITED : SLOT_ACTIVE;
    if (row.invited) msig.set(pendingHash(row.who.ed, row.who.falcon), at + 40);
  });
  c.put(findMsigPda(owner.vault).address, msig);
}

/** Pure ML-DSA shared vault: scheme-2 vault account and version-2 MultisigConfig. */
export function putSharedMldsa(c: Chain, owner: { vault: Uint8Array; mldsa: Uint8Array }, members: ({ who: { mldsa: Uint8Array }; invited?: boolean } | null)[], opts: { threshold?: number; next?: number; ready?: number; lamports?: number; epoch?: number; prepared?: boolean } = {}) {
  const vault = new Uint8Array(VAULT_LEN_MLDSA);
  vault.set(text("AETHRVT1"));
  vault[9] = SCHEME_MLDSA;
  vault[OFF_MODE] = 1;
  vault[ML_OFF_PREPARED_READY] = opts.prepared === false ? 0 : 1;
  vault.set(owner.mldsa, ML_OFF_PK);
  c.put(owner.vault, vault, SOLANA_PROGRAM_ID, opts.lamports ?? 2_000_000_000);
  const msig = new Uint8Array(MSIG_LEN_ML);
  msig.set(text(MSIG_DISC));
  msig[8] = MSIG_VERSION_MLDSA;
  msig[10] = opts.threshold ?? 2;
  msig[11] = members.filter((row) => row && !row.invited).length;
  new DataView(msig.buffer).setBigUint64(48, BigInt(opts.next ?? 0), true);
  new DataView(msig.buffer).setBigUint64(OFF_MSIG_GENERATION_ML, GENERATION, true);
  new DataView(msig.buffer).setBigUint64(OFF_MSIG_EPOCH_ML, BigInt(opts.epoch ?? 0), true);
  members.forEach((row, i) => {
    if (!row) return;
    const at = OFF_MSIG_SLOTS_ML + i * SLOT_LEN_ML;
    msig[at] = row.invited ? SLOT_INVITED : SLOT_ACTIVE;
    if (row.invited) msig.set(mldsaPendingHash(row.who.mldsa), at + 8);
    else msig.set(row.who.mldsa, at + 8);
  });
  c.put(findMsigPda(owner.vault).address, msig);
}

export function putProposal(c: Chain, owner: { vault: Uint8Array }, id: number, action: Uint8Array, opts: { mask?: number; threshold?: number; expiry?: number; rentPayer?: Uint8Array; epoch?: number } = {}) {
  const data = new Uint8Array(PROP_LEN);
  const view = new DataView(data.buffer);
  data.set(text(PROP_DISC));
  data[OFF_PROP_THRESHOLD] = opts.threshold ?? 2;
  data[OFF_PROP_MASK] = opts.mask ?? 1;
  view.setBigUint64(OFF_PROP_ID, BigInt(id), true);
  view.setBigUint64(24, BigInt(opts.expiry ?? 1200), true);
  data.set(opts.rentPayer ?? FEE_PAYER, OFF_PROP_RENT_PAYER);
  view.setUint16(OFF_PROP_ACTION_LEN, action.length, true);
  data.set(action, OFF_PROP_ACTION);
  view.setBigUint64(OFF_PROP_GENERATION, GENERATION, true);
  view.setBigUint64(OFF_PROP_EPOCH, BigInt(opts.epoch ?? 0), true);
  c.put(findProposalPda(owner.vault, GENERATION, BigInt(id)).address, data);
}

export function tokenAccount(mint: Uint8Array, owner: Uint8Array): Uint8Array {
  const data = new Uint8Array(165);
  data.set(mint);
  data.set(owner, 32);
  data[108] = 1;
  return data;
}

/** Instruction of a one-instruction v1 packet: account addresses in order, and the data. */
export function instructionOf(bytes: Uint8Array): { accounts: string[]; data: Uint8Array; feePayer: string } {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  if (bytes[0] !== 0x81 || bytes[40] !== 1) throw new Error("not a one-instruction v1 packet");
  const count = bytes[41]!;
  const keys = Array.from({ length: count }, (_, i) => b58encode(bytes.slice(42 + i * 32, 74 + i * 32)));
  const mask = view.getUint32(4, true);
  let at = 42 + count * 32;
  for (let bit = 0; bit < 5; bit++) if (mask & (1 << bit)) at += 4;
  const accountCount = bytes[at + 1]!;
  const dataLength = view.getUint16(at + 2, true);
  at += 4;
  return { feePayer: keys[0]!, accounts: Array.from(bytes.slice(at, at + accountCount), (i) => keys[i]!), data: bytes.slice(at + accountCount, at + accountCount + dataLength) };
}
