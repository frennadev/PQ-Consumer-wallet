/**
 * How much STRK Max holds back so the review's fee limit still fits the balance.
 * The review enforces maxFee (the fee limit), not the lower "about" estimate it displays.
 * Holding back only that estimate, or a multiple of a plain transfer, is what made Max
 * too high on a hybrid account and too low on a classical one.
 */

/** 10% above a fee limit, for a gas-price move between Max and the review. */
export function keepForFee(limit: bigint): bigint {
  if (limit <= 0n) return 0n;
  return (limit * 11n) / 10n;
}

/**
 * Fee limit to hold back for a swap.
 * `transferLimit` and `transferLikely` come from one simulation of a plain transfer (the same
 * path a send review uses). `gasFees` is the swap quote's estimate of the fee that will be paid,
 * closer to the review's "about" figure than to the padded limit. It is scaled by the padding
 * that simulation measured, so the reserve matches the fee limit the swap review enforces.
 * `knownLimit` is the fee limit of this account's last simulated swap, when there is one.
 */
export function swapFeeLimit(transferLimit: bigint, transferLikely: bigint, gasFees: bigint, knownLimit: bigint): bigint {
  let limit = transferLimit > knownLimit ? transferLimit : knownLimit;
  if (gasFees > 0n && transferLikely > 0n && transferLimit > 0n) {
    const scaled = (gasFees * transferLimit) / transferLikely;
    if (scaled > limit) limit = scaled;
  }
  return limit;
}
