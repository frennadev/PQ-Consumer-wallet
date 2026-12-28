// A swap withdraws SOL to the signing key, then Jupiter swaps from that key.
// The system program refuses to debit the vault: the vault account carries data.
import { sha256 } from "@noble/hashes/sha256";
import { ATA_PROGRAM, COMPUTE_BUDGET_PROGRAM, SOLANA_PROGRAM_ID, JUPITER_PROGRAM, SWAP_FEE_BPS, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, WSOL } from "./solana-net.js";
import { HOLDER_COPY, feeLineLabel } from "../../../relayer/src/tiers.js";
import { PURSE_RENT, associatedTokenAddress, b58decode, b58encode, cpiAction, type CpiIx } from "./solana-vault.js";
import { DEFAULT_SLIPPAGE_BPS, slippageBpsOf } from "./solana-ux.js";
import { compileV0, setComputeUnitLimit, setComputeUnitPrice, type AddressLookup } from "./solana-tx.js";
import { V1_COMPUTE_UNITS, V1_LOADED_DATA, V1_PACKET, compileV1 } from "./solana-v1.js";

export const SWAP_CU_LIMIT = 1_400_000;
/** Small enough that priority lamports stay under the relayer's cap. Not a charge. */
export const SWAP_CU_PRICE = 1_000n;
/**
 * Jupiter's program is about 2.9 MiB, and a direct route also loads the pool's
 * program. A v1 swap has no lookup tables, so this limit has to cover all of
 * them. 4 MiB was not enough on mainnet. The relayer allows 8 MiB.
 */
export const SWAP_LOADED_DATA = 8 * 1024 * 1024;
/**
 * Whirlpool's program data is 10 MiB, so every Whirlpool route exceeds the
 * 8 MiB loaded-accounts cap the relayer allows. JupiterRfqV2 is the Metis
 * RFQ label. JupiterZ itself is not a Metis dex: the lite quote API never
 * returns it. Ultra's order API does, and that route needs the maker's signature.
 */
export const ROUTE_EXCLUDED_DEXES = ["Whirlpool", "JupiterRfqV2"];
/** Ultra RFQ order engine. Rewrapping drops the maker signature. */
export const JUPITERZ_PROGRAM = "61DFfeTKM7trxYcPQCM78bJ794ddZprZpAwAnLiwTpYH";
/** Metis RFQ program. Same maker-signature problem as JupiterZ. */
export const JUPITER_RFQ_PROGRAM = "fd3nMFYTQjX1yr5ER8u7tPdHJB7qt8RpDpNtLQX2Br5";
export const JUPITERZ_MESSAGE = "This is a JupiterZ quote. It needs the market maker's signature, which a vault cannot add. Use a standard Jupiter route instead.";
export const ROUTE_TOO_LARGE = "This route's programs do not fit in the 8 MiB limit. Try a smaller amount or a different pair.";
/** Same cost as SWAP_CU_PRICE micro-lamports across SWAP_CU_LIMIT units. v1 wants the total. */
const SWAP_PRIORITY_LAMPORTS = Number(SWAP_CU_PRICE * BigInt(SWAP_CU_LIMIT) / 1_000_000n);
/** SPL token account. The cluster's rent sysvar says what it costs. */
export const TOKEN_ACCOUNT_SIZE = 165;

/**
 * Rent sysvar: lamports per byte-year, then the exemption threshold.
 * The runtime truncates `(perYear * (dataLen + 128) * threshold)`.
 */
export function rentExemptLamports(sysvar: Uint8Array, dataLen: number): bigint {
  if (sysvar.length < 17 || dataLen < 0) throw new Error("bad rent sysvar");
  const view = new DataView(sysvar.buffer, sysvar.byteOffset, sysvar.byteLength);
  const perYear = view.getBigUint64(0, true);
  const threshold = view.getFloat64(8, true);
  if (perYear <= 0n || !Number.isFinite(threshold) || threshold <= 0) throw new Error("bad rent sysvar");
  const due = Math.trunc(Number(perYear) * (dataLen + 128) * threshold);
  return BigInt(Math.max(1, due));
}

/**
 * What the vault sends the signing key, and what stays out of the vault.
 * Wrapped SOL is created for the swap and closed back. The signing key's
 * output account is created only when it is missing, because Jupiter receives
 * there and then forwards to the vault. Both rents close back to the vault.
 * The vault's own output account is the only rent that stays, and only when
 * this swap creates it. The platform fee is already inside `input`.
 */
export function swapWithdrawLamports(args: {
  input: bigint;
  rent: bigint;
  vaultAtaExists: boolean;
  userAtaExists: boolean;
  wsolAtaExists: boolean;
}): { withdraw: bigint; net: bigint } {
  if (args.input <= 0n || args.rent <= 0n) throw new Error("bad swap amount");
  let withdraw = args.input;
  if (!args.wsolAtaExists) withdraw += args.rent;
  if (!args.userAtaExists) withdraw += args.rent;
  if (!args.vaultAtaExists) withdraw += args.rent;
  const net = args.input + (args.vaultAtaExists ? 0n : args.rent);
  return { withdraw, net };
}

export interface SwapLeg { symbol: string; amount: string; decimals: number; mint: string }

export interface JupiterAccount { pubkey: string; isSigner: boolean; isWritable: boolean }
export interface JupiterInstruction { programId: string; accounts: JupiterAccount[]; data: string }
export interface JupiterSwapInstructions {
  computeBudgetInstructions?: JupiterInstruction[] | null;
  setupInstructions?: JupiterInstruction[] | null;
  swapInstruction: JupiterInstruction;
  cleanupInstruction?: JupiterInstruction | null;
  otherInstructions?: JupiterInstruction[] | null;
  tokenLedgerInstruction?: JupiterInstruction | null;
  addressLookupTableAddresses?: string[];
}

function fromB64(data: string): Uint8Array {
  const raw = atob(data);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

const ATA_CREATE = new Set([0, 1]);

function createdAta(ix: JupiterInstruction): string | null {
  if (ix.programId !== ATA_PROGRAM) return null;
  const data = fromB64(ix.data);
  if (data.length !== 1 || !ATA_CREATE.has(data[0])) return null;
  return ix.accounts[1]?.pubkey ?? null;
}

/** ATA creates inside a route whose payer is the vault. The vault account has data, so it cannot pay rent. */
export function vaultPaidAtaOpens(vault: string, inner: JupiterInstruction[]): { ata: string; owner: string; mint: string; tokenProgram: string; idempotent: boolean }[] {
  const out: { ata: string; owner: string; mint: string; tokenProgram: string; idempotent: boolean }[] = [];
  const seen = new Set<string>();
  for (const ix of inner) {
    if (ix.programId !== ATA_PROGRAM) continue;
    const data = fromB64(ix.data);
    if (data.length !== 1 || !ATA_CREATE.has(data[0])) continue;
    if (ix.accounts.length < 6 || ix.accounts[0]?.pubkey !== vault) continue;
    const ata = ix.accounts[1].pubkey;
    if (seen.has(ata)) continue;
    seen.add(ata);
    out.push({
      ata,
      owner: ix.accounts[2].pubkey,
      mint: ix.accounts[3].pubkey,
      tokenProgram: ix.accounts[5].pubkey,
      idempotent: data[0] === 1,
    });
  }
  return out;
}

/** Drop a later create of an account an earlier instruction already opens. */
export function withoutRepeatedAtaCreates(earlier: JupiterInstruction[], later: JupiterInstruction[]): JupiterInstruction[] {
  const seen = new Set(earlier.map(createdAta).filter((ata): ata is string => !!ata));
  return later.filter((ix) => {
    const ata = createdAta(ix);
    if (!ata) return true;
    if (seen.has(ata)) return false;
    seen.add(ata);
    return true;
  });
}

/** Drop a non-idempotent create that this transaction already ran. An idempotent create stays and no-ops. */
export function withoutVaultAtaCreates(vault: string, inner: JupiterInstruction[]): JupiterInstruction[] {
  return inner.filter((ix) => {
    if (ix.programId !== ATA_PROGRAM) return true;
    const data = fromB64(ix.data);
    if (data.length !== 1 || data[0] !== 0) return true;
    return ix.accounts[0]?.pubkey !== vault;
  });
}

/** Close the vault's wrapped-SOL account into the vault. The lamports, including the wrapped balance, become native SOL. */
export function unwrapVaultSol(vault: string): JupiterInstruction {
  const ata = b58encode(associatedTokenAddress(b58decode(vault), b58decode(WSOL)));
  return {
    programId: TOKEN_PROGRAM,
    data: btoa(String.fromCharCode(9)),
    accounts: [
      { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: vault, isSigner: true, isWritable: false },
    ],
  };
}

/** Append one close of the vault wSOL account when the route has not already closed it. */
export function withSolUnwrap(vault: string, inner: JupiterInstruction[]): JupiterInstruction[] {
  const ata = b58encode(associatedTokenAddress(b58decode(vault), b58decode(WSOL)));
  const closed = inner.some((ix) => {
    if (ix.programId !== TOKEN_PROGRAM && ix.programId !== TOKEN_2022_PROGRAM) return false;
    const data = fromB64(ix.data);
    return data.length === 1 && data[0] === 9 && ix.accounts[0]?.pubkey === ata;
  });
  const next = closed ? inner : [...inner, unwrapVaultSol(vault)];
  if (next.length > 8) throw new Error("this route needs more than 8 instructions");
  return next;
}

export function innerSwapInstructions(body: JupiterSwapInstructions): JupiterInstruction[] {
  const all = [
    ...(body.setupInstructions ?? []),
    body.swapInstruction,
    ...(body.otherInstructions ?? []),
    body.cleanupInstruction ?? undefined,
    body.tokenLedgerInstruction ?? undefined,
  ].filter((ix): ix is JupiterInstruction => !!ix);
  const inner = all.filter((ix) => ix.programId !== COMPUTE_BUDGET_PROGRAM);
  if (inner.length < 1) throw new Error("Jupiter returned no swap instruction");
  if (inner.length > 8) throw new Error("this route needs more than 8 instructions");
  for (const ix of inner) {
    if (ix.accounts.length > 32) throw new Error("this route uses more than 32 accounts in one instruction");
  }
  return inner;
}

export function formatAmount(amount: string, decimals: number): string {
  const neg = amount.startsWith("-");
  const digits = neg ? amount.slice(1) : amount;
  const whole = digits.length > decimals ? digits.slice(0, digits.length - decimals) : "0";
  const frac = digits.padStart(decimals, "0").slice(-decimals).replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

/** CPI action for the route. Signed, together with the header, before the transaction is compiled. */
export function cpiOrder(vault: Uint8Array, inner: JupiterInstruction[], purse?: Uint8Array): Uint8Array[] {
  const order = [vault];
  const push = (key: Uint8Array) => {
    if (!order.some((have) => same(have, key))) order.push(key);
  };
  if (purse) push(purse);
  for (const ix of inner) {
    push(b58decode(ix.programId));
    for (const account of ix.accounts) push(b58decode(account.pubkey));
  }
  return order;
}

export function swapCpiAction(vault: Uint8Array, inner: JupiterInstruction[], purse?: Uint8Array): Uint8Array {
  const vaultKey = b58encode(vault);
  const purseKey = purse ? b58encode(purse) : "";
  const cpi: CpiIx[] = inner.map((ix) => ({
    program: b58decode(ix.programId),
    data: fromB64(ix.data),
    accounts: ix.accounts.map((account) => {
      if (account.isSigner && account.pubkey !== vaultKey && account.pubkey !== purseKey) throw new Error("the route asks another account to sign");
      return { key: b58decode(account.pubkey), signer: account.isSigner, writable: account.isWritable };
    }),
  }));
  return cpiAction(cpi, cpiOrder(vault, inner, purse));
}

/**
 * One v1 transaction (4096 bytes). The vault spend alone is about 788 bytes, so a
 * token-input route never fit the old 1232-byte v0 packet. v1 has no lookup tables;
 * `lookups` is accepted and ignored so callers do not have to change.
 */
export interface AtaOpen {
  ata: Uint8Array;
  owner: Uint8Array;
  mint: Uint8Array;
  tokenProgram: Uint8Array;
}

export function compileVaultSwap(args: {
  feePayer: Uint8Array;
  vault: Uint8Array;
  blockhash: Uint8Array;
  spendData: Uint8Array;
  inner: JupiterInstruction[];
  lookups: AddressLookup[];
  /**
   * Rent moved to the signing key, then the output account opened from that key.
   * The vault account carries data, so it cannot be the system-transfer source.
   */
  user?: Uint8Array;
  rentData?: Uint8Array;
  opens?: AtaOpen[];
  /** Output-account rent is withdrawn from here, not from the data account. */
  purse?: Uint8Array;
  /** A zero transfer that moves the vault's extra SOL onto the purse first. */
  sweepData?: Uint8Array;
  /** Second vault route, used when a SOL hop does not fit in one CPI. */
  follow?: { spendData: Uint8Array; inner: JupiterInstruction[] };
}): Uint8Array {
  void args.lookups;
  const action = swapCpiAction(args.vault, args.inner);
  if (action[0] !== 2) throw new Error("bad swap action");
  const writable = new Set<string>();
  const order = [args.vault];
  const push = (key: Uint8Array) => { if (!order.some((have) => same(have, key))) order.push(key); };
  for (const ix of args.inner) {
    push(b58decode(ix.programId));
    for (const account of ix.accounts) {
      if (account.isWritable) writable.add(account.pubkey);
      push(b58decode(account.pubkey));
    }
  }
  const program = b58decode(SOLANA_PROGRAM_ID);
  const system = b58decode(SYSTEM_PROGRAM);
  const ataProgram = b58decode(ATA_PROGRAM);
  const opens = args.opens ?? [];
  const instructions: { program: Uint8Array; accounts: Uint8Array[]; data: Uint8Array }[] = [];
  if (args.sweepData && args.purse) {
    writable.add(b58encode(args.purse));
    instructions.push({ program, accounts: [args.vault, args.vault, system, args.purse], data: args.sweepData });
  }
  if (opens.length) {
    if (!args.user || !args.rentData) throw new Error("opening a token account needs the signing key");
    writable.add(b58encode(args.user));
    if (args.purse) writable.add(b58encode(args.purse));
    instructions.push({
      program,
      accounts: args.purse ? [args.vault, args.user, system, args.purse] : [args.vault, args.user, system],
      data: args.rentData,
    });
    for (const open of opens) {
      writable.add(b58encode(open.ata));
      instructions.push({
        program: ataProgram,
        accounts: [args.user, open.ata, open.owner, open.mint, system, open.tokenProgram],
        data: Uint8Array.of(1),
      });
    }
  }
  instructions.push({ program, accounts: order, data: args.spendData });
  const follow = args.follow;
  let followOrder: Uint8Array[] = [];
  if (follow) {
    const followAction = swapCpiAction(args.vault, follow.inner);
    if (followAction[0] !== 2) throw new Error("bad swap action");
    followOrder = [args.vault];
    const pushFollow = (key: Uint8Array) => { if (!followOrder.some((have) => same(have, key))) followOrder.push(key); };
    for (const ix of follow.inner) {
      pushFollow(b58decode(ix.programId));
      for (const account of ix.accounts) {
        if (account.isWritable) writable.add(account.pubkey);
        pushFollow(b58decode(account.pubkey));
      }
    }
    instructions.push({ program, accounts: followOrder, data: follow.spendData });
  }
  const signers = opens.length && args.user && !same(args.user, args.feePayer) ? [args.feePayer, args.user] : [args.feePayer];
  const signerIds = new Set(signers.map((key) => b58encode(key)));
  const writableUnsigned: Uint8Array[] = [];
  const readonlyUnsigned: Uint8Array[] = [];
  const place = (key: Uint8Array) => {
    const id = b58encode(key);
    if (signerIds.has(id)) return;
    if (writableUnsigned.some((have) => same(have, key)) || readonlyUnsigned.some((have) => same(have, key))) return;
    const write = same(key, args.vault) || writable.has(id);
    (write ? writableUnsigned : readonlyUnsigned).push(key);
  };
  for (const ix of instructions) {
    place(ix.program);
    for (const account of ix.accounts) place(account);
  }
  for (const key of order) place(key);
  for (const key of followOrder) place(key);
  place(program);
  return compileV1({
    signers,
    writableUnsigned,
    readonlyUnsigned,
    blockhash: args.blockhash,
    instructions,
    computeUnitLimit: SWAP_CU_LIMIT,
    loadedAccountsDataSizeLimit: SWAP_LOADED_DATA,
    priorityFeeLamports: SWAP_PRIORITY_LAMPORTS,
  });
}

/**
 * A dApp wrap. v0 with the app's lookup tables, so the app can serialize the
 * signed result. web3.js 1.x throws if it is handed a v1 message. v1 is only
 * the fallback when the route does not fit in 1232 bytes.
 */
export function compileDappWrap(args: {
  feePayer: Uint8Array;
  vault: Uint8Array;
  /** Absent when this wrap does not move SOL. A closed purse is then left out. */
  purse?: Uint8Array;
  blockhash: Uint8Array;
  spendData: Uint8Array;
  inner: JupiterInstruction[];
  lookups: AddressLookup[];
  seedPurse: boolean;
  /** Lamports the relayer sends when the purse is under the rent sysvar. */
  seedLamports?: number;
  /** A zero transfer that moves the vault's extra SOL onto the purse first. */
  sweepData?: Uint8Array;
}): Uint8Array {
  const program = b58decode(SOLANA_PROGRAM_ID);
  const system = b58decode(SYSTEM_PROGRAM);
  const compute = b58decode(COMPUTE_BUDGET_PROGRAM);
  const order = cpiOrder(args.vault, args.inner, args.purse);
  const writable = new Set<string>([b58encode(args.vault)]);
  if (args.purse) writable.add(b58encode(args.purse));
  for (const ix of args.inner) {
    for (const account of ix.accounts) if (account.isWritable) writable.add(account.pubkey);
  }
  const instructions: { program: Uint8Array; accounts: Uint8Array[]; data: Uint8Array }[] = [];
  if (args.seedPurse && args.purse) {
    const data = new Uint8Array(12);
    new DataView(data.buffer).setUint32(0, 2, true);
    new DataView(data.buffer).setBigUint64(4, BigInt(args.seedLamports ?? PURSE_RENT), true);
    instructions.push({ program: system, accounts: [args.feePayer, args.purse], data });
    writable.add(b58encode(args.purse));
  }
  if (args.sweepData && args.purse) {
    instructions.push({ program, accounts: [args.vault, args.vault, system, args.purse], data: args.sweepData });
  }
  instructions.push(
    { program: compute, accounts: [], data: setComputeUnitLimit(SWAP_CU_LIMIT) },
    { program: compute, accounts: [], data: setComputeUnitPrice(SWAP_CU_PRICE) },
    { program, accounts: order, data: args.spendData },
  );
  const invoked = new Set<string>([b58encode(program), b58encode(system), b58encode(compute), ...args.inner.map((ix) => ix.programId)]);
  const v0ix = (ix: { program: Uint8Array; accounts: Uint8Array[]; data: Uint8Array }) => ({
    programId: ix.program,
    data: ix.data,
    keys: ix.accounts.map((key) => ({
      pubkey: key,
      isSigner: same(key, args.feePayer),
      isWritable: writable.has(b58encode(key)) && !invoked.has(b58encode(key)),
    })),
  });
  try {
    return compileV0({ payer: args.feePayer, blockhash: args.blockhash, instructions: instructions.map(v0ix), lookups: args.lookups });
  } catch (error) {
    if (!(error instanceof Error) || !/1232/.test(error.message)) throw error;
  }
  const writableUnsigned: Uint8Array[] = [];
  const readonlyUnsigned: Uint8Array[] = [];
  for (const key of order) {
    if (same(key, args.feePayer)) continue;
    (writable.has(b58encode(key)) ? writableUnsigned : readonlyUnsigned).push(key);
  }
  for (const ix of instructions) {
    if (same(ix.program, args.feePayer)) continue;
    const list = writable.has(b58encode(ix.program)) ? writableUnsigned : readonlyUnsigned;
    if (!list.some((have) => same(have, ix.program)) && !writableUnsigned.some((have) => same(have, ix.program)) && !readonlyUnsigned.some((have) => same(have, ix.program))) {
      readonlyUnsigned.push(ix.program);
    }
  }
  return compileV1({
    signers: [args.feePayer],
    writableUnsigned,
    readonlyUnsigned,
    blockhash: args.blockhash,
    instructions,
    computeUnitLimit: SWAP_CU_LIMIT,
    loadedAccountsDataSizeLimit: SWAP_LOADED_DATA,
    priorityFeeLamports: SWAP_PRIORITY_LAMPORTS,
  });
}

/**
 * One v1 transaction. The vault pays the signing key only what the swap spends.
 * Jupiter swaps from that key into the vault's output account. Wrapped SOL and
 * the signing key's output account close to the vault, and any SOL already on
 * the key is transferred back, so the key ends at zero. A system account with
 * no data does not need a rent minimum. v1 has no lookup tables.
 */
export function compileSplitSwap(args: {
  feePayer: Uint8Array;
  user: Uint8Array;
  vault: Uint8Array;
  blockhash: Uint8Array;
  withdrawData: Uint8Array;
  outputMint: Uint8Array;
  inner: JupiterInstruction[];
  /** Close the signing key's output account to the vault. It is empty after the swap. */
  closeUserAta?: boolean;
  /** SOL already on the signing key. Transferred to the vault after the swap. */
  sweepLamports?: bigint;
  /** Init and funding, in tests. Accounts must already be the fee payer, the vault, or the system program. */
  leading?: { program: Uint8Array; accounts: Uint8Array[]; data: Uint8Array }[];
  /** SOL is withdrawn from the purse. The data account is already at rent. */
  purse?: Uint8Array;
  /** A zero transfer that moves the vault's extra SOL onto the purse first. */
  sweepData?: Uint8Array;
}): Uint8Array {
  const system = b58decode(SYSTEM_PROGRAM);
  const token = b58decode(TOKEN_PROGRAM);
  const ataProgram = b58decode(ATA_PROGRAM);
  const vaultProgram = b58decode(SOLANA_PROGRAM_ID);
  const instructions: { program: Uint8Array; accounts: Uint8Array[]; data: Uint8Array }[] = [];
  if (args.sweepData && args.purse) {
    instructions.push({ program: vaultProgram, accounts: [args.vault, args.vault, system, args.purse], data: args.sweepData });
  }
  instructions.push({
    program: vaultProgram,
    accounts: args.purse ? [args.vault, args.user, system, args.purse] : [args.vault, args.user, system],
    data: args.withdrawData,
  });
  const writable = new Set<string>([b58encode(args.vault)]);
  const mentioned: Uint8Array[] = [args.vault, system, vaultProgram];
  if (args.purse) {
    writable.add(b58encode(args.purse));
    mentioned.push(args.purse);
  }
  const push = (key: Uint8Array) => { if (!mentioned.some((have) => same(have, key))) mentioned.push(key); };
  const add = (program: Uint8Array, accounts: { key: Uint8Array; writable: boolean }[], data: Uint8Array) => {
    if (writable.has(b58encode(program))) throw new Error("a program account was marked writable");
    push(program);
    for (const account of accounts) {
      if (same(account.key, args.feePayer) && !same(account.key, args.user)) throw new Error("the swap would spend the relayer's SOL");
      if (account.writable) writable.add(b58encode(account.key));
      push(account.key);
    }
    instructions.push({ program, accounts: accounts.map((account) => account.key), data });
  };
  const outputAta = associatedTokenAddress(args.vault, args.outputMint);
  add(ataProgram, [
    { key: args.user, writable: true },
    { key: outputAta, writable: true },
    { key: args.vault, writable: false },
    { key: args.outputMint, writable: false },
    { key: system, writable: false },
    { key: token, writable: false },
  ], Uint8Array.of(1));
  for (const ix of settledSwapInstructions(args)) add(ix.program, ix.accounts, ix.data);
  for (const ix of instructions) {
    if (writable.has(b58encode(ix.program))) throw new Error("a program account was marked writable");
  }
  const writableUnsigned: Uint8Array[] = [];
  const readonlyUnsigned: Uint8Array[] = [];
  for (const key of mentioned) {
    if (same(key, args.feePayer) || same(key, args.user)) continue;
    if (writable.has(b58encode(key))) writableUnsigned.push(key);
    else readonlyUnsigned.push(key);
  }
  const samePayer = same(args.feePayer, args.user);
  const bytes = compileV1({
    signers: samePayer ? [args.user] : [args.feePayer, args.user],
    writableUnsigned,
    readonlyUnsigned,
    blockhash: args.blockhash,
    instructions: [...(args.leading ?? []), ...instructions],
    computeUnitLimit: SWAP_CU_LIMIT,
    loadedAccountsDataSizeLimit: SWAP_LOADED_DATA,
    priorityFeeLamports: SWAP_PRIORITY_LAMPORTS,
  });
  if (bytes.length > V1_PACKET || bytes[1] !== (samePayer ? 1 : 2)) throw new Error("this transaction is over the 4096-byte packet limit");
  return bytes;
}

interface SettledIx { program: Uint8Array; accounts: { key: Uint8Array; writable: boolean }[]; data: Uint8Array }

/** Jupiter's route, with temporary accounts closed to the vault and leftover SOL swept there. */
export function settledSwapInstructions(args: {
  user: Uint8Array;
  vault: Uint8Array;
  outputMint: Uint8Array;
  inner: JupiterInstruction[];
  closeUserAta?: boolean;
  sweepLamports?: bigint;
}): SettledIx[] {
  const userKey = b58encode(args.user);
  const out: SettledIx[] = [];
  for (const ix of args.inner) {
    if (ix.programId === COMPUTE_BUDGET_PROGRAM) continue;
    const data = fromB64(ix.data);
    const accounts = ix.accounts.map((account) => {
      if (account.isSigner && account.pubkey !== userKey) throw new Error("the route asks another account to sign");
      return { key: b58decode(account.pubkey), writable: account.isWritable };
    });
    const tokenProgram = ix.programId === TOKEN_PROGRAM || ix.programId === TOKEN_2022_PROGRAM;
    if (tokenProgram && data.length === 1 && data[0] === 9 && accounts.length >= 3 && same(accounts[1].key, args.user)) {
      accounts[1] = { key: args.vault, writable: true };
    }
    out.push({ program: b58decode(ix.programId), accounts, data });
  }
  if (args.closeUserAta !== false) {
    out.push({
      program: b58decode(TOKEN_PROGRAM),
      accounts: [
        { key: associatedTokenAddress(args.user, args.outputMint), writable: true },
        { key: args.vault, writable: true },
        { key: args.user, writable: true },
      ],
      data: Uint8Array.of(9),
    });
  }
  if (args.sweepLamports && args.sweepLamports > 0n) {
    const data = new Uint8Array(12);
    const view = new DataView(data.buffer);
    view.setUint32(0, 2, true);
    view.setBigUint64(4, args.sweepLamports, true);
    out.push({
      program: b58decode(SYSTEM_PROGRAM),
      accounts: [
        { key: args.user, writable: true },
        { key: args.vault, writable: true },
      ],
      data,
    });
  }
  return out;
}

/**
 * Relayer-paid return of SOL and empty token accounts left on the signing key.
 * The destination is the vault. The signing key can end at zero: it holds no data.
 */
export function compileSignerSweep(args: {
  feePayer: Uint8Array;
  user: Uint8Array;
  vault: Uint8Array;
  blockhash: Uint8Array;
  lamports: bigint;
  emptyAtas: { address: Uint8Array; program: Uint8Array }[];
}): Uint8Array {
  if (same(args.feePayer, args.user) || same(args.vault, args.user) || same(args.vault, args.feePayer)) throw new Error("bad sweep");
  if (args.lamports < 0n || (args.lamports === 0n && args.emptyAtas.length === 0)) throw new Error("nothing to sweep");
  const instructions: { program: Uint8Array; accounts: Uint8Array[]; data: Uint8Array }[] = [];
  if (args.lamports > 0n) {
    const data = new Uint8Array(12);
    const view = new DataView(data.buffer);
    view.setUint32(0, 2, true);
    view.setBigUint64(4, args.lamports, true);
    instructions.push({ program: b58decode(SYSTEM_PROGRAM), accounts: [args.user, args.vault], data });
  }
  const programs: Uint8Array[] = [];
  for (const ata of args.emptyAtas) {
    if (same(ata.address, args.vault) || same(ata.address, args.user) || same(ata.address, args.feePayer)) throw new Error("bad sweep");
    if (!programs.some((program) => same(program, ata.program))) programs.push(ata.program);
    instructions.push({ program: ata.program, accounts: [ata.address, args.vault, args.user], data: Uint8Array.of(9) });
  }
  const token2022 = b58decode(TOKEN_2022_PROGRAM);
  const readonly = [...programs];
  if (args.lamports > 0n) {
    const system = b58decode(SYSTEM_PROGRAM);
    if (!readonly.some((program) => same(program, system))) readonly.unshift(system);
  }
  const bytes = compileV1({
    signers: [args.feePayer, args.user],
    writableUnsigned: [args.vault, ...args.emptyAtas.map((ata) => ata.address)],
    readonlyUnsigned: readonly,
    blockhash: args.blockhash,
    instructions,
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: programs.some((program) => same(program, token2022)) ? SWAP_LOADED_DATA : V1_LOADED_DATA,
    priorityFeeLamports: SWAP_PRIORITY_LAMPORTS,
  });
  if (bytes.length > V1_PACKET || bytes[1] !== 2) throw new Error("this transaction is over the 4096-byte packet limit");
  return bytes;
}

/** Mainnet tokens Jupiter may charge, in the order the wallet prefers. */
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
/** Token-2022. The default fee wallet already holds this account on mainnet. */
export const PYUSD_MINT = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";
/** Token-2022. The default fee wallet already holds this account on mainnet. */
export const CASH_MINT = "CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH";
export const JUPUSD_MINT = "JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD";
/** Token-2022 Global Dollar. The default fee wallet already holds this account on mainnet. */
export const USDG_MINT = "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH";
export const FEE_MINTS = [WSOL, USDC_MINT, USDT_MINT, PYUSD_MINT, CASH_MINT, JUPUSD_MINT, USDG_MINT] as const;
const BASE_FEE_DISPLAY: Record<string, { symbol: string; decimals: number }> = {
  [WSOL]: { symbol: "SOL", decimals: 9 },
  [USDC_MINT]: { symbol: "USDC", decimals: 6 },
  [USDT_MINT]: { symbol: "USDT", decimals: 6 },
  [PYUSD_MINT]: { symbol: "PYUSD", decimals: 6 },
  [CASH_MINT]: { symbol: "CASH", decimals: 6 },
  [JUPUSD_MINT]: { symbol: "JupUSD", decimals: 6 },
  [USDG_MINT]: { symbol: "USDG", decimals: 6 },
};

export type FeeSide = "input" | "output";

export function isBaseFeeToken(mint: string): boolean {
  return (FEE_MINTS as readonly string[]).includes(mint);
}

/** True when a fee-bearing swap has no base token on either side and must hop through SOL. */
export function swapNeedsSolHop(inputMint: string, outputMint: string): boolean {
  return !isBaseFeeToken(inputMint) && !isBaseFeeToken(outputMint);
}

/**
 * Which token pays the fee. Wrapped SOL wins, then USDC, then USDT, then the
 * other base tokens the fee wallet already holds, on whichever side of the pair
 * that token is. A pair with no base token returns null: the swap hops through SOL.
 */
export function feeMintForSwap(inputMint: string, outputMint: string): { mint: string; side: FeeSide } | null {
  for (const mint of FEE_MINTS) {
    if (inputMint === mint) return { mint, side: "input" };
    if (outputMint === mint) return { mint, side: "output" };
  }
  return null;
}

export function feeMintDisplay(mint: string, decimals?: number): { symbol: string; decimals: number } | null {
  const known = BASE_FEE_DISPLAY[mint];
  if (known) return known;
  if (typeof decimals === "number" && decimals >= 0 && decimals <= 18) return { symbol: "token", decimals };
  return null;
}

/**
 * One CPI when both hop legs fit in 8 instructions. Otherwise two vault routes
 * in the same transaction, so both legs still succeed or fail together.
 */
export function hopSwapLegs(first: JupiterInstruction[], second: JupiterInstruction[]): JupiterInstruction[][] {
  const combined = [...first, ...second];
  const fits = (legs: JupiterInstruction[]) => legs.length >= 1 && legs.length <= 8 && legs.every((ix) => ix.accounts.length <= 32);
  if (fits(combined)) return [combined];
  if (fits(first) && fits(second)) return [first, second];
  throw new Error("this route needs more than 8 instructions");
}

/** Vault hop legs. Setup opens WSOL, then the token ledger stays with the first swap. */
export function hopVaultLegs(firstSetup: JupiterInstruction[], ledger: JupiterInstruction, firstSwap: JupiterInstruction[], second: JupiterInstruction[], close?: JupiterInstruction | null): JupiterInstruction[][] {
  const head = [...firstSetup, ledger, ...firstSwap];
  const tail = close ? [...second, close] : second;
  return hopSwapLegs(head, tail);
}

/**
 * Imported-wallet swap the account signs itself. Lookup tables are tried first
 * so a two-leg hop can stay inside one packet. v1 is the fallback when the
 * route does not fit in 1232 bytes. Both legs stay in that one transaction.
 */
export function compileImportedSwap(args: {
  owner: Uint8Array;
  blockhash: Uint8Array;
  instructions: JupiterInstruction[];
  lookups?: AddressLookup[];
}): Uint8Array {
  const ownerKey = b58encode(args.owner);
  const writable = new Set<string>();
  const mentioned: Uint8Array[] = [];
  const push = (key: Uint8Array) => { if (!mentioned.some((have) => same(have, key))) mentioned.push(key); };
  const instructions = args.instructions.filter((ix) => ix.programId !== COMPUTE_BUDGET_PROGRAM).map((ix) => {
    const program = b58decode(ix.programId);
    push(program);
    const accounts = ix.accounts.map((account) => {
      if (account.isSigner && account.pubkey !== ownerKey) throw new Error("the route asks another account to sign");
      const key = b58decode(account.pubkey);
      if (account.isWritable) writable.add(account.pubkey);
      push(key);
      return { key, isSigner: account.isSigner, isWritable: account.isWritable };
    });
    return { program, accounts, data: fromB64(ix.data) };
  });
  if (!instructions.length) throw new Error("Jupiter returned no swap instruction");
  if (args.lookups?.length) {
    const compute = b58decode(COMPUTE_BUDGET_PROGRAM);
    try {
      return compileV0({
        payer: args.owner,
        blockhash: args.blockhash,
        lookups: args.lookups,
        instructions: [
          { programId: compute, keys: [], data: setComputeUnitLimit(SWAP_CU_LIMIT) },
          { programId: compute, keys: [], data: setComputeUnitPrice(SWAP_CU_PRICE) },
          ...instructions.map((ix) => ({
            programId: ix.program,
            data: ix.data,
            keys: ix.accounts.map((account) => ({ pubkey: account.key, isSigner: account.isSigner, isWritable: account.isWritable })),
          })),
        ],
      });
    } catch (error) {
      if (!(error instanceof Error) || !/1232|lookup|too many/i.test(error.message)) throw error;
    }
  }
  const writableUnsigned: Uint8Array[] = [];
  const readonlyUnsigned: Uint8Array[] = [];
  for (const key of mentioned) {
    if (same(key, args.owner)) continue;
    (writable.has(b58encode(key)) ? writableUnsigned : readonlyUnsigned).push(key);
  }
  return compileV1({
    signers: [args.owner],
    writableUnsigned,
    readonlyUnsigned,
    blockhash: args.blockhash,
    instructions: instructions.map((ix) => ({ program: ix.program, accounts: ix.accounts.map((account) => account.key), data: ix.data })),
    computeUnitLimit: SWAP_CU_LIMIT,
    loadedAccountsDataSizeLimit: SWAP_LOADED_DATA,
    priorityFeeLamports: SWAP_PRIORITY_LAMPORTS,
  });
}

/**
 * Quote URL. `feeBps` null omits the platform fee. `0` sends platformFeeBps=0
 * for a tier that pays nothing. `instructionVersion=V2` is added only when a
 * fee is charged, and only for a Token-2022 fee mint.
 */
export function jupiterQuotePath(inputMint: string, outputMint: string, amount: string, feeBps: number | null, instructionVersion?: "V2" | null, slippageBps = DEFAULT_SLIPPAGE_BPS, excludeDexes: string[] = ROUTE_EXCLUDED_DEXES, maxAccounts = 32, directOnly = true): string {
  const fee = feeBps != null && feeBps >= 0 ? `&platformFeeBps=${feeBps}` : "";
  const version = feeBps != null && feeBps > 0 && instructionVersion === "V2" ? "&instructionVersion=V2" : "";
  const slip = slippageBpsOf(slippageBps);
  const excluded = excludeDexes.filter(Boolean);
  const without = excluded.length ? `&excludeDexes=${encodeURIComponent(excluded.join(","))}` : "";
  const accounts = maxAccounts >= 8 && maxAccounts <= 64 ? maxAccounts : 32;
  const direct = directOnly ? "&onlyDirectRoutes=true" : "";
  return `/swap/v1/quote?inputMint=${encodeURIComponent(inputMint)}&outputMint=${encodeURIComponent(outputMint)}&amount=${encodeURIComponent(amount)}&slippageBps=${slip}${direct}&maxAccounts=${accounts}${without}${fee}${version}`;
}

/** jup.ag and its subdomains. The order API on those pages is rebuilt from the lite quote. */
export function isJupiterHost(origin: string): boolean {
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return host === "jup.ag" || host.endsWith(".jup.ag");
  } catch {
    return false;
  }
}

export function rfqRouteMessage(ids: string[]): string | null {
  for (const id of ids) {
    if (id === JUPITERZ_PROGRAM || id === JUPITER_RFQ_PROGRAM) return JUPITERZ_MESSAGE;
  }
  return null;
}

/** An Ultra `/order` body the vault must not sign. The page should never receive one. */
export function jupiterOrderIsBlocked(body: string): boolean {
  if (body.includes(JUPITERZ_PROGRAM) || body.includes(JUPITER_RFQ_PROGRAM)) return true;
  return /"router"\s*:\s*"jupiterz"/i.test(body);
}

/**
 * jup.ag verifies the returned signature against the vault address. That
 * address is a program address, so the check cannot pass. These are the
 * refusals that mean "keep the bytes you were given and go on to /execute".
 */
export function jupiterWillAcceptSignedBytes(message: string): boolean {
  return message.includes("changed this transaction before signing it")
    || message.includes("returned an invalid transaction signature")
    || message.includes("returned different transaction message bytes");
}

export interface JupiterOrderQuery {
  inputMint: string;
  outputMint: string;
  amount: string;
  taker: string;
  slippageBps: number;
}

/** Parameters from a jup.ag `/order` request. The body fills anything the query omitted. */
export function jupiterOrderQuery(url: string, body?: string): JupiterOrderQuery | null {
  let parsed: URL;
  try { parsed = new URL(url); }
  catch { return null; }
  const host = parsed.hostname.toLowerCase();
  const jupiterApi = host === "api.jup.ag" || host === "lite-api.jup.ag" || host === "jup.ag" || host.endsWith(".jup.ag");
  if (!jupiterApi || !parsed.pathname.includes("/order")) return null;
  let extra: Record<string, unknown> = {};
  if (body) {
    try {
      const json = JSON.parse(body) as Record<string, unknown>;
      if (json && typeof json === "object") extra = json;
    } catch { /* query string only */ }
  }
  const read = (key: string) => {
    const fromQuery = parsed.searchParams.get(key);
    if (fromQuery) return fromQuery;
    const value = extra[key];
    return typeof value === "string" || typeof value === "number" ? String(value) : "";
  };
  const inputMint = read("inputMint");
  const outputMint = read("outputMint");
  const amount = read("amount");
  const taker = read("taker") || read("userPublicKey");
  const slippage = Number(read("slippageBps") || "50");
  if (!inputMint || !outputMint || !/^[0-9]+$/.test(amount)) return null;
  return { inputMint, outputMint, amount, taker, slippageBps: Number.isFinite(slippage) && slippage > 0 ? slippage : 50 };
}

/**
 * Whether the wallet should rebuild a jup.ag `/order` instead of letting it through.
 * Only when this wallet is connected on the page and the order is not for another
 * wallet's address. Otherwise jup.ag breaks for people swapping with Phantom or Solflare
 * while Aetherbase is installed. An order with no taker, or one that cannot be read,
 * is still rebuilt while connected, so the vault never receives a JupiterZ order.
 */
export function jupiterOrderIsOurs(url: string, body: string, connected: string | null): boolean {
  if (!connected) return false;
  const taker = jupiterOrderQuery(url, body)?.taker ?? "";
  return taker === "" || taker === connected;
}

/**
 * Unsigned swap the jup.ag page hands back to the wallet. The vault is the
 * fee payer and the only signer. The wallet then wraps these instructions.
 */
export function compileQuotedSwap(args: {
  vault: Uint8Array;
  blockhash: Uint8Array;
  instructions: JupiterInstruction[];
  lookups?: AddressLookup[];
}): Uint8Array {
  const vaultKey = b58encode(args.vault);
  return compileV0({
    payer: args.vault,
    blockhash: args.blockhash,
    lookups: args.lookups,
    instructions: args.instructions.map((ix) => ({
      programId: b58decode(ix.programId),
      data: fromB64(ix.data),
      keys: ix.accounts.map((account) => ({
        pubkey: b58decode(account.pubkey),
        isSigner: account.isSigner && account.pubkey === vaultKey,
        isWritable: account.isWritable,
      })),
    })),
  });
}

/** Lamports a quote's compute-budget instructions will charge, and the rent its setup transfers name. */
export function quotedCosts(instructions: JupiterInstruction[]): { prioritizationFeeLamports: number; rentFeeLamports: number } {
  let price = 0n;
  let limit = 0n;
  let rent = 0;
  for (const ix of instructions) {
    const data = fromB64(ix.data || "");
    if (ix.programId === COMPUTE_BUDGET_PROGRAM && data[0] === 2 && data.length >= 5) {
      limit = BigInt(new DataView(data.buffer, data.byteOffset + 1, 4).getUint32(0, true));
    }
    if (ix.programId === COMPUTE_BUDGET_PROGRAM && data[0] === 3 && data.length >= 9) {
      price = new DataView(data.buffer, data.byteOffset + 1, 8).getBigUint64(0, true);
    }
    if (ix.programId === SYSTEM_PROGRAM && data.length >= 12 && data[0] === 2) {
      rent += Number(new DataView(data.buffer, data.byteOffset + 4, 8).getBigUint64(0, true));
    }
  }
  const priority = price > 0n && limit > 0n ? Number(price * limit / 1_000_000n) : 0;
  return { prioritizationFeeLamports: priority, rentFeeLamports: rent };
}

/** otherAmount / inAmount, the minimum price the quote still honors. */
export function guaranteedPrice(outAmount: string, inAmount: string): string {
  if (!/^[0-9]+$/.test(outAmount) || !/^[0-9]+$/.test(inAmount) || inAmount === "0") return "0";
  const scale = 1_000_000_000_000n;
  const ratio = (BigInt(outAmount) * scale) / BigInt(inAmount);
  const whole = ratio / scale;
  const frac = (ratio % scale).toString().padStart(12, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

export interface JupiterOrderQuote {
  inAmount: string;
  outAmount: string;
  otherAmountThreshold?: string;
  priceImpactPct?: string | number;
  routePlan?: unknown[];
  swapMode?: string;
  platformFee?: { amount?: string; feeBps?: number } | null;
  swapUsdValue?: number;
  timeTaken?: number;
}

/**
 * The jup.ag `/order` body. The page rejects a response that omits these
 * fields. Values come from the lite quote, the swap instructions, and the
 * blockhash used to build `transaction`.
 */
export function jupiterOrderResponse(args: {
  inputMint: string;
  outputMint: string;
  taker: string;
  slippageBps: number;
  quote: JupiterOrderQuote;
  transaction: string;
  transactionVersion: 0 | 1;
  lastValidBlockHeight: string;
  inUsdValue: number;
  outUsdValue: number;
  signatureFeeLamports: number;
  prioritizationFeeLamports: number;
  rentFeeLamports: number;
  requestId: string;
}): Record<string, unknown> {
  const threshold = args.quote.otherAmountThreshold ?? args.quote.outAmount;
  const impactRaw = Number(args.quote.priceImpactPct ?? 0);
  const priceImpact = Number.isFinite(impactRaw) ? impactRaw * 100 : 0;
  const feeBps = args.quote.platformFee?.feeBps ?? 0;
  const swapUsd = typeof args.quote.swapUsdValue === "number" && Number.isFinite(args.quote.swapUsdValue) ? args.quote.swapUsdValue : args.inUsdValue;
  const taken = Number(args.quote.timeTaken ?? 0);
  const totalTime = Number.isFinite(taken) && taken > 0 ? Math.max(1, Math.round(taken < 10 ? taken * 1000 : taken)) : 1;
  return {
    mode: "manual",
    inputMint: args.inputMint,
    outputMint: args.outputMint,
    inAmount: args.quote.inAmount,
    outAmount: args.quote.outAmount,
    inUsdValue: args.inUsdValue,
    outUsdValue: args.outUsdValue,
    swapUsdValue: swapUsd,
    priceImpact,
    priceImpactPct: String(args.quote.priceImpactPct ?? "0"),
    otherAmountThreshold: threshold,
    swapMode: args.quote.swapMode ?? "ExactIn",
    slippageBps: args.slippageBps,
    routePlan: args.quote.routePlan ?? [],
    feeMint: args.inputMint,
    feeBps,
    platformFee: { feeBps, feeMint: args.inputMint },
    jitOptimized: false,
    signatureFeeLamports: args.signatureFeeLamports,
    signatureFeePayer: args.taker,
    prioritizationFeeLamports: args.prioritizationFeeLamports,
    prioritizationFeePayer: args.prioritizationFeeLamports > 0 ? args.taker : null,
    rentFeeLamports: args.rentFeeLamports,
    rentFeePayer: args.rentFeeLamports > 0 ? args.taker : null,
    swapType: "aggregator",
    router: "metis",
    transactionVersion: args.transactionVersion,
    transaction: args.transaction,
    lastValidBlockHeight: args.lastValidBlockHeight,
    gasless: false,
    requestId: args.requestId,
    totalTime,
    taker: args.taker,
    guaranteedPrice: false,
  };
}

/** Every instruction Jupiter returned, including setup and cleanup. */
export function quotedSwapInstructions(body: JupiterSwapInstructions): JupiterInstruction[] {
  return [
    ...(body.computeBudgetInstructions ?? []),
    ...(body.setupInstructions ?? []),
    body.swapInstruction,
    ...(body.otherInstructions ?? []),
    body.cleanupInstruction ?? undefined,
    body.tokenLedgerInstruction ?? undefined,
  ].filter((ix): ix is JupiterInstruction => !!ix);
}

function hopKept(ix: JupiterInstruction | null | undefined): ix is JupiterInstruction {
  return !!ix && ix.programId !== COMPUTE_BUDGET_PROGRAM;
}

/** First-leg setup, including a wrapped-SOL account create the ledger then reads. */
export function hopSetupInstructions(body: JupiterSwapInstructions): JupiterInstruction[] {
  return (body.setupInstructions ?? []).filter(hopKept);
}

/** Swap, other, and cleanup instructions, without setup or the token ledger. */
export function hopSwapInstructions(body: JupiterSwapInstructions): JupiterInstruction[] {
  return [
    body.swapInstruction,
    ...(body.otherInstructions ?? []),
    body.cleanupInstruction ?? undefined,
  ].filter(hopKept);
}

/** Route instructions without the token ledger, which a hop places after first-leg setup. */
export function hopRouteInstructions(body: JupiterSwapInstructions): JupiterInstruction[] {
  return [...hopSetupInstructions(body), ...hopSwapInstructions(body)];
}

/**
 * First-leg setup, ledger, first swap, second swap. Setup opens the WSOL
 * account when needed. The ledger then records that balance, so the second
 * leg spends only what the first leg produced.
 */
export function assembleHopInstructions(first: JupiterSwapInstructions, second: JupiterSwapInstructions, close?: JupiterInstruction | null): JupiterInstruction[] {
  if (!second.tokenLedgerInstruction) throw new Error("Jupiter did not return a route for this pair.");
  const firstSetup = hopSetupInstructions(first);
  const instructions = [
    ...firstSetup,
    second.tokenLedgerInstruction,
    ...hopSwapInstructions(first),
    ...withoutRepeatedAtaCreates(firstSetup, hopRouteInstructions(second)),
  ];
  if (close) instructions.push(close);
  return instructions;
}

/** Close a wrapped-SOL account this hop opened, returning rent and leftover SOL to `dest`. */
export function closeHopWsol(owner: string, dest: string): JupiterInstruction {
  const ata = b58encode(associatedTokenAddress(b58decode(owner), b58decode(WSOL)));
  return {
    programId: TOKEN_PROGRAM,
    data: btoa(String.fromCharCode(9)),
    accounts: [
      { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: dest, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false },
    ],
  };
}

/** Compound the two hop legs. Jupiter's priceImpactPct is a fraction. */
export function combinedPriceImpact(first?: string | number, second?: string | number): string {
  const a = Number(first ?? 0);
  const b = Number(second ?? 0);
  const left = Number.isFinite(a) ? a : 0;
  const right = Number.isFinite(b) ? b : 0;
  return String(1 - (1 - left) * (1 - right));
}

/** Simulation text for a route whose programs exceed the loaded-accounts cap. */
export function loadedAccountsMessage(error: unknown): string | null {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : JSON.stringify(error ?? "");
  return /MaxLoadedAccountsDataSizeExceeded/i.test(text) ? ROUTE_TOO_LARGE : null;
}

/**
 * Fee token account. `tokenProgram` is the mint's owner: classic SPL Token or
 * Token-2022. The default is classic SPL Token.
 */
export function swapFeeAccount(feeWallet: string, mint: string, tokenProgram = TOKEN_PROGRAM): string {
  return b58encode(associatedTokenAddress(b58decode(feeWallet), b58decode(mint), b58decode(tokenProgram)));
}

/**
 * Charge the fee only when the derived account already exists and its program
 * is SPL Token or Token-2022. A missing account returns null. Callers that owe
 * a fee must refuse the swap rather than continue with no fee.
 */
export function feeCharge(args: {
  inputMint: string;
  outputMint: string;
  feeWallet: string;
  tokenProgram: string;
  ataExists: boolean;
}): { mint: string; side: FeeSide; account: string; tokenProgram: string; instructionVersion: "V2" | null } | null {
  if (!args.feeWallet || !args.ataExists) return null;
  if (args.tokenProgram !== TOKEN_PROGRAM && args.tokenProgram !== TOKEN_2022_PROGRAM) return null;
  const picked = feeMintForSwap(args.inputMint, args.outputMint);
  if (!picked) return null;
  return {
    mint: picked.mint,
    side: picked.side,
    account: swapFeeAccount(args.feeWallet, picked.mint, args.tokenProgram),
    tokenProgram: args.tokenProgram,
    instructionVersion: args.tokenProgram === TOKEN_2022_PROGRAM ? "V2" : null,
  };
}

/**
 * Fee in raw units of the mint being charged.
 * An output-side fee is taken from the amount the user receives, so
 * `out * bps / (10000 - bps)`. Jupiter's `platformFee.amount` wins for that side.
 * An input-side fee is `inAmount * bps / 10000`. The reported quote amount is
 * not used for that side, because the quote does not say which mint it is in.
 */
export function swapFeeRaw(amount: string, reported?: string, bps = SWAP_FEE_BPS, side: FeeSide = "output"): string {
  if (side === "output" && reported && /^[0-9]+$/.test(reported) && reported !== "0") return reported;
  const n = BigInt(amount);
  if (side === "input") return (n * BigInt(bps) / 10_000n).toString();
  const den = 10_000n - BigInt(bps);
  if (den <= 0n) return "0";
  return (n * BigInt(bps) / den).toString();
}

/** Jupiter v6 swaps whose last byte is the platform fee. The relayer's SWAP_LAYOUTS lists the same names. */
const FEE_LAST = new Set([
  "route", "route_with_token_ledger", "shared_accounts_route", "shared_accounts_route_with_token_ledger", "shared_accounts_exact_out_route",
].map((name) => sha256(new TextEncoder().encode(`global:${name}`)).slice(0, 8).join()));

/**
 * The AetherBase fee inside a swap an app asks for. jup.ag orders are rebuilt with it, so the
 * approval window has to say so. Null when no Jupiter instruction pays the fee wallet.
 */
export function aetherFeeInRequest(
  instructions: { program: Uint8Array; accounts: { key: Uint8Array }[]; data: Uint8Array }[],
  feeWallet: string,
): { label: string; value: string } | null {
  if (!feeWallet) return null;
  for (const ix of instructions) {
    if (b58encode(ix.program) !== JUPITER_PROGRAM) continue;
    const keys = new Set(ix.accounts.map((account) => b58encode(account.key)));
    // `route` does not name the input mint, and the fee can be in it.
    const paid = [...new Set([...FEE_MINTS, ...keys])].some((mint) =>
      [TOKEN_PROGRAM, TOKEN_2022_PROGRAM].some((program) => keys.has(swapFeeAccount(feeWallet, mint, program))));
    if (!paid) continue;
    const bps = FEE_LAST.has(ix.data.slice(0, 8).join()) ? ix.data[ix.data.length - 1] : null;
    if (bps === 0) continue;
    return { label: bps ? feeLineLabel(bps) : "Aetherbase fee", value: "Included in this swap" };
  }
  return null;
}

export function aetherFeeLine(amountRaw: string, decimals: number, symbol: string, bps = SWAP_FEE_BPS): { label: string; value: string } {
  return { label: feeLineLabel(bps), value: `${formatAmount(amountRaw, decimals)} ${symbol}` };
}

/** Fee row on a quote or a review. Qualifying holders see 0% · FREE, not a zero token amount. */
export function displayedSwapFee(
  actionsFree: boolean,
  fee?: { amount: string; decimals: number; symbol: string; bps?: number } | null,
): { label: string; value: string } | null {
  if (actionsFree) return { label: "Aetherbase fee", value: "Free" };
  if (!fee) return null;
  return aetherFeeLine(fee.amount, fee.decimals, fee.symbol, fee.bps);
}

/** Quote summary the swap screen and its tests share. */
export function quoteFeeBreakdown(args: {
  actionsFree: boolean;
  bps: number;
  amountRaw: string;
  decimals: number;
  symbol: string;
  priceImpactPct: string;
  route: string;
  slippageBps: number;
  inAmount: string;
  outAmount: string;
}): {
  feeLabel: string;
  feeValue: string;
  platformFeeBps: number;
  impact: string;
  route: string;
  slippage: string;
  inAmount: string;
  outAmount: string;
} {
  const fee = displayedSwapFee(args.actionsFree, {
    amount: args.amountRaw,
    decimals: args.decimals,
    symbol: args.symbol,
    bps: args.bps,
  });
  const slip = args.slippageBps / 100;
  return {
    feeLabel: fee?.label ?? feeLineLabel(args.bps),
    feeValue: fee?.value ?? "",
    platformFeeBps: args.actionsFree ? 0 : args.bps,
    impact: args.priceImpactPct,
    route: args.route,
    slippage: `${slip}%`,
    inAmount: args.inAmount,
    outAmount: args.outAmount,
  };
}

/**
 * What the pre-sign card shows for a swap: the Aetherbase fee, the chain fee,
 * and whether the simulation listed balance changes and warnings.
 */
export function swapReviewModel(args: {
  actionsFree: boolean;
  fee: { label: string; value: string } | null;
  relayer: boolean;
  changes: { direction: string }[];
  warnings: { text: string }[];
}): { feeLabel: string; feeValue: string; chainNote: string; balanceChanges: number; warnings: number } {
  const fee = args.actionsFree ? displayedSwapFee(true, null) : args.fee;
  return {
    feeLabel: fee?.label ?? "Aetherbase fee",
    feeValue: fee?.value ?? "",
    chainNote: args.relayer ? HOLDER_COPY.relayerPays : HOLDER_COPY.chainFee,
    balanceChanges: args.changes.length,
    warnings: args.warnings.length,
  };
}

export function swapPreviewLines(
  pay: SwapLeg,
  receive: SwapLeg,
  instructions: number,
  fee?: { amount: string; decimals: number; symbol: string; bps?: number },
  tokenAccountRent?: bigint,
): { label: string; value: string }[] {
  const paySymbol = pay.mint === WSOL ? "SOL" : pay.symbol;
  const receiveSymbol = receive.mint === WSOL ? "SOL" : receive.symbol;
  const lines = [
    { label: "You pay", value: `${formatAmount(pay.amount, pay.decimals)} ${paySymbol}` },
    { label: "You receive", value: `at least ${formatAmount(receive.amount, receive.decimals)} ${receiveSymbol}` },
  ];
  if (tokenAccountRent && tokenAccountRent > 0n) {
    lines.splice(1, 0, { label: "Token account rent", value: `${formatAmount(tokenAccountRent.toString(), 9)} SOL` });
  }
  if (fee) lines.push(aetherFeeLine(fee.amount, fee.decimals, fee.symbol, fee.bps));
  lines.push({ label: "Route", value: `${instructions} Jupiter instruction${instructions === 1 ? "" : "s"}` });
  return lines;
}
