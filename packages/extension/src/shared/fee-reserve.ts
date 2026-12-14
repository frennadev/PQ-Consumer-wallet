/**
 * 10% above a fee limit, for a gas-price move between Max and the review.
 * Swap Max applies this to the fee limit of the swap calls themselves (the same simulation
 * the review enforces). A transfer's fee, or a quote's gas estimate scaled from one, is a
 * different number and is not used for the amount.
 */
export function keepForFee(limit: bigint): bigint {
  if (limit <= 0n) return 0n;
  return (limit * 11n) / 10n;
}
