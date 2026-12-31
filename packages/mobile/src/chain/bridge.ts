/**
 * Solana-side bridge spends. Quotes, deposit checks, and delivery status come
 * from the same shared modules the extension uses. Starknet-origin spends stay
 * unsigned here: this app does not hold a Starknet signing key.
 */
import { ed25519 } from "@noble/curves/ed25519";
import { signEd25519 } from "../../../kit/src/solana";
import {
  SOLANA_PROGRAM_ID, SYSTEM_PROGRAM, TOKEN_PROGRAM,
} from "../../../extension/src/shared/solana-net";
import {
  associatedTokenAddress, b58decode, b58encode, cpiAction, solTransferAction,
} from "../../../extension/src/shared/solana-vault";
import { compileV1, V1_COMPUTE_UNITS, V1_LOADED_DATA } from "../../../extension/src/shared/solana-v1";
import { signImportedTransaction } from "../../../extension/src/shared/solana-txsign";
import { formatTokenAmount, type BridgeQuote } from "../../../extension/src/shared/bridge";
import {
  quoteExpired, sameBridgeDestination, sequenceFromSwap, verifySolanaDeposit,
} from "../../../extension/src/shared/bridge-deposit";
import {
  HYPERLANE_EXPLORER, HYPERLANE_SOLANA_INNER_IGP, HYPERLANE_SOLANA_OVERHEAD_IGP,
  nativeTransferRemoteIx, readOverheadInnerIgp, type BuiltIx,
} from "../../../extension/src/shared/hyperlane";
import {
  LAYERSWAP, bridgeSolanaRpc, bytesToBase64, destinationBalance, fetchBridgeJson,
  heldBridgeQuote, noteBridgeOrigin, quoteBridge, trackBridge,
} from "../../../extension/src/shared/bridge-quote";
import { decimalFromRaw, layerswapNetwork, layerswapPair } from "../../../extension/src/shared/bridge";
import type { VaultKeys } from "../crypto/keys";
import { compileSigned, solPools, type Preview } from "./vault";
import { vaultOverview, importedOverview } from "./overview";
import { rpc } from "./rpc";
import { validStarknetAddress, padStarknetAddress } from "./starknet-account";

export { quoteBridge };

export const VAULT_HYPERLANE_SOL =
  "Native SOL from the vault needs the relayer to allow the Hyperlane program. Bridge USDC with Layerswap, or use an imported Solana account for native SOL.";

export interface PreparedBridge {
  quote: BridgeQuote;
  holdPreview: Preview;
  bytes: Uint8Array;
  imported: boolean;
  owner: string;
  tracker: string;
  swapId?: string;
  destAddress: string;
}

function feeLines(quote: BridgeQuote, to: string): Preview {
  const feeDecimals = quote.feeSymbol === "SOL" ? 9 : quote.feeSymbol === "STRK" || quote.feeSymbol === "ETH" ? 18 : quote.from.decimals;
  const fee = quote.route === "hyperlane"
    ? `${formatTokenAmount(quote.feeAmount, feeDecimals)} ${quote.feeSymbol}`
    : `${quote.feeAmount} ${quote.feeSymbol}`;
  return {
    lines: [
      { label: "You pay", value: `${formatTokenAmount(quote.amountIn, quote.from.decimals)} ${quote.from.symbol}` },
      { label: "You receive", value: `${formatTokenAmount(quote.amountOut, quote.to.decimals)} ${quote.to.symbol}` },
      { label: "Route fee", value: fee },
      { label: "To", value: to },
      { label: "Route", value: quote.routeLabel },
    ],
    signatures: [],
    feePayer: "",
  };
}

export function bridgeFeeLabel(quote: BridgeQuote): string {
  if (quote.route === "hyperlane") {
    const decimals = quote.feeSymbol === "SOL" ? 9 : 18;
    return `${formatTokenAmount(quote.feeAmount, decimals)} ${quote.feeSymbol}`;
  }
  return `${quote.feeAmount} ${quote.feeSymbol}${quote.feeUsd != null ? ` · $${quote.feeUsd.toFixed(2)}` : ""}`;
}

export function requireStarknetDestination(address: string): string {
  const trimmed = address.trim();
  if (!validStarknetAddress(trimmed)) throw new Error("Enter a valid Starknet address.");
  return padStarknetAddress(trimmed);
}

async function accountData(address: string): Promise<Uint8Array> {
  const row = await bridgeSolanaRpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [address, { encoding: "base64" }]);
  if (!row?.value?.data?.[0]) throw new Error("The Hyperlane account could not be read.");
  return Uint8Array.from(atob(row.value.data[0]), (c) => c.charCodeAt(0));
}

function compileBuiltIx(ix: BuiltIx, signers: string[], blockhash: Uint8Array): Uint8Array {
  const writable = new Set(ix.accounts.filter((a) => a.writable).map((a) => a.pubkey));
  const mentioned = [ix.program, ...ix.accounts.map((a) => a.pubkey)];
  const writableUnsigned: Uint8Array[] = [];
  const readonlyUnsigned: Uint8Array[] = [];
  const seen = new Set(signers);
  for (const key of mentioned) {
    if (seen.has(key)) continue;
    seen.add(key);
    if (writable.has(key)) writableUnsigned.push(b58decode(key));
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
  let offset = 4 + 4 + 32 + 1;
  const keyCount = message[offset] ?? 0;
  offset += 1;
  const keys: Uint8Array[] = [];
  for (let i = 0; i < keyCount; i++) keys.push(message.subarray(offset + i * 32, offset + i * 32 + 32));
  const index = keys.slice(0, count).findIndex((key) => key.length === pub.length && key.every((b, i) => b === pub[i]));
  if (index < 0) throw new Error("This transaction is not for the selected account.");
  const out = bytes.slice();
  const seed = secret.length === 64 ? secret.slice(0, 32) : secret;
  out.set(signEd25519(message, seed), bytes.length - count * 64 + index * 64);
  if (secret.length === 64) seed.fill(0);
  return out;
}

async function prepareImportedDeposit(
  secret: Uint8Array,
  source: string,
  instructions: { program: string; accounts: { pubkey: string; signer: boolean; writable: boolean }[]; data: Uint8Array }[],
): Promise<Uint8Array> {
  const block = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const writable = new Set<string>();
  const mentioned: string[] = [];
  for (const ix of instructions) {
    for (const account of ix.accounts) {
      if (account.writable) writable.add(account.pubkey);
      if (!mentioned.includes(account.pubkey)) mentioned.push(account.pubkey);
    }
    if (!mentioned.includes(ix.program)) mentioned.push(ix.program);
  }
  const unsigned = compileV1({
    signers: [b58decode(source)],
    writableUnsigned: mentioned.filter((key) => key !== source && writable.has(key)).map((key) => b58decode(key)),
    readonlyUnsigned: mentioned.filter((key) => key !== source && !writable.has(key)).map((key) => b58decode(key)),
    blockhash: b58decode(block.value.blockhash),
    instructions: instructions.map((ix) => ({ program: b58decode(ix.program), accounts: ix.accounts.map((account) => b58decode(account.pubkey)), data: ix.data })),
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: V1_LOADED_DATA,
  });
  const signed = signImportedTransaction(unsigned, secret);
  const sim = await rpc<{ value: { err: unknown } }>("simulateTransaction", [bytesToBase64(signed), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true }]);
  if (sim.value?.err) throw new Error("The Layerswap deposit did not simulate.");
  return signed;
}

async function prepareVaultDeposit(keys: VaultKeys, depositAddress: string, amount: bigint, mint: string | null, memo: string): Promise<Uint8Array> {
  const overview = await vaultOverview(keys.address);
  if (!overview.exists) throw new Error("this vault is not on chain yet");
  const vault = keys.vault;
  const deposit = b58decode(depositAddress);
  const memoProgram = b58decode("Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo");
  const system = b58decode(SYSTEM_PROGRAM);
  const pools = await solPools(overview.address);
  const needSweep = !mint && pools.purseFree < amount;
  if (!mint && pools.purseFree + pools.vaultFree < amount) throw new Error("Not enough SOL.");
  if (mint) {
    const token = overview.tokens.find((row) => row.mint === mint);
    if (!token || BigInt(token.amount) < amount) throw new Error("Not enough of that token for this bridge.");
  }
  const sourceAta = mint ? associatedTokenAddress(vault, b58decode(mint)) : null;
  const destAta = mint ? associatedTokenAddress(deposit, b58decode(mint)) : null;
  if (mint) {
    const destInfo = await rpc<{ value: unknown | null }>("getAccountInfo", [b58encode(destAta!), { encoding: "base64" }]);
    if (!destInfo?.value) throw new Error("Layerswap's deposit token account is not open.");
  }
  const memoData = new TextEncoder().encode(memo);
  const transferData = mint
    ? (() => { const data = new Uint8Array(9); data[0] = 3; new DataView(data.buffer).setBigUint64(1, amount, true); return data; })()
    : (() => { const data = new Uint8Array(12); new DataView(data.buffer).setUint32(0, 2, true); new DataView(data.buffer).setBigUint64(4, amount, true); return data; })();
  const tokenProgram = b58decode(TOKEN_PROGRAM);
  const order = mint
    ? [vault, sourceAta!, destAta!, tokenProgram, memoProgram]
    : [vault, pools.purse, deposit, system, memoProgram];
  const action = cpiAction(mint ? [
    { program: tokenProgram, data: transferData, accounts: [
      { key: sourceAta!, signer: false, writable: true },
      { key: destAta!, signer: false, writable: true },
      { key: vault, signer: true, writable: false },
    ] },
    { program: memoProgram, data: memoData, accounts: [{ key: vault, signer: true, writable: false }] },
  ] : [
    { program: system, data: transferData, accounts: [
      { key: pools.purse, signer: true, writable: true },
      { key: deposit, signer: false, writable: true },
    ] },
    { program: memoProgram, data: memoData, accounts: [{ key: vault, signer: true, writable: false }] },
  ], order);
  const nonce = BigInt(overview.nonce);
  const sweep = needSweep ? solTransferAction(vault, 0n) : null;
  const bytes = await compileSigned(
    keys,
    sweep ? [{ nonce, action: sweep }, { nonce: nonce + 1n, action }] : [{ nonce, action }],
    false,
    ({ feePayer, blockhash, datas }) => {
      const program = b58decode(SOLANA_PROGRAM_ID);
      const instructions = [];
      if (sweep) instructions.push({ program, accounts: [vault, vault, system, pools.purse], data: datas[0]! });
      instructions.push({ program, accounts: order, data: datas[sweep ? 1 : 0]! });
      const writable = order.filter((key) => b58encode(key) !== keys.address && (mint ? b58encode(key) === b58encode(sourceAta!) || b58encode(key) === b58encode(destAta!) : b58encode(key) === b58encode(pools.purse) || b58encode(key) === depositAddress));
      const readonly = order.filter((key) => !writable.some((have) => b58encode(have) === b58encode(key)) && b58encode(key) !== keys.address);
      return compileV1({
        signers: [feePayer],
        writableUnsigned: [vault, ...writable].filter((key) => b58encode(key) !== b58encode(feePayer)),
        readonlyUnsigned: [program, ...readonly].filter((key, i, all) => b58encode(key) !== b58encode(feePayer) && all.findIndex((item) => b58encode(item) === b58encode(key)) === i),
        blockhash,
        instructions,
        computeUnitLimit: V1_COMPUTE_UNITS,
        loadedAccountsDataSizeLimit: V1_LOADED_DATA,
      });
    },
  );
  return bytes;
}

async function prepareImportedHyperlane(secret: Uint8Array, sender: string, starknetAddress: string, amount: bigint): Promise<Uint8Array> {
  const uniqueSecret = ed25519.utils.randomPrivateKey();
  const uniquePub = ed25519.getPublicKey(uniqueSecret);
  const unique = b58encode(uniquePub);
  let inner = HYPERLANE_SOLANA_INNER_IGP;
  try { inner = readOverheadInnerIgp(await accountData(HYPERLANE_SOLANA_OVERHEAD_IGP)) || inner; } catch { /* pinned */ }
  const ix = nativeTransferRemoteIx({ sender, unique, recipient: starknetAddress, amount, innerIgp: inner });
  const block = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const unsigned = compileBuiltIx(ix, [sender, unique], b58decode(block.value.blockhash));
  let signed: Uint8Array;
  try {
    signed = signV1(unsigned, secret, b58decode(sender));
    const uniqueFull = new Uint8Array(64);
    uniqueFull.set(uniqueSecret, 0);
    uniqueFull.set(uniquePub, 32);
    signed = signV1(signed, uniqueFull, uniquePub);
    uniqueFull.fill(0);
  } finally {
    uniqueSecret.fill(0);
  }
  const sim = await rpc<{ value: { err: unknown } }>("simulateTransaction", [bytesToBase64(signed), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true }]);
  if (sim.value?.err) throw new Error("The Hyperlane transfer did not simulate. Check the amount and try again.");
  return signed;
}

export async function prepareMobileBridge(args: {
  quoteId: string;
  solanaAddress: string;
  starknetAddress: string;
  imported: boolean;
  keys: VaultKeys | null;
  importedSecret: Uint8Array | null;
}): Promise<PreparedBridge> {
  const held = heldBridgeQuote(args.quoteId);
  if (!held || quoteExpired(held.at)) throw new Error("This quote expired. Get a new one.");
  if (held.from.chain !== "solana") {
    throw new Error("This phone can receive on Starknet. Sending from Starknet needs the Chrome extension, which already holds that signing key.");
  }
  const destination = requireStarknetDestination(args.starknetAddress);
  if (held.toAddress && held.to.chain === "starknet" && !sameBridgeDestination("starknet", held.toAddress, destination)) {
    throw new Error("This quote was for a different Starknet address. Get a new one.");
  }
  if (held.route === "hyperlane") {
    if (!args.imported) throw new Error(VAULT_HYPERLANE_SOL);
    if (!args.importedSecret) throw new Error("Unlock the wallet first.");
    const overview = await importedOverview(args.solanaAddress);
    const bytes = await prepareImportedHyperlane(args.importedSecret, overview.address, destination, BigInt(held.amountIn));
    const destBefore = await destinationBalance(held.to, "", destination);
    const preview = feeLines(held, destination);
    preview.signatures = ["Ed25519"];
    preview.feePayer = "This account pays the network fee";
    trackBridge(args.quoteId, { quote: held, destAddress: destination, createdAt: Date.now(), destBefore });
    return { quote: held, holdPreview: preview, bytes, imported: true, owner: args.solanaAddress, tracker: HYPERLANE_EXPLORER, destAddress: destination };
  }
  const pair = layerswapPair(held.from, held.to);
  if (!pair) throw new Error("Layerswap does not carry that pair.");
  const created = await fetchBridgeJson(`${LAYERSWAP}/swaps`, {
    method: "POST",
    body: JSON.stringify({
      source_network: layerswapNetwork(held.from.chain),
      source_token: pair.source,
      destination_network: layerswapNetwork(held.to.chain),
      destination_token: pair.dest,
      amount: Number(decimalFromRaw(BigInt(held.amountIn), held.from.decimals)),
      destination_address: destination,
      refund_address: args.solanaAddress,
      source_address: args.solanaAddress,
    }),
  }) as { data?: { swap?: { id?: string; destination_address?: string; sequence_number?: unknown; metadata?: { sequence_number?: unknown } }; deposit_actions?: { to_address?: string; amount_in_base_units?: string; call_data?: string }[] } };
  const swap = created.data?.swap;
  const swapId = swap?.id;
  const action = created.data?.deposit_actions?.[0];
  if (!swapId || !action?.to_address || !action.call_data) throw new Error("Layerswap did not return a deposit.");
  if (!swap?.destination_address || !sameBridgeDestination(held.to.chain, swap.destination_address, destination)) {
    throw new Error("This bridge would not arrive at the Starknet address you chose.");
  }
  const amountRaw = action.amount_in_base_units && /^\d+$/.test(action.amount_in_base_units) ? BigInt(action.amount_in_base_units) : BigInt(held.amountIn);
  if (amountRaw !== BigInt(held.amountIn)) throw new Error("Layerswap's deposit amount does not match the quote.");
  const sequence = sequenceFromSwap(swap);
  const verified = verifySolanaDeposit(action.call_data, {
    source: args.solanaAddress,
    depositAddress: action.to_address,
    amount: amountRaw,
    mint: held.from.native ? null : held.from.address,
    sequence,
  });
  let bytes: Uint8Array;
  if (args.imported) {
    if (!args.importedSecret) throw new Error("Unlock the wallet first.");
    bytes = await prepareImportedDeposit(args.importedSecret, args.solanaAddress, verified.instructions);
  } else {
    if (!args.keys) throw new Error("Unlock the wallet first.");
    bytes = await prepareVaultDeposit(args.keys, action.to_address, amountRaw, held.from.native ? null : held.from.address, verified.sequence);
  }
  const preview = feeLines(held, destination);
  preview.signatures = args.imported ? ["Ed25519"] : ["Ed25519", "Falcon-512"];
  preview.feePayer = args.imported ? "This account pays the network fee" : "Paid by the relayer";
  trackBridge(args.quoteId, { quote: held, swapId, destAddress: destination, createdAt: Date.now() });
  return {
    quote: held,
    holdPreview: preview,
    bytes,
    imported: args.imported,
    owner: args.solanaAddress,
    tracker: `https://layerswap.io/app/swap/${swapId}`,
    swapId,
    destAddress: destination,
  };
}

export async function sendMobileBridge(quoteId: string, signature: string): Promise<void> {
  noteBridgeOrigin(quoteId, signature);
}
