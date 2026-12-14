// A swap withdraws SOL to the signing key, then Jupiter swaps from that key.
// The system program refuses to debit the vault: the vault account carries data.
import { ATA_PROGRAM, COMPUTE_BUDGET_PROGRAM, SOLANA_PROGRAM_ID, SWAP_FEE_BPS, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, WSOL } from "./solana-net.js";
import { associatedTokenAddress, b58decode, b58encode, cpiAction, type CpiIx } from "./solana-vault.js";
import { compileV0, setComputeUnitLimit, setComputeUnitPrice, type AddressLookup } from "./solana-tx.js";
import { V1_PACKET, compileV1 } from "./solana-v1.js";

export const SWAP_CU_LIMIT = 1_400_000;
/** Small enough that priority lamports stay under the relayer's cap. Not a charge. */
export const SWAP_CU_PRICE = 1_000n;
/**
 * Jupiter's program is about 2.9 MiB, and a direct route also loads the pool's
 * program. A v1 swap has no lookup tables, so this limit has to cover all of
 * them. 4 MiB was not enough on mainnet. The relayer allows 8 MiB.
 */
export const SWAP_LOADED_DATA = 8 * 1024 * 1024;
/** Same cost as SWAP_CU_PRICE micro-lamports across SWAP_CU_LIMIT units. v1 wants the total. */
const SWAP_PRIORITY_LAMPORTS = 1_400;
/**
 * Rent for the signing key's wrapped-SOL account and the vault's USDC account,
 * with room for the immutable-owner extension. The wrapped-SOL rent comes back
 * when Jupiter closes that account. The vault pays it because the signing key starts empty.
 */
export const SWAP_RENT_LAMPORTS = 7_000_000n;

export interface SwapLeg { symbol: string; amount: string; decimals: number; mint: string }

export interface JupiterAccount { pubkey: string; isSigner: boolean; isWritable: boolean }
export interface JupiterInstruction { programId: string; accounts: JupiterAccount[]; data: string }
export interface JupiterSwapInstructions {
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
export function swapCpiAction(vault: Uint8Array, inner: JupiterInstruction[]): Uint8Array {
  const vaultKey = b58encode(vault);
  const cpi: CpiIx[] = inner.map((ix) => ({
    program: b58decode(ix.programId),
    data: fromB64(ix.data),
    accounts: ix.accounts.map((account) => {
      if (account.isSigner && account.pubkey !== vaultKey) throw new Error("the route asks another account to sign");
      return { key: b58decode(account.pubkey), signer: account.isSigner, writable: account.isWritable };
    }),
  }));
  const order = accountOrder(vault, cpi);
  return cpiAction(cpi, order);
}

function accountOrder(vault: Uint8Array, cpi: CpiIx[]): Uint8Array[] {
  const order = [vault];
  const push = (key: Uint8Array) => {
    if (!order.some((have) => same(have, key))) order.push(key);
  };
  for (const ix of cpi) {
    push(ix.program);
    for (const account of ix.accounts) push(account.key);
  }
  return order;
}

/** Outer transaction: compute budget, then one vault instruction that CPIs the route. Kept for a route that still fits. */
export function compileVaultSwap(args: {
  feePayer: Uint8Array;
  vault: Uint8Array;
  blockhash: Uint8Array;
  spendData: Uint8Array;
  inner: JupiterInstruction[];
  lookups: AddressLookup[];
}): Uint8Array {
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
  const compute = b58decode(COMPUTE_BUDGET_PROGRAM);
  const program = b58decode(SOLANA_PROGRAM_ID);
  return compileV0({
    payer: args.feePayer,
    blockhash: args.blockhash,
    lookups: args.lookups,
    instructions: [
      { programId: compute, keys: [], data: setComputeUnitLimit(SWAP_CU_LIMIT) },
      { programId: compute, keys: [], data: setComputeUnitPrice(SWAP_CU_PRICE) },
      {
        programId: program,
        data: args.spendData,
        keys: order.map((key) => ({ pubkey: key, isSigner: false, isWritable: same(key, args.vault) || writable.has(b58encode(key)) })),
      },
    ],
  });
}

/**
 * One v1 transaction. The vault first pays SOL to the signing key, which has no
 * account data, and Jupiter then swaps from that key into the vault's USDC account.
 * A vault CPI of the same route cannot: the system program rejects a transfer
 * whose source carries data. v1 has no lookup tables, so every account is inline.
 */
export function compileSplitSwap(args: {
  feePayer: Uint8Array;
  user: Uint8Array;
  vault: Uint8Array;
  blockhash: Uint8Array;
  withdrawData: Uint8Array;
  outputMint: Uint8Array;
  inner: JupiterInstruction[];
  /** Init and funding, in tests. Accounts must already be the fee payer, the vault, or the system program. */
  leading?: { program: Uint8Array; accounts: Uint8Array[]; data: Uint8Array }[];
}): Uint8Array {
  const system = b58decode(SYSTEM_PROGRAM);
  const token = b58decode(TOKEN_PROGRAM);
  const ataProgram = b58decode(ATA_PROGRAM);
  const vaultProgram = b58decode(SOLANA_PROGRAM_ID);
  const userKey = b58encode(args.user);
  const instructions: { program: Uint8Array; accounts: Uint8Array[]; data: Uint8Array }[] = [{
    program: vaultProgram,
    accounts: [args.vault, args.user, system],
    data: args.withdrawData,
  }];
  const writable = new Set<string>([b58encode(args.vault)]);
  const mentioned: Uint8Array[] = [args.vault, system, vaultProgram];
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
  for (const ix of args.inner) {
    if (ix.programId === COMPUTE_BUDGET_PROGRAM) continue;
    add(b58decode(ix.programId), ix.accounts.map((account) => {
      if (account.isSigner && account.pubkey !== userKey) throw new Error("the route asks another account to sign");
      return { key: b58decode(account.pubkey), writable: account.isWritable };
    }), fromB64(ix.data));
  }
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

/** Mainnet mints Jupiter may charge, in the order the wallet prefers. */
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const FEE_MINTS = [WSOL, USDC_MINT, USDT_MINT] as const;

export type FeeSide = "input" | "output";

/**
 * Which mint pays the 0.8% fee. Wrapped SOL wins, then USDC, then USDT, on
 * whichever side of the pair that mint is. Anything else uses the output mint.
 */
export function feeMintForSwap(inputMint: string, outputMint: string): { mint: string; side: FeeSide } {
  for (const mint of FEE_MINTS) {
    if (inputMint === mint) return { mint, side: "input" };
    if (outputMint === mint) return { mint, side: "output" };
  }
  return { mint: outputMint, side: "output" };
}

export function feeMintDisplay(mint: string, decimals?: number): { symbol: string; decimals: number } | null {
  if (mint === WSOL) return { symbol: "SOL", decimals: 9 };
  if (mint === USDC_MINT) return { symbol: "USDC", decimals: 6 };
  if (mint === USDT_MINT) return { symbol: "USDT", decimals: 6 };
  if (typeof decimals === "number" && decimals >= 0 && decimals <= 18) return { symbol: "token", decimals };
  return null;
}

/**
 * Quote URL. `feeBps` is omitted when no fee account will be passed, so Jupiter
 * charges nothing. `instructionVersion=V2` is added only with a fee, and only
 * for a Token-2022 fee mint.
 */
export function jupiterQuotePath(inputMint: string, outputMint: string, amount: string, feeBps: number | null, instructionVersion?: "V2" | null): string {
  const fee = feeBps && feeBps > 0 ? `&platformFeeBps=${feeBps}` : "";
  const version = fee && instructionVersion === "V2" ? "&instructionVersion=V2" : "";
  return `/swap/v1/quote?inputMint=${encodeURIComponent(inputMint)}&outputMint=${encodeURIComponent(outputMint)}&amount=${encodeURIComponent(amount)}&slippageBps=50&onlyDirectRoutes=true&maxAccounts=32${fee}${version}`;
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
 * is SPL Token or Token-2022. A missing account returns null so the swap can
 * proceed with no fee.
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

export function aetherFeeLine(amountRaw: string, decimals: number, symbol: string): { label: string; value: string } {
  return { label: "Aetherbase fee 0.8%", value: `${formatAmount(amountRaw, decimals)} ${symbol}` };
}

export function swapPreviewLines(pay: SwapLeg, receive: SwapLeg, instructions: number, fee?: { amount: string; decimals: number; symbol: string }): { label: string; value: string }[] {
  const paySymbol = pay.mint === WSOL ? "SOL" : pay.symbol;
  const receiveSymbol = receive.mint === WSOL ? "SOL" : receive.symbol;
  const lines = [
    { label: "You pay", value: `${formatAmount(pay.amount, pay.decimals)} ${paySymbol}` },
    { label: "You receive", value: `at least ${formatAmount(receive.amount, receive.decimals)} ${receiveSymbol}` },
  ];
  if (fee) lines.push(aetherFeeLine(fee.amount, fee.decimals, fee.symbol));
  lines.push({ label: "Route", value: `${instructions} Jupiter instruction${instructions === 1 ? "" : "s"}` });
  return lines;
}
