// Solana reads and vault spends. Spends are hybrid only: Ed25519 and Falcon-512,
// both over the vault message, then the relayer submits the transaction. This file
// never signs a Starknet transaction and never sends a transaction itself when
// the relayer URL is empty.
import { falconSign, padFalconSignature, signEd25519, solanaEd25519 } from "@pq-vault/kit";
import * as store from "./store.js";
import type { SolanaVaultRecord } from "./store.js";
import { keysFor, isUnlocked, sessionSeed } from "./wallet.js";
import {
  DEFAULT_SOLANA_CLUSTER, SOLANA_CLUSTERS, SOLANA_PROGRAM_ID, SWAP_FEE_BPS, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, WSOL,
  configuredRelayerUrl, configuredSolanaRpc, configuredSwapFeeWallet, solanaClusterOf, type SolanaCluster,
} from "../shared/solana-net.js";
import {
  CANCEL_RECOVERY, CLOSE_VAULT, FALCON_SIG, FINISH_RECOVERY, START_RECOVERY, VAULT_LEN, VAULT_RENT, associatedTokenAddress, b58decode, b58encode,
  describeAction, findVaultPda, initMessage, isVaultDomain, pendingHash, readNonce, readRentPayer, rotateAction, setRecoveryAction, solTransferAction, splTransferAction,
  spendMessage, stageInstruction, stageMessage,
} from "../shared/solana-vault.js";
import {
  ACCOUNT_RENT_LAMPORTS, type RecipientCheck, type SolanaActivity, accountKind, formatImpact, formatToken, isOffCurve, parseDecimal, quoteMatchesSpend, registryOwner, routeLabel, slippageBpsOf, snsNameAccount, solDomainLabel, spendableLamports, swapActivityText,
} from "../shared/solana-ux.js";
import { V1_COMPUTE_UNITS, V1_LOADED_DATA, compileFitting, compileV1 } from "../shared/solana-v1.js";
import { TOKEN_ACCOUNT_SIZE, USDT_MINT, compileSignerSweep, compileSplitSwap, feeCharge, feeMintDisplay, feeMintForSwap, formatAmount, innerSwapInstructions, jupiterQuotePath, rentExemptLamports, swapFeeAccount, swapFeeRaw, swapPreviewLines, swapWithdrawLamports, type JupiterSwapInstructions } from "../shared/solana-swap.js";

export interface SolanaToken { mint: string; amount: string; decimals: number; symbol: string }
export interface SolanaOverview {
  cluster: SolanaCluster;
  clusterLabel: string;
  programId: string;
  address: string;
  exists: boolean;
  sol: string;
  nonce: string;
  tokens: SolanaToken[];
  error?: string;
}

async function cluster(): Promise<SolanaCluster> {
  return solanaClusterOf((await store.getSettings()).solanaCluster);
}

async function rpcUrl(): Promise<string> {
  const c = await cluster();
  const configured = configuredSolanaRpc();
  // The configured URL is a mainnet full node (Helius or similar). Devnet keeps its public URL.
  if (c === "mainnet-beta" && configured) return configured;
  return SOLANA_CLUSTERS[c].rpc;
}

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const url = await rpcUrl();
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    cache: "no-store",
  });
  const body = await res.json() as { result?: T; error?: { message?: string } };
  if (body.error) throw new Error(body.error.message || "RPC error");
  return body.result as T;
}

async function pair(identityIndex: number, signingIndex: number) {
  const seedBytes = await seedFromWallet();
  const idEd = solanaEd25519(seedBytes, identityIndex);
  const signEd = signingIndex === identityIndex ? idEd : solanaEd25519(seedBytes, signingIndex);
  const pda = findVaultPda(idEd.publicKey);
  const keys = await keysFor("pq", signingIndex);
  if (signingIndex !== identityIndex) idEd.secretKey.fill(0);
  return { ed: signEd, falconPublic: keys.falconPublicKey, falconSecret: keys.falconSecretKey, pda, identityPublic: idEd.publicKey };
}

async function identity(index: number) {
  return pair(index, index);
}

async function vaultRecord(accountId: string, fallback: number): Promise<SolanaVaultRecord> {
  if (!accountId) return { identityIndex: fallback, signingIndex: fallback };
  const all = (await store.getLocal("solanaVaults")) ?? {};
  return all[accountId] ?? { identityIndex: fallback, signingIndex: fallback };
}

async function saveVaultRecord(accountId: string, rec: SolanaVaultRecord) {
  if (!accountId) throw new Error("no account");
  const all = { ...((await store.getLocal("solanaVaults")) ?? {}), [accountId]: rec };
  await store.setLocal("solanaVaults", all);
}

function symbolFor(mint: string): string {
  if (mint === SOLANA_CLUSTERS["mainnet-beta"].usdc || mint === SOLANA_CLUSTERS.devnet.usdc) return "USDC";
  if (mint === USDT_MINT) return "USDT";
  if (mint === WSOL) return "SOL";
  return mint.slice(0, 4);
}

async function usdcBalance(owner: Uint8Array, usdcMint: string): Promise<SolanaToken[]> {
  const ata = b58encode(associatedTokenAddress(owner, b58decode(usdcMint)));
  const usdc = await rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [ata, { encoding: "base64" }]).catch(() => ({ value: null }));
  if (!usdc.value) return [];
  const raw = Uint8Array.from(atob(usdc.value.data[0]), (ch) => ch.charCodeAt(0));
  if (raw.length < 72) return [];
  const amount = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getBigUint64(64, true);
  if (amount === 0n) return [];
  return [{ mint: usdcMint, amount: amount.toString(), decimals: 6, symbol: "USDC" }];
}

/** Full token list when a getTokenAccountsByOwner RPC is configured. Otherwise USDC only. */
async function tokenBalances(owner: Uint8Array, usdcMint: string): Promise<SolanaToken[]> {
  if ((await cluster()) !== "mainnet-beta" || !configuredSolanaRpc()) return usdcBalance(owner, usdcMint);
  const tokens: SolanaToken[] = [];
  for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    const page = await rpc<{ value: { account: { data: { parsed?: { info?: { mint?: string; tokenAmount?: { amount?: string; decimals?: number } } } } } }[] }>(
      "getTokenAccountsByOwner",
      [b58encode(owner), { programId }, { encoding: "jsonParsed" }],
    );
    for (const row of page.value ?? []) {
      const info = row.account?.data?.parsed?.info;
      const amount = info?.tokenAmount?.amount;
      if (!info?.mint || !amount || amount === "0") continue;
      tokens.push({ mint: info.mint, amount, decimals: info.tokenAmount?.decimals ?? 0, symbol: symbolFor(info.mint) });
    }
  }
  return tokens;
}

async function seedFromWallet(): Promise<Uint8Array> {
  return sessionSeed();
}

export async function solanaOverview(index = 0, accountId = ""): Promise<SolanaOverview> {
  const c = await cluster();
  const meta = SOLANA_CLUSTERS[c];
  const base: SolanaOverview = {
    cluster: c, clusterLabel: meta.label, programId: SOLANA_PROGRAM_ID,
    address: "", exists: false, sol: "0", nonce: "0", tokens: [],
  };
  if (!(await isUnlocked())) return { ...base, error: "locked" };
  try {
    const rec = await vaultRecord(accountId, index);
    const id = await identity(rec.identityIndex);
    id.ed.secretKey.fill(0);
    base.address = b58encode(id.pda.address);
    const info = await rpc<{ value: { lamports: number; data: [string, string] } | null }>("getAccountInfo", [base.address, { encoding: "base64" }]);
    if (info.value) {
      base.exists = true;
      base.sol = String(info.value.lamports);
      const raw = Uint8Array.from(atob(info.value.data[0]), (ch) => ch.charCodeAt(0));
      if (raw.length >= VAULT_LEN) base.nonce = readNonce(raw).toString();
    }
    base.tokens = await tokenBalances(id.pda.address, meta.usdc);
    return base;
  } catch (e) {
    return { ...base, error: e instanceof Error ? e.message : String(e) };
  }
}

export interface SolanaPreview {
  cluster: string;
  address: string;
  nonce: string;
  lines: { label: string; value: string }[];
  signatures: string[];
  feePayer: string;
  simulation?: string;
  relayer?: string;
}

interface SolanaBook {
  accountId: string;
  kind: "send" | "swap";
  symbol: string;
  amount: string;
  received?: string;
  to?: string;
}

interface Held {
  bytes: Uint8Array;
  preview: SolanaPreview;
  book?: SolanaBook;
}

const held = new Map<string, Held>();

async function relayerInfo(): Promise<{ url: string; feePayer: string } | null> {
  const saved = (await store.getSettings()).relayerUrl?.replace(/\/$/, "") ?? "";
  const url = saved || configuredRelayerUrl();
  if (!url) return null;
  const res = await fetch(`${url}/v1/info`);
  if (!res.ok) throw new Error("the relayer did not answer");
  const info = await res.json() as { feePayer?: string; programId?: string };
  if (!info.feePayer || info.programId !== SOLANA_PROGRAM_ID) throw new Error("the relayer is for a different program");
  return { url, feePayer: info.feePayer };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** A token transfer is one vault instruction. Creating the destination account is a different program, so this only spends to an account that already exists. */
function splSpendTx(feePayer: Uint8Array, vault: Uint8Array, source: Uint8Array, dest: Uint8Array, tokenProgram: Uint8Array, blockhash: Uint8Array, data: Uint8Array): Uint8Array {
  const writable = [vault];
  for (const key of [source, dest]) {
    if (!sameBytes(key, feePayer) && !writable.some((have) => sameBytes(have, key))) writable.push(key);
  }
  const readonly = [tokenProgram, b58decode(SOLANA_PROGRAM_ID)].filter((key) => !sameBytes(key, feePayer) && !writable.some((have) => sameBytes(have, key)));
  return compileV1({
    signers: [feePayer],
    writableUnsigned: writable,
    readonlyUnsigned: readonly,
    blockhash,
    instructions: [{ program: b58decode(SOLANA_PROGRAM_ID), accounts: [vault, source, dest, tokenProgram], data }],
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: V1_LOADED_DATA,
  });
}

/** v1, so the Falcon verify gets the compute budget. Legacy's 200k default is not enough. */
function solSpendTx(feePayer: Uint8Array, vault: Uint8Array, dest: Uint8Array, blockhash: Uint8Array, data: Uint8Array): Uint8Array {
  const writable = [vault];
  if (!sameBytes(dest, feePayer) && !sameBytes(dest, vault)) writable.push(dest);
  return compileV1({
    signers: [feePayer],
    writableUnsigned: writable,
    readonlyUnsigned: [b58decode(SYSTEM_PROGRAM), b58decode(SOLANA_PROGRAM_ID)],
    blockhash,
    instructions: [{ program: b58decode(SOLANA_PROGRAM_ID), accounts: [vault, dest, b58decode(SYSTEM_PROGRAM)], data }],
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: V1_LOADED_DATA,
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const n = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function u64(n: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, true);
  return out;
}

async function signBoth(identityIndex: number, signingIndex: number, message: Uint8Array) {
  if (isVaultDomain(message) && message.length < 20) throw new Error("refusing a bare vault domain");
  const id = await pair(identityIndex, signingIndex);
  const edSig = signEd25519(message, id.ed.secretKey);
  id.ed.secretKey.fill(0);
  const falcon = padFalconSignature(falconSign(message, id.falconSecret));
  return { edSig, falcon, pda: id.pda.address, edPublic: id.ed.publicKey, falconPublic: id.falconPublic };
}

export async function prepareSolTransfer(index: number, to: string, sol: string, accountId = "", mint = ""): Promise<SolanaPreview & { holdId: string }> {
  let destText = to.trim();
  if (solDomainLabel(destText)) destText = (await resolveSolDomain(destText)).address;
  let dest: Uint8Array;
  try { dest = b58decode(destText); }
  catch { throw new Error("that is not a Solana address"); }
  if (dest.length !== 32) throw new Error("that is not a Solana address");
  const rec = await vaultRecord(accountId, index);
  const overview = await solanaOverview(rec.identityIndex, accountId);
  if (!overview.exists) throw new Error("this vault is not on chain yet");
  if (destText === overview.address) throw new Error("This is your own vault.");
  const sendingSol = !mint || mint === "SOL";
  const check = await inspectSolanaAddress(destText, sendingSol ? "" : mint);
  if (check.kind === "program") throw new Error("This is a program account. A send here would not reach a wallet.");
  if (check.kind === "mint") throw new Error("This is a token mint, not a wallet. A send here would not reach a wallet.");
  if (check.kind === "token") throw new Error("This is a token account, not a wallet. Paste the owner's address instead.");

  let action: Uint8Array;
  let amountText: string;
  let afterText: string;
  let symbol: string;
  let compile: (feePayer: Uint8Array, blockhash: Uint8Array, data: Uint8Array, vault: Uint8Array) => Uint8Array;
  if (sendingSol) {
    const lamports = parseDecimal(sol, 9);
    if (lamports == null) throw new Error(sol.trim() ? "Use at most 9 decimal places." : "enter an amount");
    if (lamports <= 0n) throw new Error("enter an amount");
    const balance = BigInt(overview.sol || "0");
    if (lamports > spendableLamports(balance)) throw new Error("Not enough SOL. Max leaves a reserve in the vault for rent.");
    if (check.kind === "empty" && lamports < ACCOUNT_RENT_LAMPORTS) {
      throw new Error("This amount is too small to create a new account. Send at least 0.00033 SOL, or pick an address that already exists.");
    }
    action = solTransferAction(dest, lamports);
    amountText = `${formatToken(lamports, 9)} SOL`;
    afterText = `${formatToken(balance - lamports, 9)} SOL`;
    symbol = "SOL";
    compile = (feePayer, blockhash, data, vault) => solSpendTx(feePayer, vault, dest, blockhash, data);
  } else {
    const token = overview.tokens.find((row) => row.mint === mint);
    if (!token) throw new Error("This vault does not hold that token.");
    const raw = parseDecimal(sol, token.decimals);
    if (raw == null) throw new Error(sol.trim() ? `Use at most ${token.decimals} decimal places.` : "enter an amount");
    if (raw <= 0n) throw new Error("enter an amount");
    if (raw > BigInt(token.amount)) throw new Error(`Not enough ${token.symbol} for this send.`);
    if (check.tokenAccount !== "exists" || !check.tokenProgram) {
      throw new Error(`This address has no ${token.symbol} account. Opening one costs about 0.000754 SOL of rent, and this wallet cannot open it yet.`);
    }
    const program = b58decode(check.tokenProgram);
    const source = associatedTokenAddress(b58decode(overview.address), b58decode(mint), program);
    const destAta = associatedTokenAddress(dest, b58decode(mint), program);
    action = splTransferAction(program, source, destAta, raw);
    amountText = `${formatToken(raw, token.decimals)} ${token.symbol}`;
    afterText = `${formatToken(BigInt(token.amount) - raw, token.decimals)} ${token.symbol}`;
    symbol = token.symbol;
    compile = (feePayer, blockhash, data, vault) => splSpendTx(feePayer, vault, source, destAta, program, blockhash, data);
  }

  const nonce = BigInt(overview.nonce);
  const message = spendMessage(b58decode(overview.address), 1, nonce, 0n, action);
  const signed = await signBoth(rec.identityIndex, rec.signingIndex, message);
  const data = concatBytes(
    Uint8Array.of(1), u64(nonce), u64(0n), signed.edSig, signed.falcon, action,
  );
  if (signed.falcon.length !== FALCON_SIG) throw new Error("bad falcon signature");
  const blockhash = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const info = await relayerInfo();
  const feePayer = info ? b58decode(info.feePayer) : signed.edPublic;
  const bytes = compile(feePayer, b58decode(blockhash.value.blockhash), data, signed.pda);
  const sim = await rpc<{ value: { err: unknown; logs?: string[] } }>("simulateTransaction", [
    bytesToBase64(bytes),
    { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true },
  ]).catch((e: Error) => ({ value: { err: e.message, logs: [] as string[] } }));
  const lines = describeAction(action).filter((line) => line.label !== "From");
  for (const line of lines) {
    if (line.label === "To") line.value = destText;
    if (line.label === "Amount") line.value = amountText;
  }
  lines.push(
    { label: "Network fee", value: "Paid by the relayer" },
    { label: "Total", value: amountText },
    { label: "Balance after", value: afterText },
  );
  const preview: SolanaPreview = {
    cluster: overview.clusterLabel,
    address: overview.address,
    nonce: overview.nonce,
    lines,
    signatures: ["Ed25519", "Falcon-512"],
    feePayer: info ? "Relayer submits this" : "No relayer set, so this cannot be sent",
    simulation: sim.value.err ? `Simulation: ${JSON.stringify(sim.value.err)}` : "Simulation succeeded",
    relayer: info?.url,
  };
  if (sim.value.err || !info) return { ...preview, holdId: "" };
  const holdId = crypto.randomUUID();
  held.set(holdId, {
    bytes,
    preview,
    book: { accountId, kind: "send", symbol, amount: amountText, to: destText },
  });
  return { ...preview, holdId };
}

export async function sendHeld(holdId: string): Promise<string> {
  const item = held.get(holdId);
  if (!item) throw new Error("review this again");
  held.delete(holdId);
  const info = await relayerInfo();
  if (!info) throw new Error("no relayer");
  const res = await fetch(`${info.url}/v1/relay`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ transaction: bytesToBase64(item.bytes) }),
  });
  const body = await res.json() as { signature?: string; error?: string };
  if (!res.ok || !body.signature) throw new Error(body.error || "the relayer refused the transaction");
  if (item.book) {
    await rememberSolanaActivity({
      ...item.book,
      signature: body.signature,
      at: Date.now(),
      status: "pending",
    }).catch(() => {});
  }
  return body.signature;
}

export function dropHeld(holdId: string) {
  held.delete(holdId);
}

function accountBytes(data: [string, string] | undefined): Uint8Array {
  if (!data) return new Uint8Array();
  return Uint8Array.from(atob(data[0]), (ch) => ch.charCodeAt(0));
}

/** What sits at an address: an empty account, a wallet, a mint, a program, or a token account. */
export async function inspectSolanaAddress(address: string, mint = ""): Promise<RecipientCheck> {
  let dest: Uint8Array;
  try { dest = b58decode(address); }
  catch { throw new Error("that is not a Solana address"); }
  if (dest.length !== 32) throw new Error("that is not a Solana address");
  let info: { value: { executable?: boolean; owner?: string; data?: [string, string] } | null };
  try {
    info = await rpc("getAccountInfo", [address, { encoding: "base64" }]);
  } catch {
    throw new Error("Could not check this address. Try again.");
  }
  const data = accountBytes(info.value?.data);
  const owner = info.value?.owner ?? "";
  const check: RecipientCheck = {
    address,
    exists: !!info.value,
    executable: !!info.value?.executable,
    owner,
    kind: accountKind(info.value ? { executable: !!info.value.executable, owner, dataLength: data.length } : null),
    offCurve: isOffCurve(address),
  };
  if (!mint || mint === "SOL") return check;
  let mintInfo: { value: { owner?: string } | null };
  try {
    mintInfo = await rpc("getAccountInfo", [mint, { encoding: "base64" }]);
  } catch {
    throw new Error("Could not check this address. Try again.");
  }
  const program = mintInfo.value?.owner ?? "";
  if (program !== TOKEN_PROGRAM && program !== TOKEN_2022_PROGRAM) {
    check.tokenAccount = "missing";
    return check;
  }
  check.tokenProgram = program;
  const ata = b58encode(associatedTokenAddress(dest, b58decode(mint), b58decode(program)));
  let ataInfo: { value: { owner?: string } | null };
  try {
    ataInfo = await rpc("getAccountInfo", [ata, { encoding: "base64" }]);
  } catch {
    throw new Error("Could not check this address. Try again.");
  }
  check.tokenAccount = ataInfo.value && ataInfo.value.owner === program ? "exists" : "missing";
  return check;
}

/** Registry owner of a .sol name. The review shows that address before anything is signed. */
export async function resolveSolDomain(name: string): Promise<{ address: string; domain: string }> {
  const label = solDomainLabel(name.endsWith(".sol") ? name : `${name}.sol`);
  if (!label) throw new Error("Only a name like name.sol can be resolved here. Paste the address for anything else.");
  const account = snsNameAccount(label);
  let info: { value: { data?: [string, string] } | null };
  try {
    info = await rpc("getAccountInfo", [account, { encoding: "base64" }]);
  } catch {
    throw new Error("Could not look up that name. Try again.");
  }
  const owner = info.value ? registryOwner(accountBytes(info.value.data)) : null;
  if (!owner) throw new Error("No .sol name is registered for that.");
  return { address: owner, domain: `${label}.sol` };
}

/** SOL and token prices in dollars. A failed read hides the dollar line; it does not block a send. */
export async function solanaPrices(mints: string[]): Promise<Record<string, number>> {
  const ids = mints.filter((mint) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)).slice(0, 8);
  if (!ids.length) return {};
  const res = await fetch(`https://lite-api.jup.ag/price/v3?ids=${encodeURIComponent(ids.join(","))}`);
  if (!res.ok) throw new Error("could not load prices");
  const body = await res.json() as Record<string, { usdPrice?: number }>;
  const out: Record<string, number> = {};
  for (const mint of ids) {
    const price = body[mint]?.usdPrice;
    if (typeof price === "number" && Number.isFinite(price) && price > 0) out[mint] = price;
  }
  return out;
}

async function clusterRpc<T>(method: string, params: unknown[]): Promise<T> {
  const url = SOLANA_CLUSTERS[await cluster()].rpc;
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    cache: "no-store",
  });
  const body = await res.json() as { result?: T; error?: { message?: string } };
  if (body.error) throw new Error(body.error.message || "RPC error");
  return body.result as T;
}

export async function signatureStatus(signature: string): Promise<{ status: "pending" | "confirmed" | "failed" }> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)) throw new Error("that is not a signature");
  const res = await clusterRpc<{ value: ({ err: unknown; confirmationStatus?: string } | null)[] }>("getSignatureStatuses", [signature ? [signature] : [], { searchTransactionHistory: true }]);
  const row = res.value?.[0];
  if (!row) return { status: "pending" };
  if (row.err) return { status: "failed" };
  if (row.confirmationStatus === "confirmed" || row.confirmationStatus === "finalized") return { status: "confirmed" };
  return { status: "pending" };
}

async function rememberSolanaActivity(item: SolanaActivity) {
  const list = (await store.getLocal("solanaActivity")) ?? [];
  const next = [...list.filter((row) => row.signature !== item.signature), item].slice(-20);
  await store.setLocal("solanaActivity", next);
  if (item.kind !== "send" || !item.to) return;
  const recents = (await store.getLocal("solanaRecents")) ?? [];
  const kept = recents.filter((row) => !(row.accountId === item.accountId && row.address === item.to));
  kept.push({ accountId: item.accountId, address: item.to, at: item.at });
  await store.setLocal("solanaRecents", kept.slice(-8));
}

export async function listSolanaRecents(accountId: string): Promise<{ address: string; at: number }[]> {
  return ((await store.getLocal("solanaRecents")) ?? [])
    .filter((row) => row.accountId === accountId)
    .slice()
    .reverse();
}

/** Recent sends and swaps, with pending ones asked of the public RPC. */
export async function listSolanaActivity(accountId: string): Promise<SolanaActivity[]> {
  const all = (await store.getLocal("solanaActivity")) ?? [];
  const mine = all.filter((row) => row.accountId === accountId);
  const pending = mine.filter((row) => row.status === "pending");
  if (pending.length) {
    try {
      const res = await clusterRpc<{ value: ({ err: unknown; confirmationStatus?: string } | null)[] }>(
        "getSignatureStatuses",
        [pending.map((row) => row.signature), { searchTransactionHistory: true }],
      );
      let changed = false;
      pending.forEach((row, i) => {
        const hit = res.value?.[i];
        if (!hit) return;
        const status = hit.err ? "failed" : hit.confirmationStatus === "confirmed" || hit.confirmationStatus === "finalized" ? "confirmed" : "pending";
        if (status !== row.status) { row.status = status; changed = true; }
      });
      if (changed) await store.setLocal("solanaActivity", all);
    } catch { /* leave the rows pending; the home can ask again */ }
  }
  return mine.slice().reverse();
}

export async function createVault(index: number): Promise<SolanaPreview & { holdId: string }> {
  const id = await identity(index);
  const program = b58decode(SOLANA_PROGRAM_ID);
  const lamports = BigInt(VAULT_RENT);
  const message = initMessage(program, id.ed.publicKey, id.falconPublic, 0n, lamports);
  const edSig = signEd25519(message, id.ed.secretKey);
  id.ed.secretKey.fill(0);
  const data = concatBytes(Uint8Array.of(0), id.ed.publicKey, id.falconPublic, u64(0n), u64(lamports), edSig);
  const info = await relayerInfo();
  const preview: SolanaPreview = {
    cluster: SOLANA_CLUSTERS[await cluster()].label,
    address: b58encode(id.pda.address),
    nonce: "0",
    lines: [
      { label: "Action", value: "Create the hybrid vault" },
      { label: "Rent", value: `${VAULT_RENT / 1e9} SOL, paid by the relayer` },
      { label: "Signatures", value: "Ed25519 now. Falcon is required on the first spend." },
    ],
    signatures: ["Ed25519"],
    feePayer: info ? "Relayer submits this and covers the rent" : "No relayer set, so this cannot be sent",
    relayer: info?.url,
  };
  if (!info) {
    preview.simulation = "No relayer set, so this cannot be sent";
    return { ...preview, holdId: "" };
  }
  const blockhash = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const feePayer = b58decode(info.feePayer);
  const system = b58decode(SYSTEM_PROGRAM);
  const bytes = compileV1({
    signers: [feePayer],
    writableUnsigned: [id.pda.address],
    readonlyUnsigned: [system, program],
    blockhash: b58decode(blockhash.value.blockhash),
    instructions: [{ program, accounts: [feePayer, id.pda.address, system], data }],
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: V1_LOADED_DATA,
  });
  return finishHold(preview, bytes, info);
}

/** A dapp message. Vault-domain bytes are refused so this cannot become a spend. */
export async function signSolanaMessage(index: number, message: Uint8Array, accountId = ""): Promise<Uint8Array> {
  if (isVaultDomain(message)) throw new Error("this message is a vault authorization, so it is not signed here");
  const rec = await vaultRecord(accountId, index);
  const id = await pair(rec.identityIndex, rec.signingIndex);
  const sig = signEd25519(message, id.ed.secretKey);
  id.ed.secretKey.fill(0);
  return sig;
}

export async function suggestedChain(): Promise<"solana" | "starknet" | null> {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const raw = tabs[0]?.url;
    if (!raw) return null;
    const origin = new URL(raw).origin;
    const map = (await store.getLocal("dappChains")) ?? {};
    return map[origin] ?? null;
  } catch {
    return null;
  }
}

export async function rememberChain(origin: string, chain: "solana" | "starknet") {
  const map = { ...((await store.getLocal("dappChains")) ?? {}), [origin]: chain };
  await store.setLocal("dappChains", map);
}

interface JupiterQuoteBody {
  inAmount: string;
  outAmount: string;
  inputMint: string;
  outputMint: string;
  otherAmountThreshold?: string;
  priceImpactPct?: string;
  routePlan?: { swapInfo?: { label?: string } }[];
  platformFee?: { amount?: string; feeBps?: number };
}

interface MintAccountInfo {
  value: {
    owner?: string;
    data?: { parsed?: { info?: { decimals?: number } } } | [string, string];
  } | null;
}

function mintDecimals(data: MintAccountInfo["value"], fallback?: number): number | undefined {
  const parsed = data?.data && !Array.isArray(data.data) ? data.data.parsed?.info?.decimals : undefined;
  if (typeof parsed === "number") return parsed;
  if (typeof fallback === "number") return fallback;
  if (data?.data && Array.isArray(data.data)) {
    const raw = Uint8Array.from(atob(data.data[0]), (ch) => ch.charCodeAt(0));
    if (raw.length > 44) return raw[44];
  }
  return undefined;
}

/** Mint owner plus whether the fee wallet's ATA for that mint is already on chain. A failed read skips the fee. */
async function feeAccountState(feeWallet: string, mint: string): Promise<{ tokenProgram: string; ataExists: boolean; decimals?: number }> {
  try {
    const mintInfo = await rpc<MintAccountInfo>("getAccountInfo", [mint, { encoding: "jsonParsed" }]);
    const tokenProgram = mintInfo.value?.owner ?? "";
    const known = feeMintDisplay(mint);
    const decimals = mintDecimals(mintInfo.value, known?.decimals);
    if (tokenProgram !== TOKEN_PROGRAM && tokenProgram !== TOKEN_2022_PROGRAM) {
      return { tokenProgram, ataExists: false, decimals };
    }
    const account = swapFeeAccount(feeWallet, mint, tokenProgram);
    const ata = await rpc<{ value: { owner?: string } | null }>("getAccountInfo", [account, { encoding: "base64" }]);
    return { tokenProgram, ataExists: !!ata.value && ata.value.owner === tokenProgram, decimals };
  } catch {
    return { tokenProgram: "", ataExists: false };
  }
}

async function fetchJupiterQuote(url: string): Promise<JupiterQuoteBody> {
  const res = await fetch(url);
  if (!res.ok) throw new Error("Jupiter did not return a quote");
  return await res.json() as JupiterQuoteBody;
}

export async function jupiterQuote(inputMint: string, outputMint: string, amount: string, chargeFee = true, slippageBps = 50) {
  const c = await cluster();
  const base = SOLANA_CLUSTERS[c].jupiter;
  if (!base) throw new Error("Jupiter quotes run on Solana mainnet");
  const feeWallet = chargeFee ? configuredSwapFeeWallet() : "";
  const picked = feeWallet ? feeMintForSwap(inputMint, outputMint) : null;
  const looked = picked && feeWallet ? await feeAccountState(feeWallet, picked.mint) : null;
  const charge = picked && looked && feeWallet
    ? feeCharge({ inputMint, outputMint, feeWallet, tokenProgram: looked.tokenProgram, ataExists: looked.ataExists })
    : null;
  const display = charge ? feeMintDisplay(charge.mint, looked?.decimals) : null;
  const useFee = !!(charge && display);
  const slip = slippageBpsOf(slippageBps);
  const path = jupiterQuotePath(inputMint, outputMint, amount, useFee ? SWAP_FEE_BPS : null, useFee ? charge?.instructionVersion : null, slip);
  let quote: JupiterQuoteBody;
  try {
    quote = await fetchJupiterQuote(`${base}${path}`);
  } catch (error) {
    if (!useFee) throw error;
    quote = await fetchJupiterQuote(`${base}${jupiterQuotePath(inputMint, outputMint, amount, null, null, slip)}`);
    return { ...quote, aetherFee: null };
  }
  if (!useFee || !charge || !display || !picked) return { ...quote, aetherFee: null };
  const basis = picked.side === "input" ? quote.inAmount : quote.outAmount;
  const reported = picked.side === "output" ? quote.platformFee?.amount : undefined;
  return {
    ...quote,
    aetherFee: {
      bps: SWAP_FEE_BPS,
      amount: swapFeeRaw(basis, reported, SWAP_FEE_BPS, picked.side),
      mint: picked.mint,
      account: charge.account,
      symbol: display.symbol,
      decimals: display.decimals,
      side: picked.side,
    },
  };
}

function feeMadeRouteUnusable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /8 instructions|32 accounts|1232-byte|another account to sign|no swap instruction|did not return a route|bad swap action/.test(message);
}

const RENT_SYSVAR = "SysvarRent111111111111111111111111111111111";

async function accountSnapshot(address: string): Promise<{ exists: boolean; lamports: bigint; amount: bigint }> {
  const info = await rpc<{ value: { lamports: number; owner?: string; data: [string, string] } | null }>("getAccountInfo", [address, { encoding: "base64" }]).catch(() => ({ value: null }));
  if (!info.value) return { exists: false, lamports: 0n, amount: 0n };
  const raw = Uint8Array.from(atob(info.value.data[0]), (ch) => ch.charCodeAt(0));
  const amount = raw.length >= 72 ? new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getBigUint64(64, true) : 0n;
  return { exists: true, lamports: BigInt(info.value.lamports), amount };
}

async function tokenAccountRent(): Promise<bigint> {
  const info = await rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [RENT_SYSVAR, { encoding: "base64" }]);
  if (!info.value) throw new Error("could not read rent");
  const raw = Uint8Array.from(atob(info.value.data[0]), (ch) => ch.charCodeAt(0));
  return rentExemptLamports(raw, TOKEN_ACCOUNT_SIZE);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** SOL on the signing key, and token accounts it owns that hold no tokens. */
async function signerLeftover(user: Uint8Array): Promise<{ lamports: bigint; empty: CloseToken[] }> {
  const info = await rpc<{ value: { lamports: number } | null }>("getAccountInfo", [b58encode(user), { encoding: "base64" }]).catch(() => ({ value: null }));
  const lamports = BigInt(info.value?.lamports ?? 0);
  let rows: CloseToken[] = [];
  try {
    rows = await tokenAccountsForClose(user);
  } catch {
    rows = [];
    for (const mint of [SOLANA_CLUSTERS["mainnet-beta"].usdc, WSOL]) {
      const address = associatedTokenAddress(user, b58decode(mint));
      const row = await rpc<{ value: { owner?: string; data: [string, string] } | null }>("getAccountInfo", [b58encode(address), { encoding: "base64" }]).catch(() => ({ value: null }));
      if (!row.value) continue;
      if (row.value.owner !== TOKEN_PROGRAM && row.value.owner !== TOKEN_2022_PROGRAM) continue;
      const raw = Uint8Array.from(atob(row.value.data[0]), (ch) => ch.charCodeAt(0));
      if (raw.length < 72) continue;
      rows.push({
        address,
        program: b58decode(row.value.owner),
        amount: new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getBigUint64(64, true),
      });
    }
  }
  return { lamports, empty: rows.filter((row) => row.amount === 0n) };
}

let sweepTask: Promise<{ swept: boolean }> | null = null;

/**
 * Return SOL and empty token accounts sitting on this vault's signing key.
 * The relayer pays the fee. A refusal is ignored so an older relayer does not
 * block the home screen or a swap. The next swap still closes those accounts.
 */
export function recoverSignerLeftover(index = 0, accountId = ""): Promise<{ swept: boolean }> {
  if (sweepTask) return sweepTask;
  sweepTask = sweepSigner(index, accountId).finally(() => { sweepTask = null; });
  return sweepTask;
}

async function sweepSigner(index: number, accountId: string): Promise<{ swept: boolean }> {
  try {
    if (!(await isUnlocked())) return { swept: false };
    const rec = await vaultRecord(accountId, index);
    const overview = await solanaOverview(rec.identityIndex, accountId);
    if (!overview.exists) return { swept: false };
    const info = await relayerInfo().catch(() => null);
    if (!info) return { swept: false };
    const keys = await pair(rec.identityIndex, rec.signingIndex);
    try {
      const leftover = await signerLeftover(keys.ed.publicKey);
      if (leftover.lamports === 0n && leftover.empty.length === 0) return { swept: false };
      const blockhash = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
      const bytes = compileSignerSweep({
        feePayer: b58decode(info.feePayer),
        user: keys.ed.publicKey,
        vault: b58decode(overview.address),
        blockhash: b58decode(blockhash.value.blockhash),
        lamports: leftover.lamports,
        emptyAtas: leftover.empty.map((row) => ({ address: row.address, program: row.program })),
      });
      const sigs = bytes[1];
      bytes.set(signEd25519(bytes.subarray(0, bytes.length - sigs * 64), keys.ed.secretKey), bytes.length - sigs * 64 + 64);
      if (await simulate(bytes)) return { swept: false };
      const res = await fetch(`${info.url}/v1/relay`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ transaction: bytesToBase64(bytes) }),
      });
      if (!res.ok) return { swept: false };
      for (let i = 0; i < 10; i++) {
        const now = await signerLeftover(keys.ed.publicKey);
        if (now.lamports === 0n && now.empty.length === 0) return { swept: true };
        await sleep(800);
      }
      return { swept: true };
    } finally {
      keys.ed.secretKey.fill(0);
    }
  } catch {
    return { swept: false };
  }
}

export async function prepareSolSwap(index: number, accountId: string, sol: string, slippageBps = 50, given?: unknown): Promise<SolanaPreview & { holdId: string }> {
  const c = await cluster();
  const meta = SOLANA_CLUSTERS[c];
  if (!meta.jupiter) throw new Error("Swaps run on Solana mainnet");
  const slip = slippageBpsOf(slippageBps);
  const lamports = parseDecimal(sol, 9);
  if (lamports == null) throw new Error(sol.trim() ? "Use at most 9 decimal places." : "enter an amount");
  if (lamports <= 0n) throw new Error("enter an amount");
  const rec = await vaultRecord(accountId, index);
  const overview = await solanaOverview(rec.identityIndex, accountId);
  if (!overview.exists) throw new Error("this vault is not on chain yet");
  if (lamports > spendableLamports(BigInt(overview.sol || "0"))) throw new Error("Not enough SOL. Max leaves a reserve in the vault for rent.");
  const compile = async (quote: Awaited<ReturnType<typeof jupiterQuote>>) => {
    const { aetherFee, ...quoteResponse } = quote;
    const keys = await pair(rec.identityIndex, rec.signingIndex);
    try {
      const vault = b58decode(overview.address);
      const outputMint = b58decode(meta.usdc);
      const destination = associatedTokenAddress(vault, outputMint);
      const ixBody: Record<string, unknown> = {
        quoteResponse,
        userPublicKey: b58encode(keys.ed.publicKey),
        destinationTokenAccount: b58encode(destination),
        wrapAndUnwrapSol: true,
        dynamicComputeUnitLimit: false,
        skipUserAccountsRpcCalls: true,
      };
      if (aetherFee) ixBody.feeAccount = aetherFee.account;
      const ixRes = await fetch(`${meta.jupiter}/swap/v1/swap-instructions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(ixBody),
      });
      if (!ixRes.ok) throw new Error("Jupiter did not return a route");
      const route = await ixRes.json() as JupiterSwapInstructions;
      const inner = innerSwapInstructions(route);
      const user = keys.ed.publicKey;
      const userAta = associatedTokenAddress(user, outputMint);
      const wsolAta = associatedTokenAddress(user, b58decode(WSOL));
      const [rent, vaultRow, userRow, wsolRow, signerRow] = await Promise.all([
        tokenAccountRent(),
        accountSnapshot(b58encode(destination)),
        accountSnapshot(b58encode(userAta)),
        accountSnapshot(b58encode(wsolAta)),
        accountSnapshot(b58encode(user)),
      ]);
      const userAtaKey = b58encode(userAta);
      const wsolKey = b58encode(wsolAta);
      const mentioned = inner.some((ix) => ix.accounts.some((account) => account.pubkey === userAtaKey));
      const wsolMentioned = inner.some((ix) => ix.accounts.some((account) => account.pubkey === wsolKey));
      const plan = swapWithdrawLamports({
        input: lamports,
        rent,
        vaultAtaExists: vaultRow.exists,
        userAtaExists: userRow.exists || !mentioned,
        wsolAtaExists: wsolRow.exists || !wsolMentioned,
      });
      const closeUserAta = userRow.amount === 0n && (userRow.exists || mentioned);
      const nonce = BigInt(overview.nonce);
      const action = solTransferAction(user, plan.withdraw);
      const message = spendMessage(vault, 1, nonce, 0n, action);
      if (isVaultDomain(message) && message.length < 20) throw new Error("refusing a bare vault domain");
      const edSig = signEd25519(message, keys.ed.secretKey);
      const falcon = padFalconSignature(falconSign(message, keys.falconSecret));
      if (falcon.length !== FALCON_SIG) throw new Error("bad falcon signature");
      const data = concatBytes(Uint8Array.of(1), u64(nonce), u64(0n), edSig, falcon, action);
      const info = await relayerInfo();
      const blockhash = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
      const feePayer = info ? b58decode(info.feePayer) : keys.ed.publicKey;
      const bytes = compileSplitSwap({
        feePayer, user, vault, blockhash: b58decode(blockhash.value.blockhash),
        withdrawData: data, outputMint, inner,
        closeUserAta,
        sweepLamports: info ? signerRow.lamports : 0n,
      });
      const sigs = bytes[1];
      const messageLen = bytes.length - sigs * 64;
      const slot = info ? 1 : 0;
      bytes.set(signEd25519(bytes.subarray(0, messageLen), keys.ed.secretKey), messageLen + slot * 64);
      const impact = Number(quote.priceImpactPct);
      const after = BigInt(overview.sol || "0") - plan.net;
      const lines = swapPreviewLines(
        { symbol: "SOL", amount: plan.net.toString(), decimals: 9, mint: WSOL },
        { symbol: "USDC", amount: quote.otherAmountThreshold ?? quote.outAmount, decimals: 6, mint: meta.usdc },
        inner.length,
        aetherFee ? { amount: aetherFee.amount, decimals: aetherFee.decimals, symbol: aetherFee.symbol } : undefined,
      );
      const receive = lines.find((line) => line.label === "You receive");
      if (receive) receive.value = `${formatAmount(quote.outAmount, 6)} USDC`;
      const receiveAt = lines.findIndex((line) => line.label === "You receive");
      if (receiveAt >= 0) {
        lines.splice(receiveAt + 1, 0, {
          label: "Minimum received",
          value: `${formatAmount(quote.otherAmountThreshold ?? quote.outAmount, 6)} USDC`,
        });
      }
      const venue = routeLabel(quote.routePlan);
      const preview: SolanaPreview = {
        cluster: meta.label,
        address: overview.address,
        nonce: overview.nonce,
        lines: [
          ...lines,
          { label: "Price impact", value: formatImpact(impact) },
          { label: "Venue", value: venue },
          { label: "Network fee", value: "Paid by the relayer" },
          { label: "Slippage", value: `${(slip / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%` },
          { label: "Balance after", value: `${formatToken(after < 0n ? 0n : after, 9)} SOL` },
        ],
        signatures: ["Ed25519", "Falcon-512"],
        feePayer: info ? "Relayer submits this" : "No relayer set, so this cannot be sent",
        relayer: info?.url,
      };
      const activity = swapActivityText(formatToken(plan.net, 9), formatAmount(quote.outAmount, 6));
      return finishHold(preview, bytes, info, {
        accountId,
        kind: "swap",
        symbol: "SOL",
        amount: activity.amount,
        received: activity.received,
      });
    } finally {
      keys.ed.secretKey.fill(0);
    }
  };
  await recoverSignerLeftover(index, accountId);
  const offered = quoteMatchesSpend(given as { inAmount?: string; inputMint?: string; outputMint?: string; outAmount?: string; at?: number }, lamports, WSOL, meta.usdc)
    ? stripQuoteClock(given)
    : null;
  const quote = offered ?? await jupiterQuote(WSOL, meta.usdc, lamports.toString(), true, slip);
  try {
    return await compile(quote);
  } catch (error) {
    if (!quote.aetherFee || !feeMadeRouteUnusable(error)) throw error;
    return compile(await jupiterQuote(WSOL, meta.usdc, lamports.toString(), false, slip));
  }
}

/** Drop the screen's clock so Jupiter sees the quote it issued. */
function stripQuoteClock(given: unknown): Awaited<ReturnType<typeof jupiterQuote>> {
  const row = { ...(given as Record<string, unknown>) };
  delete row.at;
  return row as Awaited<ReturnType<typeof jupiterQuote>>;
}

async function finishHold(preview: SolanaPreview, bytes: Uint8Array, info: { url: string } | null, book?: SolanaBook): Promise<SolanaPreview & { holdId: string }> {
  const err = await simulate(bytes);
  preview.simulation = err ? `Simulation: ${typeof err === "string" ? err : JSON.stringify(err)}` : "Simulation succeeded";
  if (err || !info) return { ...preview, holdId: "" };
  const holdId = crypto.randomUUID();
  held.set(holdId, { bytes, preview, book });
  return { ...preview, holdId };
}

async function simulate(bytes: Uint8Array): Promise<unknown> {
  const sim = await rpc<{ value: { err: unknown } }>("simulateTransaction", [
    bytesToBase64(bytes),
    { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true },
  ]).catch((e: Error) => ({ value: { err: e.message } }));
  return sim.value.err;
}

interface CloseToken { address: Uint8Array; program: Uint8Array; amount: bigint }

/** Every token account the vault still owns, including empty ones, so close can reclaim their rent. */
async function tokenAccountsForClose(owner: Uint8Array): Promise<CloseToken[]> {
  const c = await cluster();
  const meta = SOLANA_CLUSTERS[c];
  if (c === "mainnet-beta" && configuredSolanaRpc()) {
    const out: CloseToken[] = [];
    for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
      const page = await rpc<{ value: { pubkey: string; account: { data: { parsed?: { info?: { tokenAmount?: { amount?: string } } } } } }[] }>(
        "getTokenAccountsByOwner",
        [b58encode(owner), { programId }, { encoding: "jsonParsed" }],
      );
      for (const row of page.value ?? []) {
        out.push({
          address: b58decode(row.pubkey),
          program: b58decode(programId),
          amount: BigInt(row.account?.data?.parsed?.info?.tokenAmount?.amount ?? "0"),
        });
      }
    }
    return out;
  }
  const ata = associatedTokenAddress(owner, b58decode(meta.usdc));
  const usdc = await rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [b58encode(ata), { encoding: "base64" }]).catch(() => ({ value: null }));
  if (!usdc.value) return [];
  const raw = Uint8Array.from(atob(usdc.value.data[0]), (ch) => ch.charCodeAt(0));
  if (raw.length < 72) return [];
  const amount = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getBigUint64(64, true);
  return [{ address: ata, program: b58decode(TOKEN_PROGRAM), amount }];
}

function sameKey(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function closeTx(
  feePayer: Uint8Array,
  vault: Uint8Array,
  rentPayer: Uint8Array,
  tokens: CloseToken[],
  data: Uint8Array,
  blockhash: Uint8Array,
): Uint8Array {
  const writable = [vault, ...tokens.map((row) => row.address)];
  if (!sameKey(rentPayer, feePayer)) writable.splice(1, 0, rentPayer);
  const programs: Uint8Array[] = [];
  for (const row of tokens) {
    if (!programs.some((program) => sameKey(program, row.program))) programs.push(row.program);
  }
  const accounts = [vault, rentPayer];
  for (const row of tokens) accounts.push(row.program, row.address);
  return compileFitting({
    signers: [feePayer],
    writableUnsigned: writable,
    readonlyUnsigned: [b58decode(SOLANA_PROGRAM_ID), ...programs],
    blockhash,
    instructions: [{ program: b58decode(SOLANA_PROGRAM_ID), accounts, data }],
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: V1_LOADED_DATA,
  });
}

function vaultOnlyTx(feePayer: Uint8Array, vault: Uint8Array, data: Uint8Array, blockhash: Uint8Array): Uint8Array {
  const program = b58decode(SOLANA_PROGRAM_ID);
  return compileFitting({
    signers: [feePayer],
    writableUnsigned: [vault],
    readonlyUnsigned: [program],
    blockhash,
    instructions: [{ program, accounts: [vault], data }],
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: V1_LOADED_DATA,
  });
}

export interface SolanaKeyState {
  address: string;
  identityIndex: number;
  signingIndex: number;
  recoveryIndex: number | null;
  pending: { role: "rotate" | "recover"; index: number; hash: string } | null;
  nextIndex: number;
}

export async function solanaKeyState(accountId: string, fallback: number): Promise<SolanaKeyState> {
  const rec = await vaultRecord(accountId, fallback);
  const id = await identity(rec.identityIndex);
  id.ed.secretKey.fill(0);
  const used = new Set([rec.signingIndex, rec.identityIndex]);
  if (rec.recoveryIndex != null) used.add(rec.recoveryIndex);
  if (rec.pending) used.add(rec.pending.index);
  let nextIndex = rec.signingIndex + 1;
  while (used.has(nextIndex)) nextIndex++;
  return {
    address: b58encode(id.pda.address),
    identityIndex: rec.identityIndex,
    signingIndex: rec.signingIndex,
    recoveryIndex: rec.recoveryIndex ?? null,
    pending: rec.pending ?? null,
    nextIndex,
  };
}

export async function prepareSolanaKey(
  accountId: string,
  fallback: number,
  step: { kind: "stage"; role: "rotate" | "recover"; index: number } | { kind: "rotate" } | { kind: "setRecovery"; delaySlots: number } | { kind: "startRecovery" } | { kind: "finishRecovery" } | { kind: "cancelRecovery" } | { kind: "close" },
): Promise<SolanaPreview & { holdId: string; hash?: string; index?: number }> {
  const rec = await vaultRecord(accountId, fallback);
  const overview = await solanaOverview(rec.identityIndex, accountId);
  if (!overview.exists) throw new Error("this vault is not on chain yet");
  const meta = SOLANA_CLUSTERS[await cluster()];
  const vault = b58decode(overview.address);
  const info = await relayerInfo();
  const blockhash = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const hashBytes = b58decode(blockhash.value.blockhash);
  const unsignedPayer = await (async () => {
    if (info) return b58decode(info.feePayer);
    const tmp = await pair(rec.identityIndex, rec.signingIndex);
    const pub = tmp.ed.publicKey;
    tmp.ed.secretKey.fill(0);
    return pub;
  })();

  if (step.kind === "stage") {
    if (step.index === rec.signingIndex) throw new Error("pick a different key");
    const current = await pair(rec.identityIndex, rec.signingIndex);
    const next = await pair(rec.identityIndex, step.index);
    const message = stageMessage(vault, current.ed.publicKey, next.ed.publicKey, next.falconPublic);
    const edSig = signEd25519(message, current.ed.secretKey);
    current.ed.secretKey.fill(0);
    next.ed.secretKey.fill(0);
    const data = stageInstruction(next.ed.publicKey, next.falconPublic, edSig);
    const hash = b58encode(pendingHash(next.ed.publicKey, next.falconPublic));
    const bytes = vaultOnlyTx(unsignedPayer, vault, data, hashBytes);
    const preview = keyPreview(meta.label, overview, [
      { label: "Action", value: step.role === "rotate" ? "Stage a new signing key" : "Stage a recovery key" },
      { label: "Key", value: `${rec.signingIndex} → ${step.index}` },
    ], ["Ed25519"], info?.url);
    const heldPreview = await finishHold(preview, bytes, info);
    return { ...heldPreview, hash, index: step.index };
  }

  if (step.kind === "close") {
    const infoAccount = await rpc<{ value: { lamports: number; data: [string, string] } | null }>("getAccountInfo", [overview.address, { encoding: "base64" }]);
    if (!infoAccount.value) throw new Error("this vault is not on chain yet");
    const raw = Uint8Array.from(atob(infoAccount.value.data[0]), (ch) => ch.charCodeAt(0));
    const rentPayer = readRentPayer(raw);
    const held = BigInt(infoAccount.value.lamports);
    if (held > BigInt(VAULT_RENT)) throw new Error("withdraw the SOL above rent before closing the vault");
    if (held < BigInt(VAULT_RENT)) throw new Error("the vault is below rent");
    const tokenAccounts = await tokenAccountsForClose(vault);
    if (tokenAccounts.some((row) => row.amount > 0n)) throw new Error("withdraw every token before closing the vault");
    const nonce = BigInt(overview.nonce);
    const message = spendMessage(vault, 6, nonce, 0n, CLOSE_VAULT);
    const signed = await signBoth(rec.identityIndex, rec.signingIndex, message);
    const data = concatBytes(Uint8Array.of(6), u64(nonce), u64(0n), signed.edSig, signed.falcon, CLOSE_VAULT);
    const bytes = closeTx(unsignedPayer, vault, rentPayer, tokenAccounts, data, hashBytes);
    const preview = keyPreview(meta.label, overview, [
      { label: "Action", value: "Close the vault" },
      { label: "Rent returns to", value: b58encode(rentPayer) },
      { label: "Token accounts closed", value: String(tokenAccounts.length) },
    ], ["Ed25519", "Falcon-512"], info?.url);
    return finishHold(preview, bytes, info);
  }

  const nonce = BigInt(overview.nonce);
  let action: Uint8Array;
  let signingIndex = rec.signingIndex;
  let tag = 1;
  let lines: { label: string; value: string }[];
  if (step.kind === "rotate") {
    if (!rec.pending || rec.pending.role !== "rotate") throw new Error("stage a new key first");
    action = rotateAction(b58decode(rec.pending.hash));
    lines = [{ label: "Action", value: "Install the staged key" }, { label: "Key", value: `${rec.signingIndex} → ${rec.pending.index}` }];
  } else if (step.kind === "setRecovery") {
    if (!rec.pending || rec.pending.role !== "recover") throw new Error("stage a recovery key first");
    const delay = BigInt(Math.max(0, Math.floor(step.delaySlots)));
    action = setRecoveryAction(delay, b58decode(rec.pending.hash));
    lines = [{ label: "Action", value: "Arm recovery" }, { label: "Delay", value: `${delay} slots` }, { label: "Key", value: String(rec.pending.index) }];
  } else if (step.kind === "startRecovery") {
    if (rec.recoveryIndex == null) throw new Error("arm recovery first");
    signingIndex = rec.recoveryIndex;
    tag = 2;
    action = START_RECOVERY;
    lines = [{ label: "Action", value: "Start recovery" }, { label: "Recovery key", value: String(rec.recoveryIndex) }];
  } else if (step.kind === "finishRecovery") {
    if (rec.recoveryIndex == null) throw new Error("arm recovery first");
    signingIndex = rec.recoveryIndex;
    tag = 3;
    action = FINISH_RECOVERY;
    lines = [{ label: "Action", value: "Finish recovery" }, { label: "Key", value: `${rec.signingIndex} → ${rec.recoveryIndex}` }];
  } else {
    action = CANCEL_RECOVERY;
    lines = [{ label: "Action", value: "Cancel recovery" }];
  }
  const message = spendMessage(vault, tag, nonce, 0n, action);
  const signed = await signBoth(rec.identityIndex, signingIndex, message);
  const data = concatBytes(Uint8Array.of(tag), u64(nonce), u64(0n), signed.edSig, signed.falcon, action);
  const bytes = vaultOnlyTx(unsignedPayer, vault, data, hashBytes);
  const preview = keyPreview(meta.label, overview, lines, ["Ed25519", "Falcon-512"], info?.url);
  return finishHold(preview, bytes, info);
}

function keyPreview(clusterLabel: string, overview: SolanaOverview, lines: { label: string; value: string }[], signatures: string[], relayer?: string): SolanaPreview {
  return {
    cluster: clusterLabel,
    address: overview.address,
    nonce: overview.nonce,
    lines,
    signatures,
    feePayer: relayer ? "Relayer submits this" : "No relayer set, so this cannot be sent",
    relayer,
  };
}

export async function rememberSolanaKey(
  accountId: string,
  fallback: number,
  step: { kind: "stage"; role: "rotate" | "recover"; index: number; hash: string } | { kind: "rotate" } | { kind: "setRecovery" } | { kind: "finish" },
) {
  const rec = await vaultRecord(accountId, fallback);
  if (step.kind === "stage") rec.pending = { role: step.role, index: step.index, hash: step.hash };
  else if (step.kind === "rotate") {
    if (!rec.pending || rec.pending.role !== "rotate") throw new Error("stage a new key first");
    rec.signingIndex = rec.pending.index;
    delete rec.pending;
  } else if (step.kind === "setRecovery") {
    if (!rec.pending || rec.pending.role !== "recover") throw new Error("stage a recovery key first");
    rec.recoveryIndex = rec.pending.index;
    delete rec.pending;
  } else if (step.kind === "finish") {
    if (rec.recoveryIndex == null) throw new Error("no recovery key");
    rec.signingIndex = rec.recoveryIndex;
    delete rec.recoveryIndex;
  }
  await saveVaultRecord(accountId, rec);
  return rec;
}

export { DEFAULT_SOLANA_CLUSTER, WSOL };
