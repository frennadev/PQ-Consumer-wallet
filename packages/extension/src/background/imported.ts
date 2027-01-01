// Imported Solana accounts. Ordinary Ed25519 spends at the original address.
// Secrets stay in the encrypted vault and in session memory while unlocked.
import { isImportedAccount, type StoredAccount } from "../shared/types.js";
import {
  addressesFromMnemonic, keyFromMnemonic, keyFromPrivate, publicFromSecret, secretToBase64,
  type DerivedChoice,
} from "../shared/solana-import.js";
import { signImportedTransaction } from "../shared/solana-txsign.js";
import { parseDappTransaction, type ParsedTx } from "../shared/solana-dapp.js";
import { previewToJson, previewTransactions, unavailablePreview, type SignPreviewJson } from "../shared/solana-preview.js";
import { parseWithTables, type PreviewCall } from "../shared/solana-preview-run.js";
import { lookupAddresses, type AddressLookup } from "../shared/solana-tx.js";
import {
  DEFAULT_SOLANA_CLUSTER, SOLANA_CLUSTERS, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, WSOL,
  configuredRelayerUrl, configuredSolanaRpc, configuredSwapFeeWallet, solanaClusterOf, type SolanaCluster,
} from "../shared/solana-net.js";
import { associatedTokenAddress, b58decode, b58encode } from "../shared/solana-vault.js";
import { compileV1, V1_COMPUTE_UNITS, V1_LOADED_DATA } from "../shared/solana-v1.js";
import { formatToken, parseDecimal, type SolanaActivity } from "../shared/solana-ux.js";
import {
  assembleHopInstructions, closeHopWsol, combinedPriceImpact, compileImportedSwap, displayedSwapFee, feeCharge, feeMintDisplay, feeMintForSwap, jupiterQuotePath, quotedSwapInstructions, swapFeeRaw, swapNeedsSolHop, swapPreviewLines,
  type JupiterSwapInstructions,
} from "../shared/solana-swap.js";
import { HOLDER_COPY } from "../../../relayer/src/tiers.js";
import * as store from "./store.js";
import { importedSecretFor, isUnlocked, listImportedSecrets, rewriteVault, initImportedVault } from "./wallet.js";
import { holderSwapFeeBps } from "./holder.js";

export interface ImportedOverview {
  cluster: SolanaCluster;
  clusterLabel: string;
  programId: string;
  address: string;
  exists: boolean;
  sol: string;
  nonce: string;
  tokens: { mint: string; amount: string; decimals: number; symbol: string }[];
  error?: string;
  unreadable?: boolean;
  imported: true;
  signingScheme: "ed25519";
}

export interface ImportedPreview {
  cluster: string;
  address: string;
  nonce: string;
  lines: { label: string; value: string }[];
  signatures: string[];
  feePayer: string;
  simulation?: string;
  signPreview?: SignPreviewJson;
  actionsFree?: boolean;
  supplyKnown?: boolean;
  holdId: string;
  imported: true;
}

interface HeldImported {
  bytes: Uint8Array;
  preview: ImportedPreview;
  accountId: string;
  book?: { kind: "send" | "swap"; symbol: string; amount: string; to?: string; received?: string };
}

const held = new Map<string, HeldImported>();
let rpcSeq = 1;

export function isImported(account: StoredAccount | null | undefined): boolean {
  return isImportedAccount(account);
}

export async function importedAccount(accountId: string): Promise<StoredAccount | null> {
  if (!accountId) return null;
  const acc = (await store.getAccounts()).find((row) => row.id === accountId);
  return acc && isImported(acc) ? acc : null;
}

async function cluster(): Promise<SolanaCluster> {
  return solanaClusterOf((await store.getSettings()).solanaCluster);
}

async function rpcUrl(): Promise<string> {
  const c = await cluster();
  if (c === "mainnet-beta") {
    const configured = configuredSolanaRpc();
    if (configured) return configured;
    const saved = (await store.getSettings()).relayerUrl?.replace(/\/$/, "") ?? "";
    const relayer = saved || configuredRelayerUrl();
    if (relayer) return `${relayer}/v1/rpc`;
  }
  return SOLANA_CLUSTERS[c].rpc;
}

async function rpcAt<T>(url: string, method: string, params: unknown[]): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "cache-control": "no-cache" },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpcSeq++, method, params }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  const body = await res.json() as { result?: T; error?: { message?: string } };
  if (body.error || !res.ok) throw new Error(body.error?.message || "RPC error");
  return body.result as T;
}

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const url = await rpcUrl();
  try {
    return await rpcAt<T>(url, method, params);
  } catch (error) {
    const c = await cluster();
    const fallback = SOLANA_CLUSTERS[c].rpc;
    if (!fallback || fallback === url) throw error;
    return await rpcAt<T>(fallback, method, params);
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function symbolFor(mint: string): string {
  if (mint === SOLANA_CLUSTERS["mainnet-beta"].usdc || mint === SOLANA_CLUSTERS.devnet.usdc) return "USDC";
  if (mint === "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB") return "USDT";
  if (mint === WSOL) return "Wrapped SOL";
  return mint.slice(0, 4);
}

async function lamportsOf(address: string): Promise<bigint> {
  const sol = await rpc<{ value: number }>("getBalance", [address]);
  if (typeof sol?.value !== "number" || !Number.isFinite(sol.value) || sol.value < 0) throw new Error("Could not read the SOL balance.");
  return BigInt(Math.trunc(sol.value));
}

async function tokenBalances(owner: string): Promise<ImportedOverview["tokens"]> {
  const tokens: ImportedOverview["tokens"] = [];
  for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    try {
      const page = await rpc<{ value: { account: { data: { parsed?: { info?: { mint?: string; tokenAmount?: { amount?: string; decimals?: number } } } } } }[] }>(
        "getTokenAccountsByOwner",
        [owner, { programId }, { encoding: "jsonParsed" }],
      );
      for (const row of page.value ?? []) {
        const info = row.account?.data?.parsed?.info;
        const amount = info?.tokenAmount?.amount;
        if (!info?.mint || amount == null || amount === "") continue;
        tokens.push({ mint: info.mint, amount: String(amount), decimals: info.tokenAmount?.decimals ?? 0, symbol: symbolFor(info.mint) });
      }
    } catch {
      /* a public node may refuse the scan; SOL still shows */
    }
  }
  return tokens;
}

export async function importedOverview(accountId: string): Promise<ImportedOverview> {
  const c = await cluster();
  const meta = SOLANA_CLUSTERS[c];
  const acc = await importedAccount(accountId);
  const base: ImportedOverview = {
    cluster: c, clusterLabel: meta.label, programId: "",
    address: acc?.solanaAddress ?? "", exists: true, sol: "0", nonce: "0", tokens: [],
    imported: true, signingScheme: acc?.signingScheme ?? "ed25519",
  };
  if (!(await isUnlocked())) return { ...base, error: "locked" };
  if (!acc?.solanaAddress) return { ...base, error: "This imported account is missing." };
  if (c === "edgenet" || c === "vector") {
    return { ...base, error: "Imported accounts work on Solana mainnet. Switch back to Mainnet to use this account." };
  }
  try {
    base.sol = (await lamportsOf(acc.solanaAddress)).toString();
    base.tokens = await tokenBalances(acc.solanaAddress);
    return base;
  } catch (e) {
    return { ...base, unreadable: true, error: e instanceof Error ? e.message : "Could not reach Solana. Try again." };
  }
}

function newImportedAccount(address: string, label?: string): StoredAccount {
  return {
    id: crypto.randomUUID(),
    label: (label || "Imported wallet").slice(0, 40),
    address: "",
    profile: "pq",
    keyIndex: 0,
    status: "classical",
    verified: false,
    origin: "imported-solana",
    solanaAddress: address,
    signingScheme: "ed25519",
  };
}

async function assertNotDuplicate(address: string) {
  const accounts = await store.getAccounts();
  if (accounts.some((row) => row.solanaAddress === address)) throw new Error("That wallet is already in this list.");
}

export function previewImportKey(privateKey: string): { address: string } {
  const derived = keyFromPrivate(privateKey);
  try {
    return { address: publicFromSecret(derived.secretKey) };
  } finally {
    derived.secretKey.fill(0);
  }
}

export function previewImportWords(mnemonic: string): { choices: DerivedChoice[] } {
  return { choices: addressesFromMnemonic(mnemonic, 5) };
}

export async function saveImportedAccount(args: {
  password: string;
  privateKey?: string;
  mnemonic?: string;
  kind?: "phantom" | "solflare";
  index?: number;
  label?: string;
  fromWelcome?: boolean;
}): Promise<{ id: string; address: string }> {
  const derived = args.mnemonic?.trim()
    ? keyFromMnemonic(args.mnemonic, args.index ?? 0, args.kind === "solflare" ? "solflare" : "phantom")
    : keyFromPrivate(args.privateKey ?? "");
  try {
    const address = publicFromSecret(derived.secretKey);
    await assertNotDuplicate(address);
    const account = newImportedAccount(address, args.label);
    if (args.fromWelcome || !(await store.getVault())) {
      if (await store.getVault()) throw new Error("This wallet is already set up.");
      await initImportedVault(args.password, account, derived.secretKey, args.mnemonic?.trim() || undefined);
      return { id: account.id, address };
    }
    if (!(await isUnlocked())) throw new Error("locked");
    if (!args.password) throw new Error("Enter your password to save this imported account.");
    const words = args.mnemonic?.trim().toLowerCase().split(/\s+/).filter(Boolean).join(" ") || "";
    await rewriteVault(args.password, (secret) => ({
      ...secret,
      ...(words && !secret.mnemonic ? { mnemonic: words } : {}),
      imported: { ...(secret.imported ?? {}), [account.id]: { scheme: "ed25519", secret: secretToBase64(derived.secretKey) } },
    }));
    const accounts = await store.getAccounts();
    accounts.push(account);
    await store.setAccounts(accounts);
    await store.setLocal("selectedId", account.id);
    return { id: account.id, address };
  } finally {
    derived.secretKey.fill(0);
  }
}

async function rememberActivity(item: SolanaActivity) {
  const list = (await store.getLocal("solanaActivity")) ?? [];
  const next = [...list.filter((saved) => saved.signature !== item.signature), item].slice(-20);
  await store.setLocal("solanaActivity", next);
  if (item.kind !== "send" || !item.to) return;
  const recents = (await store.getLocal("solanaRecents")) ?? [];
  const kept = recents.filter((row) => !(row.accountId === item.accountId && row.address === item.to));
  kept.push({ accountId: item.accountId, address: item.to, at: item.at });
  await store.setLocal("solanaRecents", kept.slice(-8));
}

async function submit(bytes: Uint8Array): Promise<string> {
  const signature = await rpc<string>("sendTransaction", [bytesToBase64(bytes), { encoding: "base64", skipPreflight: false }]);
  if (!signature) throw new Error("Solana did not accept the transaction.");
  return signature;
}

const LOOKUP_FAILED = "This transaction uses an address lookup table that could not be loaded.";

function requireReady(overview: ImportedOverview) {
  if (overview.error === "locked") throw new Error("locked");
  if (!overview.address) throw new Error(overview.error || "This imported account is missing.");
}

/** Load lookup tables the same way the vault preview does, then parse the resolved accounts. */
async function resolveImportedTransaction(bytes: Uint8Array): Promise<{ tx: ParsedTx; tables?: Uint8Array[][] }> {
  const call: PreviewCall = (method, params) => rpc(method, params);
  let read = parseDappTransaction(bytes);
  if (read.ok) return { tx: read.tx };
  if (!read.lookupKeys?.length) throw new Error(read.message);
  const tables: Uint8Array[][] = [];
  try {
    for (const key of read.lookupKeys) {
      const info = await call<{ value: { data?: [string, string] | string | null } | null }>("getAccountInfo", [b58encode(key), { encoding: "base64" }]);
      const data = info.value?.data;
      const text = Array.isArray(data) ? data[0] : typeof data === "string" ? data : "";
      if (!text) throw new Error(LOOKUP_FAILED);
      tables.push(lookupAddresses(Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0))));
    }
  } catch (error) {
    if (error instanceof Error && error.message === LOOKUP_FAILED) throw error;
    throw new Error(LOOKUP_FAILED);
  }
  read = parseDappTransaction(bytes, tables);
  if (!read.ok) throw new Error(LOOKUP_FAILED);
  const parsed = await parseWithTables(bytes, call);
  if (!parsed) throw new Error(LOOKUP_FAILED);
  return { tx: parsed, tables };
}

async function holdSigned(accountId: string, preview: Omit<ImportedPreview, "holdId" | "imported">, bytes: Uint8Array, book?: HeldImported["book"]): Promise<ImportedPreview> {
  const resolved = await resolveImportedTransaction(bytes);
  const owner = b58decode(preview.address);
  if (!resolved.tx.signers.some((key) => key.length === owner.length && key.every((b, i) => b === owner[i]))) {
    throw new Error("This transaction is not for the selected account.");
  }
  const secret = await importedSecretFor(accountId);
  let signed: Uint8Array;
  try { signed = signImportedTransaction(bytes, secret, resolved.tables); }
  finally { secret.fill(0); }
  let err: unknown = null;
  try {
    const sim = await rpc<{ value: { err: unknown } }>("simulateTransaction", [bytesToBase64(signed), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true }]);
    err = sim.value?.err ?? null;
  } catch (e) {
    err = e instanceof Error ? e.message : "Simulation unavailable";
  }
  const full: ImportedPreview = {
    ...preview,
    simulation: err ? `Simulation: ${typeof err === "string" ? err : "failed"}` : "Simulation succeeded",
    holdId: "",
    imported: true,
  };
  try {
    full.signPreview = previewFromResolved(full.address, resolved.tx);
  } catch {
    full.signPreview = unavailablePreview();
  }
  if (err) return full;
  const holdId = crypto.randomUUID();
  held.set(holdId, { bytes: signed, preview: { ...full, holdId }, accountId, book });
  return { ...full, holdId };
}

function previewFromResolved(owner: string, parsed: ParsedTx): SignPreviewJson {
  return previewToJson(previewTransactions({
    owner,
    purse: null,
    wrapped: false,
    transactions: [parsed],
    requested: [parsed],
    pre: {},
    simulations: [],
  }));
}

async function previewImported(owner: string, bytes: Uint8Array): Promise<SignPreviewJson> {
  const call: PreviewCall = (method, params) => rpc(method, params);
  const parsed = await parseWithTables(bytes, call);
  if (!parsed) return unavailablePreview();
  return previewFromResolved(owner, parsed);
}

export async function prepareImportedTransfer(accountId: string, to: string, amount: string, mint = ""): Promise<ImportedPreview> {
  const overview = await importedOverview(accountId);
  requireReady(overview);
  let destText = to.trim();
  let dest: Uint8Array;
  try { dest = b58decode(destText); }
  catch { throw new Error("that is not a Solana address"); }
  if (dest.length !== 32) throw new Error("that is not a Solana address");
  if (destText === overview.address) throw new Error("This is your own address.");
  const owner = b58decode(overview.address);
  const block = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const sendingSol = !mint || mint === "SOL";
  const feeReserve = 5_000n;
  if (sendingSol) {
    const lamports = parseDecimal(amount, 9);
    if (lamports == null) throw new Error(amount.trim() ? "Use at most 9 decimal places." : "enter an amount");
    if (lamports <= 0n) throw new Error("enter an amount");
    const balance = BigInt(overview.sol || "0");
    if (lamports + feeReserve > balance) throw new Error("Not enough SOL for this send and the network fee.");
    const data = new Uint8Array(12);
    new DataView(data.buffer).setUint32(0, 2, true);
    new DataView(data.buffer).setBigUint64(4, lamports, true);
    const bytes = compileV1({
      signers: [owner],
      writableUnsigned: [dest],
      readonlyUnsigned: [b58decode(SYSTEM_PROGRAM)],
      blockhash: b58decode(block.value.blockhash),
      instructions: [{ program: b58decode(SYSTEM_PROGRAM), accounts: [owner, dest], data }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    });
    const amountText = `${formatToken(lamports, 9, 9)} SOL`;
    return holdSigned(accountId, {
      cluster: overview.clusterLabel,
      address: overview.address,
      nonce: "0",
      lines: [
        { label: "Amount", value: amountText },
        { label: "To", value: destText },
        { label: "Network fee", value: "Paid by this account" },
        { label: "Balance after", value: `${formatToken(balance - lamports, 9, 9)} SOL` },
        { label: "Scheme", value: "Ed25519. Not post-quantum." },
      ],
      signatures: ["Ed25519"],
      feePayer: "This account pays the network fee",
    }, bytes, { kind: "send", symbol: "SOL", amount: amountText, to: destText });
  }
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
  if (openAta && BigInt(overview.sol || "0") < rent + feeReserve) {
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
  const bytes = compileV1({
    signers: [owner],
    writableUnsigned: writable.filter((key, i, all) => all.findIndex((item) => b58encode(item) === b58encode(key)) === i),
    readonlyUnsigned: [mintKey, program, b58decode(SYSTEM_PROGRAM), b58decode("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL")].filter((key, i, all) => all.findIndex((item) => b58encode(item) === b58encode(key)) === i),
    blockhash: b58decode(block.value.blockhash),
    instructions,
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: programId === TOKEN_2022_PROGRAM ? 8 * 1024 * 1024 : V1_LOADED_DATA,
  });
  const amountText = `${formatToken(raw, token.decimals, token.decimals)} ${token.symbol}`;
  return holdSigned(accountId, {
    cluster: overview.clusterLabel,
    address: overview.address,
    nonce: "0",
    lines: [
      { label: "Amount", value: amountText },
      { label: "To", value: destText },
      { label: "Network fee", value: "Paid by this account" },
      { label: "Scheme", value: "Ed25519. Not post-quantum." },
    ],
    signatures: ["Ed25519"],
    feePayer: "This account pays the network fee",
  }, bytes, { kind: "send", symbol: token.symbol, amount: amountText, to: destText });
}

export async function prepareImportedSwap(accountId: string, amount: string, slippageBps: number, given: unknown, payMint: string, receiveMint: string): Promise<ImportedPreview> {
  const overview = await importedOverview(accountId);
  requireReady(overview);
  const c = await cluster();
  const meta = SOLANA_CLUSTERS[c];
  if (!meta.jupiter) throw new Error("Swaps run on Solana mainnet");
  const inputMint = !payMint || payMint === "SOL" ? WSOL : payMint;
  const outputMint = receiveMint || meta.usdc;
  const decimals = inputMint === WSOL ? 9 : (overview.tokens.find((row) => row.mint === inputMint)?.decimals ?? 6);
  const raw = parseDecimal(amount, decimals);
  if (raw == null || raw <= 0n) throw new Error("enter an amount");
  const quote = (given && typeof given === "object" ? given : null) as { inAmount?: string; outAmount: string; otherAmountThreshold?: string; aetherFee?: { amount: string; decimals: number; symbol: string; bps: number; account?: string } | null; actionsFree?: boolean; holderTier?: string; hop?: { first: Record<string, unknown>; second: Record<string, unknown>; feeAccount: string } } | null;
  const fresh = quote && quote.inAmount === raw.toString() && quote.outAmount
    ? quote
    : await quoteImportedSwap(inputMint, outputMint, raw.toString(), slippageBps);
  const { aetherFee, actionsFree, holderTier, ...quoteResponse } = fresh;
  const hop = "hop" in fresh ? fresh.hop : undefined;
  let bytes: Uint8Array;
  if (hop) {
    const firstIx = await fetch(`${meta.jupiter}/swap/v1/swap-instructions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        quoteResponse: hop.first,
        userPublicKey: overview.address,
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
        userPublicKey: overview.address,
        wrapAndUnwrapSol: false,
        dynamicComputeUnitLimit: true,
        useTokenLedger: true,
      }),
    });
    if (!firstIx.ok || !secondIx.ok) throw new Error("Jupiter did not return a swap");
    const firstRoute = await firstIx.json() as JupiterSwapInstructions;
    const secondRoute = await secondIx.json() as JupiterSwapInstructions;
    const wsolAta = b58encode(associatedTokenAddress(b58decode(overview.address), b58decode(WSOL)));
    let wsolExists = false;
    let wsolLast: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const wsolRow = await rpc<{ value: unknown }>("getAccountInfo", [wsolAta, { encoding: "base64" }]);
        wsolExists = !!wsolRow.value;
        wsolLast = null;
        break;
      } catch (error) {
        wsolLast = error;
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
      }
    }
    if (wsolLast) throw new Error("Could not read this account. Try again.");
    const close = wsolExists ? null : closeHopWsol(overview.address, overview.address);
    const lookups: AddressLookup[] = [];
    const seen = new Set<string>();
    for (const key of [...(firstRoute.addressLookupTableAddresses ?? []), ...(secondRoute.addressLookupTableAddresses ?? [])]) {
      if (seen.has(key)) continue;
      seen.add(key);
      const info = await rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [key, { encoding: "base64" }]);
      if (!info.value?.data?.[0]) throw new Error("An address lookup table could not be loaded.");
      lookups.push({ key: b58decode(key), addresses: lookupAddresses(Uint8Array.from(atob(info.value.data[0]), (ch) => ch.charCodeAt(0))) });
    }
    const block = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
    bytes = compileImportedSwap({
      owner: b58decode(overview.address),
      blockhash: b58decode(block.value.blockhash),
      instructions: assembleHopInstructions(firstRoute, secondRoute, close),
      lookups,
    });
  } else {
    const body: Record<string, unknown> = {
      quoteResponse,
      userPublicKey: overview.address,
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
    const built = await res.json() as { swapTransaction?: string };
    if (!built.swapTransaction) throw new Error("Jupiter did not return a swap");
    bytes = Uint8Array.from(atob(built.swapTransaction), (ch) => ch.charCodeAt(0));
  }
  const inSymbol = inputMint === WSOL ? "SOL" : (overview.tokens.find((row) => row.mint === inputMint)?.symbol ?? "token");
  const outDecimals = outputMint === meta.usdc ? 6 : outputMint === WSOL ? 9 : 6;
  const outSymbol = outputMint === meta.usdc ? "USDC" : outputMint === WSOL ? "SOL" : "token";
  const lines = swapPreviewLines(
    { symbol: inSymbol, amount: raw.toString(), decimals, mint: inputMint },
    { symbol: outSymbol, amount: fresh.otherAmountThreshold ?? fresh.outAmount, decimals: outDecimals, mint: outputMint },
    1,
    actionsFree ? undefined : aetherFee ? { amount: aetherFee.amount, decimals: aetherFee.decimals, symbol: aetherFee.symbol, bps: aetherFee.bps } : undefined,
    0n,
  );
  const freeLine = displayedSwapFee(!!actionsFree, aetherFee);
  if (freeLine && actionsFree) lines.push(freeLine);
  const perk = await holderSwapFeeBps(null).catch(() => null);
  return holdSigned(accountId, {
    cluster: meta.label,
    address: overview.address,
    nonce: "0",
    lines: [
      ...lines,
      ...(holderTier ? [{ label: HOLDER_COPY.yourTier, value: holderTier }] : []),
      { label: "Network fee", value: "Paid by this account" },
      { label: "Scheme", value: "Ed25519. Not post-quantum." },
    ],
    signatures: ["Ed25519"],
    feePayer: "This account pays the network fee",
    actionsFree: perk?.actionsFree === true,
    supplyKnown: perk?.supplyKnown === true,
  }, bytes, { kind: "swap", symbol: inSymbol, amount: `${formatToken(raw, decimals, decimals)} ${inSymbol}`, received: `${fresh.outAmount} ${outSymbol}` });
}

const importedFeeCache = new Map<string, { tokenProgram: string }>();

async function importedFeeAccount(feeWallet: string, mint: string): Promise<{ tokenProgram: string; ataExists: boolean }> {
  const cached = importedFeeCache.get(`${feeWallet}:${mint}`);
  if (cached) return { tokenProgram: cached.tokenProgram, ataExists: true };
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const mintInfo = await rpc<{ value: { owner?: string } | null }>("getAccountInfo", [mint, { encoding: "jsonParsed" }]);
      const tokenProgram = mintInfo.value?.owner === TOKEN_2022_PROGRAM ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM;
      if (mintInfo.value?.owner !== TOKEN_PROGRAM && mintInfo.value?.owner !== TOKEN_2022_PROGRAM) {
        return { tokenProgram: mintInfo.value?.owner ?? "", ataExists: false };
      }
      const account = associatedTokenAddress(b58decode(feeWallet), b58decode(mint), b58decode(tokenProgram));
      const ata = await rpc<{ value: unknown }>("getAccountInfo", [b58encode(account), { encoding: "base64" }]);
      const ataExists = !!ata.value;
      if (ataExists) importedFeeCache.set(`${feeWallet}:${mint}`, { tokenProgram });
      return { tokenProgram, ataExists };
    } catch (error) {
      last = error;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
    }
  }
  throw new Error(last instanceof Error && /Try again/.test(last.message) ? last.message : "Could not read the fee account. Try again.");
}

async function quoteImportedSwap(inputMint: string, outputMint: string, amount: string, slippageBps: number) {
  const c = await cluster();
  const base = SOLANA_CLUSTERS[c].jupiter;
  if (!base) throw new Error("Jupiter quotes run on Solana mainnet");
  const tier = await holderSwapFeeBps(null);
  if (tier.bps > 0 && swapNeedsSolHop(inputMint, outputMint)) {
    const feeWallet = configuredSwapFeeWallet();
    const looked = await importedFeeAccount(feeWallet, WSOL);
    const charge = feeCharge({ inputMint: WSOL, outputMint: WSOL, feeWallet, tokenProgram: looked.tokenProgram, ataExists: looked.ataExists });
    if (!looked.ataExists) throw new Error("This swap cannot collect the Aetherbase fee.");
    if (!charge) throw new Error("This swap cannot collect the Aetherbase fee.");
    const hopQuote = async (direct: boolean) => {
      const firstRes = await fetch(`${base}${jupiterQuotePath(inputMint, WSOL, amount, tier.bps, charge.instructionVersion, slippageBps, undefined, 64, direct)}`);
      if (!firstRes.ok) throw new Error("Jupiter did not return a quote");
      const first = await firstRes.json() as { inAmount: string; outAmount: string; otherAmountThreshold?: string; platformFee?: { amount?: string } | null; routePlan?: unknown[]; priceImpactPct?: string | number };
      if (!/^[0-9]+$/.test(first.outAmount) || first.outAmount === "0") throw new Error("Jupiter did not return a quote");
      const secondRes = await fetch(`${base}${jupiterQuotePath(WSOL, outputMint, first.outAmount, 0, null, slippageBps, undefined, 64, direct)}`);
      if (!secondRes.ok) throw new Error("Jupiter did not return a quote");
      const second = await secondRes.json() as { inAmount: string; outAmount: string; otherAmountThreshold?: string; platformFee?: { amount?: string } | null; routePlan?: unknown[]; priceImpactPct?: string | number };
      return { first, second };
    };
    let first: { inAmount: string; outAmount: string; otherAmountThreshold?: string; platformFee?: { amount?: string } | null; routePlan?: unknown[]; priceImpactPct?: string | number };
    let second: { inAmount: string; outAmount: string; otherAmountThreshold?: string; platformFee?: { amount?: string } | null; routePlan?: unknown[]; priceImpactPct?: string | number };
    try { ({ first, second } = await hopQuote(true)); }
    catch { ({ first, second } = await hopQuote(false)); }
    return {
      ...second,
      inAmount: first.inAmount,
      outAmount: second.outAmount,
      priceImpactPct: combinedPriceImpact(first.priceImpactPct, second.priceImpactPct),
      holderTier: tier.tierShort,
      actionsFree: tier.actionsFree,
      hop: { first, second, feeAccount: charge.account },
      aetherFee: {
        bps: tier.bps,
        amount: swapFeeRaw(first.outAmount, first.platformFee?.amount, tier.bps, "output"),
        mint: WSOL,
        account: charge.account,
        symbol: "SOL",
        decimals: 9,
        side: "output" as const,
      },
    };
  }
  const feeWallet = tier.bps > 0 ? configuredSwapFeeWallet() : "";
  const picked = tier.bps > 0 ? feeMintForSwap(inputMint, outputMint) : null;
  let tokenProgram = TOKEN_PROGRAM;
  let ataExists = false;
  if (picked && feeWallet) {
    const looked = await importedFeeAccount(feeWallet, picked.mint);
    tokenProgram = looked.tokenProgram;
    ataExists = looked.ataExists;
  }
  const charge = picked && feeWallet
    ? feeCharge({ inputMint, outputMint, feeWallet, tokenProgram, ataExists })
    : null;
  const display = picked ? feeMintDisplay(picked.mint) : null;
  if (tier.bps > 0 && !ataExists) throw new Error("This swap cannot collect the Aetherbase fee.");
  if (tier.bps > 0 && (!charge || !display)) throw new Error("This swap cannot collect the Aetherbase fee.");
  const quoteBps = tier.bps === 0 ? 0 : charge && display ? tier.bps : null;
  const path = jupiterQuotePath(inputMint, outputMint, amount, quoteBps, quoteBps && quoteBps > 0 ? charge?.instructionVersion : null, slippageBps);
  const res = await fetch(`${base}${path}`);
  if (!res.ok) throw new Error("Jupiter did not return a quote");
  const quote = await res.json() as { inAmount: string; outAmount: string; otherAmountThreshold?: string; platformFee?: { amount?: string } | null };
  if (quoteBps == null || !picked || !display) return { ...quote, aetherFee: null, holderTier: tier.tierShort, actionsFree: tier.actionsFree };
  const basis = picked.side === "input" ? quote.inAmount : quote.outAmount;
  const reported = picked.side === "output" ? quote.platformFee?.amount : undefined;
  return {
    ...quote,
    holderTier: tier.tierShort,
    actionsFree: tier.actionsFree,
    aetherFee: {
      bps: quoteBps,
      amount: quoteBps === 0 ? "0" : swapFeeRaw(basis, reported, quoteBps, picked.side),
      mint: picked.mint,
      account: quoteBps > 0 ? charge?.account ?? "" : "",
      symbol: display.symbol,
      decimals: display.decimals,
      side: picked.side,
    },
  };
}

export async function prepareImportedDapp(accountId: string, transactions: string[]): Promise<ImportedPreview & { blocked?: string }> {
  if (transactions.length > 1) {
    const message = "This request has more than one transaction. This account signs one transaction at a time.";
    return {
      cluster: "", address: "", nonce: "0",
      lines: [{ label: "Cannot sign", value: message }],
      signatures: [], feePayer: "", simulation: message, holdId: "", imported: true, blocked: message,
    };
  }
  const overview = await importedOverview(accountId);
  requireReady(overview);
  if (!transactions.length) throw new Error("transaction is missing");
  const first = Uint8Array.from(atob(transactions[0]), (ch) => ch.charCodeAt(0));
  let parsed: ParsedTx;
  try { parsed = (await resolveImportedTransaction(first)).tx; }
  catch (error) {
    const message = error instanceof Error ? error.message : LOOKUP_FAILED;
    return {
      cluster: overview.clusterLabel, address: overview.address, nonce: "0",
      lines: [{ label: "Cannot sign", value: message }],
      signatures: [], feePayer: "", simulation: message, holdId: "", imported: true, blocked: message,
    };
  }
  const owner = b58decode(overview.address);
  if (!parsed.signers.some((key) => key.length === owner.length && key.every((b, i) => b === owner[i]))) {
    const message = "This transaction is not for the selected account.";
    return {
      cluster: overview.clusterLabel, address: overview.address, nonce: "0",
      lines: [{ label: "Cannot sign", value: message }],
      signatures: [], feePayer: "", simulation: message, holdId: "", imported: true, blocked: message,
    };
  }
  return holdSigned(accountId, {
    cluster: overview.clusterLabel,
    address: overview.address,
    nonce: "0",
    lines: [
      { label: "Action", value: "Sign a transaction from this account" },
      { label: "Network fee", value: "Paid by this account" },
      { label: "Scheme", value: "Ed25519. Not post-quantum." },
    ],
    signatures: ["Ed25519"],
    feePayer: parsed.feePayer.every((b, i) => b === owner[i]) ? "This account pays the network fee" : "Another account pays the network fee",
  }, first);
}

export async function signImportedMessage(accountId: string, message: Uint8Array): Promise<Uint8Array> {
  const { signEd25519 } = await import("@pq-vault/kit");
  const secret = await importedSecretFor(accountId);
  const seed = secret.slice(0, 32);
  try { return signEd25519(message, seed); }
  finally { seed.fill(0); secret.fill(0); }
}

export function isImportedHold(holdId: string): boolean {
  return held.has(holdId);
}

export async function sendImportedHold(holdId: string): Promise<string> {
  const item = held.get(holdId);
  if (!item) throw new Error("This review is no longer available. Go back and review the transaction again.");
  const signature = await submit(item.bytes);
  held.delete(holdId);
  if (item.book) {
    await rememberActivity({
      ...item.book,
      signature,
      accountId: item.accountId,
      at: Date.now(),
      status: "pending",
      cluster: await cluster(),
    }).catch(() => {});
  }
  return signature;
}

export async function signImportedHold(holdId: string, broadcast: boolean): Promise<{ transaction: string; signature: string }> {
  const item = held.get(holdId);
  if (!item) throw new Error("This review is no longer available. Go back and review the transaction again.");
  const transaction = bytesToBase64(item.bytes);
  if (!broadcast) {
    held.delete(holdId);
    return { transaction, signature: "" };
  }
  const signature = await sendImportedHold(holdId);
  return { transaction, signature };
}

export function dropImportedHold(holdId: string) {
  held.delete(holdId);
}

export async function previewImportedHold(holdId: string, owner: string): Promise<SignPreviewJson> {
  const item = held.get(holdId);
  if (!item) return unavailablePreview();
  return previewImported(owner || item.preview.address, item.bytes);
}

export async function importedHistory(accountId: string): Promise<{ signature: string; slot: number; time: number | null; status: string; title: string; detail: string }[]> {
  const acc = await importedAccount(accountId);
  if (!acc?.solanaAddress) return [];
  try {
    const page = await rpc<{ signature: string; slot: number; err: unknown; blockTime?: number }[]>("getSignaturesForAddress", [acc.solanaAddress, { limit: 8 }]);
    return (page ?? []).map((row) => ({
      signature: row.signature,
      slot: row.slot,
      time: typeof row.blockTime === "number" ? row.blockTime * 1000 : null,
      status: row.err ? "failed" : "confirmed",
      title: "Confirmed on Solana",
      detail: "Ed25519. Not post-quantum.",
    }));
  } catch {
    return [];
  }
}

export async function loadPersistedImport(accountId: string): Promise<Uint8Array> {
  return importedSecretFor(accountId);
}

export async function wipeImportedSecretsFromMemory() {
  for (const item of held.values()) item.bytes.fill(0);
  held.clear();
  const rows = await listImportedSecrets().catch(() => []);
  for (const row of rows) row.secret.fill(0);
}

export { DEFAULT_SOLANA_CLUSTER, configuredSwapFeeWallet, feeMintDisplay };
