/**
 * Starknet, on the extension's own engine: hybrid (two-key) accounts, checks against two nodes before
 * every signature, a simulation of every transaction, and AVNU swaps.
 */
import { findTokens } from "../../../extension/src/background/discover";
import * as store from "../../../extension/src/background/store";
import * as engine from "../../../extension/src/background/wallet";
import { isAddress } from "../../../extension/src/shared/format";
import { formatToken } from "../../../extension/src/shared/solana-ux";
import type { FeeQuote, HistoryItem } from "../../../extension/src/shared/types";
import type { ActivityItem } from "./activity";
import { engineFor, stillOpen } from "./engine";
import { onDrop, type NetworkSpend } from "./network-holds";
import type { NetworkQuote } from "./network-swap";
import { feeText, networkPreview, type Move } from "./network-ui";
import { bare, type NetworkRead, type StarknetStage } from "./networks";
import type { TokenHit } from "./token-meta";
import type { TokenRow } from "./tokens";

export const STRK = "starknet:STRK";
export const ETH = "starknet:ETH";
const USDC = "0x33068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb";
const ADDRESS: Record<string, string> = {
  [STRK]: "0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d",
  [ETH]: "0x49d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7",
};
const LOGOS: Record<string, string> = {
  [STRK]: "https://assets.coingecko.com/coins/images/26433/small/starknet.png",
  [ETH]: "https://assets.coingecko.com/coins/images/279/small/ethereum.png",
};
/** Offered before the full list has loaded. */
export const STARKNET_COINS: TokenHit[] = [
  { mint: STRK, symbol: "STRK", name: "Starknet", decimals: 18, logo: LOGOS[STRK] },
  { mint: ETH, symbol: "ETH", name: "Ether", decimals: 18, logo: LOGOS[ETH] },
  { mint: `starknet:${USDC}`, symbol: "USDC", name: "USD Coin", decimals: 6 },
];
export const starknetId = (token: string) => `starknet:${engine.tokenKey(token)}`;
/** The coin's contract, for the services that want one. */
export const starknetContract = (mint: string) => ADDRESS[mint] ?? bare(mint);
export const ONE_KEY = "This Starknet wallet still signs with one key. Turn on quantum protection to use both.";

async function market(mints: string[]): Promise<Pick<NetworkRead, "prices" | "changes" | "logos">> {
  const out: Pick<NetworkRead, "prices" | "changes" | "logos"> = { prices: {}, changes: {}, logos: { ...LOGOS } };
  await Promise.allSettled(mints.slice(0, 20).map(async (mint) => {
    const res = await fetch(`https://starknet.impulse.avnu.fi/v1/tokens/${starknetContract(mint)}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(9_000) });
    if (!res.ok) return;
    const row = (await res.json()) as { logoUri?: string; market?: { currentPrice?: number; priceChangePercentage24h?: number } };
    const price = Number(row.market?.currentPrice);
    if (Number.isFinite(price) && price > 0) out.prices[mint] = price;
    if (typeof row.market?.priceChangePercentage24h === "number") out.changes[mint] = row.market.priceChangePercentage24h;
    if (!out.logos[mint] && /^https:\/\/\S+$/.test(row.logoUri ?? "")) out.logos[mint] = row.logoUri!;
  }));
  return out;
}

export async function starknetAddressOf(walletId: string): Promise<string> {
  await engineFor(walletId);
  return pad((await engine.getAccount(walletId)).address);
}

/** The full 64 digits. A shortened one is valid but looks wrong next to the same address elsewhere. */
const pad = (address: string) => `0x${BigInt(address).toString(16).padStart(64, "0")}`;

/** The account as the chain has it. It may have been switched on or upgraded from another device. */
async function look(walletId: string) {
  let view = await engine.refreshAccount(await engine.getAccount(walletId));
  if (view.problems?.some((text) => /deployed but not migrated|upgraded outside/.test(text))) {
    const { kind } = await engine.inspect(walletId);
    if (kind === "pq-hybrid") {
      const first = view.keyIndex;
      // The keys may have been changed since: find the pair the account holds now.
      for (const keyIndex of [first, ...Array.from({ length: engine.KEY_INDEX_LIMIT }, (_, i) => i).filter((i) => i !== first)]) {
        view = await engine.refreshAccount(await store.updateAccount(walletId, { status: "hybrid", kind, keyIndex }));
        if (view.balancesError || view.emergency || !view.problems?.length) break;
      }
      if (view.balancesError) await store.updateAccount(walletId, { status: "undeployed", keyIndex: first });
      else if (view.problems?.length && !view.emergency) await store.updateAccount(walletId, { keyIndex: first });
    } else if (kind !== "not-deployed") {
      view = await engine.refreshAccount(await store.updateAccount(walletId, { status: "classical", kind }));
    }
  }
  // Half upgraded: the account needs the one-key finish, which only a "classical" one is offered.
  if (view.emergency && view.status === "hybrid") view = await engine.refreshAccount(await store.updateAccount(walletId, { status: "classical" }));
  if (view.balancesError || !view.balances) throw new Error(view.balancesError || "Could not reach Starknet.");
  const stage: StarknetStage = view.status === "undeployed" ? "off" : view.emergency ? "repair" : view.cannotSign || view.verifierRevoked || view.problems?.length ? "blocked" : view.status === "hybrid" ? "safe" : "basic";
  return { view, balances: view.balances, stage };
}

export async function readStarknet(walletId: string, added: TokenHit[]): Promise<NetworkRead> {
  await engineFor(walletId);
  await finishStarknetUpgrade(walletId).catch(() => undefined);
  const { view, balances, stage } = await look(walletId);
  const rows = await (stage === "off" ? engine.tokenBalancesAt(view.address, [USDC, ...added.map((row) => bare(row.mint))]).then((all) => all.filter((row) => row.balance !== "0")) : engine.otherTokens(walletId)).catch(() => null);
  const coins: TokenRow[] = [
    { mint: STRK, symbol: "STRK", name: "Starknet", decimals: 18, amount: balances.STRK },
    { mint: ETH, symbol: "ETH", name: "Ether", decimals: 18, amount: balances.ETH },
  ];
  const logos: Record<string, string> = {};
  const usd: Record<string, number> = {};
  for (const row of rows ?? []) {
    // A coin whose decimal places are unknown cannot be shown as an amount.
    if (row.raw) continue;
    const mint = starknetId(row.token);
    if (coins.some((coin) => coin.mint === mint)) continue;
    if (row.logo && /^https:\/\//.test(row.logo)) logos[mint] = row.logo;
    if (row.usd && row.verified !== false) usd[mint] = row.usd;
    coins.push({ mint, symbol: row.symbol, name: row.name || row.symbol, decimals: row.decimals, amount: row.balance });
  }
  for (const row of added) if (!coins.some((coin) => coin.mint === row.mint)) coins.push({ mint: row.mint, symbol: row.symbol, name: row.name, decimals: row.decimals, amount: "0" });
  const quotes = await market(coins.map((coin) => coin.mint));
  return { address: pad(view.address), coins, stage, prices: { ...usd, ...quotes.prices }, changes: quotes.changes, logos: { ...logos, ...quotes.logos } };
}

export async function lookupStarknet(walletId: string, address: string): Promise<TokenHit> {
  await engineFor(walletId);
  if (!isAddress(address)) throw new Error("That is not a Starknet coin address.");
  const acc = await engine.getAccount(walletId);
  if (acc.status !== "undeployed") {
    const row = await engine.addCustomToken(walletId, address);
    return { mint: starknetId(row.token), symbol: row.symbol, name: row.name || row.symbol, decimals: row.decimals, logo: row.logo };
  }
  const [row] = await engine.tokenBalancesAt(acc.address, [address]);
  if (!row) throw new Error("There is no coin at that address on Starknet.");
  return { mint: starknetId(row.token), symbol: row.symbol, name: row.name || row.symbol, decimals: row.decimals };
}

export async function searchStarknet(text: string): Promise<TokenHit[]> {
  const rows = await findTokens(text, "popular");
  return rows.filter((row) => row.verified).map((row) => ({ mint: starknetId(row.token), symbol: row.symbol, name: row.name, decimals: row.decimals, ...(row.logo && /^https:/.test(row.logo) ? { logo: row.logo } : {}) }));
}

export async function starknetRecipient(walletId: string, address: string): Promise<{ block?: string; warn?: string }> {
  await engineFor(walletId);
  const found = await engine.checkRecipient(walletId, address);
  if (found.kind === "token") return { block: "This is a coin address, not a wallet. Money sent there is lost." };
  if (found.kind === "contract") return { warn: "This may belong to an app, not a person. Check it before sending." };
  if (found.kind === "undeployed" && !found.known) return { warn: "This wallet is new and has never been used. Check the address is right." };
  if (found.kind === "unknown") return { warn: "Could not check this address. Make sure it is right." };
  return {};
}

interface Note { label: string; kind: "send" | "swap"; token: string; amount: string; to?: string; inToken?: string }

function spend(walletId: string, at: Awaited<ReturnType<typeof engineFor>>, quote: FeeQuote, single: boolean, moves: Move[], note: Note, built?: NetworkQuote): NetworkSpend {
  stillOpen(at);
  const drop = onDrop(() => engine.dropPrepared(quote.prepId));
  return {
    holdId: quote.prepId, network: "starknet", single, ...(built ? { quote: built } : {}),
    preview: { lines: [], signatures: [], feePayer: "" },
    signPreview: networkPreview({
      moves,
      fee: quote.sponsored ? "covered" : feeText(BigInt(quote.overallFee), "STRK"),
      feeNote: quote.sponsored ? "" : `Never more than ${feeText(BigInt(quote.maxFee), "STRK")}.`,
      feeLamports: quote.sponsored ? "0" : "",
      warnings: [...(single ? [ONE_KEY] : []), ...(quote.effectsUnknown ? ["Starknet could not show what this does to your coins."] : [])],
    }),
    send: async () => {
      stillOpen(at);
      let noted = "";
      try {
        // The note is written before the network has it, so a send is never missing from the history.
        const hash = await engine.sendPrepared(quote.prepId, async (h) => { noted = h; await store.addTxNote({ hash: h, accountId: walletId, at: Date.now(), ...note }); }, { ecdsaOnly: single });
        drop();
        return hash;
      } catch (err) {
        if (noted) await store.removeTxNote(noted).catch(() => undefined);
        throw err;
      }
    },
  };
}

const signsAlone = async (walletId: string) => engine.signerFor(await engine.getAccount(walletId)) === "classical";

export async function prepareStarknetSend(walletId: string, coin: TokenRow, to: string, raw: bigint): Promise<NetworkSpend> {
  const at = await engineFor(walletId);
  const single = await signsAlone(walletId);
  const token = bare(coin.mint);
  const quote = await engine.prepareTransfer(walletId, token, to, raw, coin.decimals, coin.symbol);
  return spend(walletId, at, quote, single, [{ ...coin, raw, direction: "out" }], { label: `Sent ${formatToken(raw, coin.decimals)} ${coin.symbol}`, kind: "send", token: engine.tokenKey(starknetContract(coin.mint)), amount: raw.toString(), to });
}

export async function quoteStarknet(walletId: string, from: TokenHit, into: TokenHit, raw: bigint, slippageBps: number): Promise<NetworkQuote> {
  await engineFor(walletId);
  const quote = await engine.quoteSwap(walletId, starknetContract(from.mint), starknetContract(into.mint), raw.toString(), slippageBps / 10_000);
  // The contract is the authority on decimals. If a list said otherwise, every number on screen would be wrong.
  if (quote.sellDecimals !== from.decimals || quote.buyDecimals !== into.decimals) throw new Error("This coin does not match its listing. It is not safe to swap.");
  return {
    network: "starknet", outAmount: quote.buyAmount, otherAmountThreshold: quote.minReceived,
    priceImpactPct: quote.priceImpactBps == null ? null : String(Math.max(0, -quote.priceImpactBps) / 10_000),
    route: quote.routes.map((row) => row.name).slice(0, 3).join(" + ") || "AVNU", fee: "Free", ref: quote.quoteId,
  };
}

export async function prepareStarknetSwap(walletId: string, from: TokenHit, into: TokenHit, raw: bigint, slippageBps: number, quote: NetworkQuote): Promise<NetworkSpend> {
  const at = await engineFor(walletId);
  const single = await signsAlone(walletId);
  const made = await engine.prepareSwap(walletId, String(quote.ref), slippageBps / 10_000);
  return spend(walletId, at, made, single, [{ ...from, raw, direction: "out" }, { ...into, raw: BigInt(quote.outAmount), direction: "in" }], {
    label: made.historyLabel, kind: "swap", token: engine.tokenKey(made.sellToken), amount: made.sellAmount, inToken: engine.tokenKey(made.buyToken),
  }, quote);
}

/** The most STRK that can go out while leaving enough for the fee. */
export async function strkRoom(walletId: string, swapInto?: string, slippageBps = 50): Promise<bigint> {
  await engineFor(walletId);
  if (swapInto) return BigInt((await engine.maxSwap(walletId, starknetContract(swapInto), slippageBps / 10_000)).max);
  return BigInt((await engine.maxSendable(walletId, "STRK")).max);
}

export type StarknetStep =
  | { kind: "add"; need: bigint; have: bigint; sponsoredGo?: () => Promise<void> }
  | { kind: "on" | "protect"; fee: string; most: string; go: () => Promise<void>; sponsored?: boolean };

/** The next thing to do with a Starknet wallet that is not fully protected yet, priced before it is offered. */
export async function nextStarknetStep(walletId: string): Promise<StarknetStep | null> {
  const at = await engineFor(walletId);
  const { stage } = await look(walletId);
  if (stage === "safe") return null;
  if (stage === "blocked") throw new Error("These keys cannot sign for this Starknet wallet.");
  const sponsoredOk = await engine.paymasterAvailable().catch(() => false);
  if (stage === "off") {
    const quote = await engine.estimateDeploy(walletId);
    const [need, have] = [BigInt(quote.max), BigInt(quote.balance)];
    stillOpen(at);
    if (sponsoredOk) {
      return {
        kind: "on",
        fee: "Sponsored",
        most: "0 STRK",
        sponsored: true,
        go: async () => {
          stillOpen(at);
          const hash = await engine.activateSponsored(walletId);
          if (hash) await store.addTxNote({ hash, accountId: walletId, label: "Sponsored deploy", at: Date.now() });
        },
      };
    }
    if (have < need) return { kind: "add", need, have };
    return {
      kind: "on", fee: feeText(BigInt(quote.likely), "STRK"), most: feeText(need, "STRK"),
      go: async () => { stillOpen(at); await engine.activateNewAccount(walletId); },
    };
  }
  if (sponsoredOk) {
    stillOpen(at);
    return {
      kind: "protect",
      fee: "Sponsored",
      most: "0 STRK",
      sponsored: true,
      go: async () => {
        stillOpen(at);
        const hash = await engine.upgradeSponsored(walletId);
        if (hash) await store.addTxNote({ hash, accountId: walletId, label: "Sponsored upgrade", at: Date.now() });
      },
    };
  }
  try {
    const quote = await engine.prepareMigration(walletId, false);
    stillOpen(at);
    const drop = onDrop(() => engine.dropPrepared(quote.prepId));
    return {
      kind: "protect", fee: feeText(BigInt(quote.overallFee), "STRK"), most: feeText(BigInt(quote.maxFee), "STRK"),
      go: async () => {
        stillOpen(at);
        const done = await engine.runMigration(walletId, quote.prepId);
        drop();
        if (done.txHash) await store.addTxNote({ hash: done.txHash, accountId: walletId, label: "Hybrid upgrade", at: Date.now() });
      },
    };
  } catch (err) {
    const short = err instanceof Error && err.message.match(/at least ([\d.]+) STRK .*?you have ([\d.]+)/);
    if (!short) throw err;
    const wei = (text: string) => BigInt(Math.ceil(Number(text) * 1e6)) * 10n ** 12n;
    return { kind: "add", need: wei(short[1]!), have: wei(short[2]!) };
  }
}

/** Picks up an upgrade whose result was never seen (the app was closed). Sends nothing. */
async function finishStarknetUpgrade(walletId: string): Promise<void> {
  const left = await store.getLocal("migration");
  if (left?.accountId !== walletId || !left.txHash || left.step > 2) return;
  const { state } = await engine.txStatus(left.txHash);
  if (state === "succeeded") await engine.resumeVerification(walletId);
  // It did nothing on chain, so there is nothing to wait for any more.
  else if (state === "reverted" || state === "rejected") await store.setLocal("migration", null);
}

function rowOf(item: HistoryItem): ActivityItem {
  const count = (raw?: string, decimals?: number, symbol?: string) => (raw && decimals != null && symbol ? `${formatToken(BigInt(raw), decimals)} ${symbol}` : "");
  const amount = count(item.amount, item.decimals, item.symbol);
  const got = item.in ? count(item.in.amount, item.in.decimals, item.in.symbol) || item.in.symbol : "";
  const upgrade = item.label === "Hybrid upgrade";
  const failed = item.status === "reverted" || item.status === "failed";
  return {
    signature: item.hash, slot: item.block, time: item.time ? item.time * 1000 : null, programs: [], network: "starknet",
    ...(item.token ? { mint: starknetId(item.token) } : {}), pending: item.status === "pending",
    status: failed ? "failed" : "confirmed",
    title: failed ? "Failed transaction" : upgrade ? "Quantum protection on" : item.kind === "call" || !amount ? "App transaction" : `${{ send: "Sent", receive: "Received", swap: "Swapped" }[item.kind]} ${amount}`,
    detail: item.kind === "swap" ? (got ? `For ${got}` : "Swap") : item.counterparty && item.kind !== "call" ? `${item.kind === "receive" ? "From" : "To"} ${item.counterparty}` : "",
  };
}

export async function starknetActivity(walletId: string): Promise<ActivityItem[]> {
  await engineFor(walletId);
  const page = await engine.accountHistory(walletId, 20);
  // An unknown coin that simply turned up is how scams advertise. It is not listed.
  return page.items.filter((item) => !(item.kind === "receive" && item.unverified)).map(rowOf);
}
