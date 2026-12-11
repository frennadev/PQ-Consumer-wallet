// Reading a dapp's calls for the approval window: who gets what, which allowances and which
// dangerous permissions they grant. Pure, no chain access: token metadata comes from the quote.
import { IS_MAINNET } from "./network.js";

export interface TokenMeta { symbol: string; decimals: number }
/**
 * Token metadata per contract address (lower-case hex without leading zeros, see addrKey):
 * TokenMeta = an ERC-20 token; null = checked, and it did not answer as an ERC-20 (an NFT
 * collection, another contract, or its details could not be read). Missing = not checked.
 */
export type CallTokens = Record<string, TokenMeta | null>;

export const addrKey = (a: string) => { try { return "0x" + BigInt(a).toString(16); } catch { return String(a).toLowerCase(); } };

/**
 * Well-known mainnet contracts, by address. Each was read on chain (Dec 2026, starknet_getClassAt):
 * its ABI has the entry points named in the comment. Display only: never used to allow anything.
 */
const KNOWN_MAINNET: Record<string, string> = {
  "0x4270219d365d6b017231b52e92b3fb5d7c8378b05e9abc97724537a80e93b0f": "AVNU Exchange", // multi_route_swap
  "0x5dd3d2f4429af886cd1a3b08289dbcea99a294197e9eb43b0e0325b4b": "Ekubo Core", // lock, swap, update_position
  "0x199741822c2dc722f6f605204f35e56dbc23bceed54818168c4c49e4fb8737e": "Ekubo Router", // multihop_swap
  "0xca1702e64c81d9a07b86bd2c540188d92a2c73cf5cc0e508d949015e7e84a7": "Starknet Staking", // stake, claim_rewards
  // Endur liquid staking vaults (the same addresses the wallet's staking uses, staking.ts).
  "0x28d709c875c0ceac3dce7065bec5328186dc89fe254527084d1689910954b0a": "Endur xSTRK",
  "0x6a567e68c805323525fe1649adb80b03cddf92c23d2629a6779f54192dffc13": "Endur xWBTC",
  "0x43a35c1425a0125ef8c171f1a75c6f31ef8648edcc8324b55ce1917db3f9b91": "Endur xtBTC",
  "0x580f3dc564a7b82f21d40d404b3842d490ae7205e6ac07b1b7af2b4a5183dc9": "Endur xsBTC",
  "0x7dd3c80de9fcc5545f0cb83678826819c79619ed7992cc06ff81fc67cd2efe0": "Endur xLBTC",
  "0x47751b3532fabca89b0f2e35ca1cb45e5a7b11d5e3d3663dfa1f4406b45fd88": "Endur xstrkBTC",
};

/** A known contract's name on this network, or null. */
export function knownContract(address: string): string | null {
  return IS_MAINNET ? KNOWN_MAINNET[addrKey(address)] ?? null : null;
}

/** Entry points that hand over control of an account, a contract or a whole NFT collection. */
const DANGER: Record<string, string> = {
  setapprovalforall: "Gives the address below control of EVERY item you hold in this collection: it can take all of them at any time.",
  transferownership: "Hands ownership of this contract to someone else.",
  renounceownership: "Gives up ownership of this contract for good.",
  upgrade: "Replaces this contract's code. The new code can do anything the contract can, with whatever it holds.",
  upgradeclass: "Replaces this contract's code. The new code can do anything the contract can, with whatever it holds.",
  replaceclass: "Replaces this contract's code. The new code can do anything the contract can, with whatever it holds.",
  replaceclasshash: "Replaces this contract's code. The new code can do anything the contract can, with whatever it holds.",
  changeowner: "Changes who controls this contract or account.",
  setowner: "Changes who controls this contract or account.",
  addowner: "Adds a new owner to this contract or account.",
  addowners: "Adds new owners to this contract or account.",
  removeowner: "Removes an owner from this contract or account.",
  removeowners: "Removes owners from this contract or account.",
  changesigner: "Changes the key that controls this contract or account.",
  setsigner: "Changes the key that controls this contract or account.",
  addsigners: "Adds signers to this contract or account.",
  removesigners: "Removes signers from this contract or account.",
  changethreshold: "Changes how many signatures this contract or account needs.",
  setpublickey: "Changes the key that controls this contract or account.",
  changeguardian: "Changes the guardian of this contract or account.",
  changeguardianbackup: "Changes the backup guardian of this contract or account.",
  setguardian: "Changes the guardian of this contract or account.",
};
const norm = (ep: string) => ep.replace(/_/g, "").toLowerCase();

export type DecodedCall =
  | { kind: "transfer"; to: string; amount: bigint; token?: TokenMeta }
  | { kind: "transferFrom"; from: string; to: string; value: bigint; token?: TokenMeta | null }
  /** ERC-20 allowance on a known token. */
  | { kind: "approve"; spender: string; amount: bigint; unlimited: boolean; increase: boolean; token: TokenMeta }
  /** approve(to, u256) on a contract that is not a known ERC-20: an NFT approval of one item, or unknown. */
  | { kind: "approveUnknown"; spender: string; value: bigint; checked: boolean }
  | { kind: "danger"; why: string; target?: string; enabled?: boolean }
  | { kind: "other" };

const U128 = 1n << 128n;
const u256 = (lo: string, hi: string) => BigInt(lo) + (BigInt(hi) << 128n);
/** As changes.ts: at or near 2^256 counts as unlimited. */
export const isUnlimited = (amount: bigint) => amount >= (U128 * U128) / 2n;

export function decodeCall(c: { contractAddress: string; entrypoint: string; calldata: string[] }, tokens: CallTokens = {}): DecodedCall {
  const ep = norm(c.entrypoint);
  const d = c.calldata;
  const meta = tokens[addrKey(c.contractAddress)];
  try {
    if (DANGER[ep]) {
      if (ep === "setapprovalforall") {
        const enabled = d.length >= 2 ? BigInt(d[1]) !== 0n : true;
        if (!enabled) return { kind: "other" }; // revoking is safe
        return { kind: "danger", why: DANGER[ep], target: d[0], enabled };
      }
      return { kind: "danger", why: DANGER[ep], target: d.length === 1 ? d[0] : undefined };
    }
    if (ep === "transfer" && d.length === 3) {
      return { kind: "transfer", to: d[0], amount: u256(d[1], d[2]), token: meta ?? undefined };
    }
    if ((ep === "transferfrom" || ep === "safetransferfrom") && d.length >= 4) {
      return { kind: "transferFrom", from: d[0], to: d[1], value: u256(d[2], d[3]), token: meta };
    }
    if ((ep === "approve" || ep === "increaseallowance") && d.length === 3) {
      const value = u256(d[1], d[2]);
      if (meta) return { kind: "approve", spender: d[0], amount: value, unlimited: isUnlimited(value), increase: ep !== "approve", token: meta };
      return { kind: "approveUnknown", spender: d[0], value, checked: meta === null };
    }
  } catch { /* unreadable calldata: shown raw */ }
  return { kind: "other" };
}

/** Whether any call needs the extra confirmation (a dangerous permission or an approval nobody can read). */
export function callsNeedCare(calls: { contractAddress: string; entrypoint: string; calldata: string[] }[], tokens: CallTokens = {}): boolean {
  return calls.some((c) => {
    const k = decodeCall(c, tokens).kind;
    return k === "danger" || k === "approveUnknown";
  });
}
