/** X Layer, the EVM network this wallet opens. Keys, fees, signing and swap routes are the extension's own. */
import * as engine from "../../../extension/src/background/xlayer";
import { getLocal, setLocal } from "../../../extension/src/background/store";
import { checksumAddress, encodeCall, isEvmAddress } from "../../../extension/src/shared/xlayer-codec";
import { encodeBalanceOf, type SwapQuote as EngineQuote } from "../../../extension/src/shared/xlayer-swap";
import { OKB_NATIVE, WOKB, XLAYER_KNOWN_TOKENS, XLAYER_RPCS } from "../../../extension/src/shared/xlayer-net";
import type { ChainActivity } from "../../../extension/src/shared/solana-history";
import { formatToken } from "../../../extension/src/shared/solana-ux";
import type { ActivityItem } from "./activity";
import { engineFor, stillOpen } from "./engine";
import { onDrop, type NetworkSpend } from "./network-holds";
import { bare, sameAddress, type NetworkRead } from "./networks";
import type { NetworkQuote } from "./network-swap";
import { feeText, networkPreview, type Move } from "./network-ui";
import type { TokenHit } from "./token-meta";
import type { TokenRow } from "./tokens";

export const OKB = "xlayer:okb";
const idOf = (address: string) => `xlayer:${address.toLowerCase()}`;
const contractOf = (mint: string) => (mint === OKB ? OKB_NATIVE : checksumAddress(bare(mint)));
const LOGO = "https://coin-images.coingecko.com/coins/images/4463/large/WeChat_Image_20220118095654.png";

export const XLAYER_COINS: TokenHit[] = [
  { mint: OKB, symbol: "OKB", name: "OKB", decimals: 18, logo: LOGO },
  ...XLAYER_KNOWN_TOKENS.map((row) => ({ mint: idOf(row.address), symbol: row.symbol, name: row.name, decimals: row.decimals })),
];

type Read = { method: string; params: unknown[] };

async function readMany(url: string, calls: Read[]): Promise<(string | null)[]> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(calls.map((call, id) => ({ jsonrpc: "2.0", id, ...call }))),
    signal: AbortSignal.timeout(9_000),
  });
  const rows = (await res.json()) as { id: number; result?: string }[];
  if (!res.ok || !Array.isArray(rows)) throw new Error("X Layer did not answer.");
  const by = new Map(rows.map((row) => [row.id, row.result]));
  return calls.map((_, i) => by.get(i) ?? null);
}

/** Many reads at once. An answer is null when that one read failed; the first must succeed. */
async function batch(calls: Read[]): Promise<(string | null)[]> {
  let last: unknown;
  for (const url of XLAYER_RPCS) {
    // The most one request may carry: ten on X Layer's own node, three on the public backup.
    const size = url === XLAYER_RPCS[0] ? 10 : 3;
    const parts = Array.from({ length: Math.ceil(calls.length / size) }, (_, i) => calls.slice(i * size, (i + 1) * size));
    try {
      const rows = (await Promise.all(parts.map((part, i) => readMany(url, part).catch((err) => { if (i === 0) throw err; return part.map(() => null); })))).flat();
      if (rows[0] == null) throw new Error("X Layer did not answer.");
      return rows;
    } catch (err) { last = err; }
  }
  throw last instanceof Error ? last : new Error("Could not reach X Layer.");
}

const whole = (hex: string | null) => (hex && /^0x[0-9a-fA-F]+$/.test(hex) ? BigInt(hex.length > 66 ? hex.slice(0, 66) : hex) : null);

async function market(addresses: string[]): Promise<Pick<NetworkRead, "prices" | "changes" | "logos">> {
  const out: Pick<NetworkRead, "prices" | "changes" | "logos"> = { prices: {}, changes: {}, logos: { [OKB]: LOGO } };
  const ask = async (url: string) => { const res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(9_000) }); if (!res.ok) throw new Error("no quote"); return res.json(); };
  const [coin, list] = await Promise.allSettled([
    ask("https://api.coingecko.com/api/v3/simple/price?ids=okb&vs_currencies=usd&include_24hr_change=true") as Promise<{ okb?: { usd?: number; usd_24h_change?: number } }>,
    ask(`https://api.geckoterminal.com/api/v2/networks/x-layer/tokens/multi/${[WOKB, ...addresses].slice(0, 30).join(",")}`) as Promise<{ data?: { attributes?: { address?: string; price_usd?: string; image_url?: string } }[] }>,
  ]);
  if (list.status === "fulfilled") for (const { attributes: row } of list.value.data ?? []) {
    if (!row?.address) continue;
    const id = idOf(row.address);
    const price = Number(row.price_usd);
    if (Number.isFinite(price) && price > 0) out.prices[id] = price;
    if (/^https:\/\/\S+$/.test(row.image_url ?? "") && !/missing/.test(row.image_url!)) out.logos[id] = row.image_url!;
  }
  const okb = coin.status === "fulfilled" ? coin.value.okb : undefined;
  const price = okb?.usd ?? out.prices[idOf(WOKB)];
  if (price) out.prices[OKB] = price;
  if (typeof okb?.usd_24h_change === "number") out.changes[OKB] = out.changes[idOf(WOKB)] = okb.usd_24h_change;
  return out;
}

export async function xlayerAddressOf(walletId: string): Promise<string> {
  return engine.xlayerAddress((await engineFor(walletId)).index);
}

export async function readXlayer(walletId: string, added: TokenHit[]): Promise<NetworkRead> {
  const address = await xlayerAddressOf(walletId);
  const known = [...XLAYER_COINS.slice(1), ...added.filter((row) => !XLAYER_COINS.some((coin) => coin.mint === row.mint))];
  const reads = [
    { method: "eth_getBalance", params: [address, "latest"] },
    ...known.map((row) => ({ method: "eth_call", params: [{ to: bare(row.mint), data: encodeBalanceOf(address) }, "latest"] })),
  ];
  const [amounts, quotes] = await Promise.all([batch(reads), market(known.map((row) => bare(row.mint)))]);
  const coins: TokenRow[] = [{ mint: OKB, symbol: "OKB", name: "OKB", decimals: 18, amount: BigInt(amounts[0]!).toString() }];
  known.forEach((row, i) => {
    const raw = whole(amounts[i + 1] ?? null);
    if (raw == null || (raw === 0n && !added.some((coin) => coin.mint === row.mint))) return;
    coins.push({ mint: row.mint, symbol: row.symbol, name: row.name, decimals: row.decimals, amount: raw.toString() });
  });
  return { address, coins, ...quotes };
}

export async function lookupXlayer(address: string): Promise<TokenHit> {
  if (!isEvmAddress(address)) throw new Error("That is not an X Layer coin address.");
  const known = XLAYER_COINS.find((row) => row.mint === idOf(address));
  if (known) return known;
  const code = await engine.xlayerRpc("eth_getCode", [address, "latest"]);
  if (!code || code === "0x") throw new Error("There is no coin at that address on X Layer.");
  // The engine fills in a guess when a contract does not answer; a guessed decimal place would misstate every amount.
  const decimals = whole(await engine.xlayerRpc("eth_call", [{ to: address, data: encodeCall("decimals()", []) }, "latest"]).catch(() => null));
  if (decimals == null || decimals > 36n) throw new Error("There is no coin at that address on X Layer.");
  const row = await engine.lookupToken(address);
  return { mint: idOf(address), symbol: row.symbol.slice(0, 16), name: row.name.slice(0, 40), decimals: Number(decimals) };
}

/** What sits at an address: a wallet, a coin (money sent there is lost) or an app. */
export async function xlayerRecipient(address: string): Promise<{ block?: string; warn?: string }> {
  if (XLAYER_KNOWN_TOKENS.some((row) => sameAddress(row.address, address))) return { block: "This is a coin address, not a wallet. Money sent there is lost." };
  const code = await engine.xlayerRpc("eth_getCode", [address, "latest"]);
  if (!code || code === "0x") return {};
  const decimals = await engine.xlayerRpc("eth_call", [{ to: address, data: encodeCall("decimals()", []) }, "latest"]).catch(() => "0x");
  if (whole(decimals) != null) return { block: "This is a coin address, not a wallet. Money sent there is lost." };
  return { warn: "This may belong to an app, not a person. Check it before sending." };
}

const okbOf = async (address: string) => BigInt(await engine.xlayerRpc("eth_getBalance", [address, "latest"]));

/** What a normal send costs, with room for the price of gas to move. */
export async function xlayerFeeRoom(swap: boolean): Promise<bigint> {
  const price = BigInt(await engine.xlayerRpc("eth_gasPrice"));
  return price * (swap ? 900_000n : 120_000n) * 3n;
}

async function hold(walletId: string, at: Awaited<ReturnType<typeof engineFor>>, holdId: string, address: string, args: { moves: Move[]; warnings?: string[]; record: Omit<XlayerRecord, "hash" | "walletId" | "at">; next?: NetworkSpend["next"]; quote?: NetworkQuote }): Promise<NetworkSpend> {
  const drop = onDrop(() => engine.dropHeld(holdId));
  try {
    const [run, okb] = await Promise.all([engine.simulateHeld(holdId), okbOf(address)]);
    if (okb < run.value + run.feeWei) throw new Error("insufficient funds");
    stillOpen(at);
    return {
      holdId, network: "xlayer", single: true,
      preview: { lines: [], signatures: [], feePayer: address },
      signPreview: networkPreview({ moves: args.moves, fee: feeText(run.feeWei, "OKB"), warnings: args.warnings }),
      send: async () => {
        stillOpen(at);
        const hash = await engine.sendHeld(holdId);
        drop();
        await remember({ ...args.record, hash, walletId, at: Date.now() }).catch(() => undefined);
        return hash;
      },
      ...(args.next ? { next: args.next } : {}),
      ...(args.quote ? { quote: args.quote } : {}),
    };
  } catch (err) {
    drop();
    engine.dropHeld(holdId);
    throw err;
  }
}

export async function prepareXlayerSend(walletId: string, coin: TokenRow, to: string, raw: bigint): Promise<NetworkSpend> {
  const at = await engineFor(walletId);
  const review = await engine.prepareSend(at.index, walletId, contractOf(coin.mint), to, raw.toString());
  return hold(walletId, at, review.holdId, review.address, {
    moves: [{ ...coin, raw, direction: "out" }],
    record: { title: `Sent ${formatToken(raw, coin.decimals)} ${coin.symbol}`, detail: `To ${to}`, mint: coin.mint },
  });
}

export async function quoteXlayer(walletId: string, from: TokenHit, into: TokenHit, raw: bigint, slippageBps: number): Promise<NetworkQuote> {
  const at = await engineFor(walletId);
  const quote = await engine.quoteSwap(walletId, at.index, contractOf(from.mint), contractOf(into.mint), raw.toString(), slippageBps);
  return shown(quote);
}

const shown = (quote: EngineQuote): NetworkQuote => ({
  network: "xlayer", outAmount: quote.amountOut, otherAmountThreshold: quote.minOut,
  // The engine gives percent; the screen, like Jupiter, takes a fraction.
  priceImpactPct: String(Number(quote.priceImpactPct) / 100), route: quote.venue, fee: "Free", ref: quote,
});

export async function prepareXlayerSwap(walletId: string, from: TokenHit, into: TokenHit, raw: bigint, slippageBps: number, quote: NetworkQuote): Promise<NetworkSpend> {
  const at = await engineFor(walletId);
  const known = quote.ref as EngineQuote;
  const review = await engine.prepareSwap(at.index, walletId, contractOf(from.mint), contractOf(into.mint), raw.toString(), slippageBps, known);
  const built = review.quote ? shown(review.quote) : quote;
  const approve = review.lines.some((line) => line.value === "Approve the swap");
  if (approve) {
    return hold(walletId, at, review.holdId, review.address, {
      moves: [],
      record: { title: "Allowed a swap", detail: `${formatToken(raw, from.decimals)} ${from.symbol}`, mint: from.mint },
      quote: built,
      next: async (hash) => { await landed(hash); return prepareXlayerSwap(walletId, from, into, raw, slippageBps, built); },
    });
  }
  return hold(walletId, at, review.holdId, review.address, {
    moves: [{ ...from, raw, direction: "out" }, { ...into, raw: BigInt(built.outAmount), direction: "in" }],
    quote: built,
    record: { title: `Swapped ${formatToken(raw, from.decimals)} ${from.symbol}`, detail: `For ${into.symbol}`, mint: from.mint },
  });
}

async function landed(hash: string) {
  for (let i = 0; i < 40; i++) {
    const { status } = await engine.txStatus(hash).catch(() => ({ status: "pending" as const }));
    if (status === "failed") throw new Error("X Layer did not accept this.");
    if (status === "confirmed") return;
    await new Promise((resolve) => setTimeout(resolve, 1_200));
  }
  throw new Error("X Layer is slow right now. Wait a minute and try the swap again.");
}

interface XlayerRecord { hash: string; walletId: string; at: number; title: string; detail: string; mint: string; status?: "confirmed" | "failed" }
const RECORDS = "phoneXlayerSent" as never;
const records = async () => ((await getLocal(RECORDS)) as XlayerRecord[] | undefined) ?? [];
let writing: Promise<unknown> = Promise.resolve();
const change = (edit: (rows: XlayerRecord[]) => XlayerRecord[]) => {
  const run = writing.catch(() => undefined).then(async () => setLocal(RECORDS, edit(await records()).slice(-80) as never));
  writing = run;
  return run;
};
const remember = (row: XlayerRecord) => change((rows) => [...rows, row]);
export const forgetXlayer = (walletId: string) => change((rows) => rows.filter((row) => row.walletId !== walletId));

/** What this phone sent. X Layer's public nodes cannot search for money coming in, so that is not listed. */
export async function xlayerActivity(walletId: string): Promise<ActivityItem[]> {
  const mine = (await records()).filter((row) => row.walletId === walletId);
  const settled = new Map<string, "confirmed" | "failed">();
  await Promise.all(mine.filter((row) => !row.status).slice(-8).map(async (row) => {
    const { status } = await engine.txStatus(row.hash).catch(() => ({ status: "pending" as const }));
    if (status !== "pending") settled.set(row.hash, status);
  }));
  if (settled.size) await change((rows) => rows.map((row) => ({ ...row, status: settled.get(row.hash) ?? row.status })));
  return mine.map((row) => {
    const status = settled.get(row.hash) ?? row.status;
    return {
      signature: row.hash, slot: 0, time: row.at, programs: [], network: "xlayer", mint: row.mint, pending: !status,
      status: (status ?? "confirmed") as ChainActivity["status"], title: row.title, detail: row.detail,
    };
  });
}
