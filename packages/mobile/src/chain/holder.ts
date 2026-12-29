import { signEd25519 } from "../../../kit/src/solana";
import { HOLDER_COPY, HOLDER_TTL_SEC, holderMessage, standardTier, tierShort, type TierSpec } from "../../../relayer/src/tiers";
import { b58encode } from "../../../extension/src/shared/solana-vault";

import { getRelayerUrl } from "./config";
import type { VaultKeys } from "../crypto/keys";

export interface HolderView {
  balance: string;
  supply: string;
  decimals: number;
  tierId: TierSpec["id"];
  tierName: string;
  tierShort: string;
  statusLine: string;
  nextLine: string;
  swapFeeBps: number;
  feeLabel: string;
  dailySponsored: number | null;
  sponsoredToday: number;
  sponsoredRemaining: number | null;
  remainingLine: string | null;
  actionsFree?: boolean;
  supplyKnown?: boolean;
}

export interface HolderProof {
  expires: number;
  accounts: { address: string; signature: string; identity?: string }[];
}

export function buildHolderProof(keys: VaultKeys, now = Date.now()): HolderProof {
  const expires = Math.floor(now / 1000) + HOLDER_TTL_SEC;
  const addresses = [keys.address, b58encode(keys.edPublic)];
  const message = holderMessage(expires, addresses);
  const signature = b58encode(signEd25519(message, keys.edSecret));
  return {
    expires,
    accounts: [
      { address: keys.address, signature, identity: b58encode(keys.edPublic) },
      { address: b58encode(keys.edPublic), signature },
    ],
  };
}

/** Relayer holder lookups must never stall a swap quote. */
export const HOLDER_LOOKUP_MS = 5_000;
/** In-memory holder fee cache so quotes do not re-hit a cold relayer. */
export const HOLDER_FEE_CACHE_MS = 60_000;

export interface HolderFee {
  bps: number;
  tierShort: string;
  feeLabel: string;
  actionsFree: boolean;
  view: HolderView | null;
}

let feeCache: { key: string; at: number; value: HolderFee } | null = null;

export function standardHolderFee(): HolderFee {
  const tier = standardTier();
  return { bps: tier.swapFeeBps, tierShort: tierShort(tier), feeLabel: `Aetherbase fee 0.8%`, actionsFree: false, view: null };
}

export function peekHolderFeeCache(keys: VaultKeys | null, now = Date.now()): HolderFee | null {
  if (!keys || !feeCache) return null;
  if (feeCache.key !== keys.address) return null;
  if (now - feeCache.at > HOLDER_FEE_CACHE_MS) return null;
  return feeCache.value;
}

export function rememberHolderFeeCache(keys: VaultKeys, value: HolderFee, now = Date.now()): void {
  feeCache = { key: keys.address, at: now, value };
}

export function clearHolderFeeCache(): void {
  feeCache = null;
}

export async function fetchHolderStatus(proof: HolderProof | null): Promise<HolderView> {
  const url = getRelayerUrl();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), HOLDER_LOOKUP_MS);
  try {
    const res = await fetch(`${url}/v1/holder`, {
      method: "POST",
      headers: { "content-type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ proof }),
      signal: ctrl.signal,
    });
    const body = (await res.json()) as HolderView & { error?: string };
    if (!res.ok || !body.statusLine || typeof body.swapFeeBps !== "number") {
      throw new Error(body.error || HOLDER_COPY.unavailable);
    }
    return body;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(HOLDER_COPY.unavailable);
    }
    throw error instanceof Error ? error : new Error(HOLDER_COPY.unavailable);
  } finally {
    clearTimeout(timer);
  }
}

export async function holderSwapFeeBps(keys: VaultKeys | null, now = Date.now()): Promise<HolderFee> {
  const cached = peekHolderFeeCache(keys, now);
  if (cached) return cached;
  const fallback = standardHolderFee();
  if (!keys) return fallback;
  try {
    const view = await Promise.race([
      fetchHolderStatus(buildHolderProof(keys)),
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error(HOLDER_COPY.unavailable)), HOLDER_LOOKUP_MS);
      }),
    ]);
    const next: HolderFee = {
      bps: view.swapFeeBps,
      tierShort: view.tierShort,
      feeLabel: view.feeLabel,
      actionsFree: view.actionsFree === true,
      view,
    };
    rememberHolderFeeCache(keys, next, now);
    return next;
  } catch {
    return fallback;
  }
}

export { HOLDER_COPY };
