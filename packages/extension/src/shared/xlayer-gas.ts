// Gas estimation for X Layer. Fees are paid in OKB.

export interface FeeQuote {
  gasLimit: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  gasPrice: bigint;
  /** Expected fee in wei (gasLimit * maxFeePerGas for EIP-1559, gasLimit * gasPrice for legacy). */
  feeWei: bigint;
  eip1559: boolean;
}

export function hexToBig(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value));
  if (typeof value === "string" && value.trim()) return BigInt(value.trim());
  throw new Error("unreadable quantity");
}

/** Adds a 20% buffer, with a floor so a plain OKB send stays above 21,000. */
export function bufferedGas(estimated: bigint, floor = 21_000n): bigint {
  const base = estimated > floor ? estimated : floor;
  return (base * 120n + 99n) / 100n;
}

export function quoteFees(input: {
  estimatedGas: bigint;
  baseFeePerGas?: bigint | null;
  priorityFeePerGas?: bigint | null;
  gasPrice?: bigint | null;
}): FeeQuote {
  const gasLimit = bufferedGas(input.estimatedGas, input.estimatedGas <= 21_000n ? 21_000n : 0n);
  const priority = input.priorityFeePerGas && input.priorityFeePerGas > 0n ? input.priorityFeePerGas : 1n;
  if (input.baseFeePerGas != null && input.baseFeePerGas >= 0n) {
    const maxFee = input.baseFeePerGas * 2n + priority;
    return {
      gasLimit,
      maxFeePerGas: maxFee,
      maxPriorityFeePerGas: priority,
      gasPrice: maxFee,
      feeWei: gasLimit * maxFee,
      eip1559: true,
    };
  }
  const gasPrice = input.gasPrice && input.gasPrice > 0n ? input.gasPrice : priority;
  return {
    gasLimit,
    maxFeePerGas: gasPrice,
    maxPriorityFeePerGas: priority,
    gasPrice,
    feeWei: gasLimit * gasPrice,
    eip1559: false,
  };
}

export function formatOkb(wei: bigint, digits = 6): string {
  const neg = wei < 0n;
  const value = neg ? -wei : wei;
  const whole = value / 10n ** 18n;
  const frac = (value % 10n ** 18n).toString().padStart(18, "0").slice(0, digits).replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole.toString()}${frac ? `.${frac}` : ""}`;
}
