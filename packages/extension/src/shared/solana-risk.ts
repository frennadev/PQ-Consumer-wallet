// What a transaction would change, and the flags a review should show before a signature.
import { ATA_PROGRAM, COMPUTE_BUDGET_PROGRAM, JUPITER_PROGRAM, SOLANA_PROGRAM_ID, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "./solana-net.js";
import { b58encode } from "./solana-vault.js";

export interface RiskFlag {
  level: "info" | "warn" | "danger";
  code: "unknown-program" | "large-outflow" | "owner-change" | "authority-change" | "unlimited-approve";
  text: string;
}

export interface TokenDelta {
  mint: string;
  symbol: string;
  decimals: number;
  /** Signed raw units. Negative leaves the vault. */
  delta: bigint;
}

export interface InspectedIx {
  program: string;
  data: Uint8Array;
  accounts: string[];
}

const NAMES: Record<string, string> = {
  [SYSTEM_PROGRAM]: "System",
  [TOKEN_PROGRAM]: "SPL Token",
  [TOKEN_2022_PROGRAM]: "Token-2022",
  [ATA_PROGRAM]: "Associated token",
  [COMPUTE_BUDGET_PROGRAM]: "Compute budget",
  [SOLANA_PROGRAM_ID]: "Aetherbase vault",
  [JUPITER_PROGRAM]: "Jupiter",
  MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr: "Memo",
};

const MAX_U64 = (1n << 64n) - 1n;

export function programName(id: string): string {
  return NAMES[id] ?? "Unknown program";
}

export function knownProgram(id: string): boolean {
  return id in NAMES;
}

function u32(data: Uint8Array): number | null {
  if (data.length < 4) return null;
  return new DataView(data.buffer, data.byteOffset, 4).getUint32(0, true);
}

function amountAt(data: Uint8Array, offset: number): bigint | null {
  if (data.length < offset + 8) return null;
  return new DataView(data.buffer, data.byteOffset + offset, 8).getBigUint64(0, true);
}

/** Flags from the instructions themselves. Balance size is a separate pass. */
export function flagsForInstructions(instructions: InspectedIx[]): RiskFlag[] {
  const flags: RiskFlag[] = [];
  const seen = new Set<string>();
  for (const ix of instructions) {
    if (!knownProgram(ix.program) && !seen.has(ix.program)) {
      seen.add(ix.program);
      flags.push({
        level: "warn",
        code: "unknown-program",
        text: `Unknown program ${ix.program.slice(0, 4)}…${ix.program.slice(-4)}. This wallet cannot fully decode it. Approving it could move funds in ways that are not listed.`,
      });
    }
    const op = u32(ix.data);
    if (ix.program === SYSTEM_PROGRAM && op === 1) {
      flags.push({ level: "danger", code: "owner-change", text: "This assigns a new owner to an account. That account would no longer follow its current program." });
    }
    if ((ix.program === TOKEN_PROGRAM || ix.program === TOKEN_2022_PROGRAM) && ix.data[0] === 6) {
      flags.push({ level: "danger", code: "authority-change", text: "This changes a token authority (mint, freeze, owner, or close)." });
    }
    const approve = (ix.program === TOKEN_PROGRAM || ix.program === TOKEN_2022_PROGRAM)
      && ((ix.data[0] === 4 && amountAt(ix.data, 1) === MAX_U64) || (ix.data[0] === 13 && amountAt(ix.data, 1) === MAX_U64));
    if (approve) {
      flags.push({ level: "danger", code: "unlimited-approve", text: "This approves or delegates the maximum amount. The other account could spend the token later without a new signature." });
    }
  }
  return flags;
}

/**
 * Large outflow: more than half of a balance, and not dust.
 * SOL dust is under 0.01. Token dust is under 1 whole token.
 */
export function flagsForDeltas(deltas: TokenDelta[], balances: Record<string, bigint>): RiskFlag[] {
  const flags: RiskFlag[] = [];
  for (const row of deltas) {
    if (row.delta >= 0n) continue;
    const have = balances[row.mint] ?? 0n;
    const spend = -row.delta;
    const dust = row.mint === "SOL" ? 10_000_000n : 10n ** BigInt(Math.min(row.decimals, 9));
    if (have > dust && spend * 2n > have) {
      flags.push({
        level: "warn",
        code: "large-outflow",
        text: `This sends more than half of the ${row.symbol} in the vault.`,
      });
    }
  }
  return flags;
}

/** A hard stop. An unknown program is a warning, not one of these. */
export function dappHardBlock(flags: RiskFlag[]): string | null {
  return flags.find((flag) => flag.level === "danger")?.text ?? null;
}

export function mergeFlags(flags: RiskFlag[]): RiskFlag[] {
  const seen = new Set<string>();
  return flags.filter((flag) => {
    const key = `${flag.code}:${flag.text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function shortProgram(id: string): string {
  const name = programName(id);
  return name === "Unknown program" ? `${id.slice(0, 4)}…${id.slice(-4)}` : name;
}
