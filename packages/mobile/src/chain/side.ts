/** Every network but Solana behind one set of calls, so a screen never has to know which one it is on. */
import type { ActivityItem } from "./activity";
import type { NetworkSpend } from "./network-holds";
import type { NetworkQuote } from "./network-swap";
import { networkOf, type NetworkRead, type SideNetwork } from "./networks";
import * as starknet from "./starknet";
import type { TokenHit } from "./token-meta";
import type { TokenRow } from "./tokens";
import * as xlayer from "./xlayer";
import { checkAddressInput } from "../../../extension/src/shared/tokens";
import { checksumAddress } from "../../../extension/src/shared/xlayer-codec";
import { NETWORKS, addressFits, addressKind, infoOf, isGasCoin, listOut, plainError, sameAddress } from "./networks";
import * as evm from "./evm";
import { EVM_COINS } from "./evm-coins";

export const SIDE = NETWORKS.map((row) => row.id).filter((id): id is SideNetwork => id !== "solana");
const sideOf = (mint: string) => networkOf(mint) as SideNetwork;

/** What every network beside Solana can do. */
interface Side {
  read: (walletId: string, added: TokenHit[]) => Promise<NetworkRead>;
  address: (walletId: string) => Promise<string>;
  activity: (walletId: string) => Promise<ActivityItem[]>;
  lookup: (walletId: string, address: string) => Promise<TokenHit>;
  send: (walletId: string, coin: TokenRow, to: string, raw: bigint) => Promise<NetworkSpend>;
  quote: (walletId: string, from: TokenHit, into: TokenHit, raw: bigint, slippageBps: number) => Promise<NetworkQuote>;
  swap: (walletId: string, from: TokenHit, into: TokenHit, raw: bigint, slippageBps: number, quote: NetworkQuote) => Promise<NetworkSpend>;
  recipient: (walletId: string, address: string) => Promise<{ block?: string; warn?: string }>;
  /** What to leave for the fee when sending or swapping all of the network's own coin. */
  keep: (swap: boolean) => Promise<bigint>;
  /** Coins to offer without a search. The network's own coin is first. */
  coins: TokenHit[];
}

const evmSide = (network: evm.EvmNetwork): Side => ({
  read: (id, added) => evm.readEvm(network, id, added), address: evm.evmAddressOf, activity: (id) => evm.evmActivity(network, id),
  lookup: (_id, address) => evm.lookupEvm(network, address), send: evm.prepareEvmSend, quote: (_id, ...rest) => evm.quoteEvm(...rest), swap: evm.prepareEvmSwap,
  recipient: (_id, address) => evm.evmRecipient(network, address), keep: (swap) => evm.evmFeeRoom(network, swap), coins: EVM_COINS[network],
});

const SIDES: Record<SideNetwork, Side> = {
  ethereum: evmSide("ethereum"),
  base: evmSide("base"),
  xlayer: {
    read: xlayer.readXlayer, address: xlayer.xlayerAddressOf, activity: xlayer.xlayerActivity, lookup: (_id, address) => xlayer.lookupXlayer(address),
    send: xlayer.prepareXlayerSend, quote: xlayer.quoteXlayer, swap: xlayer.prepareXlayerSwap, recipient: (_id, address) => xlayer.xlayerRecipient(address), keep: xlayer.xlayerFeeRoom, coins: xlayer.XLAYER_COINS,
  },
  starknet: {
    read: starknet.readStarknet, address: starknet.starknetAddressOf, activity: starknet.starknetActivity, lookup: starknet.lookupStarknet,
    send: starknet.prepareStarknetSend, quote: starknet.quoteStarknet, swap: starknet.prepareStarknetSwap, recipient: starknet.starknetRecipient, keep: async () => 0n, coins: starknet.STARKNET_COINS,
  },
};

export const readSide = (network: SideNetwork, walletId: string, added: TokenHit[]) => SIDES[network].read(walletId, added);
export const sideAddress = (network: SideNetwork, walletId: string) => SIDES[network].address(walletId);
export const sideActivity = (network: SideNetwork, walletId: string) => SIDES[network].activity(walletId);
export const lookupSide = (network: SideNetwork, walletId: string, address: string) => SIDES[network].lookup(walletId, address);
export const coinsOf = (network: SideNetwork) => SIDES[network].coins;
export const prepareSideSend = (walletId: string, coin: TokenRow, to: string, raw: bigint) => SIDES[sideOf(coin.mint)].send(walletId, coin, to, raw);
export const quoteSide = (walletId: string, from: TokenHit, into: TokenHit, raw: bigint, slippageBps: number) => SIDES[sideOf(from.mint)].quote(walletId, from, into, raw, slippageBps);
export const prepareSideSwap = (walletId: string, from: TokenHit, into: TokenHit, raw: bigint, slippageBps: number, quote: NetworkQuote) => SIDES[sideOf(from.mint)].swap(walletId, from, into, raw, slippageBps, quote);

/** Coins to offer when swapping. An address finds exactly that coin. */
export async function searchSide(network: SideNetwork, walletId: string, text: string): Promise<TokenHit[]> {
  const low = text.trim().toLowerCase();
  if (low.startsWith("0x")) return addressFits(low, network) ? [await lookupSide(network, walletId, low)] : [];
  if (network === "starknet") return starknet.searchStarknet(text.trim());
  return coinsOf(network).filter((row) => !low || row.symbol.toLowerCase().includes(low) || row.name.toLowerCase().includes(low));
}

/**
 * The networks where a coin with this address exists. Nobody can tell from an EVM address which one is
 * meant, so all are asked. Throws in plain words when none has it.
 */
export async function findCoin(networks: readonly SideNetwork[], walletId: string, address: string): Promise<TokenHit[]> {
  const asked = networks.filter((id) => addressFits(address, id));
  const answers = await Promise.allSettled(asked.map((id) => lookupSide(id, walletId, address.trim())));
  const found = answers.flatMap((row) => (row.status === "fulfilled" ? [row.value] : []));
  if (found.length) return found;
  // "Not there" only counts when every one of them answered.
  const lost = answers.findIndex((row) => row.status === "rejected" && !/no coin at/i.test(String(row.reason)));
  if (lost >= 0) throw new Error(plainError((answers[lost] as PromiseRejectedResult).reason, asked[lost]!));
  throw new Error(asked.length > 1 ? `There is no coin at that address on ${listOut(asked.map((id) => infoOf(id).label), "or")}.` : plainError((answers[0] as PromiseRejectedResult).reason, asked[0]!));
}

/** The most of a coin that can leave: all of it, or all but the network fee when it also pays the fee. */
export async function sideRoom(walletId: string, coin: TokenRow, swapInto?: string, slippageBps?: number): Promise<bigint> {
  const raw = BigInt(coin.amount || "0");
  if (!isGasCoin(coin.mint) || raw === 0n) return raw;
  if (coin.mint === starknet.STRK) return starknet.strkRoom(walletId, swapInto, slippageBps);
  const keep = await SIDES[sideOf(coin.mint)].keep(!!swapInto);
  return raw > keep ? raw - keep : 0n;
}

export interface Checked { address: string | null; block: string; warns: string[] }

/** Is this somewhere this coin can go? Answers with the address as it will be used, or why not. */
export async function checkSideRecipient(network: SideNetwork, walletId: string, self: string, raw: string): Promise<Checked> {
  const text = raw.trim();
  const { label, kind } = infoOf(network);
  const stop = (block: string): Checked => ({ address: null, block, warns: [] });
  const found = addressKind(text);
  if (!/^0x/i.test(text)) return stop(`This is not a ${kind === "EVM" ? label : kind} address. It starts with 0x.`);
  if (kind === "Starknet" && found === "EVM") return stop("This is an Ethereum-style address. Starknet coins sent there would be lost.");
  if (kind === "EVM" && found === "Starknet") return stop(`This is a Starknet address. ${label} coins sent there would be lost.`);
  if (kind === "Starknet") {
    const verdict = checkAddressInput(text, self || "0x1", []);
    if (verdict.level === "block") return stop("This is not a complete Starknet address. Check it was copied in full.");
  } else {
    if (!found) return stop(`This is not a complete ${label} address. Check it was copied in full.`);
    // Mixed case carries a checksum: if it does not add up, a letter was changed on the way here.
    if (/[a-f]/.test(text.slice(2)) && /[A-F]/.test(text.slice(2)) && checksumAddress(text) !== text) return stop("This address has a typo in it. Copy it again.");
    if (/^0x0{40}$/.test(text)) return stop("Money sent to this address is lost.");
  }
  const said = await SIDES[network].recipient(walletId, text);
  if (said.block) return stop(said.block);
  return { address: kind === "EVM" ? checksumAddress(text) : text, block: "", warns: [...(sameAddress(text, self) ? ["This is your own address."] : []), ...(said.warn ? [said.warn] : [])] };
}

export async function forgetSide(walletId: string): Promise<void> {
  const { forgetNetworkWallet } = await import("./engine");
  await Promise.all([forgetNetworkWallet(walletId), xlayer.forgetXlayer(walletId), evm.forgetEvm(walletId)]);
}
