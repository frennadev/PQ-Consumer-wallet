// $AETHER holder tiers. Thresholds and swap fees live here so they can change
// without hunting through the relayer or the extension. A share is in basis
// points of total supply: 10 is 0.1%. A swap fee is in basis points: 80 is 0.8%.
// dailySponsored null means sponsored transactions are not capped.

export const AETHER_MINT = "8bQ7KEn57YakeQbqU1R3BELCi2W7NcLoUQpgc6aopump";
export const AETHER_DECIMALS = 6;
/** Must stay the same address as the extension's DEFAULT_SWAP_FEE_WALLET. */
export const DEFAULT_SWAP_FEE_WALLET = "BtCX49SwFAYDgwpvfYnaBtDKwFtrzQtZq1VHCRu3NSjG";

export const HOLDER_DOMAIN = "aetherbase-holder-v1";
/** A binding is valid for this many seconds, and no further ahead than this. */
export const HOLDER_TTL_SEC = 10 * 60;
/** On-chain balances are reused for this long. */
export const HOLDER_BALANCE_CACHE_MS = 45_000;
export const HOLDER_SUPPLY_CACHE_MS = 5 * 60_000;
export const HOLDER_MAX_ACCOUNTS = 32;

export interface TierSpec {
  id: "patron" | "advocate" | "holder" | "standard";
  /** Shown on the home card and the swap screen. */
  name: string;
  /** Inclusive minimum share of total supply. 10 = 0.1%. */
  minShareBps: number;
  /** Jupiter platform fee. 80 = 0.8%. */
  swapFeeBps: number;
  /** Sponsored transactions per UTC day. Null is unlimited. */
  dailySponsored: number | null;
}

/** Highest share first. The first tier whose share the balance meets is the one that applies. */
export const HOLDER_TIERS: readonly TierSpec[] = [
  { id: "patron", name: "1%", minShareBps: 100, swapFeeBps: 0, dailySponsored: null },
  { id: "advocate", name: "0.5%", minShareBps: 50, swapFeeBps: 0, dailySponsored: null },
  { id: "holder", name: "0.1%", minShareBps: 10, swapFeeBps: 50, dailySponsored: null },
  { id: "standard", name: "Standard", minShareBps: 0, swapFeeBps: 80, dailySponsored: 20 },
];

export const HOLDER_COPY = {
  symbol: "$AETHER",
  swapInto: "Swap into $AETHER",
  yourTier: "Your tier",
  unavailable: "Couldn't check your $AETHER balance.",
  highest: "This is the highest $AETHER tier.",
  feeMismatch: "This swap fee does not match your $AETHER tier. Review it again.",
  feeUnchecked: "This swap fee could not be checked. Review it again.",
  expired: "This $AETHER check expired. Review it again.",
  perksTitle: "Holder perks",
  freeUnlocked: "Every swap and transaction is free at this hold.",
  freeFee: "Aetherbase fee: Free",
  supplyFallback: "Couldn't read the $AETHER supply. Wallet actions keep the standard Aetherbase fee until the supply can be read.",
  chainFee: "The chain still charges its own network fee. Aetherbase is not paying it.",
  relayerPays: "The relayer pays the network fee.",
  starknetFee: "Starknet still charges its own STRK network fee.",
} as const;

/** At or above this share of total supply, every Aetherbase fee is waived. 50 = 0.5%. */
export const FREE_ACTIONS_SHARE_BPS = 50;

export const WALLET_ACTIONS = ["send", "vault", "swap", "starknet"] as const;
export type WalletAction = (typeof WALLET_ACTIONS)[number];

export interface ActionCharge {
  action: WalletAction;
  /** Aetherbase fee in basis points. Zero when this action is waived. */
  aetherbaseFeeBps: number;
  /** Sponsored transactions per UTC day. Null means the relayer cap does not apply. */
  dailySponsored: number | null;
  /** True when the hold is at least 0.5% of supply. */
  waived: boolean;
}

export function standardTier(): TierSpec {
  return HOLDER_TIERS[HOLDER_TIERS.length - 1]!;
}

export function feePercent(bps: number): string {
  const text = (bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });
  return `${text}%`;
}

export function feeLineLabel(bps: number): string {
  return `Aetherbase fee ${feePercent(bps)}`;
}

export function tierShort(tier: TierSpec): string {
  return `${tier.name} · ${feePercent(tier.swapFeeBps)}`;
}

export function statusLine(tier: TierSpec): string {
  const fee = feePercent(tier.swapFeeBps);
  if (tier.dailySponsored == null) return `${tier.name} tier. Swap fee ${fee}. Unlimited sponsored transactions.`;
  return `${tier.name} tier. Swap fee ${fee}. ${tier.dailySponsored} sponsored transactions a day.`;
}

export function remainingLine(left: number, cap: number): string {
  return `${left} of ${cap} sponsored transactions left today.`;
}

/** Smallest raw balance that meets `shareBps` of `supplyRaw` (rounds up). */
export function rawForShare(supplyRaw: bigint, shareBps: number): bigint {
  if (supplyRaw <= 0n || shareBps <= 0) return 0n;
  const bps = BigInt(shareBps);
  return (supplyRaw * bps + 9_999n) / 10_000n;
}

export function formatRaw(raw: bigint, decimals = AETHER_DECIMALS): string {
  const neg = raw < 0n;
  const value = neg ? -raw : raw;
  const scale = 10n ** BigInt(decimals);
  const whole = value / scale;
  const frac = (value % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${grouped}${frac ? `.${frac}` : ""}`;
}

export function tierForBalance(balanceRaw: bigint, supplyRaw: bigint): TierSpec {
  if (balanceRaw < 0n) return standardTier();
  if (supplyRaw <= 0n) return standardTier();
  for (const tier of HOLDER_TIERS) {
    if (balanceRaw * 10_000n >= supplyRaw * BigInt(tier.minShareBps)) return tier;
  }
  return standardTier();
}

/**
 * True when `balanceRaw / supplyRaw` is at least 0.5%.
 * Exactly 0.5% is free. A missing or zero supply is not free.
 */
export function actionsCompletelyFree(balanceRaw: bigint, supplyRaw: bigint): boolean {
  if (balanceRaw <= 0n || supplyRaw <= 0n) return false;
  return balanceRaw * 10_000n >= supplyRaw * BigInt(FREE_ACTIONS_SHARE_BPS);
}

/** Tier fees the relayer and the wallet actually charge. At 0.5% and above the fees are waived. */
export function pricedTier(balanceRaw: bigint, supplyRaw: bigint): TierSpec {
  const tier = tierForBalance(balanceRaw, supplyRaw);
  if (!actionsCompletelyFree(balanceRaw, supplyRaw)) return tier;
  return { ...tier, swapFeeBps: 0, dailySponsored: null };
}

export function chargeForAction(action: WalletAction, balanceRaw: bigint, supplyRaw: bigint): ActionCharge {
  const waived = actionsCompletelyFree(balanceRaw, supplyRaw);
  const tier = pricedTier(balanceRaw, supplyRaw);
  const listed = action === "swap" ? tier.swapFeeBps : 0;
  return {
    action,
    aetherbaseFeeBps: waived ? 0 : listed,
    dailySponsored: tier.dailySponsored,
    waived,
  };
}

export function freeStatusLine(): string {
  return `Hold 0.5% of ${HOLDER_COPY.symbol} and every swap and transaction is free.`;
}

export function freeTierShort(): string {
  return "0.5% · Free";
}

/** The hold that unlocks free actions: exactly 0.5% of supply, inclusive. */
export function freeHoldText(supplyRaw: bigint): string {
  if (supplyRaw <= 0n) return HOLDER_COPY.supplyFallback;
  const exact = rawForShare(supplyRaw, FREE_ACTIONS_SHARE_BPS);
  return `Hold ${formatRaw(exact)} ${HOLDER_COPY.symbol} (0.5% of supply) and every swap and transaction is free.`;
}

export function nextTier(tier: TierSpec): TierSpec | null {
  const index = HOLDER_TIERS.findIndex((row) => row.id === tier.id);
  if (index <= 0) return null;
  return HOLDER_TIERS[index - 1] ?? null;
}

/** Next named tier that actually improves the fee or the sponsorship cap. */
export function nextBetterTier(tier: TierSpec): TierSpec | null {
  let cursor = nextTier(tier);
  while (cursor && cursor.swapFeeBps === tier.swapFeeBps && cursor.dailySponsored === tier.dailySponsored) {
    cursor = nextTier(cursor);
  }
  return cursor;
}

export function nextLine(current: TierSpec, supplyRaw: bigint): string {
  const next = nextBetterTier(current);
  if (!next || supplyRaw <= 0n) return HOLDER_COPY.highest;
  const amount = formatRaw(rawForShare(supplyRaw, next.minShareBps));
  if (next.swapFeeBps === 0 && next.dailySponsored == null) {
    return `Hold ${amount} ${HOLDER_COPY.symbol} and every swap and transaction is free.`;
  }
  const fee = feePercent(next.swapFeeBps);
  if (current.dailySponsored != null && next.dailySponsored == null) {
    return `Hold ${amount} ${HOLDER_COPY.symbol} for a ${fee} swap fee and unlimited sponsored transactions.`;
  }
  return `Hold ${amount} ${HOLDER_COPY.symbol} for a ${fee} swap fee.`;
}

/** The hold size named when a capped account runs out of sponsored transactions. */
export function unlimitedHoldText(supplyRaw: bigint): string {
  const first = [...HOLDER_TIERS].reverse().find((tier) => tier.dailySponsored == null);
  if (!first || supplyRaw <= 0n) return "1,000,000";
  return formatRaw(rawForShare(supplyRaw, first.minShareBps));
}

export function quotaMessage(used: number, supplyRaw: bigint): string {
  const amount = unlimitedHoldText(supplyRaw);
  return `You've used today's ${used} sponsored transactions. They reset at 00:00 UTC. Hold ${amount} ${HOLDER_COPY.symbol} for unlimited sponsored transactions.`;
}

export function sumBalances(amounts: bigint[]): bigint {
  let total = 0n;
  for (const amount of amounts) {
    if (amount < 0n) throw new Error("negative balance");
    total += amount;
  }
  return total;
}

export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** In-memory sponsored-transaction counts. The UTC day is part of the key, so the count starts over at 00:00 UTC. */
export class SponsoredQuota {
  private rows = new Map<string, { day: string; count: number }>();

  constructor(private now: () => number = Date.now) {}

  used(keys: string[], ms = this.now()): number {
    const day = utcDay(ms);
    let max = 0;
    for (const key of keys) {
      const row = this.rows.get(key);
      if (row?.day === day) max = Math.max(max, row.count);
    }
    return max;
  }

  assertWithin(keys: string[], limit: number | null, supplyRaw: bigint, ms = this.now()) {
    if (limit == null) return;
    const used = this.used(keys, ms);
    if (used >= limit) throw new QuotaError(quotaMessage(limit, supplyRaw));
  }

  commit(keys: string[], ms = this.now()) {
    const day = utcDay(ms);
    for (const key of keys) {
      const row = this.rows.get(key);
      const count = row?.day === day ? row.count + 1 : 1;
      this.rows.set(key, { day, count });
    }
  }

  snapshot() {
    return [...this.rows];
  }

  restore(rows: [string, { day: string; count: number }][] | null | undefined) {
    if (rows) this.rows = new Map(rows);
  }
}

export class QuotaError extends Error {}

export function holderMessage(expires: number, addresses: string[]): Uint8Array {
  const lines = [HOLDER_DOMAIN, `expires:${expires}`, ...[...addresses].sort()];
  return new TextEncoder().encode(lines.join("\n"));
}

/** Every sentence the home card, the swap screen, and the quota error can show for this supply. */
export function holderCopyCatalog(supplyRaw: bigint): string[] {
  const lines: string[] = [
    HOLDER_COPY.symbol,
    HOLDER_COPY.swapInto,
    HOLDER_COPY.yourTier,
    HOLDER_COPY.unavailable,
    HOLDER_COPY.highest,
    HOLDER_COPY.feeMismatch,
    HOLDER_COPY.feeUnchecked,
    HOLDER_COPY.expired,
    HOLDER_COPY.perksTitle,
    HOLDER_COPY.freeUnlocked,
    HOLDER_COPY.freeFee,
    HOLDER_COPY.supplyFallback,
    HOLDER_COPY.chainFee,
    HOLDER_COPY.relayerPays,
    HOLDER_COPY.starknetFee,
    freeStatusLine(),
    freeTierShort(),
  ];
  if (supplyRaw > 0n) lines.push(freeHoldText(supplyRaw));
  for (const tier of HOLDER_TIERS) {
    lines.push(statusLine(tier), tierShort(tier), feeLineLabel(tier.swapFeeBps), nextLine(tier, supplyRaw));
  }
  const capped = standardTier();
  if (capped.dailySponsored != null) lines.push(remainingLine(capped.dailySponsored, capped.dailySponsored));
  lines.push(quotaMessage(capped.dailySponsored ?? 20, supplyRaw));
  return [...new Set(lines)];
}
