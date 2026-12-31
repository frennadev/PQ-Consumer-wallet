/**
 * Checks Layerswap deposit instructions before anything is signed.
 * A Solana deposit must be exactly one transfer of the quoted amount plus the
 * swap memo. A Starknet deposit must be the token transfer, and optionally the
 * watchdog call that carries the same sequence number.
 */
import { parseDappTransaction } from "./solana-dapp.js";
import { TOKEN_PROGRAM } from "./solana-net.js";
import { associatedTokenAddress, b58decode, b58encode } from "./solana-vault.js";
import type { BridgeAsset } from "./bridge.js";

export const LAYERSWAP_MEMO_PROGRAM = "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo";
export const LAYERSWAP_WATCHDOG = "0x022993789c33e54e0d296fc266a9c9a2e9dcabe2e48941f5fa1bd5692ac4a8c4";
export const BRIDGE_QUOTE_MS = 45_000;

export interface SolanaDepositCheck {
  source: string;
  depositAddress: string;
  amount: bigint;
  mint: string | null;
  sequence?: string;
}

export interface VerifiedSolanaDeposit {
  feePayer: string;
  instructions: { program: string; accounts: { pubkey: string; signer: boolean; writable: boolean }[]; data: Uint8Array }[];
  sequence: string;
}

function sameAddr(a: string, b: string): boolean {
  try { return BigInt(a) === BigInt(b); } catch { return a === b; }
}

function decodeCallData(callData: string): Uint8Array {
  const raw = callData.trim();
  if (!raw || raw.startsWith("[") || raw.startsWith("{")) throw new Error("Layerswap did not return a Solana deposit transaction.");
  try {
    return Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
  } catch {
    throw new Error("Layerswap did not return a Solana deposit transaction.");
  }
}

function memoText(data: Uint8Array): string {
  return new TextDecoder().decode(data);
}

/** Refuse anything other than the quoted transfer and the swap memo, paid by the source account. */
export function verifySolanaDeposit(callData: string, expect: SolanaDepositCheck): VerifiedSolanaDeposit {
  const parsed = parseDappTransaction(decodeCallData(callData), undefined, { allowUnsigned: true });
  if (!parsed.ok) throw new Error("Layerswap's deposit transaction could not be read.");
  const tx = parsed.tx;
  if (tx.lookupTables) throw new Error("Layerswap's deposit transaction uses a lookup table.");
  const feePayer = b58encode(tx.feePayer);
  if (feePayer !== expect.source) throw new Error("Layerswap's deposit must be paid by this account.");
  if (tx.signers.length !== 1 || b58encode(tx.signers[0]!) !== expect.source) {
    throw new Error("Layerswap's deposit must be signed only by this account.");
  }
  if (tx.instructions.length !== 2) throw new Error("Layerswap's deposit must be one transfer and the swap memo.");
  const [transfer, memo] = tx.instructions;
  if (!transfer || !memo) throw new Error("Layerswap's deposit must be one transfer and the swap memo.");
  if (b58encode(memo.program) !== LAYERSWAP_MEMO_PROGRAM) throw new Error("Layerswap's deposit is missing the swap memo.");
  const sequence = memoText(memo.data);
  if (!/^\d+$/.test(sequence)) throw new Error("Layerswap's memo is not a swap reference.");
  if (expect.sequence && sequence !== expect.sequence) throw new Error("Layerswap's memo does not match this swap.");
  if (!memo.accounts.some((account) => b58encode(account.key) === expect.source && account.signer)) {
    throw new Error("Layerswap's memo is not signed by this account.");
  }

  if (!expect.mint) {
    if (b58encode(transfer.program) !== "11111111111111111111111111111111") throw new Error("Layerswap's SOL deposit is not a SOL transfer.");
    if (transfer.data.length !== 12 || new DataView(transfer.data.buffer, transfer.data.byteOffset, 12).getUint32(0, true) !== 2) {
      throw new Error("Layerswap's SOL deposit is not a SOL transfer.");
    }
    const lamports = new DataView(transfer.data.buffer, transfer.data.byteOffset + 4, 8).getBigUint64(0, true);
    if (lamports !== expect.amount) throw new Error("Layerswap's deposit amount does not match the quote.");
    if (transfer.accounts.length < 2) throw new Error("Layerswap's SOL deposit is missing an account.");
    if (b58encode(transfer.accounts[0]!.key) !== expect.source || !transfer.accounts[0]!.signer) {
      throw new Error("Layerswap's SOL deposit does not come from this account.");
    }
    if (b58encode(transfer.accounts[1]!.key) !== expect.depositAddress) {
      throw new Error("Layerswap's SOL deposit does not go to the deposit address.");
    }
  } else {
    if (b58encode(transfer.program) !== TOKEN_PROGRAM) throw new Error("Layerswap's token deposit is not an SPL transfer.");
    if (transfer.data.length < 9 || transfer.data[0] !== 3) throw new Error("Layerswap's token deposit is not an SPL transfer.");
    const amount = new DataView(transfer.data.buffer, transfer.data.byteOffset + 1, 8).getBigUint64(0, true);
    if (amount !== expect.amount) throw new Error("Layerswap's deposit amount does not match the quote.");
    if (transfer.accounts.length < 3) throw new Error("Layerswap's token deposit is missing an account.");
    const sourceAta = b58encode(associatedTokenAddress(b58decode(expect.source), b58decode(expect.mint)));
    const destAta = b58encode(associatedTokenAddress(b58decode(expect.depositAddress), b58decode(expect.mint)));
    if (b58encode(transfer.accounts[0]!.key) !== sourceAta) throw new Error("Layerswap's token deposit does not come from this account.");
    if (b58encode(transfer.accounts[1]!.key) !== destAta) throw new Error("Layerswap's token deposit does not go to the deposit address.");
    if (b58encode(transfer.accounts[2]!.key) !== expect.source || !transfer.accounts[2]!.signer) {
      throw new Error("Layerswap's token deposit is not signed by this account.");
    }
  }

  return {
    feePayer,
    sequence,
    instructions: tx.instructions.map((ix) => ({
      program: b58encode(ix.program),
      accounts: ix.accounts.map((account) => ({ pubkey: b58encode(account.key), signer: account.signer, writable: account.writable })),
      data: ix.data,
    })),
  };
}

export interface StarknetCall {
  contractAddress: string;
  entrypoint: string;
  calldata: string[];
}

function u256(calldata: string[], at: number): bigint {
  return BigInt(calldata[at] ?? 0) + (BigInt(calldata[at + 1] ?? 0) << 128n);
}

/** Only the quoted token transfer to Layerswap, plus the watchdog call for this swap. */
export function verifyStarknetDeposit(
  callData: string | undefined,
  expect: { token: BridgeAsset; depositAddress: string; amount: bigint; sequence?: string; destination: string; userDestination: string },
): StarknetCall[] {
  if (!callData) throw new Error("Layerswap did not return a Starknet deposit.");
  if (!sameAddr(expect.destination, expect.userDestination)) {
    throw new Error("This bridge would not arrive at your own account.");
  }
  let parsed: { contractAddress?: string; contract_address?: string; entrypoint?: string; entry_point?: string; calldata?: Array<string | number> }[];
  try {
    parsed = JSON.parse(callData) as typeof parsed;
  } catch {
    throw new Error("Layerswap's Starknet deposit could not be read.");
  }
  if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 2) {
    throw new Error("Layerswap's Starknet deposit must be the token transfer for this swap.");
  }
  const calls = parsed.map((call) => ({
    contractAddress: String(call.contractAddress ?? call.contract_address ?? ""),
    entrypoint: String(call.entrypoint ?? call.entry_point ?? ""),
    calldata: (call.calldata ?? []).map((word) => "0x" + BigInt(word).toString(16)),
  }));
  const transfer = calls[0]!;
  if (!sameAddr(transfer.contractAddress, expect.token.address) || transfer.entrypoint !== "transfer") {
    throw new Error("Layerswap's Starknet deposit is not a transfer of the token you are bridging.");
  }
  if (transfer.calldata.length !== 3) throw new Error("Layerswap's Starknet transfer is not the quoted amount.");
  if (!sameAddr(transfer.calldata[0]!, expect.depositAddress)) {
    throw new Error("Layerswap's Starknet transfer does not go to the deposit address.");
  }
  if (u256(transfer.calldata, 1) !== expect.amount) throw new Error("Layerswap's deposit amount does not match the quote.");
  if (calls.length === 2) {
    const watch = calls[1]!;
    if (!sameAddr(watch.contractAddress, LAYERSWAP_WATCHDOG) || watch.entrypoint !== "watch") {
      throw new Error("Layerswap's Starknet deposit includes a call this wallet will not sign.");
    }
    const watched = watch.calldata.length === 1 ? BigInt(watch.calldata[0]!).toString() : "";
    if (!/^\d+$/.test(watched) || (expect.sequence && watched !== expect.sequence)) {
      throw new Error("Layerswap's watchdog call does not match this swap.");
    }
  } else {
    throw new Error("Layerswap's Starknet deposit is missing the swap reference.");
  }
  return calls;
}

export function quoteExpired(at: number, now = Date.now(), ttl = BRIDGE_QUOTE_MS): boolean {
  return !(at > 0) || at + ttl < now;
}

export function sameBridgeDestination(chain: "starknet" | "solana", got: string, own: string): boolean {
  if (!got || !own) return false;
  if (chain === "starknet") return sameAddr(got, own);
  return got === own;
}

export function sequenceFromSwap(swap: { sequence_number?: unknown; metadata?: { sequence_number?: unknown } } | undefined): string | undefined {
  const raw = swap?.sequence_number ?? swap?.metadata?.sequence_number;
  if (raw == null || raw === "") return undefined;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) throw new Error("Layerswap did not return a swap reference.");
  return text;
}
