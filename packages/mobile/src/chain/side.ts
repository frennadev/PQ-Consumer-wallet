/** X Layer and Starknet behind one set of calls, so a screen never has to know which one it is on. */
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
import { addressNetwork, infoOf, isGasCoin, sameAddress } from "./networks";

export const SIDE: SideNetwork[] = ["xlayer", "starknet"];
const sideOf = (mint: string) => networkOf(mint) as SideNetwork;

export const readSide = (network: SideNetwork, walletId: string, added: TokenHit[]): Promise<NetworkRead> =>
  network === "xlayer" ? xlayer.readXlayer(walletId, added) : starknet.readStarknet(walletId, added);
export const sideAddress = (network: SideNetwork, walletId: string) => (network === "xlayer" ? xlayer.xlayerAddressOf(walletId) : starknet.starknetAddressOf(walletId));
export const sideActivity = (network: SideNetwork, walletId: string): Promise<ActivityItem[]> => (network === "xlayer" ? xlayer.xlayerActivity(walletId) : starknet.starknetActivity(walletId));
export const lookupSide = (network: SideNetwork, walletId: string, address: string): Promise<TokenHit> => (network === "xlayer" ? xlayer.lookupXlayer(address) : starknet.lookupStarknet(walletId, address));

export const prepareSideSend = (walletId: string, coin: TokenRow, to: string, raw: bigint): Promise<NetworkSpend> =>
  (sideOf(coin.mint) === "xlayer" ? xlayer.prepareXlayerSend : starknet.prepareStarknetSend)(walletId, coin, to, raw);
export const quoteSide = (walletId: string, from: TokenHit, into: TokenHit, raw: bigint, slippageBps: number): Promise<NetworkQuote> =>
  (sideOf(from.mint) === "xlayer" ? xlayer.quoteXlayer : starknet.quoteStarknet)(walletId, from, into, raw, slippageBps);
export const prepareSideSwap = (walletId: string, from: TokenHit, into: TokenHit, raw: bigint, slippageBps: number, quote: NetworkQuote): Promise<NetworkSpend> =>
  (sideOf(from.mint) === "xlayer" ? xlayer.prepareXlayerSwap : starknet.prepareStarknetSwap)(walletId, from, into, raw, slippageBps, quote);

/** Coins to offer when swapping. An address finds exactly that coin. */
export async function searchSide(network: SideNetwork, walletId: string, text: string): Promise<TokenHit[]> {
  const low = text.trim().toLowerCase();
  if (low.startsWith("0x")) return addressNetwork(low) === network ? [await lookupSide(network, walletId, low)] : [];
  if (network === "starknet") return starknet.searchStarknet(text.trim());
  return xlayer.XLAYER_COINS.filter((row) => !low || row.symbol.toLowerCase().includes(low) || row.name.toLowerCase().includes(low));
}

/** The most of a coin that can leave: all of it, or all but the network fee when it also pays the fee. */
export async function sideRoom(walletId: string, coin: TokenRow, swapInto?: string, slippageBps?: number): Promise<bigint> {
  const raw = BigInt(coin.amount || "0");
  if (!isGasCoin(coin.mint) || raw === 0n) return raw;
  if (coin.mint === starknet.STRK) return starknet.strkRoom(walletId, swapInto, slippageBps);
  const keep = await xlayer.xlayerFeeRoom(!!swapInto);
  return raw > keep ? raw - keep : 0n;
}

export interface Checked { address: string | null; block: string; warns: string[] }

/** Is this somewhere this coin can go? Answers with the address as it will be used, or why not. */
export async function checkSideRecipient(network: SideNetwork, walletId: string, self: string, raw: string): Promise<Checked> {
  const text = raw.trim();
  const { label } = infoOf(network);
  const stop = (block: string): Checked => ({ address: null, block, warns: [] });
  const found = addressNetwork(text);
  if (/^0x/i.test(text)) {
    if (network === "starknet" && found === "xlayer") return stop("This is an X Layer or Ethereum address. Starknet coins sent there would be lost.");
    if (network === "xlayer" && found === "starknet") return stop("This is a Starknet address. X Layer coins sent there would be lost.");
  } else return stop(`This is not a ${label} address. It starts with 0x.`);
  if (network === "starknet") {
    const verdict = checkAddressInput(text, self || "0x1", []);
    if (verdict.level === "block") return stop("This is not a complete Starknet address. Check it was copied in full.");
  } else {
    if (!found) return stop("This is not a complete X Layer address. Check it was copied in full.");
    // Mixed case carries a checksum: if it does not add up, a letter was changed on the way here.
    if (/[a-f]/.test(text.slice(2)) && /[A-F]/.test(text.slice(2)) && checksumAddress(text) !== text) return stop("This address has a typo in it. Copy it again.");
    if (/^0x0{40}$/.test(text)) return stop("Money sent to this address is lost.");
  }
  const said = network === "xlayer" ? await xlayer.xlayerRecipient(text) : await starknet.starknetRecipient(walletId, text);
  if (said.block) return stop(said.block);
  return { address: network === "xlayer" ? checksumAddress(text) : text, block: "", warns: [...(sameAddress(text, self) ? ["This is your own address."] : []), ...(said.warn ? [said.warn] : [])] };
}

export async function forgetSide(walletId: string): Promise<void> {
  const { forgetNetworkWallet } = await import("./engine");
  await Promise.all([forgetNetworkWallet(walletId), xlayer.forgetXlayer(walletId)]);
}
