import type { PreviewWarning, SignPreviewJson } from "../../../extension/src/shared/solana-preview";
import { formatToken } from "../../../extension/src/shared/solana-ux";

export interface Move { mint: string; symbol: string; decimals: number; raw: bigint; direction: "out" | "in" }

const MARK: PreviewWarning["code"] = "high-outflow";

/** The same review card a Solana transaction gets, for a transaction on another network. */
export function networkPreview(args: { moves: Move[]; fee: string; feeNote?: string; warnings?: string[]; feeLamports?: string }): SignPreviewJson {
  return {
    status: "ok",
    changes: args.moves.map((row) => ({
      mint: row.mint, symbol: row.symbol, decimals: row.decimals, direction: row.direction,
      delta: `${row.direction === "out" ? "-" : ""}${row.raw}`, text: `${formatToken(row.raw, row.decimals)} ${row.symbol}`,
    })),
    feeLamports: args.feeLamports ?? "", feeText: args.fee, feeNote: args.feeNote ?? "", priorityFee: false,
    warnings: (args.warnings ?? []).map((text) => ({ level: "warn", code: MARK, highSeverity: false, text })),
    needsAck: false,
    expiry: null as never,
    decoded: [],
  };
}

/** A fee in plain digits. A tiny one says so instead of rounding to nothing. */
export function feeText(wei: bigint, symbol: string): string {
  if (wei <= 0n) return `0 ${symbol}`;
  const value = Number(wei) / 1e18;
  if (value < 0.000001) return `less than 0.000001 ${symbol}`;
  return `${value.toLocaleString("en-US", { maximumSignificantDigits: 3, maximumFractionDigits: 6 })} ${symbol}`;
}
