// Read-only picture of a Solana address. On Solana the address is the Ed25519
// public key, so this never describes an address as safe or hidden.
// It does not sign, send, or spend the fee payer.
import { PublicKey } from "@solana/web3.js";
import { RelayRefuse } from "./policy.js";

export const EXPOSURE_PAGE = 1_000;
export const EXPOSURE_MAX_PAGES = 10;
/** Oldest signature this check will walk back to. */
export const EXPOSURE_CAP = EXPOSURE_PAGE * EXPOSURE_MAX_PAGES;
/** Stop paging once this much time has passed, and say the history is longer. */
export const EXPOSURE_DEADLINE_MS = 8_000;
export const EXPOSURE_CACHE_MS = 60_000;
export const EXPOSURE_MAX_TOKENS = 100;

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const WSOL = "So11111111111111111111111111111111111111112";
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export const PUBLIC_KEY_NOTE = "Your address is your public key.";

export interface ExposureSources {
  rpc(method: string, params: unknown[]): Promise<unknown>;
  /** Dollar price by mint. Null means the price feed could not be read. */
  prices(mints: string[]): Promise<Record<string, number> | null>;
  symbols(mints: string[]): Promise<Record<string, string>>;
}

export interface ExposureToken {
  mint: string;
  program: "spl" | "token-2022";
  amount: string;
  decimals: number;
  uiAmount: string;
  symbol: string | null;
  usd: number | null;
}

export interface ExposureReport {
  address: string;
  publicKey: { onChain: true; note: typeof PUBLIC_KEY_NOTE };
  history: {
    /** ISO time of the oldest signature this check reached, or null. */
    firstSeen: string | null;
    signature: string | null;
    scanned: number;
    /** True when the oldest on-chain signature is older than this check reached. */
    capped: boolean;
    cap: number;
  };
  balances: {
    sol: { lamports: string; uiAmount: string; usd: number | null };
    tokens: ExposureToken[];
    /** Sum of priced SOL and tokens. Null when the price feed could not be read. */
    usdTotal: number | null;
    /** Listed tokens with no price. They are not in usdTotal. */
    unpriced: number;
    /** Non-zero token accounts that were not listed or priced. */
    tokensOmitted: number;
    prices: "ok" | "unavailable";
  };
  isVault: boolean;
  programId: string;
}

interface RawToken {
  mint: string;
  program: "spl" | "token-2022";
  amount: bigint;
  decimals: number;
}

interface SigRow {
  signature: string;
  blockTime: number | null;
}

export function parseSolanaAddress(input: string): string {
  const address = input.trim();
  if (!BASE58.test(address)) throw new RelayRefuse("that is not a Solana address");
  try {
    const key = new PublicKey(address);
    if (key.toBase58() !== address) throw new RelayRefuse("that is not a Solana address");
  } catch (e) {
    if (e instanceof RelayRefuse) throw e;
    throw new RelayRefuse("that is not a Solana address");
  }
  return address;
}

export function formatUnits(amount: bigint, decimals: number): string {
  const scale = decimals < 0 ? 0 : decimals;
  const negative = amount < 0n;
  const value = negative ? -amount : amount;
  const text = value.toString().padStart(scale + 1, "0");
  const whole = scale === 0 ? text : text.slice(0, -scale);
  const frac = scale === 0 ? "" : text.slice(-scale).replace(/0+$/, "");
  const shown = frac ? `${whole}.${frac}` : whole;
  return negative ? `-${shown}` : shown;
}

function roundUsd(value: number): number | null {
  if (!Number.isFinite(value) || value < 0) return null;
  if (value === 0) return 0;
  if (value >= 0.01) return Math.round(value * 100) / 100;
  return Math.round(value * 1_000_000) / 1_000_000;
}

function uiNumber(amount: bigint, decimals: number): number {
  const scale = 10n ** BigInt(decimals < 0 ? 0 : decimals);
  const whole = amount / scale;
  const frac = amount % scale;
  const n = Number(whole) + Number(frac) / Number(scale);
  return Number.isFinite(n) ? n : Number.MAX_VALUE;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? value as Record<string, unknown> : null;
}

function readAccount(value: unknown, programId: string): { lamports: bigint; isVault: boolean } {
  const root = asRecord(value);
  if (!root || !("value" in root)) throw new RelayRefuse("could not read this address");
  if (root.value == null) return { lamports: 0n, isVault: false };
  const info = asRecord(root.value);
  const lamports = info?.lamports;
  if (typeof lamports !== "number" || !Number.isFinite(lamports) || lamports < 0) {
    throw new RelayRefuse("could not read this address");
  }
  return {
    lamports: BigInt(Math.trunc(lamports)),
    isVault: info?.owner === programId,
  };
}

function readTokenPage(value: unknown, program: "spl" | "token-2022"): RawToken[] {
  const root = asRecord(value);
  const rows = root?.value;
  if (!Array.isArray(rows)) throw new RelayRefuse("could not read this address");
  const out: RawToken[] = [];
  for (const row of rows) {
    const info = asRecord(asRecord(asRecord(asRecord(row)?.account)?.data)?.parsed)?.info;
    const rec = asRecord(info);
    const tokenAmount = asRecord(rec?.tokenAmount);
    const mint = rec?.mint;
    const amount = tokenAmount?.amount;
    const decimals = tokenAmount?.decimals;
    if (typeof mint !== "string" || typeof amount !== "string" || !/^\d+$/.test(amount) || amount === "0") continue;
    const places = typeof decimals === "number" && Number.isInteger(decimals) && decimals >= 0 && decimals <= 18 ? decimals : 0;
    out.push({ mint, program, amount: BigInt(amount), decimals: places });
  }
  return out;
}

function readSignatures(value: unknown): SigRow[] {
  if (!Array.isArray(value)) throw new RelayRefuse("could not read this address");
  const out: SigRow[] = [];
  for (const row of value) {
    const rec = asRecord(row);
    const signature = rec?.signature;
    if (typeof signature !== "string" || !signature) throw new RelayRefuse("could not read this address");
    const blockTime = rec?.blockTime;
    out.push({
      signature,
      blockTime: typeof blockTime === "number" && Number.isFinite(blockTime) && blockTime > 0 ? Math.trunc(blockTime) : null,
    });
  }
  return out;
}

function mergeTokens(rows: RawToken[]): RawToken[] {
  const map = new Map<string, RawToken>();
  for (const row of rows) {
    const key = `${row.program}:${row.mint}:${row.decimals}`;
    const prev = map.get(key);
    if (prev) prev.amount += row.amount;
    else map.set(key, { ...row });
  }
  return [...map.values()];
}

async function oldestSignature(sources: ExposureSources, address: string, now: () => number): Promise<ExposureReport["history"]> {
  const started = now();
  let before: string | undefined;
  let scanned = 0;
  let oldest: SigRow | null = null;
  let capped = false;
  for (let page = 0; page < EXPOSURE_MAX_PAGES; page++) {
    if (page > 0 && now() - started > EXPOSURE_DEADLINE_MS) {
      capped = true;
      break;
    }
    const config: { limit: number; commitment: "finalized"; before?: string } = {
      limit: EXPOSURE_PAGE,
      commitment: "finalized",
    };
    if (before) config.before = before;
    const rows = readSignatures(await sources.rpc("getSignaturesForAddress", [address, config]));
    if (!rows.length) break;
    scanned += rows.length;
    const tail = rows[rows.length - 1];
    oldest = tail;
    if (rows.length < EXPOSURE_PAGE) break;
    if (tail.signature === before) {
      capped = true;
      break;
    }
    before = tail.signature;
    if (page === EXPOSURE_MAX_PAGES - 1) capped = true;
  }
  const firstSeen = oldest?.blockTime ? new Date(oldest.blockTime * 1000).toISOString() : null;
  return {
    firstSeen,
    signature: oldest?.signature ?? null,
    scanned,
    capped,
    cap: EXPOSURE_CAP,
  };
}

export async function readExposure(
  input: string,
  sources: ExposureSources,
  programId: string,
  now: () => number = Date.now,
): Promise<ExposureReport> {
  const address = parseSolanaAddress(input);
  const [accountRaw, splRaw, token2022Raw, history] = await Promise.all([
    sources.rpc("getAccountInfo", [address, { encoding: "base64", commitment: "confirmed" }]),
    sources.rpc("getTokenAccountsByOwner", [address, { programId: TOKEN_PROGRAM }, { encoding: "jsonParsed", commitment: "confirmed" }]),
    sources.rpc("getTokenAccountsByOwner", [address, { programId: TOKEN_2022_PROGRAM }, { encoding: "jsonParsed", commitment: "confirmed" }]),
    oldestSignature(sources, address, now),
  ]);
  const account = readAccount(accountRaw, programId);
  const merged = mergeTokens([
    ...readTokenPage(splRaw, "spl"),
    ...readTokenPage(token2022Raw, "token-2022"),
  ]);
  merged.sort((a, b) => uiNumber(b.amount, b.decimals) - uiNumber(a.amount, a.decimals));
  const tokensOmitted = Math.max(0, merged.length - EXPOSURE_MAX_TOKENS);
  const listed = merged.slice(0, EXPOSURE_MAX_TOKENS);
  const mints = [...new Set(listed.map((row) => row.mint))];

  let priceMap: Record<string, number> | null = null;
  try {
    priceMap = await sources.prices([WSOL, ...mints]);
  } catch {
    priceMap = null;
  }
  let symbols: Record<string, string> = {};
  try {
    symbols = await sources.symbols(mints);
  } catch {
    symbols = {};
  }

  const pricesOk = priceMap != null;
  const solPrice = pricesOk ? priceMap?.[WSOL] : undefined;
  const solUi = Number(account.lamports) / 1_000_000_000;
  const solUsd = account.lamports === 0n
    ? 0
    : solPrice != null ? roundUsd(solUi * solPrice) : null;

  let unpriced = 0;
  let sum = solUsd ?? 0;
  const tokens: ExposureToken[] = listed.map((row) => {
    const price = pricesOk ? priceMap?.[row.mint] : undefined;
    const ui = uiNumber(row.amount, row.decimals);
    const usd = price != null ? roundUsd(ui * price) : null;
    if (pricesOk && usd == null) unpriced += 1;
    else if (usd != null) sum += usd;
    const symbol = symbols[row.mint];
    return {
      mint: row.mint,
      program: row.program,
      amount: row.amount.toString(),
      decimals: row.decimals,
      uiAmount: formatUnits(row.amount, row.decimals),
      symbol: typeof symbol === "string" && symbol ? symbol : null,
      usd,
    };
  });
  tokens.sort((a, b) => {
    if (a.usd == null && b.usd == null) return 0;
    if (a.usd == null) return 1;
    if (b.usd == null) return -1;
    return b.usd - a.usd;
  });

  return {
    address,
    publicKey: { onChain: true, note: PUBLIC_KEY_NOTE },
    history,
    balances: {
      sol: {
        lamports: account.lamports.toString(),
        uiAmount: formatUnits(account.lamports, 9),
        usd: solUsd,
      },
      tokens,
      usdTotal: pricesOk ? roundUsd(sum) : null,
      unpriced,
      tokensOmitted,
      prices: pricesOk ? "ok" : "unavailable",
    },
    isVault: account.isVault,
    programId,
  };
}

export function createExposureCache(ttlMs = EXPOSURE_CACHE_MS, now: () => number = Date.now) {
  const map = new Map<string, { at: number; report: ExposureReport }>();
  return {
    get(address: string): ExposureReport | undefined {
      const row = map.get(address);
      if (!row) return undefined;
      if (now() - row.at >= ttlMs) {
        map.delete(address);
        return undefined;
      }
      return row.report;
    },
    set(address: string, report: ExposureReport) {
      if (map.size >= 500) {
        const first = map.keys().next().value;
        if (first) map.delete(first);
      }
      map.set(address, { at: now(), report });
    },
  };
}

const PRICE_URL = "https://lite-api.jup.ag/price/v3";
const TOKEN_URL = "https://lite-api.jup.ag/tokens/v2/search";
const PRICE_BATCH = 50;
const SYMBOL_LIMIT = 40;
const KNOWN_SYMBOLS: Record<string, string> = {
  [WSOL]: "Wrapped SOL",
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC",
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "USDT",
};

/** Jupiter's public price feed. A failure returns null so amounts still come back. */
export async function jupiterPrices(mints: string[]): Promise<Record<string, number> | null> {
  const ids = [...new Set(mints.filter(Boolean))];
  if (!ids.length) return {};
  const out: Record<string, number> = {};
  try {
    for (let i = 0; i < ids.length; i += PRICE_BATCH) {
      const slice = ids.slice(i, i + PRICE_BATCH);
      const res = await fetch(`${PRICE_URL}?ids=${encodeURIComponent(slice.join(","))}`, {
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) return null;
      const body = await res.json() as Record<string, { usdPrice?: unknown }>;
      for (const mint of slice) {
        const price = body?.[mint]?.usdPrice;
        if (typeof price === "number" && Number.isFinite(price) && price > 0) out[mint] = price;
      }
    }
    return out;
  } catch {
    return null;
  }
}

/** Symbol for a mint. Unknown mints stay unlabeled. At most 40 lookups. */
export async function jupiterSymbols(mints: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const pending: string[] = [];
  for (const mint of mints) {
    if (KNOWN_SYMBOLS[mint]) out[mint] = KNOWN_SYMBOLS[mint];
    else pending.push(mint);
  }
  const queue = pending.slice(0, SYMBOL_LIMIT);
  let cursor = 0;
  async function worker() {
    for (;;) {
      const mint = queue[cursor];
      cursor += 1;
      if (!mint) return;
      try {
        const res = await fetch(`${TOKEN_URL}?query=${encodeURIComponent(mint)}`, {
          signal: AbortSignal.timeout(5_000),
        });
        if (!res.ok) continue;
        const list = await res.json() as { id?: string; symbol?: string }[];
        const hit = Array.isArray(list) ? list.find((row) => row.id === mint) : undefined;
        if (hit?.symbol && /^[A-Za-z0-9.$+\-]{1,16}$/.test(hit.symbol)) out[mint] = hit.symbol;
      } catch { /* a short mint is enough */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(5, queue.length) }, () => worker()));
  return out;
}

export function rpcSources(rpcUrl: string): ExposureSources {
  return {
    async rpc(method, params) {
      let res: Response;
      try {
        res = await fetch(rpcUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          signal: AbortSignal.timeout(12_000),
        });
      } catch {
        throw new RelayRefuse("could not read this address");
      }
      let body: { result?: unknown; error?: unknown };
      try {
        body = await res.json() as { result?: unknown; error?: unknown };
      } catch {
        throw new RelayRefuse("could not read this address");
      }
      if (!res.ok || body.error) throw new RelayRefuse("could not read this address");
      return body.result;
    },
    prices: jupiterPrices,
    symbols: jupiterSymbols,
  };
}
