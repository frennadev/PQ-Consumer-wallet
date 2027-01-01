/**
 * Starknet account derived from the same recovery words and pq profile the
 * extension uses, so both apps show the same address. This file reads balances
 * and never holds a Starknet signing key.
 */
import { hash, num } from "starknet";
import { deriveFromSeed, mnemonicToSeed, OZ_ACCOUNT_CLASS } from "@pq-vault/kit";
import { isAddress } from "../../../extension/src/shared/format";
import { assetsOn, type BridgeAsset } from "../../../extension/src/shared/bridge";
import { HYPERLANE_SOL_STARKNET } from "../../../extension/src/shared/hyperlane";
import { starknetCall } from "../../../extension/src/shared/bridge-quote";
import { STARKNET_RPC } from "./config";

export interface StarknetCoin {
  id: string;
  symbol: string;
  name: string;
  decimals: number;
  /** Token contract, or the Hyperlane SOL warp for synthetic SOL. */
  address: string;
  /** null when the read failed. Never a guessed zero. */
  amount: string | null;
}

export function padStarknetAddress(address: string): string {
  return `0x${BigInt(address).toString(16).padStart(64, "0")}`;
}

export function validStarknetAddress(address: string): boolean {
  return isAddress(address.trim());
}

/** Same OpenZeppelin counterfactual address the extension assigns to key index 0. */
export function starknetAddressFromMnemonic(mnemonic: string, index = 0): string {
  const seed = mnemonicToSeed(mnemonic);
  try {
    const keys = deriveFromSeed(seed, index, "pq");
    const address = num.toHex(hash.calculateContractAddressFromHash(keys.ecdsaPublicKey, OZ_ACCOUNT_CLASS, [keys.ecdsaPublicKey], 0));
    keys.falconSecretKey.fill(0);
    return padStarknetAddress(address);
  } finally {
    seed.fill(0);
  }
}

function u256(words: string[]): bigint {
  return BigInt(words[0] ?? 0) + (BigInt(words[1] ?? 0) << 128n);
}

function tokenOf(asset: BridgeAsset): string {
  return asset.symbol === "SOL" ? HYPERLANE_SOL_STARKNET : asset.address;
}

export async function readStarknetCoin(address: string, asset: BridgeAsset): Promise<StarknetCoin> {
  try {
    const words = await starknetCall(tokenOf(asset), "balance_of", [num.toHex(address)]);
    return { id: asset.id, symbol: asset.symbol, name: asset.name, decimals: asset.decimals, address: tokenOf(asset), amount: u256(words).toString() };
  } catch {
    return { id: asset.id, symbol: asset.symbol, name: asset.name, decimals: asset.decimals, address: tokenOf(asset), amount: null };
  }
}

export async function readStarknetBalances(address: string): Promise<StarknetCoin[]> {
  const assets = assetsOn("starknet");
  return Promise.all(assets.map((asset) => readStarknetCoin(address, asset)));
}

export async function starknetDeployed(address: string): Promise<boolean | null> {
  try {
    const res = await fetch(STARKNET_RPC, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "starknet_getClassHashAt", params: ["latest", address] }),
    });
    const body = await res.json() as { result?: string; error?: { code?: number; message?: string } };
    if (body.result) return true;
    if (body.error?.code === 20 || /not.*deployed|contract not found/i.test(body.error?.message ?? "")) return false;
    return null;
  } catch {
    return null;
  }
}
