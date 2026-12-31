/**
 * The three networks one set of words opens. A coin's id says where it lives: `xlayer:okb`,
 * `starknet:STRK`, `starknet:0x…`. A Solana coin keeps its plain address, as everywhere else in the app.
 */
import { WSOL } from "../../../extension/src/shared/solana-net";
import { XLAYER_EXPLORER_ADDRESS, XLAYER_EXPLORER_TOKEN, XLAYER_EXPLORER_TX } from "../../../extension/src/shared/xlayer-net";
import { EXPLORER_CONTRACT, EXPLORER_TX } from "../../../extension/src/shared/types";
import { explorerAddress, explorerTx } from "./config";
import { usdPriceFor } from "../price";
import type { TokenRow } from "./tokens";

export type Network = "solana" | "xlayer" | "starknet";
/** The two that run on the shared engine. */
export type SideNetwork = Exclude<Network, "solana">;

export const NETWORKS = [
  { id: "solana", label: "Solana", kind: "Solana", icon: "chainSolana", coin: "SOL", gas: "SOL" },
  { id: "xlayer", label: "X Layer", kind: "EVM", icon: "chainXLayer", coin: "xlayer:okb", gas: "OKB" },
  { id: "starknet", label: "Starknet", kind: "Starknet", icon: "chainStarknet", coin: "starknet:STRK", gas: "STRK" },
] as const satisfies readonly { id: Network; label: string; /** What people call this sort of address. */ kind: string; icon: string; coin: string; gas: string }[];

/** "Solana · EVM · Starknet" */
export const kindsOf = (networks: readonly Network[]) => networks.map((id) => infoOf(id).kind).join(" · ");

export const infoOf = (network: Network) => NETWORKS.find((row) => row.id === network)!;

export function networkOf(mint: string): Network {
  return mint.startsWith("xlayer:") ? "xlayer" : mint.startsWith("starknet:") ? "starknet" : "solana";
}

/** The coin's own address on its network, without the prefix. */
export function bare(mint: string): string {
  return networkOf(mint) === "solana" ? mint : mint.slice(mint.indexOf(":") + 1);
}

/** The coin a network pays its fees in. It has no address of its own to show. */
export const isGasCoin = (mint: string) => mint === "SOL" || mint === WSOL || mint === "xlayer:okb" || mint === "starknet:STRK";

/** Which network an address belongs to, by its shape alone. Null when it is not a 0x address. */
export function addressNetwork(text: string): SideNetwork | null {
  const s = text.trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(s)) return "xlayer";
  return /^0x[0-9a-fA-F]{41,64}$/.test(s) ? "starknet" : null;
}

/** Same address, however it was typed. Solana addresses are case-sensitive, 0x ones are not. */
export function sameAddress(a: string, b: string): boolean {
  if (a === b) return true;
  try { return a.startsWith("0x") && b.startsWith("0x") && BigInt(a) === BigInt(b); } catch { return false; }
}

export function explorerFor(network: Network, kind: "tx" | "address" | "coin", id: string): string {
  if (network === "xlayer") return (kind === "tx" ? XLAYER_EXPLORER_TX : kind === "coin" ? XLAYER_EXPLORER_TOKEN : XLAYER_EXPLORER_ADDRESS) + id;
  if (network === "starknet") return (kind === "tx" ? EXPLORER_TX : EXPLORER_CONTRACT) + id;
  return kind === "tx" ? explorerTx(id) : explorerAddress(id);
}

/**
 * Starknet has a switch-on step the others do not. off: nothing deployed yet. basic: works, with one
 * key. safe: needs both keys. repair: half upgraded, finish it now. blocked: these words cannot sign.
 */
export type StarknetStage = "off" | "basic" | "safe" | "repair" | "blocked";

/** One network's answer. `coins` is null until it has been read once; a failed read never becomes a zero. */
export interface NetworkState {
  address: string;
  coins: TokenRow[] | null;
  error: boolean;
  stage?: StarknetStage;
}

export interface NetworkRead {
  address: string;
  coins: TokenRow[];
  prices: Record<string, number>;
  changes: Record<string, number>;
  logos: Record<string, string>;
  stage?: StarknetStage;
}

/** What the coins with a known price are worth. Null when none has one; zero only when there is truly nothing. */
export function coinsUsd(coins: TokenRow[], prices: Record<string, number>): number | null {
  let total = 0;
  let priced = false;
  for (const coin of coins) {
    if (/^0*$/.test(coin.amount)) continue;
    const price = usdPriceFor(coin.mint, prices);
    if (price == null) continue;
    priced = true;
    total += (Number(coin.amount) / 10 ** coin.decimals) * price;
  }
  return priced ? total : coins.every((coin) => /^0*$/.test(coin.amount)) ? 0 : null;
}

/** An engine error in plain words. It never shows a raw address, code or method name. */
export function plainError(err: unknown, network: Network, sending = false): string {
  const text = err instanceof Error ? err.message : String(err);
  const { label, gas } = infoOf(network);
  const safe = sending ? " Nothing was sent." : "";
  if (/could not confirm|disagree about/i.test(text)) return `${label} could not double-check your wallet. Nothing was sent. Try again.`;
  if (/^locked$|unlock the wallet/i.test(text)) return "Unlock the wallet first.";
  if (/insufficient funds|OutOfFunds|fee limit|for the network fee|left for the network fee/i.test(text)) return text.startsWith("Not enough STRK left") ? text : `Not enough ${gas} to pay the network fee. Add a little ${gas} and try again.`;
  if (/expired/i.test(text)) return "This took too long. Go back and try again.";
  if (/no .*route|no swap route/i.test(text)) return "No one is trading these two coins right now.";
  if (/price moved|minimum|slippage|INSUFFICIENT_OUTPUT/i.test(text)) return "The price moved too much. Try again.";
  if (/rate limited|429|too many/i.test(text)) return `${label} is busy. Wait a moment and try again.`;
  if (/revert|would fail|execution error/i.test(text)) return `${label} would refuse this.${safe} Try a smaller amount.`;
  if (/fetch|network request|timeout|timed out|abort|could not reach|RPC|did not answer|\b50[234]\b/i.test(text)) return `Can’t reach ${label} right now.${safe} Try again.`;
  if (text.length > 170 || /0x[0-9a-f]{12,}|[a-z]+_[a-z]+|refusing to sign/i.test(text)) return `${label} did not accept this.${safe} Try again.`;
  return text;
}
