// Turns a Jupiter swap-instructions response into one vault CPI. Compute-budget
// instructions stay outside the vault. The vault is the only signer of the route.
import { COMPUTE_BUDGET_PROGRAM, SOLANA_PROGRAM_ID, SWAP_FEE_BPS, WSOL } from "./solana-net.js";
import { associatedTokenAddress, b58decode, b58encode, cpiAction, type CpiIx } from "./solana-vault.js";
import { compileV0, setComputeUnitLimit, setComputeUnitPrice, type AddressLookup } from "./solana-tx.js";

export const SWAP_CU_LIMIT = 1_400_000;
/** Small enough that priority lamports stay under the relayer's cap. Not a charge. */
export const SWAP_CU_PRICE = 1_000n;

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

/** Outer transaction: compute budget, then one vault instruction that CPIs the route. */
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
  const data = args.spendData;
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
        data,
        keys: order.map((key) => ({ pubkey: key, isSigner: false, isWritable: same(key, args.vault) || writable.has(b58encode(key)) })),
      },
    ],
  });
}

/**
 * Quote URL. `feeBps` is omitted when the fee wallet is unset, so Jupiter charges nothing.
 * Exact-in swaps take the platform fee from the output mint.
 */
export function jupiterQuotePath(inputMint: string, outputMint: string, amount: string, feeBps: number | null): string {
  const fee = feeBps && feeBps > 0 ? `&platformFeeBps=${feeBps}` : "";
  return `/swap/v1/quote?inputMint=${encodeURIComponent(inputMint)}&outputMint=${encodeURIComponent(outputMint)}&amount=${encodeURIComponent(amount)}&slippageBps=50&onlyDirectRoutes=true&maxAccounts=32${fee}`;
}

/**
 * Token account that receives the platform fee. Jupiter requires one associated
 * account of the fee wallet for the mint it charges (the output mint on an exact-in swap).
 */
export function swapFeeAccount(feeWallet: string, mint: string): string {
  return b58encode(associatedTokenAddress(b58decode(feeWallet), b58decode(mint)));
}

/**
 * Fee in raw token units. Jupiter's `outAmount` is what the user receives after the fee,
 * so the fee is `out * bps / (10000 - bps)`. A reported `platformFee.amount` wins when present.
 */
export function swapFeeRaw(outAmount: string, reported?: string, bps = SWAP_FEE_BPS): string {
  if (reported && /^[0-9]+$/.test(reported) && reported !== "0") return reported;
  const out = BigInt(outAmount);
  const den = 10_000n - BigInt(bps);
  if (den <= 0n) return "0";
  return (out * BigInt(bps) / den).toString();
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
  lines.push({ label: "Route", value: `${instructions} instruction${instructions === 1 ? "" : "s"} inside the vault` });
  return lines;
}
