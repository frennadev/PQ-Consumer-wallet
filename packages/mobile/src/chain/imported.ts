import { SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, WSOL } from "../../../extension/src/shared/solana-net";
import { associatedTokenAddress, b58decode, b58encode } from "../../../extension/src/shared/solana-vault";
import { compileV1, V1_COMPUTE_UNITS, V1_LOADED_DATA } from "../../../extension/src/shared/solana-v1";
import {
  assembleHopInstructions,
  closeHopWsol,
  compileImportedSwap,
  displayedSwapFee,
  type JupiterSwapInstructions,
} from "../../../extension/src/shared/solana-swap";
import { lookupAddresses, type AddressLookup } from "../../../extension/src/shared/solana-tx";
import { signImportedTransaction } from "../../../extension/src/shared/solana-txsign";
import { DEFAULT_SLIPPAGE_BPS, formatToken, parseDecimal } from "../../../extension/src/shared/solana-ux";
import { HOLDER_COPY } from "../../../relayer/src/tiers";
import { clusterMeta } from "./config";
import { importedOverview } from "./overview";
import { base64ToBytes, bytesToBase64, rpc } from "./rpc";
import { jupiterQuote, type SwapQuote } from "./vault";
import type { Preview } from "./vault";

const FEE_RESERVE = 5_000n;

async function submit(bytes: Uint8Array): Promise<string> {
  const signature = await rpc<string>("sendTransaction", [bytesToBase64(bytes), { encoding: "base64", skipPreflight: false }]);
  if (!signature) throw new Error("Solana did not accept the transaction.");
  return signature;
}

export async function prepareImportedSend(secretKey: Uint8Array, address: string, to: string, amount: string, mint = "SOL"): Promise<{ preview: Preview; bytes: Uint8Array }> {
  const overview = await importedOverview(address);
  let dest: Uint8Array;
  try {
    dest = b58decode(to.trim());
  } catch {
    throw new Error("that is not a Solana address");
  }
  if (dest.length !== 32) throw new Error("that is not a Solana address");
  if (to.trim() === address) throw new Error("This is your own address.");
  const owner = b58decode(address);
  const block = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const sendingSol = !mint || mint === "SOL";
  let bytes: Uint8Array;
  let preview: Preview;
  if (sendingSol) {
    const lamports = parseDecimal(amount, 9);
    if (lamports == null) throw new Error(amount.trim() ? "Use at most 9 decimal places." : "enter an amount");
    if (lamports <= 0n) throw new Error("enter an amount");
    const balance = BigInt(overview.sol || "0");
    if (lamports + FEE_RESERVE > balance) throw new Error("Not enough SOL for this send and the network fee.");
    const data = new Uint8Array(12);
    new DataView(data.buffer).setUint32(0, 2, true);
    new DataView(data.buffer).setBigUint64(4, lamports, true);
    bytes = compileV1({
      signers: [owner],
      writableUnsigned: [dest],
      readonlyUnsigned: [b58decode(SYSTEM_PROGRAM)],
      blockhash: b58decode(block.value.blockhash),
      instructions: [{ program: b58decode(SYSTEM_PROGRAM), accounts: [owner, dest], data }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    });
    preview = {
      lines: [
        { label: "Amount", value: `${formatToken(lamports, 9, 9)} SOL` },
        { label: "To", value: to.trim() },
        { label: "Network fee", value: "Paid by this account" },
        { label: "Scheme", value: "Ed25519. Not post-quantum." },
      ],
      signatures: ["Ed25519"],
      feePayer: "This account pays the network fee",
    };
  } else {
    const token = overview.tokens.find((row) => row.mint === mint);
    if (!token) throw new Error("This account does not hold that token.");
    const raw = parseDecimal(amount, token.decimals);
    if (raw == null) throw new Error(amount.trim() ? `Use at most ${token.decimals} decimal places.` : "enter an amount");
    if (raw <= 0n) throw new Error("enter an amount");
    if (raw > BigInt(token.amount)) throw new Error(`Not enough ${token.symbol} for this send.`);
    const mintInfo = await rpc<{ value: { owner?: string } | null }>("getAccountInfo", [mint, { encoding: "base64" }]).catch(() => ({ value: null }));
    const programId = mintInfo.value?.owner === TOKEN_2022_PROGRAM ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM;
    const program = b58decode(programId);
    const mintKey = b58decode(mint);
    const source = associatedTokenAddress(owner, mintKey, program);
    const destAta = associatedTokenAddress(dest, mintKey, program);
    const destInfo = await rpc<{ value: unknown }>("getAccountInfo", [b58encode(destAta), { encoding: "base64" }]).catch(() => ({ value: null }));
    const openAta = !destInfo.value;
    const rent = 2_039_280n;
    if (openAta && BigInt(overview.sol || "0") < rent + FEE_RESERVE) {
      throw new Error("Opening the recipient's token account needs SOL in this account for rent and the network fee.");
    }
    const instructions: { program: Uint8Array; accounts: Uint8Array[]; data: Uint8Array }[] = [];
    if (openAta) {
      instructions.push({
        program: b58decode("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"),
        accounts: [owner, destAta, dest, mintKey, b58decode(SYSTEM_PROGRAM), program],
        data: Uint8Array.of(1),
      });
    }
    const data = new Uint8Array(10);
    data[0] = 12;
    new DataView(data.buffer).setBigUint64(1, raw, true);
    data[9] = token.decimals;
    instructions.push({ program, accounts: [source, mintKey, destAta, owner], data });
    const writable = [source, destAta];
    if (openAta) writable.push(dest);
    bytes = compileV1({
      signers: [owner],
      writableUnsigned: writable.filter((key, i, all) => all.findIndex((item) => b58encode(item) === b58encode(key)) === i),
      readonlyUnsigned: [mintKey, program, b58decode(SYSTEM_PROGRAM), b58decode("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL")].filter(
        (key, i, all) => all.findIndex((item) => b58encode(item) === b58encode(key)) === i,
      ),
      blockhash: b58decode(block.value.blockhash),
      instructions,
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: programId === TOKEN_2022_PROGRAM ? 8 * 1024 * 1024 : V1_LOADED_DATA,
    });
    preview = {
      lines: [
        { label: "Amount", value: `${formatToken(raw, token.decimals, token.decimals)} ${token.symbol}` },
        { label: "To", value: to.trim() },
        { label: "Network fee", value: "Paid by this account" },
        { label: "Scheme", value: "Ed25519. Not post-quantum." },
      ],
      signatures: ["Ed25519"],
      feePayer: "This account pays the network fee",
    };
  }
  const signed = signImportedTransaction(bytes, secretKey);
  return { preview, bytes: signed };
}

export async function sendFromImported(secretKey: Uint8Array, address: string, to: string, amount: string, mint = "SOL"): Promise<{ preview: Preview; signature: string }> {
  const prepared = await prepareImportedSend(secretKey, address, to, amount, mint);
  const signature = await submit(prepared.bytes);
  return { preview: prepared.preview, signature };
}

export async function swapFromImported(
  secretKey: Uint8Array,
  address: string,
  amount: string,
  payMint: string,
  receiveMint: string,
  slippageBps = DEFAULT_SLIPPAGE_BPS,
): Promise<{ preview: Preview; signature: string; quote: SwapQuote }> {
  const prepared = await prepareImportedSwap(secretKey, address, amount, payMint, receiveMint, slippageBps);
  const signature = await submit(prepared.bytes);
  return { preview: prepared.preview, signature, quote: prepared.quote };
}

export async function prepareImportedSwap(
  secretKey: Uint8Array,
  address: string,
  amount: string,
  payMint: string,
  receiveMint: string,
  slippageBps = DEFAULT_SLIPPAGE_BPS,
): Promise<{ preview: Preview; bytes: Uint8Array; quote: SwapQuote }> {
  const overview = await importedOverview(address);
  const meta = clusterMeta();
  if (!meta.jupiter) throw new Error("Swaps run on Solana mainnet");
  const inputMint = !payMint || payMint === "SOL" ? WSOL : payMint;
  const outputMint = receiveMint === "SOL" ? WSOL : receiveMint || meta.usdc;
  const decimals = inputMint === WSOL ? 9 : (overview.tokens.find((row) => row.mint === inputMint)?.decimals ?? 6);
  const raw = parseDecimal(amount, decimals);
  if (raw == null || raw <= 0n) throw new Error("enter an amount");
  const quote = await jupiterQuote(null, inputMint, outputMint, raw.toString(), slippageBps, { accurateFee: true });
  const { aetherFee, actionsFree, holderTier, hop, ...quoteResponse } = quote;
  let bytes: Uint8Array;
  if (hop) {
    const firstIx = await fetch(`${meta.jupiter}/swap/v1/swap-instructions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        quoteResponse: hop.first,
        userPublicKey: address,
        wrapAndUnwrapSol: false,
        dynamicComputeUnitLimit: true,
        feeAccount: hop.feeAccount,
      }),
    });
    const secondIx = await fetch(`${meta.jupiter}/swap/v1/swap-instructions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        quoteResponse: hop.second,
        userPublicKey: address,
        wrapAndUnwrapSol: false,
        dynamicComputeUnitLimit: true,
        useTokenLedger: true,
      }),
    });
    if (!firstIx.ok || !secondIx.ok) throw new Error("Jupiter did not return a swap");
    const firstRoute = (await firstIx.json()) as JupiterSwapInstructions;
    const secondRoute = (await secondIx.json()) as JupiterSwapInstructions;
    const wsolAta = b58encode(associatedTokenAddress(b58decode(address), b58decode(WSOL)));
    const wsolRow = await rpc<{ value: unknown }>("getAccountInfo", [wsolAta, { encoding: "base64" }]).catch(() => ({ value: null }));
    const close = wsolRow.value ? null : closeHopWsol(address, address);
    const lookups: AddressLookup[] = [];
    const seen = new Set<string>();
    for (const key of [...(firstRoute.addressLookupTableAddresses ?? []), ...(secondRoute.addressLookupTableAddresses ?? [])]) {
      if (seen.has(key)) continue;
      seen.add(key);
      const info = await rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [key, { encoding: "base64" }]);
      if (!info.value?.data?.[0]) throw new Error("An address lookup table could not be loaded.");
      lookups.push({ key: b58decode(key), addresses: lookupAddresses(base64ToBytes(info.value.data[0])) });
    }
    const block = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
    bytes = compileImportedSwap({
      owner: b58decode(address),
      blockhash: b58decode(block.value.blockhash),
      instructions: assembleHopInstructions(firstRoute, secondRoute, close),
      lookups,
    });
  } else {
    const body: Record<string, unknown> = {
      quoteResponse,
      userPublicKey: address,
      wrapAndUnwrapSol: inputMint === WSOL || outputMint === WSOL,
      dynamicComputeUnitLimit: true,
    };
    if (aetherFee?.account) body.feeAccount = aetherFee.account;
    const res = await fetch(`${meta.jupiter}/swap/v1/swap`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error("Jupiter did not return a swap");
    const built = (await res.json()) as { swapTransaction?: string };
    if (!built.swapTransaction) throw new Error("Jupiter did not return a swap");
    bytes = base64ToBytes(built.swapTransaction);
  }
  const signed = signImportedTransaction(bytes, secretKey);
  const feeLine = displayedSwapFee(!!actionsFree, aetherFee);
  const inSymbol = inputMint === WSOL ? "SOL" : (overview.tokens.find((row) => row.mint === inputMint)?.symbol ?? "token");
  const outSymbol = outputMint === WSOL ? "SOL" : outputMint === meta.usdc ? "USDC" : "token";
  return {
    preview: {
      lines: [
        { label: "You pay", value: `${formatToken(raw, decimals, decimals)} ${inSymbol}` },
        { label: "You receive", value: `${formatToken(BigInt(quote.outAmount), outputMint === WSOL ? 9 : 6)} ${outSymbol}` },
        ...(feeLine ? [feeLine] : []),
        ...(holderTier ? [{ label: HOLDER_COPY.yourTier, value: holderTier }] : []),
        { label: "Network fee", value: "Paid by this account" },
        { label: "Scheme", value: "Ed25519. Not post-quantum." },
      ],
      signatures: ["Ed25519"],
      feePayer: "This account pays the network fee",
    },
    bytes: signed,
    quote,
  };
}
