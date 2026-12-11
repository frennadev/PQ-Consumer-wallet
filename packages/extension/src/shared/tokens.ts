import { isAddress } from "./format.js";

// STRK and ETH contract addresses (the same on mainnet and Sepolia), without importing the kit, so
// the popup can tell a token contract from a wallet without pulling in starknet.js. A test checks
// they equal the kit's TOKENS.
export const CORE_TOKENS: Record<"STRK" | "ETH", string> = {
  STRK: "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d",
  ETH: "0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7",
};

export type AddressVerdict =
  | { level: "empty" }
  | { level: "block"; text: string }
  | { level: "warn"; text: string }
  | { level: "ok" };

/**
 * What can be said about a typed or pasted recipient without asking the chain. Blocks inputs that
 * would lose funds for sure (an Ethereum address, a token contract); warns about this account itself.
 */
export function checkAddressInput(raw: string, self: string, tokenContracts: { address: string; symbol: string }[]): AddressVerdict {
  const s = raw.trim();
  if (!s) return { level: "empty" };
  if (/^0x[0-9a-fA-F]{40}$/.test(s)) return { level: "block", text: "This looks like an Ethereum address (40 hex digits). Starknet addresses are longer, so funds sent here would be lost. Use the recipient's Starknet address." };
  if (/\s/.test(s) || !s.startsWith("0x")) return { level: "block", text: "A Starknet address starts with 0x, followed by up to 64 hex digits (0-9, a-f), with no spaces." };
  if (!isAddress(s)) return { level: "block", text: "This is not a valid Starknet address. Check that it was copied in full." };
  const n = BigInt(s);
  const tok = tokenContracts.find((t) => { try { return BigInt(t.address) === n; } catch { return false; } });
  if (tok) return { level: "block", text: `This is the ${tok.symbol} token contract, not a wallet. Tokens sent to it are lost.` };
  if (n === BigInt(self)) return { level: "warn", text: "This is this account's own address. Sending here moves nothing and only costs the fee." };
  return { level: "ok" };
}

