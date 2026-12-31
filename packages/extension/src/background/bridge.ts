/**
 * Quotes and transfer building for Starknet <-> Solana.
 * Layerswap quotes and swap creation work without an API key. An optional
 * PQ_LAYERSWAP_API_KEY is sent when the build sets it; it is never hardcoded.
 * Hyperlane quotes read the live warp contracts. Nothing here adds a wallet fee.
 */
import { ed25519 } from "@noble/curves/ed25519";
import { num } from "starknet";
import { signEd25519 } from "@pq-vault/kit";
import {
  decimalFromRaw, formatTokenAmount, layerswapNetwork, layerswapPair,
  type BridgeChain, type BridgeQuote,
} from "../shared/bridge.js";
import {
  HYPERLANE_EXPLORER, HYPERLANE_SOLANA_DOMAIN, HYPERLANE_SOLANA_INNER_IGP,
  HYPERLANE_SOLANA_OVERHEAD_IGP, nativeTransferRemoteIx, readOverheadInnerIgp,
  solanaRecipientBytes, starknetTransferRemoteCalldata, type BuiltIx,
} from "../shared/hyperlane.js";
import { b58decode, b58encode } from "../shared/solana-vault.js";
import {
  quoteExpired, sameBridgeDestination, sequenceFromSwap, verifySolanaDeposit, verifyStarknetDeposit,
} from "../shared/bridge-deposit.js";
import {
  LAYERSWAP, bridgeCatalog, bridgeSolanaRpc, bytesToBase64, destinationBalance, fetchBridgeJson,
  heldBridgeQuote, hyperlaneStarknetCalls, noteBridgeOrigin, parseLayerswapQuote, quoteBridge,
  rememberHeldQuoteForTest, trackBridge, bridgeStatus,
  type BridgeQuoteRequest,
} from "../shared/bridge-quote.js";
import { compileLegacy } from "../shared/solana-tx.js";
import { compileV1, V1_COMPUTE_UNITS } from "../shared/solana-v1.js";
import { isImportedAccount, type FeeQuote } from "../shared/types.js";
import * as wallet from "./wallet.js";
import * as solana from "./solana.js";
import * as imported from "./imported.js";

export type { BridgeQuoteRequest };
export {
  bridgeCatalog, bridgeStatus, hyperlaneStarknetCalls, parseLayerswapQuote, quoteBridge, rememberHeldQuoteForTest,
};

export interface BridgePrepared {
  quote: BridgeQuote;
  chain: BridgeChain;
  starknet?: FeeQuote;
  solana?: { holdId: string; preview: unknown };
  depositAddress?: string;
  swapId?: string;
  tracker: string;
}

const solHolds = new Map<string, { bytes: Uint8Array; imported: boolean; accountId: string }>();

function cairoCalldata(words: string[]): string[] {
  return words.map((word) => num.toHex(word));
}

async function solanaRpc<T>(method: string, params: unknown[]): Promise<T> {
  return bridgeSolanaRpc<T>(method, params);
}

async function accountData(address: string): Promise<Uint8Array> {
  const row = await solanaRpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [address, { encoding: "base64" }]);
  if (!row?.value?.data?.[0]) throw new Error("The Hyperlane account could not be read.");
  const raw = atob(row.value.data[0]);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export async function prepareBridge(args: {
  quoteId: string;
  accountId: string;
  index: number;
  starknetAddress: string;
  solanaAddress: string;
}): Promise<BridgePrepared> {
  const held = heldBridgeQuote(args.quoteId);
  if (!held || quoteExpired(held.at)) throw new Error("This quote expired. Get a new one.");
  if (held.from.chain === "starknet" && !args.starknetAddress) throw new Error("This account has no Starknet address.");
  if (held.from.chain === "solana" && !args.solanaAddress) throw new Error("This account has no Solana address.");
  if (held.to.chain === "starknet" && !args.starknetAddress) throw new Error("This account has no Starknet address to receive on.");
  if (held.to.chain === "solana" && !args.solanaAddress) throw new Error("This account has no Solana address to receive on.");
  const ownDest = held.to.chain === "starknet" ? args.starknetAddress : args.solanaAddress;
  if (!sameBridgeDestination(held.to.chain, ownDest, held.to.chain === "starknet" ? args.starknetAddress : args.solanaAddress)) {
    throw new Error("This bridge would not arrive at your own account.");
  }
  if (held.toAddress && !sameBridgeDestination(held.to.chain, held.toAddress, ownDest)) {
    throw new Error("This bridge would not arrive at your own account.");
  }
  if (held.route === "hyperlane" && held.from.chain === "starknet") {
    const recipient = solanaRecipientBytes(args.solanaAddress);
    const gas = BigInt(held.gasFee ?? held.feeAmount);
    const calldata = cairoCalldata(starknetTransferRemoteCalldata({
      destination: HYPERLANE_SOLANA_DOMAIN,
      recipient,
      amount: BigInt(held.amountIn),
      gasPayment: gas,
    }));
    const fee = await wallet.prepareInvoke(args.accountId, hyperlaneStarknetCalls(gas, calldata));
    const destBefore = await destinationBalance(held.to, args.solanaAddress, args.starknetAddress);
    trackBridge(fee.prepId, { quote: held, destAddress: args.solanaAddress, createdAt: Date.now(), destBefore });
    return { quote: held, chain: "starknet", starknet: fee, tracker: `${HYPERLANE_EXPLORER}` };
  }
  if (held.route === "hyperlane" && held.from.chain === "solana") {
    const prepared = await prepareSolanaHyperlane(args, held);
    return prepared;
  }
  return prepareLayerswap(args, held);
}

async function prepareLayerswap(args: { accountId: string; index: number; starknetAddress: string; solanaAddress: string }, held: BridgeQuote & { amountRaw: string }): Promise<BridgePrepared> {
  const pair = layerswapPair(held.from, held.to);
  if (!pair) throw new Error("Layerswap does not carry that pair.");
  const destination = held.to.chain === "starknet" ? args.starknetAddress : args.solanaAddress;
  const refund = held.from.chain === "starknet" ? args.starknetAddress : args.solanaAddress;
  const created = await fetchBridgeJson(`${LAYERSWAP}/swaps`, {
    method: "POST",
    body: JSON.stringify({
      source_network: layerswapNetwork(held.from.chain),
      source_token: pair.source,
      destination_network: layerswapNetwork(held.to.chain),
      destination_token: pair.dest,
      amount: Number(decimalFromRaw(BigInt(held.amountIn), held.from.decimals)),
      destination_address: destination,
      refund_address: refund,
      source_address: refund,
    }),
  }) as { data?: { swap?: { id?: string; destination_address?: string; sequence_number?: unknown; metadata?: { sequence_number?: unknown } }; deposit_actions?: { to_address?: string; amount_in_base_units?: string; call_data?: string }[] } };
  const swap = created.data?.swap;
  const swapId = swap?.id;
  const action = created.data?.deposit_actions?.[0];
  if (!swapId || !action?.to_address || !action.call_data) throw new Error("Layerswap did not return a deposit.");
  if (!swap?.destination_address || !sameBridgeDestination(held.to.chain, swap.destination_address, destination)) {
    throw new Error("This bridge would not arrive at your own account.");
  }
  const amountRaw = action.amount_in_base_units && /^\d+$/.test(action.amount_in_base_units) ? BigInt(action.amount_in_base_units) : BigInt(held.amountIn);
  if (amountRaw !== BigInt(held.amountIn)) throw new Error("Layerswap's deposit amount does not match the quote.");
  const sequence = sequenceFromSwap(swap);
  const tracker = `https://layerswap.io/app/swap/${swapId}`;
  if (held.from.chain === "starknet") {
    const calls = verifyStarknetDeposit(action.call_data, {
      token: held.from,
      depositAddress: action.to_address,
      amount: amountRaw,
      sequence,
      destination: swap.destination_address,
      userDestination: args.solanaAddress,
    });
    const fee = await wallet.prepareInvoke(args.accountId, calls);
    trackBridge(fee.prepId, { quote: held, swapId, destAddress: destination, createdAt: Date.now() });
    return { quote: held, chain: "starknet", starknet: fee, depositAddress: action.to_address, swapId, tracker };
  }
  const source = args.solanaAddress;
  const verified = verifySolanaDeposit(action.call_data, {
    source,
    depositAddress: action.to_address,
    amount: amountRaw,
    mint: held.from.native ? null : held.from.address,
    sequence,
  });
  const importedAcc = await imported.importedAccount(args.accountId);
  const preview = importedAcc
    ? await holdImportedDeposit(args.accountId, source, verified.instructions)
    : await solana.prepareVaultBridgeDeposit({
      index: args.index,
      accountId: args.accountId,
      depositAddress: action.to_address,
      amount: amountRaw,
      mint: held.from.native ? null : held.from.address,
      memo: verified.sequence,
    });
  if (!preview.holdId) throw new Error(preview.simulation || "The Layerswap deposit did not simulate.");
  trackBridge(preview.holdId, { quote: held, swapId, destAddress: destination, createdAt: Date.now() });
  return { quote: held, chain: "solana", solana: { holdId: preview.holdId, preview }, depositAddress: action.to_address, swapId, tracker };
}

async function holdImportedDeposit(accountId: string, source: string, instructions: { program: string; accounts: { pubkey: string; signer: boolean; writable: boolean }[]; data: Uint8Array }[]): Promise<{ holdId: string; simulation: string; lines: { label: string; value: string }[] }> {
  const block = await solanaRpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const writable = new Set<string>();
  const mentioned: string[] = [];
  for (const ix of instructions) {
    for (const account of ix.accounts) {
      if (account.writable) writable.add(account.pubkey);
      if (!mentioned.includes(account.pubkey)) mentioned.push(account.pubkey);
    }
    if (!mentioned.includes(ix.program)) mentioned.push(ix.program);
  }
  const unsigned = compileLegacy({
    signers: [b58decode(source)],
    writableUnsigned: mentioned.filter((key) => key !== source && writable.has(key)).map((key) => b58decode(key)),
    readonlyUnsigned: mentioned.filter((key) => key !== source && !writable.has(key)).map((key) => b58decode(key)),
    blockhash: b58decode(block.value.blockhash),
    instructions: instructions.map((ix) => ({ program: b58decode(ix.program), accounts: ix.accounts.map((account) => b58decode(account.pubkey)), data: ix.data })),
  });
  const secret = await wallet.importedSecretFor(accountId);
  let signed: Uint8Array;
  try { signed = signLegacy(unsigned, secret, b58decode(source)); }
  finally { secret.fill(0); }
  const sim = await solanaRpc<{ value: { err: unknown } }>("simulateTransaction", [bytesToBase64(signed), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true }]);
  if (sim.value?.err) throw new Error("The Layerswap deposit did not simulate.");
  const holdId = crypto.randomUUID();
  solHolds.set(holdId, { bytes: signed, imported: true, accountId });
  return { holdId, simulation: "Simulation succeeded", lines: [{ label: "Route", value: "Layerswap" }] };
}

function signLegacy(bytes: Uint8Array, secret: Uint8Array, pub: Uint8Array): Uint8Array {
  const count = bytes[0] ?? 0;
  const messageAt = 1 + count * 64;
  const message = bytes.subarray(messageAt);
  const out = bytes.slice();
  const seed = secret.length === 64 ? secret.slice(0, 32) : secret;
  out.set(signEd25519(message, seed), 1);
  if (secret.length === 64) seed.fill(0);
  if (!pub.length) throw new Error("missing key");
  return out;
}

async function prepareSolanaHyperlane(args: { accountId: string; index: number; starknetAddress: string }, held: BridgeQuote): Promise<BridgePrepared> {
  const importedAcc = await imported.importedAccount(args.accountId);
  if (!importedAcc) {
    throw new Error("Native SOL from the vault needs the relayer to allow the Hyperlane program. Bridge USDC with Layerswap, or use an imported Solana account for native SOL.");
  }
  const overview = await imported.importedOverview(args.accountId);
  const sender = overview.address;
  const uniqueSecret = ed25519.utils.randomPrivateKey();
  const uniquePub = ed25519.getPublicKey(uniqueSecret);
  const unique = b58encode(uniquePub);
  let inner = HYPERLANE_SOLANA_INNER_IGP;
  try { inner = readOverheadInnerIgp(await accountData(HYPERLANE_SOLANA_OVERHEAD_IGP)) || inner; } catch { /* pinned */ }
  const ix = nativeTransferRemoteIx({
    sender,
    unique,
    recipient: args.starknetAddress,
    amount: BigInt(held.amountIn),
    innerIgp: inner,
  });
  const block = await solanaRpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const unsigned = compileBuiltIx(ix, [sender, unique], b58decode(block.value.blockhash));
  const secret = await wallet.importedSecretFor(args.accountId);
  let signed: Uint8Array;
  try {
    signed = signV1(unsigned, secret, b58decode(sender));
    signed = signV1(signed, concatSecret(uniqueSecret, uniquePub), uniquePub);
  } finally {
    secret.fill(0);
    uniqueSecret.fill(0);
  }
  const sim = await solanaRpc<{ value: { err: unknown } }>("simulateTransaction", [bytesToBase64(signed), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true }]);
  if (sim.value?.err) throw new Error("The Hyperlane transfer did not simulate. Check the amount and try again.");
  const holdId = crypto.randomUUID();
  solHolds.set(holdId, { bytes: signed, imported: true, accountId: args.accountId });
  const destBefore = await destinationBalance(held.to, "", args.starknetAddress);
  trackBridge(holdId, { quote: held, destAddress: args.starknetAddress, createdAt: Date.now(), destBefore });
  return {
    quote: held,
    chain: "solana",
    solana: {
      holdId,
      preview: {
        cluster: overview.clusterLabel,
        address: sender,
        nonce: "0",
        lines: [
          { label: "You pay", value: `${formatTokenAmount(held.amountIn, 9)} SOL` },
          { label: "You receive", value: `${formatTokenAmount(held.amountOut, 9)} SOL` },
          { label: "Route fee", value: `${formatTokenAmount(held.feeAmount, 9)} SOL` },
          { label: "To", value: args.starknetAddress },
          { label: "Route", value: "Hyperlane" },
        ],
        signatures: ["Ed25519"],
        feePayer: "This account pays the network fee",
        simulation: "Simulation succeeded",
        imported: true,
      },
    },
    tracker: HYPERLANE_EXPLORER,
  };
}

function concatSecret(seed: Uint8Array, pub: Uint8Array): Uint8Array {
  const out = new Uint8Array(64);
  out.set(seed, 0);
  out.set(pub, 32);
  return out;
}

function compileBuiltIx(ix: BuiltIx, signers: string[], blockhash: Uint8Array): Uint8Array {
  const signerSet = new Set(signers);
  const writable = new Set(ix.accounts.filter((a) => a.writable).map((a) => a.pubkey));
  const mentioned = [ix.program, ...ix.accounts.map((a) => a.pubkey)];
  const writableUnsigned: Uint8Array[] = [];
  const readonlyUnsigned: Uint8Array[] = [];
  const seen = new Set(signers);
  for (const key of mentioned) {
    if (seen.has(key)) continue;
    seen.add(key);
    if (writable.has(key) && !signerSet.has(key)) writableUnsigned.push(b58decode(key));
    else readonlyUnsigned.push(b58decode(key));
  }
  return compileV1({
    signers: signers.map((key) => b58decode(key)),
    writableUnsigned,
    readonlyUnsigned,
    blockhash,
    instructions: [{ program: b58decode(ix.program), accounts: ix.accounts.map((a) => b58decode(a.pubkey)), data: ix.data }],
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
  });
}

function signV1(bytes: Uint8Array, secret: Uint8Array, pub: Uint8Array): Uint8Array {
  if (bytes[0] !== 0x81) throw new Error("bad transaction");
  const count = bytes[1] ?? 0;
  const message = bytes.subarray(0, bytes.length - count * 64);
  // Signer order is not decoded here: match the pubkey against the account list in the message.
  const keys = signerKeys(bytes);
  const index = keys.findIndex((key) => key.length === pub.length && key.every((b, i) => b === pub[i]));
  if (index < 0) throw new Error("This transaction is not for the selected account.");
  const out = bytes.slice();
  const seed = secret.length === 64 ? secret.slice(0, 32) : secret;
  out.set(signEd25519(message, seed), bytes.length - count * 64 + index * 64);
  if (secret.length === 64) seed.fill(0);
  return out;
}

function signerKeys(bytes: Uint8Array): Uint8Array[] {
  const count = bytes[1] ?? 0;
  const message = bytes.subarray(0, bytes.length - count * 64);
  // v1 header: prefix, signers, writable signed (0), readonly unsigned, mask u32, blockhash, ix count, key count
  let offset = 4;
  offset += 4; // mask
  offset += 32; // blockhash
  offset += 1; // ix count
  const keyCount = message[offset] ?? 0;
  offset += 1;
  const keys: Uint8Array[] = [];
  for (let i = 0; i < keyCount; i++) keys.push(message.subarray(offset + i * 32, offset + i * 32 + 32));
  return keys.slice(0, count);
}

export async function sendBridgeSolana(holdId: string): Promise<string> {
  const held = solHolds.get(holdId);
  if (!held) {
    if (imported.isImportedHold?.(holdId)) return imported.sendImportedHold(holdId);
    return solana.sendHeld(holdId);
  }
  const signature = await solanaRpc<string>("sendTransaction", [bytesToBase64(held.bytes), { encoding: "base64", skipPreflight: false }]);
  solHolds.delete(holdId);
  noteBridgeOrigin(holdId, signature);
  return signature;
}

export function dropBridgeHold(holdId: string) {
  solHolds.delete(holdId);
}

export { isImportedAccount };
