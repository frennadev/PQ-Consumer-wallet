// Pre-sign picture of a Solana transaction: network fee, balance deltas, and
// instruction warnings. Pure. The background fills in RPC results.
import { AETHER_DECIMALS, AETHER_MINT } from "../../../relayer/src/tiers.js";
import { ATA_PROGRAM, COMPUTE_BUDGET_PROGRAM, SOLANA_CLUSTERS, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, WSOL } from "./solana-net.js";
import { formatToken } from "./solana-ux.js";
import { b58decode, b58encode, findPursePda } from "./solana-vault.js";
import { parseDappTransaction, type ParsedAccount, type ParsedIx, type ParsedTx } from "./solana-dapp.js";
import { decodeIntegrityWarnings, decodeParsedTx, type DecodedInstruction } from "./solana-decode.js";
import { expiryWarning, inspectExpiryBatch, type TxExpiry } from "./solana-expiry.js";

const LAMPORTS_PER_SIGNATURE = 5_000n;
/** Budget used when the transaction sets a price and does not set a limit. */
const DEFAULT_COMPUTE_UNITS = 200_000;
const MAX_U64 = (1n << 64n) - 1n;
const USDC_MAINNET = SOLANA_CLUSTERS["mainnet-beta"].usdc;
const USDC_DEVNET = SOLANA_CLUSTERS.devnet.usdc;
const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

export const SIM_UNAVAILABLE_TEXT = "Simulation unavailable. Review carefully.";
export const SIM_REVERT_TEXT = "Transaction is likely to fail";
export const NO_BALANCE_CHANGES = "No balance changes";

const KNOWN_MINTS: Record<string, { symbol: string; decimals: number }> = {
  [WSOL]: { symbol: "Wrapped SOL", decimals: 9 },
  [USDC_MAINNET]: { symbol: "USDC", decimals: 6 },
  [USDC_DEVNET]: { symbol: "USDC", decimals: 6 },
  [USDT_MINT]: { symbol: "USDT", decimals: 6 },
  [AETHER_MINT]: { symbol: "$AETHER", decimals: AETHER_DECIMALS },
};

export interface MintMeta { symbol?: string; decimals?: number }

export interface PreviewAccount {
  lamports: bigint;
  /** Program that owns the account. Empty when the account does not exist. */
  program: string;
  data: Uint8Array | null;
}

export interface PreviewWarning {
  level: "danger" | "warn";
  code:
    | "delegate-approval"
    | "authority-transfer"
    | "close-account"
    | "high-outflow"
    | "simulation-revert"
    | "simulation-unavailable"
    | "non-expiring"
    | "unknown-instruction"
    | "partial-decode"
    | "trailing-bytes";
  /** Authority transfer, delegate approval, incomplete decode, or a simulated revert. */
  highSeverity: boolean;
  text: string;
}

export interface AssetChange {
  mint: string;
  symbol: string;
  decimals: number;
  /** Signed raw units. Negative leaves the wallet. The SOL figure excludes the network fee. */
  delta: bigint;
  /** Absolute amount and symbol, without a sign. */
  text: string;
  direction: "out" | "in";
}

export interface SignPreview {
  status: "ok" | "reverted" | "unavailable";
  changes: AssetChange[];
  feeLamports: bigint;
  feeText: string;
  feeNote: string;
  priorityFee: boolean;
  warnings: PreviewWarning[];
  needsAck: boolean;
  expiry: TxExpiry;
  decoded: DecodedInstruction[];
}

/** Wire form. Bigints cannot cross the extension message channel. */
export interface SignPreviewJson {
  status: SignPreview["status"];
  changes: { mint: string; symbol: string; decimals: number; delta: string; text: string; direction: "out" | "in" }[];
  feeLamports: string;
  feeText: string;
  feeNote: string;
  priorityFee: boolean;
  warnings: PreviewWarning[];
  needsAck: boolean;
  expiry: TxExpiry;
  decoded: DecodedInstruction[];
}

export interface TxSimulation {
  /** The RPC call failed or timed out. */
  unavailable?: boolean;
  /** On-chain error from simulateTransaction. Null when the simulation ran. */
  err?: unknown;
  unitsConsumed?: number;
  /** Post-simulation accounts, keyed by address. Null means the account is gone. */
  post?: Record<string, PreviewAccount | null>;
  inner?: ParsedIx[];
}

export interface RawInnerInstruction {
  programIdIndex?: number;
  accounts?: number[];
  data?: string;
}

function u32(data: Uint8Array, offset: number): number {
  return new DataView(data.buffer, data.byteOffset + offset, 4).getUint32(0, true);
}

function u64(data: Uint8Array, offset: number): bigint {
  return new DataView(data.buffer, data.byteOffset + offset, 8).getBigUint64(0, true);
}

function ceilDiv(n: bigint, d: bigint): bigint {
  if (n <= 0n || d <= 0n) return 0n;
  return (n + d - 1n) / d;
}

export function truncateMint(mint: string): string {
  if (mint.length <= 10) return mint;
  return `${mint.slice(0, 4)}…${mint.slice(-4)}`;
}

function amountText(amount: bigint, decimals: number, symbol: string): string {
  const places = Math.min(9, Math.max(0, decimals));
  return `${formatToken(amount < 0n ? -amount : amount, decimals, places)} ${symbol}`;
}

/** A real ticker. A four-character slice of a mint is not one. */
function cleanSymbol(symbol: string | undefined): string | undefined {
  const text = symbol?.trim();
  if (!text) return undefined;
  if (text.length <= 4 && /[a-z]/.test(text)) return undefined;
  return text;
}

export function mintLabel(mint: string, meta?: MintMeta): { symbol: string; decimals: number } {
  const known = KNOWN_MINTS[mint];
  const decimals = meta?.decimals ?? known?.decimals ?? 0;
  const symbol = cleanSymbol(meta?.symbol) || known?.symbol || truncateMint(mint);
  return { symbol, decimals: decimals >= 0 && decimals <= 18 ? decimals : 0 };
}

/** Decimals byte of an SPL or Token-2022 mint account. */
export function readMintDecimals(data: Uint8Array | null): number | null {
  if (!data || data.length < 45) return null;
  const decimals = data[44];
  return decimals <= 18 ? decimals : null;
}

/** SPL and Token-2022 token accounts. Mints are left out. */
export function readTokenAccount(program: string, data: Uint8Array | null): { mint: Uint8Array; owner: Uint8Array; amount: bigint } | null {
  if (!data) return null;
  if (program !== TOKEN_PROGRAM && program !== TOKEN_2022_PROGRAM) return null;
  const extended = program === TOKEN_2022_PROGRAM && data.length > 165 && data[165] === 2;
  if (data.length !== 165 && !extended) return null;
  if (data.length < 72) return null;
  return {
    mint: data.subarray(0, 32),
    owner: data.subarray(32, 64),
    amount: u64(data, 64),
  };
}

function tokenPosition(account: PreviewAccount | null | undefined, owner: string): { mint: string; amount: bigint } | null {
  if (!account) return null;
  const parsed = readTokenAccount(account.program, account.data);
  if (!parsed || b58encode(parsed.owner) !== owner) return null;
  return { mint: b58encode(parsed.mint), amount: parsed.amount };
}

/** Base signature fee plus a priority fee when a compute-budget price is set. */
export function networkFee(tx: ParsedTx): { lamports: bigint; priorityLamports: bigint } {
  let limit: number | null = null;
  let price = 0n;
  for (const ix of tx.instructions) {
    if (b58encode(ix.program) !== COMPUTE_BUDGET_PROGRAM || ix.data.length < 1) continue;
    if (ix.data[0] === 2 && ix.data.length >= 5) limit = u32(ix.data, 1);
    if (ix.data[0] === 3 && ix.data.length >= 9) price = u64(ix.data, 1);
  }
  const units = limit ?? DEFAULT_COMPUTE_UNITS;
  const priority = price > 0n ? ceilDiv(price * BigInt(units), 1_000_000n) : 0n;
  const signatures = BigInt(Math.max(1, tx.signers.length));
  return { lamports: signatures * LAMPORTS_PER_SIGNATURE + priority, priorityLamports: priority };
}

function keyAt(ix: ParsedIx, index: number): string | null {
  const account = ix.accounts[index];
  return account ? b58encode(account.key) : null;
}

function authorityName(kind: number): string {
  if (kind === 0) return "mint";
  if (kind === 1) return "freeze";
  if (kind === 2) return "account owner";
  if (kind === 3) return "close";
  return "authority";
}

/**
 * New authority packed by SPL Token and Token-2022.
 * The program's COption is a 4-byte tag plus the pubkey (38 bytes total).
 * A 1-byte tag (35 bytes) is accepted as well.
 */
function newAuthority(data: Uint8Array): string | null {
  if (data.length >= 38) {
    const tag = u32(data, 2);
    if (tag === 0) return null;
    if (tag === 1) return b58encode(data.subarray(6, 38));
  }
  if (data.length >= 3 && data[2] === 0) return null;
  if (data.length >= 35 && data[2] === 1) return b58encode(data.subarray(3, 35));
  return null;
}

export interface InspectContext {
  /** Token account address to mint address. */
  accounts?: Record<string, string>;
  mints?: Record<string, MintMeta>;
  /** Wallet address, so a close that pays this wallet can be told apart from a sweep. */
  owner?: string;
  /** The vault's SOL purse. It is the same wallet. */
  purse?: string | null;
}

function tokenAmountPhrase(account: string | null, amount: bigint | null, ctx: InspectContext, decimalsHint?: number): string {
  if (amount === null) return "an amount of tokens";
  const mint = account ? ctx.accounts?.[account] : undefined;
  const meta = mint ? ctx.mints?.[mint] : undefined;
  const label = mint ? mintLabel(mint, meta) : { symbol: "tokens", decimals: decimalsHint ?? 0 };
  const known = mint ? KNOWN_MINTS[mint]?.decimals : undefined;
  const decimals = meta?.decimals ?? known ?? decimalsHint ?? label.decimals;
  if (amount === MAX_U64) return `the maximum amount of ${label.symbol}`;
  return amountText(amount, decimals, label.symbol);
}

/**
 * Warnings from compiled instructions and from inner instructions returned by
 * simulation. Both use the same shapes.
 */
export function inspectInstructions(instructions: ParsedIx[], ctx: InspectContext = {}): PreviewWarning[] {
  const warnings: PreviewWarning[] = [];
  for (const ix of instructions) {
    const program = b58encode(ix.program);
    if (program === SYSTEM_PROGRAM && ix.data.length >= 4 && u32(ix.data, 0) === 1) {
      let next = "";
      if (ix.data.length >= 36) next = b58encode(ix.data.subarray(4, 36));
      warnings.push({
        level: "danger",
        code: "authority-transfer",
        highSeverity: true,
        text: next
          ? `This assigns account ownership to ${next}. The account would follow that program instead of its current one.`
          : "This assigns a new program owner to an account. The account would follow that program instead of its current one.",
      });
    }
    const tokenProgram = program === TOKEN_PROGRAM || program === TOKEN_2022_PROGRAM;
    if (!tokenProgram || ix.data.length < 1) continue;
    const op = ix.data[0];
    if ((op === 4 || op === 13) && ix.data.length >= 9) {
      const amount = u64(ix.data, 1);
      const decimalsHint = op === 13 && ix.data.length >= 10 ? ix.data[9] : undefined;
      const source = keyAt(ix, 0);
      const delegate = op === 13 ? keyAt(ix, 2) : keyAt(ix, 1);
      const phrase = tokenAmountPhrase(source, amount, ctx, decimalsHint);
      warnings.push({
        level: "danger",
        code: "delegate-approval",
        highSeverity: true,
        text: `This grants ${delegate ?? "another account"} spending rights over ${phrase}. They can move that amount later without a new signature.`,
      });
    }
    if (op === 6) {
      const kind = authorityName(ix.data.length > 1 ? ix.data[1] : -1);
      const next = newAuthority(ix.data);
      warnings.push({
        level: "danger",
        code: "authority-transfer",
        highSeverity: true,
        text: next
          ? `This changes a token authority (${kind}) to ${next}. Account or token authority is being handed over.`
          : `This clears a token authority (${kind}). Account or token authority is being removed.`,
      });
    }
    if (op === 9) {
      const dest = keyAt(ix, 1);
      const self = !!dest && (dest === ctx.owner || dest === ctx.purse);
      warnings.push({
        level: "warn",
        code: "close-account",
        highSeverity: false,
        text: self
          ? "This closes a token account and returns the rent in SOL to this wallet."
          : dest
            ? `This closes a token account and sweeps the rent in SOL to ${dest}.`
            : "This closes a token account and sweeps the rent in SOL to another address.",
      });
    }
  }
  return dedupeWarnings(warnings);
}

function dedupeWarnings(warnings: PreviewWarning[]): PreviewWarning[] {
  const seen = new Set<string>();
  return warnings.filter((warning) => {
    const key = `${warning.code}:${warning.text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** System-owned purse derived from the vault. Spendable SOL lives here. */
export function purseForVault(owner: string): string | null {
  try {
    const vault = b58decode(owner);
    if (vault.length !== 32) return null;
    return b58encode(findPursePda(vault).address);
  } catch {
    return null;
  }
}

function lamportsOf(account: PreviewAccount | null | undefined): bigint {
  return account?.lamports ?? 0n;
}

/** Vault SOL plus the purse, when the purse is part of this preview. */
export function combinedSolLamports(accounts: Record<string, PreviewAccount | null>, owner: string, purse?: string | null): bigint {
  const vault = lamportsOf(accounts[owner]);
  if (!purse || purse === owner) return vault;
  return vault + lamportsOf(accounts[purse]);
}

function purseInvolved(purse: string, transactions: ParsedTx[], pre: Record<string, PreviewAccount | null>): boolean {
  if (Object.prototype.hasOwnProperty.call(pre, purse) && pre[purse]) return true;
  for (const tx of transactions) {
    if (tx.keys.some((key) => b58encode(key) === purse)) return true;
    for (const ix of tx.instructions) {
      if (ix.accounts.some((account) => b58encode(account.key) === purse)) return true;
    }
  }
  return false;
}

/**
 * The wallet, its purse when present or named, its token accounts, and associated accounts this
 * transaction creates for it. In a vault wrap the app's instructions are packed inside one vault
 * instruction, so every writable token account, or account that does not exist yet, is watched
 * and its owner is read after the run.
 */
export function watchedAccounts(owner: string, transactions: ParsedTx[], pre: Record<string, PreviewAccount | null>, purse?: string | null, wrapped = false): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (address: string | null | undefined) => {
    if (!address || seen.has(address)) return;
    seen.add(address);
    out.push(address);
  };
  add(owner);
  const derived = purse === undefined ? purseForVault(owner) : purse;
  if (derived && derived !== owner && purseInvolved(derived, transactions, pre)) add(derived);
  for (const tx of transactions) {
    if (wrapped) {
      for (const ix of tx.instructions) for (const account of ix.accounts) {
        const address = b58encode(account.key);
        if (!account.writable || !Object.prototype.hasOwnProperty.call(pre, address)) continue;
        const before = pre[address];
        if (!before || readTokenAccount(before.program, before.data)) add(address);
      }
    }
    for (const ix of tx.instructions) {
      if (b58encode(ix.program) !== ATA_PROGRAM || ix.accounts.length < 3) continue;
      if (keyAt(ix, 2) === owner) add(keyAt(ix, 1));
    }
    for (const key of tx.keys) {
      const address = b58encode(key);
      if (tokenPosition(pre[address], owner)) add(address);
    }
  }
  return out;
}

/** SOL the fee payer sends to this wallet to keep the purse above rent. It is not the app paying the user. */
function sponsorTopUp(tx: ParsedTx, wallet: string[]): bigint {
  const payer = b58encode(tx.feePayer);
  if (wallet.includes(payer)) return 0n;
  let total = 0n;
  for (const ix of tx.instructions) {
    if (b58encode(ix.program) !== SYSTEM_PROGRAM || ix.data.length !== 12 || u32(ix.data, 0) !== 2) continue;
    if (keyAt(ix, 0) === payer && wallet.includes(keyAt(ix, 1) ?? "")) total += u64(ix.data, 4);
  }
  return total;
}

function hasPost(post: Record<string, PreviewAccount | null> | undefined, address: string): boolean {
  return !!post && Object.prototype.hasOwnProperty.call(post, address);
}

export function summarizeSimError(err: unknown): string {
  if (err == null || err === "") return "The program rejected it.";
  if (typeof err === "string") return clip(err);
  if (typeof err === "object") {
    const row = err as { InstructionError?: unknown };
    if (Array.isArray(row.InstructionError)) {
      const index = row.InstructionError[0];
      const detail = row.InstructionError[1];
      let why = "";
      if (typeof detail === "string") why = detail;
      else if (detail && typeof detail === "object" && "Custom" in detail) why = `custom program error ${(detail as { Custom: unknown }).Custom}`;
      else {
        try { why = JSON.stringify(detail); } catch { why = "rejected"; }
      }
      return clip(`Instruction ${String(index)} failed: ${why}`);
    }
  }
  try { return clip(JSON.stringify(err)); } catch { return "The program rejected it."; }
}

function clip(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 180 ? `${flat.slice(0, 177)}…` : flat;
}

function pushDelta(totals: Map<string, bigint>, mint: string, delta: bigint) {
  if (delta === 0n) return;
  totals.set(mint, (totals.get(mint) ?? 0n) + delta);
}

/**
 * simulateTransaction parameters. Signature checks are off and the blockhash
 * is replaced so a preview can run before the user signs.
 */
export function simulationParams(transaction: string, addresses: string[], innerInstructions = true): [string, Record<string, unknown>] {
  const config: Record<string, unknown> = {
    encoding: "base64",
    sigVerify: false,
    replaceRecentBlockhash: true,
    accounts: { encoding: "base64", addresses },
  };
  if (innerInstructions) config.innerInstructions = true;
  return [transaction, config];
}

/** Inner CPI instructions use message account indexes. Data is base58. */
export function decodeInnerInstructions(keys: Uint8Array[], groups: { instructions?: RawInnerInstruction[] }[] | null | undefined): ParsedIx[] {
  const out: ParsedIx[] = [];
  for (const group of groups ?? []) {
    for (const ix of group.instructions ?? []) {
      const program = keys[ix.programIdIndex ?? -1];
      if (!program) continue;
      let data = new Uint8Array();
      if (ix.data) {
        try { data = b58decode(ix.data); } catch { continue; }
      }
      const accounts: ParsedAccount[] = [];
      let intact = true;
      for (const index of ix.accounts ?? []) {
        const key = keys[index];
        if (!key) { intact = false; break; }
        accounts.push({ key, signer: false, writable: true });
      }
      if (!intact) continue;
      out.push({ program, accounts, data });
    }
  }
  return out;
}

function accountMints(pre: Record<string, PreviewAccount | null>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [address, account] of Object.entries(pre)) {
    if (!account) continue;
    const parsed = readTokenAccount(account.program, account.data);
    if (parsed) out[address] = b58encode(parsed.mint);
  }
  return out;
}

function drainWarnings(changes: AssetChange[], balances: Record<string, bigint>): PreviewWarning[] {
  if (changes.some((change) => change.delta > 0n)) return [];
  const warnings: PreviewWarning[] = [];
  for (const change of changes) {
    if (change.delta >= 0n) continue;
    const balance = balances[change.mint] ?? 0n;
    const spend = -change.delta;
    if (balance <= 0n || spend * 100n < balance * 90n) continue;
    const pct = (spend * 100n) / balance;
    warnings.push({
      level: "warn",
      code: "high-outflow",
      highSeverity: false,
      text: `This sends ${pct.toString()}% of your ${change.symbol} and no asset comes back.`,
    });
  }
  return warnings;
}

function toChanges(totals: Map<string, bigint>, mints: Record<string, MintMeta>): AssetChange[] {
  const changes: AssetChange[] = [];
  for (const [mint, delta] of totals) {
    if (delta === 0n) continue;
    if (mint === "SOL") {
      changes.push({ mint, symbol: "SOL", decimals: 9, delta, text: amountText(delta, 9, "SOL"), direction: delta < 0n ? "out" : "in" });
      continue;
    }
    const label = mintLabel(mint, mints[mint]);
    changes.push({
      mint,
      symbol: label.symbol,
      decimals: label.decimals,
      delta,
      text: amountText(delta, label.decimals, label.symbol),
      direction: delta < 0n ? "out" : "in",
    });
  }
  changes.sort((a, b) => {
    if (a.direction !== b.direction) return a.direction === "out" ? -1 : 1;
    const absA = a.delta < 0n ? -a.delta : a.delta;
    const absB = b.delta < 0n ? -b.delta : b.delta;
    return absA === absB ? a.symbol.localeCompare(b.symbol) : (absA > absB ? -1 : 1);
  });
  return changes;
}

/**
 * Balance changes, fee, and warnings for one request. Transactions are legacy
 * or v0. Each simulation is independent; deltas are summed across the batch.
 */
export function previewTransactions(args: {
  owner: string;
  transactions: ParsedTx[];
  pre: Record<string, PreviewAccount | null>;
  simulations: TxSimulation[];
  mints?: Record<string, MintMeta>;
  /** Derived purse. Omit to derive it from the vault address. */
  purse?: string | null;
  /** The transactions are the vault wraps the wallet sends, paid for by the relayer. */
  wrapped?: boolean;
  /** The app's own transactions, read for warnings only. */
  requested?: ParsedTx[];
}): SignPreview {
  const mints = args.mints ?? {};
  const owner = args.owner;
  const purse = args.purse === undefined ? (owner ? purseForVault(owner) : null) : args.purse;
  const watched = owner ? watchedAccounts(owner, args.transactions, args.pre, purse, args.wrapped) : [];
  const wallet = purse ? [owner, purse] : [owner];
  const purseWatched = !!purse && watched.includes(purse);
  const instructions: ParsedIx[] = [];
  for (const tx of [...(args.requested ?? []), ...args.transactions]) instructions.push(...tx.instructions);
  for (const sim of args.simulations) if (sim.inner?.length) instructions.push(...sim.inner);
  const lifetimeTxs = [...(args.requested ?? []), ...args.transactions];
  const expiry = inspectExpiryBatch(lifetimeTxs);
  const decoded = lifetimeTxs.flatMap(decodeParsedTx);
  const expiryWarn = expiryWarning(expiry);
  const staticWarnings = inspectInstructions(instructions, { accounts: accountMints(args.pre), mints, owner, purse });
  const decodeWarnings = decodeIntegrityWarnings(decoded);
  const lifetimeWarnings = expiryWarn ? [expiryWarn] : [];

  if (!args.transactions.length) {
    return finish("unavailable", [], 0n, false, false, [...staticWarnings, ...decodeWarnings, ...lifetimeWarnings, unavailableWarning()], false, expiry, decoded);
  }

  // The relayer pays for a vault wrap, so no network fee comes out of this wallet.
  const sponsored = !!args.wrapped && args.transactions.every((tx) => !wallet.includes(b58encode(tx.feePayer)));
  const unavailable = args.simulations.length !== args.transactions.length
    || args.simulations.some((sim) => sim.unavailable);
  let fee = 0n;
  let priority = false;
  let feeSeparated = false;
  let incomplete = false;
  const totals = new Map<string, bigint>();
  const revertNotes: string[] = [];

  args.transactions.forEach((tx, index) => {
    const part = sponsored ? { lamports: 0n, priorityLamports: 0n } : networkFee(tx);
    fee += part.lamports;
    if (part.priorityLamports > 0n) priority = true;
    const sim = args.simulations[index];
    if (!sim || sim.unavailable || unavailable) return;
    if (sim.err) {
      const label = args.transactions.length > 1 ? `Transaction ${index + 1} is likely to fail` : SIM_REVERT_TEXT;
      revertNotes.push(`${label}. ${summarizeSimError(sim.err)}`);
      return;
    }
    if (!owner || !sim.post || watched.some((address) => !hasPost(sim.post, address))) {
      incomplete = true;
      return;
    }
    const feePayer = b58encode(tx.feePayer);
    const userPays = feePayer === owner || (!!purseWatched && feePayer === purse);
    const preLamports = combinedSolLamports(args.pre, owner, purseWatched ? purse : null);
    const postLamports = combinedSolLamports(sim.post, owner, purseWatched ? purse : null);
    let solDelta = postLamports - preLamports - (args.wrapped ? sponsorTopUp(tx, wallet) : 0n);
    if (userPays) {
      solDelta += part.lamports;
      feeSeparated = true;
    }
    pushDelta(totals, "SOL", solDelta);
    for (const address of watched) {
      if (address === owner || address === purse) continue;
      const before = tokenPosition(args.pre[address], owner);
      const after = tokenPosition(sim.post[address], owner);
      const mint = after?.mint || before?.mint;
      if (!mint) continue;
      pushDelta(totals, mint, (after?.amount ?? 0n) - (before?.amount ?? 0n));
    }
  });

  const revertWarnings = revertNotes.map((text): PreviewWarning => ({ level: "danger", code: "simulation-revert", highSeverity: true, text }));
  if (unavailable || incomplete) {
    return finish("unavailable", [], fee, priority, false, [...staticWarnings, ...decodeWarnings, ...lifetimeWarnings, ...revertWarnings, unavailableWarning()], sponsored, expiry, decoded);
  }

  const changes = toChanges(totals, mints);
  const warnings = [...staticWarnings, ...decodeWarnings, ...lifetimeWarnings, ...revertWarnings];
  const status = revertNotes.length ? "reverted" : "ok";
  if (status === "ok") {
    const balances: Record<string, bigint> = {};
    if (owner) {
      balances.SOL = combinedSolLamports(args.pre, owner, purseWatched ? purse : null);
      for (const address of watched) {
        if (address === owner || address === purse) continue;
        const position = tokenPosition(args.pre[address], owner);
        if (!position) continue;
        balances[position.mint] = (balances[position.mint] ?? 0n) + position.amount;
      }
    }
    warnings.push(...drainWarnings(changes, balances));
  }
  return finish(status, changes, fee, priority, feeSeparated, dedupeWarnings(warnings), sponsored, expiry, decoded);
}

function unavailableWarning(): PreviewWarning {
  return { level: "warn", code: "simulation-unavailable", highSeverity: false, text: SIM_UNAVAILABLE_TEXT };
}

function finish(
  status: SignPreview["status"],
  changes: AssetChange[],
  fee: bigint,
  priority: boolean,
  feeSeparated: boolean,
  warnings: PreviewWarning[],
  sponsored = false,
  expiry: TxExpiry = inspectExpiryBatch([]),
  decoded: DecodedInstruction[] = [],
): SignPreview {
  const ordered = dedupeWarnings(warnings).sort((a, b) => {
    if (a.level !== b.level) return a.level === "danger" ? -1 : 1;
    return a.code.localeCompare(b.code);
  });
  const notes: string[] = [];
  if (priority) notes.push("Includes a priority fee.");
  if (feeSeparated) notes.push("Shown apart from the SOL balance change.");
  return {
    status,
    changes,
    feeLamports: fee,
    feeText: sponsored ? "Paid by the relayer" : fee > 0n ? amountText(fee, 9, "SOL") : "",
    feeNote: notes.join(" "),
    priorityFee: priority,
    warnings: ordered,
    needsAck: ordered.some((warning) => warning.highSeverity),
    expiry,
    decoded,
  };
}

export function previewToJson(preview: SignPreview): SignPreviewJson {
  return {
    status: preview.status,
    changes: preview.changes.map((change) => ({ ...change, delta: change.delta.toString() })),
    feeLamports: preview.feeLamports.toString(),
    feeText: preview.feeText,
    feeNote: preview.feeNote,
    priorityFee: preview.priorityFee,
    warnings: preview.warnings,
    needsAck: preview.needsAck,
    expiry: preview.expiry,
    decoded: preview.decoded,
  };
}

export function unavailablePreview(extra: PreviewWarning[] = []): SignPreviewJson {
  return previewToJson(finish("unavailable", [], 0n, false, false, [...extra, unavailableWarning()]));
}

/** Local preview from packet bytes. Simulation is marked unavailable; expiry and decoding still run. */
export function localPacketPreview(bytes: Uint8Array, owner = ""): SignPreviewJson {
  const read = parseDappTransaction(bytes);
  if (!read.ok) return unavailablePreview();
  const payer = owner || b58encode(read.tx.feePayer);
  return previewToJson(previewTransactions({
    owner: payer,
    purse: null,
    transactions: [read.tx],
    pre: {},
    simulations: [{ unavailable: true }],
  }));
}
