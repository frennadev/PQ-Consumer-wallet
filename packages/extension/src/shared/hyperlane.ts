/**
 * Hyperlane warp-route constants and transfer encoding for Starknet <-> Solana.
 * Addresses come from the Hyperlane registry (SOL/solanamainnet-starknet) and
 * chains/{starknet,solanamainnet}. Checked live on 31 Dec 2026.
 */
import { associatedTokenAddress, b58decode, b58encode, findProgramAddress } from "./solana-vault.js";
import { TOKEN_PROGRAM } from "./solana-net.js";

export const HYPERLANE_STARKNET_DOMAIN = 358974494;
export const HYPERLANE_SOLANA_DOMAIN = 1399811149;

export const HYPERLANE_STARKNET_MAILBOX = "0x05520a179658bd81e19d4e41abce2bc397bab5af302dadea70d8918c3cbdcea8";
export const HYPERLANE_SOL_STARKNET = "0x01e70aedffd376afe33cebdf51ed5365131dccb2a5b2cb36d02b785442912b9b";
export const HYPERLANE_SOL_WARP = "EfSiyLayPpfZ7uGetjmjxYh6r3LjoJjmHkkxRJmDpgaT";

export const HYPERLANE_SOLANA_MAILBOX = "E588QtVUvresuXq2KoNEwAmoifCzYGpRBdHByN9KQMbi";
export const HYPERLANE_SOLANA_IGP_PROGRAM = "BhNcatUDC2D5JTyeaqrdSukiVFsEHK7e3hVmKMztwefv";
/** Overhead IGP enrolled on the SOL warp (read from the token PDA on 31 Dec 2026). */
export const HYPERLANE_SOLANA_OVERHEAD_IGP = "AkeHBbE5JkwVppujCQQ6WuxsVsJtruBAjUo6fDCFp6fF";
export const HYPERLANE_SPL_NOOP = "noopb9bkMVfRPU8AsbpTUg8AQkHtKwMYZiFUjNRtMmV";
export const HYPERLANE_SYSTEM = "11111111111111111111111111111111";

/** Starknet destination gas pinned on the SOL warp route. */
export const HYPERLANE_SOLANA_DEST_GAS = 300_000n;
export const HYPERLANE_STARKNET_DEST_GAS = 5_000_000n;

export const HYPERLANE_EXPLORER = "https://explorer.hyperlane.xyz";

export interface HyperlaneWarp {
  symbol: string;
  solanaProgram: string;
  starknetRouter: string;
  decimals: number;
  kind: "native" | "collateral";
  mint?: string;
}

export const HYPERLANE_WARPS: HyperlaneWarp[] = [
  { symbol: "SOL", solanaProgram: HYPERLANE_SOL_WARP, starknetRouter: HYPERLANE_SOL_STARKNET, decimals: 9, kind: "native" },
];

export function warpForSymbol(symbol: string): HyperlaneWarp | undefined {
  return HYPERLANE_WARPS.find((row) => row.symbol === symbol);
}

const text = (s: string) => new TextEncoder().encode(s);

export function hyperlanePda(seeds: (string | Uint8Array)[], program: string): string {
  return b58encode(findProgramAddress(seeds.map((s) => (typeof s === "string" ? text(s) : s)), b58decode(program)).address);
}

export function hyperlaneTokenPda(program = HYPERLANE_SOL_WARP): string {
  return hyperlanePda(["hyperlane_message_recipient", "-", "handle", "-", "account_metas"], program);
}

export function hyperlaneDispatchAuthority(program = HYPERLANE_SOL_WARP): string {
  return hyperlanePda(["hyperlane_dispatcher", "-", "dispatch_authority"], program);
}

export function hyperlaneOutbox(mailbox = HYPERLANE_SOLANA_MAILBOX): string {
  return hyperlanePda(["hyperlane", "-", "outbox"], mailbox);
}

export function hyperlaneDispatchedMessage(unique: string, mailbox = HYPERLANE_SOLANA_MAILBOX): string {
  return hyperlanePda(["hyperlane", "-", "dispatched_message", "-", b58decode(unique)], mailbox);
}

export function hyperlaneIgpProgramData(igp = HYPERLANE_SOLANA_IGP_PROGRAM): string {
  return hyperlanePda(["hyperlane_igp", "-", "program_data"], igp);
}

export function hyperlaneGasPaymentPda(unique: string, igp = HYPERLANE_SOLANA_IGP_PROGRAM): string {
  return hyperlanePda(["hyperlane_igp", "-", "gas_payment", "-", b58decode(unique)], igp);
}

export function hyperlaneNativeCollateral(program = HYPERLANE_SOL_WARP): string {
  return hyperlanePda(["hyperlane_token", "-", "native_collateral"], program);
}

export function hyperlaneEscrow(program: string): string {
  return hyperlanePda(["hyperlane_token", "-", "escrow"], program);
}

/** 32-byte recipient: Starknet felt as big-endian bytes32. */
export function starknetRecipientBytes(address: string): Uint8Array {
  const n = BigInt(address);
  if (n <= 0n || n >= 2n ** 251n) throw new Error("Enter a valid Starknet address.");
  const out = new Uint8Array(32);
  let x = n;
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return out;
}

/** Solana recipient is the raw 32-byte pubkey. */
export function solanaRecipientBytes(address: string): Uint8Array {
  const key = b58decode(address);
  if (key.length !== 32) throw new Error("Enter a valid Solana address.");
  return key;
}

export function u256le(value: bigint): Uint8Array {
  if (value < 0n || value >= 2n ** 256n) throw new Error("bad amount");
  const out = new Uint8Array(32);
  let x = value;
  for (let i = 0; i < 32; i++) {
    out[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return out;
}

/** Borsh TransferRemote wrapped in the 8-byte Hyperlane discriminator. */
export function encodeTransferRemote(destination: number, recipient: Uint8Array, amount: bigint): Uint8Array {
  if (recipient.length !== 32) throw new Error("recipient must be 32 bytes");
  const out = new Uint8Array(77);
  out.fill(1, 0, 8);
  out[8] = 1;
  new DataView(out.buffer).setUint32(9, destination, true);
  out.set(recipient, 13);
  out.set(u256le(amount), 45);
  return out;
}

export interface IxAccount { pubkey: string; signer: boolean; writable: boolean }
export interface BuiltIx { program: string; accounts: IxAccount[]; data: Uint8Array }

export function nativeTransferRemoteIx(args: {
  sender: string;
  unique: string;
  recipient: string;
  amount: bigint;
  innerIgp: string;
}): BuiltIx {
  const unique = args.unique;
  const accounts: IxAccount[] = [
    { pubkey: HYPERLANE_SYSTEM, signer: false, writable: false },
    { pubkey: HYPERLANE_SPL_NOOP, signer: false, writable: false },
    { pubkey: hyperlaneTokenPda(), signer: false, writable: false },
    { pubkey: HYPERLANE_SOLANA_MAILBOX, signer: false, writable: false },
    { pubkey: hyperlaneOutbox(), signer: false, writable: true },
    { pubkey: hyperlaneDispatchAuthority(), signer: false, writable: false },
    { pubkey: args.sender, signer: true, writable: true },
    { pubkey: unique, signer: true, writable: false },
    { pubkey: hyperlaneDispatchedMessage(unique), signer: false, writable: true },
    { pubkey: HYPERLANE_SOLANA_IGP_PROGRAM, signer: false, writable: false },
    { pubkey: hyperlaneIgpProgramData(), signer: false, writable: true },
    { pubkey: hyperlaneGasPaymentPda(unique), signer: false, writable: true },
    { pubkey: HYPERLANE_SOLANA_OVERHEAD_IGP, signer: false, writable: false },
    { pubkey: args.innerIgp, signer: false, writable: true },
    { pubkey: HYPERLANE_SYSTEM, signer: false, writable: false },
    { pubkey: hyperlaneNativeCollateral(), signer: false, writable: true },
  ];
  return {
    program: HYPERLANE_SOL_WARP,
    accounts,
    data: encodeTransferRemote(HYPERLANE_STARKNET_DOMAIN, starknetRecipientBytes(args.recipient), args.amount),
  };
}

export function collateralTransferRemoteIx(args: {
  program: string;
  mint: string;
  sender: string;
  unique: string;
  recipient: string;
  amount: bigint;
  innerIgp: string;
}): BuiltIx {
  const unique = args.unique;
  const senderAta = b58encode(associatedTokenAddress(b58decode(args.sender), b58decode(args.mint), b58decode(TOKEN_PROGRAM)));
  const accounts: IxAccount[] = [
    { pubkey: HYPERLANE_SYSTEM, signer: false, writable: false },
    { pubkey: HYPERLANE_SPL_NOOP, signer: false, writable: false },
    { pubkey: hyperlaneTokenPda(args.program), signer: false, writable: false },
    { pubkey: HYPERLANE_SOLANA_MAILBOX, signer: false, writable: false },
    { pubkey: hyperlaneOutbox(), signer: false, writable: true },
    { pubkey: hyperlaneDispatchAuthority(args.program), signer: false, writable: false },
    { pubkey: args.sender, signer: true, writable: true },
    { pubkey: unique, signer: true, writable: false },
    { pubkey: hyperlaneDispatchedMessage(unique), signer: false, writable: true },
    { pubkey: HYPERLANE_SOLANA_IGP_PROGRAM, signer: false, writable: false },
    { pubkey: hyperlaneIgpProgramData(), signer: false, writable: true },
    { pubkey: hyperlaneGasPaymentPda(unique), signer: false, writable: true },
    { pubkey: HYPERLANE_SOLANA_OVERHEAD_IGP, signer: false, writable: false },
    { pubkey: args.innerIgp, signer: false, writable: true },
    { pubkey: TOKEN_PROGRAM, signer: false, writable: false },
    { pubkey: args.mint, signer: false, writable: true },
    { pubkey: senderAta, signer: false, writable: true },
    { pubkey: hyperlaneEscrow(args.program), signer: false, writable: true },
  ];
  return {
    program: args.program,
    accounts,
    data: encodeTransferRemote(HYPERLANE_STARKNET_DOMAIN, starknetRecipientBytes(args.recipient), args.amount),
  };
}

/** Cairo uint256 as [low, high] felts. */
export function cairoUint256(value: bigint): [string, string] {
  if (value < 0n) throw new Error("bad amount");
  const low = value & ((1n << 128n) - 1n);
  const high = value >> 128n;
  return ["0x" + low.toString(16), "0x" + high.toString(16)];
}

export function recipientUint256(bytes: Uint8Array): [string, string] {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) + BigInt(b);
  return cairoUint256(n);
}

/**
 * Starknet transfer_remote(destination, recipient, amount, gas, hook=None, metadata=None).
 * Option::None is the Cairo 1 variant index 1.
 */
export function starknetTransferRemoteCalldata(args: {
  destination: number;
  recipient: Uint8Array;
  amount: bigint;
  gasPayment: bigint;
}): string[] {
  const recipient = recipientUint256(args.recipient);
  const amount = cairoUint256(args.amount);
  const gas = cairoUint256(args.gasPayment);
  return [
    String(args.destination),
    recipient[0], recipient[1],
    amount[0], amount[1],
    gas[0], gas[1],
    "1",
    "1",
  ];
}

/** Read destination_gas entries from a Sealevel Hyperlane token PDA. */
export function readDestinationGas(data: Uint8Array, domain: number): bigint | null {
  const needle = new Uint8Array(4);
  new DataView(needle.buffer).setUint32(0, domain, true);
  for (let i = 0; i + 12 <= data.length; i++) {
    if (data[i] === needle[0] && data[i + 1] === needle[1] && data[i + 2] === needle[2] && data[i + 3] === needle[3]) {
      const gas = new DataView(data.buffer, data.byteOffset + i + 4, 8).getBigUint64(0, true);
      if (gas > 0n && gas < 50_000_000n) return gas;
    }
  }
  return null;
}

export function readPubkeyAt(data: Uint8Array, offset: number): string | null {
  if (offset < 0 || offset + 32 > data.length) return null;
  return b58encode(data.subarray(offset, offset + 32));
}

/** Inner IGP behind the SOL warp overhead account, read live on 31 Dec 2026. */
export const HYPERLANE_SOLANA_INNER_IGP = "JAvHW21tYXE9dtdG83DReqU2b4LUexFuCbtJT5tF8X6M";

/** QuoteGasPayment: instruction 4, destination domain, gas amount. */
export function encodeQuoteGasPayment(destination: number, gasAmount: bigint): Uint8Array {
  const out = new Uint8Array(1 + 4 + 8);
  out[0] = 4;
  const view = new DataView(out.buffer);
  view.setUint32(1, destination, true);
  view.setBigUint64(5, gasAmount, true);
  return out;
}

export function readOverheadInnerIgp(data: Uint8Array): string | null {
  // wrapper(1) + disc(8) + bump(1) + salt(32) + option owner
  if (data.length < 75) return null;
  let offset = 9 + 1 + 32;
  const owner = data[offset];
  offset += 1;
  if (owner === 1) offset += 32;
  else if (owner !== 0) return null;
  return readPubkeyAt(data, offset);
}

export function readOverheadGas(data: Uint8Array, domain: number): bigint {
  if (data.length < 111) return 0n;
  let offset = 9 + 1 + 32;
  const owner = data[offset];
  offset += 1 + (owner === 1 ? 32 : 0) + 32;
  if (offset + 4 > data.length) return 0n;
  const count = new DataView(data.buffer, data.byteOffset + offset, 4).getUint32(0, true);
  offset += 4;
  for (let i = 0; i < count && offset + 12 <= data.length; i++) {
    const view = new DataView(data.buffer, data.byteOffset + offset, 12);
    const key = view.getUint32(0, true);
    const gas = view.getBigUint64(4, true);
    if (key === domain) return gas;
    offset += 12;
  }
  return 0n;
}
