/**
 * In-app token swaps go through AVNU's public Swap API (v3). AVNU aggregates Starknet liquidity
 * (Ekubo, Nostra, and others) and returns calls this wallet signs itself.
 *
 * Why AVNU: the wallet already uses AVNU's public token API for logos and USD prices, and the
 * build endpoint returns an approve (only if one is needed) plus the swap. Those calls go into
 * one hybrid multicall, the same `prepareInvoke` path as a send. No other aggregator in use here
 * returns a call list the existing signer can submit without a new dependency.
 *
 * Hosts (no API key):
 *   mainnet  https://starknet.api.avnu.fi/swap/v3/quotes  and  /swap/v3/build
 *   Sepolia  https://sepolia.api.avnu.fi/swap/v3/quotes   and  /swap/v3/build
 * The public tier is 300 requests per 5 minutes. An optional `x-api-key` header raises that
 * limit; this wallet never sends one, and no key is stored in the repo.
 *
 * Fees: AVNU's own fee is inside the quote (`fee.avnuFeesBps`, deducted before `buyAmount`).
 * This wallet sets no integrator fee, so that part of the quote is zero. The user also pays
 * the Starknet network fee in STRK, quoted again by simulation before anything is signed.
 *
 * A quote and a build are not transactions. Before signing, the wallet simulates the calls and
 * refuses them unless the account spends only the sold token and receives at least the minimum
 * (buy amount after the user's slippage). Docs: https://docs.avnu.fi/api/swap/get-quotes
 */
export type AvnuNetwork = "SN_MAIN" | "SN_SEPOLIA";

export const AVNU_API: Record<AvnuNetwork, string> = {
  SN_MAIN: "https://starknet.api.avnu.fi",
  SN_SEPOLIA: "https://sepolia.api.avnu.fi",
};

/** 1%. Passed to AVNU at build time and used to compute the minimum the UI shows. */
export const DEFAULT_SLIPPAGE = 0.01;
export const SLIPPAGE_MIN = 0.0001; // 0.01%
export const SLIPPAGE_MAX = 0.5; // 50%
/**
 * Price impact is in basis points (divide by 100 for a percent). Negative means the swap loses
 * value. At or below this the UI asks for an extra confirmation.
 */
export const IMPACT_WARN_BPS = -500;

const FIELD = 2n ** 251n + 17n * 2n ** 192n + 1n;
const BANNED = new Set([
  "upgrade", "migrate", "finish_rollback", "rotate_falcon_public_key", "set_public_key",
  "change_owner", "set_owner", "__validate__", "__execute__", "execute_from_outside",
  "register_external", "change_guardian", "set_guardian", "escape", "trigger_escape",
  "upgrade_account", "set_implementation",
]);

export function assertSlippage(slippage: number) {
  if (typeof slippage !== "number" || !Number.isFinite(slippage) || slippage < SLIPPAGE_MIN || slippage > SLIPPAGE_MAX) {
    throw new Error("Slippage must be between 0.01% and 50%.");
  }
}

/** Smallest buy amount still acceptable: `buyAmount * (1 - slippage)`, rounded down. */
export function minReceived(buyAmount: bigint, slippage: number): bigint {
  assertSlippage(slippage);
  if (buyAmount < 0n) throw new Error("bad buy amount");
  const bps = BigInt(Math.round(slippage * 10_000));
  return (buyAmount * (10_000n - bps)) / 10_000n;
}

export function sameAddr(a: string, b: string): boolean {
  try { return BigInt(a) === BigInt(b); } catch { return false; }
}

function parseAmount(v: unknown, label: string): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "string" && /^(0x[0-9a-fA-F]+|\d+)$/.test(v)) return BigInt(v);
  throw new Error(`The swap quote is missing ${label}.`);
}

/** AVNU sends some fee fields as hex strings (`"0xa"` = 10 bps). */
export function parseBps(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && /^(0x[0-9a-fA-F]+|\d+)$/.test(v)) return Number(BigInt(v));
  return 0;
}

export interface AvnuRoute { name: string; percent: number }

export interface AvnuQuote {
  quoteId: string;
  sellToken: string;
  buyToken: string;
  sellAmount: bigint;
  buyAmount: bigint;
  /** Basis points. Negative means a loss of value. Null when AVNU omitted it. */
  priceImpactBps: number | null;
  avnuFeeBps: number;
  routes: AvnuRoute[];
  gasFees: bigint;
  sellUsd?: number;
  buyUsd?: number;
}

function numOrUndef(v: unknown): number | undefined {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

function hexAddr(v: unknown, label: string): string {
  if (typeof v !== "string" || !/^(0x[0-9a-fA-F]+|\d+)$/.test(v)) throw new Error(`The swap quote is missing ${label}.`);
  const n = BigInt(v);
  if (n <= 0n || n >= 2n ** 251n) throw new Error(`The swap quote has a bad ${label}.`);
  return "0x" + n.toString(16);
}

export function parseAvnuQuote(raw: unknown, expected: { sellToken: string; buyToken: string; chainId: string }): AvnuQuote {
  if (!raw || typeof raw !== "object") throw new Error("The swap quote could not be read.");
  const q = raw as Record<string, unknown>;
  if (typeof q.quoteId !== "string" || !/^[0-9a-f-]{36}$/i.test(q.quoteId)) throw new Error("The swap quote id was not usable.");
  if (typeof q.chainId !== "string" || !sameAddr(q.chainId, expected.chainId)) {
    throw new Error("The swap quote is for a different Starknet network.");
  }
  const sellToken = hexAddr(q.sellTokenAddress, "the sell token");
  const buyToken = hexAddr(q.buyTokenAddress, "the buy token");
  if (!sameAddr(sellToken, expected.sellToken) || !sameAddr(buyToken, expected.buyToken)) {
    throw new Error("The swap quote is for a different pair.");
  }
  const sellAmount = parseAmount(q.sellAmount, "the sell amount");
  const buyAmount = parseAmount(q.buyAmount, "the buy amount");
  if (sellAmount <= 0n || buyAmount <= 0n) throw new Error("The swap quote had an empty amount.");
  const fee = (q.fee ?? {}) as Record<string, unknown>;
  const routesRaw = Array.isArray(q.routes) ? q.routes : [];
  const routes: AvnuRoute[] = routesRaw.slice(0, 8).map((r) => {
    const o = (r ?? {}) as Record<string, unknown>;
    const name = typeof o.name === "string" ? o.name.replace(/[^\x20-\x7e]/g, "").slice(0, 24) : "Route";
    const percent = typeof o.percent === "number" && Number.isFinite(o.percent) ? o.percent : 0;
    return { name: name || "Route", percent };
  });
  const gasFees = (() => { try { return parseAmount(q.gasFees, "gas"); } catch { return 0n; } })();
  return {
    quoteId: q.quoteId,
    sellToken,
    buyToken,
    sellAmount,
    buyAmount,
    priceImpactBps: numOrUndef(q.priceImpact) ?? null,
    avnuFeeBps: parseBps(fee.avnuFeesBps),
    routes,
    gasFees,
    sellUsd: numOrUndef(q.sellAmountInUsd),
    buyUsd: numOrUndef(q.buyAmountInUsd),
  };
}

export interface SwapCall { contractAddress: string; entrypoint: string; calldata: string[] }

function parseFelt(v: unknown): string {
  if (typeof v !== "string" || !/^(0x[0-9a-fA-F]+|\d+)$/.test(v)) throw new Error("A swap call had bad data.");
  const n = BigInt(v);
  if (n < 0n || n >= FIELD) throw new Error("A swap call had a value outside the Starknet field.");
  return "0x" + n.toString(16);
}

/**
 * Calls AVNU says to execute. An approval may only target the sold token. Nothing may call the
 * account or the verifier-switch guard, and key-changing entry points are refused outright.
 * The simulation check (`assertSwapFills`) is what proves the calls do the quoted trade.
 */
export function assertSwapCalls(
  raw: unknown,
  expected: { chainId: string; sellToken: string; account: string; guard: string; sellAmount?: bigint },
): SwapCall[] {
  if (!raw || typeof raw !== "object") throw new Error("The swap could not be built.");
  const body = raw as Record<string, unknown>;
  if (typeof body.chainId !== "string" || !sameAddr(body.chainId, expected.chainId)) {
    throw new Error("The swap was built for a different Starknet network.");
  }
  if (!Array.isArray(body.calls) || body.calls.length < 1 || body.calls.length > 6) {
    throw new Error("The swap returned an unexpected number of calls.");
  }
  let approvals = 0;
  const calls: SwapCall[] = [];
  for (const c of body.calls) {
    if (!c || typeof c !== "object") throw new Error("A swap call was empty.");
    const o = c as Record<string, unknown>;
    const contractAddress = parseFelt(o.contractAddress);
    if (BigInt(contractAddress) === 0n) throw new Error("A swap call had an empty address.");
    if (sameAddr(contractAddress, expected.account)) throw new Error("Refusing a swap that calls the account itself.");
    if (sameAddr(contractAddress, expected.guard)) throw new Error("Refusing a swap that calls the verifier switch guard.");
    const entrypoint = typeof o.entrypoint === "string" ? o.entrypoint : "";
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(entrypoint) || BANNED.has(entrypoint)) {
      throw new Error("The swap uses a call this wallet will not sign.");
    }
    if (!Array.isArray(o.calldata) || o.calldata.length > 4000) throw new Error("A swap call had bad data.");
    const calldata = o.calldata.map(parseFelt);
    if (entrypoint === "approve" || entrypoint === "increase_allowance" || entrypoint === "increaseAllowance") {
      approvals += 1;
      if (approvals > 1) throw new Error("The swap asks for more than one approval.");
      if (!sameAddr(contractAddress, expected.sellToken)) throw new Error("The swap asks to approve a different token than the one you are selling.");
      if (calldata.length < 3) throw new Error("The approval call was incomplete.");
      if (sameAddr(calldata[0]!, expected.account) || BigInt(calldata[0]!) === 0n) throw new Error("The approval spender is not usable.");
      // u256 (low, high). Never leave the router a bigger allowance than this one trade needs.
      const approved = BigInt(calldata[1]!) + (BigInt(calldata[2]!) << 128n);
      if (expected.sellAmount !== undefined && approved > expected.sellAmount) throw new Error("The swap asks to approve more than you are selling.");
    } else if (entrypoint === "transferFrom") {
      throw new Error("The swap asks to pull tokens with transferFrom.");
    } else if (entrypoint === "transfer" && !sameAddr(contractAddress, expected.sellToken)) {
      throw new Error("The swap moves a token you did not choose to sell.");
    }
    calls.push({ contractAddress, entrypoint, calldata });
  }
  return calls;
}

/** The simulated transfers must be the quoted trade: only the sold token leaves, and enough of the bought token arrives. */
export function assertSwapFills(
  changes: { token: string; amount: string; symbol?: string }[] | undefined,
  expected: { sellToken: string; buyToken: string; sellAmount: bigint; minOut: bigint },
) {
  if (!changes?.length) throw new Error("Refusing to swap: the simulation showed no token movement. Nothing was sent.");
  const amt = (token: string) => {
    const row = changes.find((c) => sameAddr(c.token, token));
    return row ? BigInt(row.amount) : 0n;
  };
  const sold = amt(expected.sellToken);
  if (sold >= 0n) throw new Error("Refusing to swap: the simulation did not spend the token you are selling. Nothing was sent.");
  if (-sold > expected.sellAmount) throw new Error("Refusing to swap: the simulation spends more than the quoted amount. Nothing was sent.");
  if (amt(expected.buyToken) < expected.minOut) throw new Error("Refusing to swap: the simulation receives less than the minimum. Nothing was sent.");
  for (const c of changes) {
    if (BigInt(c.amount) < 0n && !sameAddr(c.token, expected.sellToken)) {
      throw new Error(`Refusing to swap: the simulation also spends ${c.symbol || "another token"}. Nothing was sent.`);
    }
  }
}

async function readError(r: Response): Promise<string> {
  try {
    const j: any = await r.json();
    const m = j?.messages?.[0] ?? j?.message ?? j?.error;
    if (typeof m === "string") {
      const t = m.replace(/\s+/g, " ").slice(0, 180);
      if (t && !/api[-_ ]?key|secret|mnemonic|seed phrase/i.test(t)) return t;
    }
  } catch { /* the status line is enough */ }
  return `The swap service returned ${r.status}.`;
}

async function avnu(fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<unknown> {
  let r: Response;
  try {
    r = await fetchImpl(url, {
      ...init,
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    throw new Error("The swap service did not answer. Try again.");
  }
  if (!r.ok) throw new Error(await readError(r));
  return r.json();
}

/** Best route for this pair. Throws when AVNU has no route (an empty list). */
export async function fetchAvnuQuotes(
  args: { network: AvnuNetwork; chainId: string; sellToken: string; buyToken: string; sellAmount: bigint; taker: string },
  fetchImpl: typeof fetch = fetch,
): Promise<AvnuQuote> {
  if (args.sellAmount <= 0n) throw new Error("Enter an amount.");
  if (sameAddr(args.sellToken, args.buyToken)) throw new Error("Choose two different tokens.");
  const q = new URLSearchParams({
    sellTokenAddress: args.sellToken,
    buyTokenAddress: args.buyToken,
    sellAmount: "0x" + args.sellAmount.toString(16),
    takerAddress: args.taker,
    size: "1",
  });
  const body = await avnu(fetchImpl, `${AVNU_API[args.network]}/swap/v3/quotes?${q}`, {
    method: "GET",
    headers: { accept: "application/json" },
  });
  if (Array.isArray(body) && body.length === 0) throw new Error("No swap route for this pair on this network. Try another amount or token.");
  const first = Array.isArray(body) ? body[0] : body;
  return parseAvnuQuote(first, { sellToken: args.sellToken, buyToken: args.buyToken, chainId: args.chainId });
}

/**
 * Calls for the quote, with `includeApprove: true` so a missing allowance and the swap are one
 * list. The caller submits that list as a single transaction.
 */
export async function fetchAvnuBuild(
  args: { network: AvnuNetwork; chainId: string; quoteId: string; taker: string; slippage: number; sellToken: string; account: string; guard: string; sellAmount?: bigint },
  fetchImpl: typeof fetch = fetch,
): Promise<SwapCall[]> {
  assertSlippage(args.slippage);
  const body = await avnu(fetchImpl, `${AVNU_API[args.network]}/swap/v3/build`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({
      quoteId: args.quoteId,
      takerAddress: args.taker,
      slippage: args.slippage,
      includeApprove: true,
    }),
  });
  return assertSwapCalls(body, { chainId: args.chainId, sellToken: args.sellToken, account: args.account, guard: args.guard, ...(args.sellAmount !== undefined ? { sellAmount: args.sellAmount } : {}) });
}
