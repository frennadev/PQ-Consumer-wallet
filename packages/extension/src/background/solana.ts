// Solana reads and vault spends. New vaults under the Devnet extra-strong setting
// use pure ML-DSA-44 as the only vault authorization. Legacy mainnet vaults stay
// Falcon-512 + Ed25519 hybrid. The fee payer / relayer Ed25519 signature is
// protocol-level and unrelated to vault authority. This file never signs a
// Starknet transaction and never sends a transaction itself when the relayer URL
// is empty.
import { falconSign, padFalconSignature, signEd25519, solanaEd25519 } from "@pq-vault/kit";
import { mldsaFromSeed, mldsaSign, schemeOf, type PqScheme } from "../shared/mldsa.js";
import { parseDappTransaction, payWithPurse, readDappTransaction, routeAtaOpens, type DappPlan, type ParsedTx } from "../shared/solana-dapp.js";
import { inspectExpiry } from "../shared/solana-expiry.js";
import { dappHardBlock, flagsForDeltas, flagsForInstructions, mergeFlags, programName, type TokenDelta } from "../shared/solana-risk.js";
import { previewToJson, previewTransactions, unavailablePreview, type SignPreviewJson } from "../shared/solana-preview.js";
import { base64Bytes, parseWithTables, previewWrapped, type PreviewCall } from "../shared/solana-preview-run.js";
import { parseChainTransaction, parseSignatureList } from "../shared/solana-history.js";
import { keyFromMnemonic, keyFromPrivate, planSweep, publicFromSecret, QUANTUM_EXPOSURE, type ImportAsset } from "../shared/solana-import.js";
import { batchProtect, compileProtectTransaction, type ProtectToken } from "../shared/solana-protect.js";
import * as store from "./store.js";
import type { SolanaVaultRecord } from "./store.js";
import { keysFor, isUnlocked, sessionSeed } from "./wallet.js";
import {
  DEFAULT_SOLANA_CLUSTER, SOLANA_CLUSTERS, SOLANA_PROGRAM_ID, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, WSOL,
  configuredRelayerUrl, configuredSolanaRpc, configuredSwapFeeWallet, mldsaCreateAllowed, sharedVaultUiAllowed, solanaClusterOf, type SolanaCluster,
} from "../shared/solana-net.js";
import {
  prepareEnableShared, prepareSharedStep, readSharedVault, refuseDirectWhenShared, sharedErrorText, sharedMemberId,
  type PreparedShared, type SharedMe, type SharedMembership, type SharedStep, type SharedVaultView,
} from "../shared/shared-vault.js";
import {
  CANCEL_RECOVERY, CLOSE_VAULT, FALCON_SIG, FINISH_RECOVERY, START_RECOVERY, VAULT_LEN, VAULT_RENT, VAULT_RENT_MLDSA, VAULT_RENT_MLDSA_FULL, associatedTokenAddress, b58decode, b58encode, schemeOfVault, vaultRentOf,
  PURSE_RENT, cpiAction, describeAction, expiryFor, findPursePda, findVaultPda, initMessage, initMldsaInstruction, isVaultDomain, mldsaPendingHash, mldsaVaultId, pendingHash, readNonce, readRentPayer, rotateAction, setRecoveryAction,
  solTransferAction, spendableVaultSol, spendInstruction, splTransferAction, splitSolSend, type SolPart, spendMessageV2, stageInstruction, stageMessage, stageMessageMldsa, stageMldsaInstruction, bytesToHex, encodeMemberCode, type MemberCode,
} from "../shared/solana-vault.js";
import {
  ACCOUNT_RENT_LAMPORTS, type RecipientCheck, type SolanaActivity, accountKind, formatImpact, formatToken, isExpiredSpend, isOffCurve, parseDecimal, quoteMatchesSpend, registryOwner, routeLabel, slippageBpsOf, snsNameAccount, solDomainLabel, submitWithFreshSignature, swapActivityText,
} from "../shared/solana-ux.js";
import { lookupAddresses, type AddressLookup } from "../shared/solana-tx.js";
import { V1_COMPUTE_UNITS, V1_LOADED_DATA, compileFitting, compileV1 } from "../shared/solana-v1.js";
import { SWAP_LOADED_DATA, TOKEN_ACCOUNT_SIZE, USDT_MINT, aetherFeeInRequest, assembleHopInstructions, closeHopWsol, combinedPriceImpact, compileDappWrap, compileQuotedSwap, compileSignerSweep, compileSplitSwap, compileVaultSwap, displayedSwapFee, feeCharge, feeMintDisplay, feeMintForSwap, formatAmount, hopRouteInstructions, hopSetupInstructions, hopSwapInstructions, hopVaultLegs, innerSwapInstructions, jupiterOrderQuery, jupiterOrderResponse, jupiterQuotePath, loadedAccountsMessage, quotedCosts, quotedSwapInstructions, rentExemptLamports, rfqRouteMessage, swapCpiAction, swapFeeAccount, swapFeeRaw, swapNeedsSolHop, swapPreviewLines, swapWithdrawLamports, vaultPaidAtaOpens, withSolUnwrap, withoutRepeatedAtaCreates, withoutVaultAtaCreates, CASH_MINT, JUPUSD_MINT, PYUSD_MINT, USDG_MINT, type AtaOpen, type JupiterSwapInstructions } from "../shared/solana-swap.js";
import { HOLDER_COPY, cachedHolderProof, clearHolderCache, fetchHolderStatus, holderSwapFeeBps, type HolderView } from "./holder.js";
import { priceMintBatches, readPriceBatch } from "../shared/solana-prices.js";

export interface SolanaToken { mint: string; amount: string; decimals: number; symbol: string }
export interface SolanaOverview {
  cluster: SolanaCluster;
  clusterLabel: string;
  programId: string;
  address: string;
  exists: boolean;
  scheme?: "falcon" | "mldsa";
  sol: string;
  nonce: string;
  tokens: SolanaToken[];
  error?: string;
  /** The account could not be read. This is not "the vault was never created". */
  unreadable?: boolean;
}

async function cluster(): Promise<SolanaCluster> {
  return solanaClusterOf((await store.getSettings()).solanaCluster);
}

async function rpcUrl(): Promise<string> {
  const c = await cluster();
  if (c === "mainnet-beta") {
    const configured = configuredSolanaRpc();
    if (configured) return configured;
    // A test build that only sets the relayer still has a full node behind /v1/rpc.
    const saved = (await store.getSettings()).relayerUrl?.replace(/\/$/, "") ?? "";
    const relayer = saved || configuredRelayerUrl();
    if (relayer) return `${relayer}/v1/rpc`;
  }
  return SOLANA_CLUSTERS[c].rpc;
}

/** getTokenAccountsByOwner needs a full node. The public RPC and a missing build URL do not. */
async function listsEveryToken(): Promise<boolean> {
  if ((await cluster()) !== "mainnet-beta") return false;
  if (configuredSolanaRpc()) return true;
  const saved = (await store.getSettings()).relayerUrl?.replace(/\/$/, "") ?? "";
  return !!(saved || configuredRelayerUrl());
}

/**
 * Slot, blockhash, and both signatures, taken at the moment this runs.
 * Review builds a throwaway copy for simulation. Submit calls this again so the
 * two-minute deadline starts when the user approves, not when the screen opened.
 */
async function compileSigned(args: {
  vault: Uint8Array;
  identityIndex: number;
  signingIndex: number;
  pq: PqScheme;
  ixs: { nonce: bigint; action: Uint8Array; tag?: number }[];
  signUser: boolean;
  compile: (ctx: { feePayer: Uint8Array; user: Uint8Array; blockhash: Uint8Array; datas: Uint8Array[] }) => Uint8Array;
}): Promise<Uint8Array> {
  const net = await cluster();
  if (net === "edgenet" || net === "vector") throw new Error("Switch to Solana Mainnet to use the vault.");
  if (sharedVaultUiAllowed(net)) await refuseDirectWhenShared(rpc, args.vault, args.ixs.map((ix) => ix.tag ?? 1));
  const [genesis, block, info] = await Promise.all([
    rpc<string>("getGenesisHash", []),
    rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]),
    relayerInfo(),
  ]);
  // Confirmed, then a deadline only 150 slots out. A simulator or leader a few
  // dozen slots away still sees the signature inside the program's 300-slot window.
  const slot = await rpc<number>("getSlot", [{ commitment: "confirmed" }]);
  const expiry = expiryFor(BigInt(slot));
  const program = b58decode(SOLANA_PROGRAM_ID);
  const clusterId = b58decode(genesis);
  const datas: Uint8Array[] = [];
  let user = new Uint8Array();
  for (const ix of args.ixs) {
    const tag = ix.tag ?? 1;
    const message = spendMessageV2(program, clusterId, args.vault, tag, ix.nonce, expiry, ix.action);
    const signed = await signBoth(args.identityIndex, args.signingIndex, message, args.pq);
    user = signed.edPublic;
    if (args.pq === "falcon" && signed.falcon.length !== FALCON_SIG) throw new Error("bad falcon signature");
    if (args.pq === "mldsa" && signed.falcon.length !== 2420) throw new Error("bad ML-DSA signature");
    // Pure ML-DSA: vault ix carries only the ML-DSA signature. Legacy Falcon keeps Ed25519 + Falcon.
    datas.push(
      args.pq === "mldsa"
        ? spendInstruction(tag, ix.nonce, expiry, ix.action, { scheme: "mldsa", pqSig: signed.falcon })
        : spendInstruction(tag, ix.nonce, expiry, ix.action, { scheme: "falcon", edSig: signed.edSig, pqSig: signed.falcon }),
    );
  }
  const feePayer = info ? b58decode(info.feePayer) : user;
  let bytes = args.compile({ feePayer, user, blockhash: b58decode(block.value.blockhash), datas });
  if (args.signUser && !sameBytes(user, feePayer)) {
    const messageLen = bytes.length - bytes[1] * 64;
    const secret = await signingSecret(args.identityIndex, args.signingIndex);
    try { bytes.set(signEd25519(bytes.subarray(0, messageLen), secret), messageLen + 64); }
    finally { secret.fill(0); }
  }
  return bytes;
}

let rpcSeq = 1;

function rateLimited(status: number, message: string): boolean {
  return status === 429 || /too many requests/i.test(message);
}

function timedOut(error: unknown): boolean {
  const name = error && typeof error === "object" && "name" in error ? String((error as { name?: string }).name) : "";
  return name === "TimeoutError" || name === "AbortError";
}

/** One read. A 429 waits and tries twice more so a form does not fail on a short burst. */
async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const url = await rpcUrl();
  let wait = 700;
  let last = "RPC error";
  for (let attempt = 0; attempt < 3; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "cache-control": "no-cache", pragma: "no-cache" },
        body: JSON.stringify({ jsonrpc: "2.0", id: rpcSeq++, method, params }),
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
    } catch (error) {
      if (timedOut(error)) throw new Error("Solana took too long to answer. Try again.");
      throw error;
    }
    let body: { result?: T; error?: { message?: string } } = {};
    try { body = await res.json() as { result?: T; error?: { message?: string } }; }
    catch { body = {}; }
    const message = body.error?.message || "";
    if (rateLimited(res.status, message)) {
      last = message || "too many requests";
      if (attempt < 2) {
        await sleep(wait);
        wait *= 2;
        continue;
      }
      throw new Error(last);
    }
    if (body.error || !res.ok) throw new Error(message || "RPC error");
    return body.result as T;
  }
  throw new Error(last);
}

async function pair(identityIndex: number, signingIndex: number, pq: PqScheme = "falcon") {
  const seedBytes = await seedFromWallet();
  const idEd = solanaEd25519(seedBytes, identityIndex);
  const signEd = signingIndex === identityIndex ? idEd : solanaEd25519(seedBytes, signingIndex);
  const keys = await keysFor("pq", signingIndex);
  let pda = findVaultPda(idEd.publicKey);
  let mldsaPublic: Uint8Array | null = null;
  if (pq === "mldsa") {
    // Signing key may rotate; the PDA stays bound to the create-time identity key.
    const mldsa = mldsaFromSeed(seedBytes, signingIndex);
    mldsaPublic = mldsa.publicKey;
    mldsa.secretKey.fill(0);
    let idPk = mldsaPublic;
    if (signingIndex !== identityIndex) {
      const idMldsa = mldsaFromSeed(seedBytes, identityIndex);
      idPk = idMldsa.publicKey;
      idMldsa.secretKey.fill(0);
    }
    pda = findVaultPda(mldsaVaultId(idPk));
  }
  seedBytes.fill(0);
  if (signingIndex !== identityIndex) idEd.secretKey.fill(0);
  return {
    ed: signEd,
    falconPublic: keys.falconPublicKey,
    falconSecret: keys.falconSecretKey,
    pda,
    identityPublic: idEd.publicKey,
    mldsaPublic,
    scheme: pq,
  };
}

async function identity(index: number, pq: PqScheme = "falcon") {
  return pair(index, index, pq);
}

async function vaultRecord(accountId: string, fallback: number): Promise<SolanaVaultRecord> {
  if (!accountId) return { identityIndex: fallback, signingIndex: fallback };
  const all = (await store.getLocal("solanaVaults")) ?? {};
  return all[accountId] ?? { identityIndex: fallback, signingIndex: fallback };
}

/** Stored scheme, then the chain. A vault created on another device still spends with the right key. */
async function pqScheme(accountId: string, index: number, rec?: SolanaVaultRecord): Promise<PqScheme> {
  const row = rec ?? await vaultRecord(accountId, index);
  if (schemeOf(row.scheme) === "mldsa") return "mldsa";
  try {
    // Pure ML-DSA PDAs use the ML-DSA id, not the Ed25519 identity.
    const mldsaId = await identity(row.identityIndex, "mldsa");
    mldsaId.ed.secretKey.fill(0);
    const mldsaInfo = await rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [b58encode(mldsaId.pda.address), { encoding: "base64" }]);
    if (mldsaInfo.value?.data?.[0]) {
      const raw = Uint8Array.from(atob(mldsaInfo.value.data[0]), (ch) => ch.charCodeAt(0));
      if (schemeOfVault(raw) === "mldsa") {
        if (accountId) await saveVaultRecord(accountId, { ...row, scheme: "mldsa" });
        return "mldsa";
      }
    }
  } catch { /* keep Falcon when the account cannot be read */ }
  return "falcon";
}

async function saveVaultRecord(accountId: string, rec: SolanaVaultRecord) {
  if (!accountId) throw new Error("no account");
  const all = { ...((await store.getLocal("solanaVaults")) ?? {}), [accountId]: rec };
  await store.setLocal("solanaVaults", all);
}

function symbolFor(mint: string): string {
  if (mint === SOLANA_CLUSTERS["mainnet-beta"].usdc || mint === SOLANA_CLUSTERS.devnet.usdc) return "USDC";
  if (mint === USDT_MINT) return "USDT";
  if (mint === PYUSD_MINT) return "PYUSD";
  if (mint === CASH_MINT) return "CASH";
  if (mint === JUPUSD_MINT) return "JupUSD";
  if (mint === USDG_MINT) return "USDG";
  if (mint === WSOL) return "Wrapped SOL";
  return mint.slice(0, 4);
}

function mintMeta(mint: string, held: SolanaToken[]): { symbol: string; decimals: number } {
  if (mint === WSOL) return { symbol: "Wrapped SOL", decimals: 9 };
  const row = held.find((item) => item.mint === mint);
  if (row) return { symbol: row.symbol, decimals: row.decimals };
  if (mint === SOLANA_CLUSTERS["mainnet-beta"].usdc || mint === SOLANA_CLUSTERS.devnet.usdc) return { symbol: "USDC", decimals: 6 };
  if (mint === USDT_MINT) return { symbol: "USDT", decimals: 6 };
  if (mint === PYUSD_MINT || mint === CASH_MINT || mint === JUPUSD_MINT || mint === USDG_MINT) return { symbol: symbolFor(mint), decimals: 6 };
  return { symbol: symbolFor(mint), decimals: 6 };
}

/** The relayer must allow getBalance. A refusal is an error, not an empty wallet. */
async function lamportsOf(owner: Uint8Array): Promise<bigint> {
  const sol = await rpc<{ value: number }>("getBalance", [b58encode(owner)]);
  if (typeof sol?.value !== "number" || !Number.isFinite(sol.value) || sol.value < 0) {
    throw new Error("Could not read the SOL balance.");
  }
  return BigInt(Math.trunc(sol.value));
}

async function usdcBalance(owner: Uint8Array, usdcMint: string): Promise<SolanaToken[]> {
  const ata = b58encode(associatedTokenAddress(owner, b58decode(usdcMint)));
  const usdc = await rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [ata, { encoding: "base64" }]).catch(() => ({ value: null }));
  if (!usdc.value) return [];
  const raw = Uint8Array.from(atob(usdc.value.data[0]), (ch) => ch.charCodeAt(0));
  if (raw.length < 72) return [];
  const amount = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getBigUint64(64, true);
  return [{ mint: usdcMint, amount: amount.toString(), decimals: 6, symbol: "USDC" }];
}

/** Full token list when a getTokenAccountsByOwner RPC is configured. Otherwise USDC only. */
async function tokenBalances(owner: Uint8Array, usdcMint: string): Promise<SolanaToken[]> {
  if (!(await listsEveryToken())) return usdcBalance(owner, usdcMint);
  const tokens: SolanaToken[] = [];
  for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    const page = await rpc<{ value: { account: { data: { parsed?: { info?: { mint?: string; tokenAmount?: { amount?: string; decimals?: number } } } } } }[] }>(
      "getTokenAccountsByOwner",
      [b58encode(owner), { programId }, { encoding: "jsonParsed" }],
    );
    for (const row of page.value ?? []) {
      const info = row.account?.data?.parsed?.info;
      const amount = info?.tokenAmount?.amount;
      // A zero balance stays. The home row is how the user reaches Close token account.
      if (!info?.mint || amount == null || amount === "") continue;
      tokens.push({ mint: info.mint, amount: String(amount), decimals: info.tokenAmount?.decimals ?? 0, symbol: symbolFor(info.mint) });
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
    const pq = await pqScheme(accountId, index, rec);
    const id = await identity(rec.identityIndex, pq);
    id.ed.secretKey.fill(0);
    base.address = b58encode(id.pda.address);
    let info: { value: { lamports: number; data: [string, string] } | null };
    try {
      info = await rpc<{ value: { lamports: number; data: [string, string] } | null }>("getAccountInfo", [base.address, { encoding: "base64" }]);
    } catch {
      try {
        info = await clusterRpc<{ value: { lamports: number; data: [string, string] } | null }>("getAccountInfo", [base.address, { encoding: "base64" }]);
      } catch {
        return { ...base, unreadable: true, error: "Could not reach Solana. Try again." };
      }
    }
    // Legacy Falcon PDA may still exist when the stored scheme was wrong; prefer the live account.
    if (!info.value && pq === "mldsa") {
      const legacy = await identity(rec.identityIndex, "falcon");
      legacy.ed.secretKey.fill(0);
      const legacyInfo = await rpc<{ value: { lamports: number; data: [string, string] } | null }>("getAccountInfo", [b58encode(legacy.pda.address), { encoding: "base64" }]).catch(() => null);
      if (legacyInfo?.value) {
        info = legacyInfo;
        base.address = b58encode(legacy.pda.address);
        id.pda = legacy.pda;
      }
    }
    if (info.value) {
      base.exists = true;
      const purse = findPursePda(id.pda.address).address;
      const purseLamports = await lamportsOf(purse).catch(() => 0n);
      const vaultLamports = BigInt(info.value.lamports);
      const raw = Uint8Array.from(atob(info.value.data[0]), (ch) => ch.charCodeAt(0));
      base.scheme = schemeOfVault(raw);
      const sys = await rentSysvarBytes().catch(() => null);
      const vaultRent = sys ? rentExemptLamports(sys, raw.length) : BigInt(vaultRentOf(raw));
      const purseRent = sys ? rentExemptLamports(sys, 0) : BigInt(PURSE_RENT);
      base.sol = String(spendableVaultSol(vaultLamports, purseLamports, vaultRent, purseRent));
      if (raw.length >= VAULT_LEN) base.nonce = readNonce(raw).toString();
      if (schemeOfVault(raw) === "mldsa" && accountId) {
        const row = await vaultRecord(accountId, index);
        if (row.scheme !== "mldsa") await saveVaultRecord(accountId, { ...row, scheme: "mldsa" });
      }
    }
    try {
      base.tokens = await tokenBalances(id.pda.address, meta.usdc);
    } catch {
      base.tokens = [];
    }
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
  /** Rabby-style balance changes and warnings for the transaction that will be signed. */
  signPreview?: SignPreviewJson;
  actionsFree?: boolean;
  supplyKnown?: boolean;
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
  /** Signs again at approval. Absent for a transaction that was already final. */
  build?: () => Promise<Uint8Array>;
  next?: string[];
  /** A shared-vault step: its failures have their own words. */
  shared?: boolean;
  /** Extra packets after the first, for a pure ML-DSA join. */
  follow?: () => Promise<Uint8Array[]>;
  /** Runs once the relayer accepted the transaction. */
  after?: () => Promise<void>;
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

/** Prepared ML-DSA verify uses the default heap. Falcon stays on the default too. */
function heapFor(_data: Uint8Array): number | undefined {
  return undefined;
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
    heapSize: heapFor(data),
  });
}

/** v1, so the Falcon verify gets the compute budget. Legacy's 200k default is not enough. */
function compileOpeningSend(args: {
  feePayer: Uint8Array; user: Uint8Array; vault: Uint8Array; blockhash: Uint8Array;
  rentData: Uint8Array; transferData: Uint8Array;
  source: Uint8Array; destAta: Uint8Array; owner: Uint8Array; mint: Uint8Array; tokenProgram: Uint8Array;
}): Uint8Array {
  const system = b58decode(SYSTEM_PROGRAM);
  const ata = b58decode("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
  const program = b58decode(SOLANA_PROGRAM_ID);
  return compileV1({
    signers: [args.feePayer, args.user],
    writableUnsigned: [args.vault, args.source, args.destAta],
    readonlyUnsigned: [system, program, ata, args.tokenProgram, args.owner, args.mint].filter((key, i, all) => all.findIndex((item) => sameBytes(item, key)) === i && !sameBytes(key, args.feePayer) && !sameBytes(key, args.user)),
    blockhash: args.blockhash,
    instructions: [
      { program, accounts: [args.vault, args.user, system], data: args.rentData },
      { program: ata, accounts: [args.user, args.destAta, args.owner, args.mint, system, args.tokenProgram], data: Uint8Array.of(1) },
      { program, accounts: [args.vault, args.source, args.destAta, args.tokenProgram], data: args.transferData },
    ],
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    heapSize: heapFor(args.transferData),
  });
}

async function signingIdentity(identityIndex: number, signingIndex: number): Promise<Uint8Array> {
  const id = await pair(identityIndex, signingIndex);
  const pub = id.ed.publicKey.slice();
  id.ed.secretKey.fill(0);
  return pub;
}

async function signingSecret(identityIndex: number, signingIndex: number): Promise<Uint8Array> {
  const id = await pair(identityIndex, signingIndex);
  const secret = id.ed.secretKey.slice();
  id.ed.secretKey.fill(0);
  return secret;
}

function solSpendTx(feePayer: Uint8Array, vault: Uint8Array, dest: Uint8Array, purse: Uint8Array, blockhash: Uint8Array, data: Uint8Array, seedPurse: boolean, fromPurse = true, seedLamports = BigInt(PURSE_RENT)): Uint8Array {
  const system = b58decode(SYSTEM_PROGRAM);
  const program = b58decode(SOLANA_PROGRAM_ID);
  const writable = [vault];
  if (fromPurse) writable.push(purse);
  if (!sameBytes(dest, feePayer) && !writable.some((have) => sameBytes(have, dest))) writable.push(dest);
  const seed = new Uint8Array(12);
  new DataView(seed.buffer).setUint32(0, 2, true);
  new DataView(seed.buffer).setBigUint64(4, seedLamports, true);
  const instructions = fromPurse && seedPurse ? [{ program: system, accounts: [feePayer, purse], data: seed }] : [];
  instructions.push({ program, accounts: fromPurse ? [vault, dest, system, purse] : [vault, dest, system], data });
  const readonly = [system, program].filter((key) => !writable.some((have) => sameBytes(have, key)) && !sameBytes(key, feePayer));
  return compileV1({
    signers: [feePayer],
    writableUnsigned: writable.filter((key) => !sameBytes(key, feePayer)),
    readonlyUnsigned: readonly,
    blockhash,
    instructions,
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    heapSize: heapFor(data),
  });
}

function solSpendMany(feePayer: Uint8Array, vault: Uint8Array, dest: Uint8Array, purse: Uint8Array, blockhash: Uint8Array, datas: Uint8Array[], fromPurse: boolean[], seedPurse: boolean, seedLamports = BigInt(PURSE_RENT)): Uint8Array {
  const system = b58decode(SYSTEM_PROGRAM);
  const program = b58decode(SOLANA_PROGRAM_ID);
  const writable = [vault, purse];
  if (!sameBytes(dest, feePayer) && !writable.some((have) => sameBytes(have, dest))) writable.push(dest);
  const seed = new Uint8Array(12);
  new DataView(seed.buffer).setUint32(0, 2, true);
  new DataView(seed.buffer).setBigUint64(4, seedLamports, true);
  const instructions = seedPurse ? [{ program: system, accounts: [feePayer, purse], data: seed }] : [];
  datas.forEach((data, i) => {
    instructions.push({
      program,
      accounts: fromPurse[i] ? [vault, dest, system, purse] : [vault, dest, system],
      data,
    });
  });
  const readonly = [system, program].filter((key) => !writable.some((have) => sameBytes(have, key)) && !sameBytes(key, feePayer));
  return compileV1({
    signers: [feePayer],
    writableUnsigned: writable.filter((key) => !sameBytes(key, feePayer)),
    readonlyUnsigned: readonly,
    blockhash,
    instructions,
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    heapSize: heapFor(datas[0]),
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

async function signBoth(identityIndex: number, signingIndex: number, message: Uint8Array, pq: PqScheme = "falcon") {
  if (isVaultDomain(message) && message.length < 20) throw new Error("refusing a bare vault domain");
  const id = await pair(identityIndex, signingIndex);
  let falcon: Uint8Array;
  let edSig = new Uint8Array(64);
  if (pq === "mldsa") {
    // Pure ML-DSA: no vault Ed25519 signature is packed. Fee-payer tx sigs stay elsewhere.
    id.ed.secretKey.fill(0);
    const seed = await seedFromWallet();
    const keys = mldsaFromSeed(seed, signingIndex);
    seed.fill(0);
    try { falcon = mldsaSign(message, keys.secretKey); }
    finally { keys.secretKey.fill(0); }
  } else {
    edSig = signEd25519(message, id.ed.secretKey);
    id.ed.secretKey.fill(0);
    falcon = padFalconSignature(falconSign(message, id.falconSecret));
  }
  return { edSig, falcon, pda: id.pda.address, edPublic: id.ed.publicKey, falconPublic: id.falconPublic, scheme: pq };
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
  let openAta = false;
  let ataRent = 0n;
  let compile: (feePayer: Uint8Array, blockhash: Uint8Array, data: Uint8Array, vault: Uint8Array) => Uint8Array;
  let solPlan: { parts: SolPart[]; seedPurse: boolean; purse: Uint8Array; seedLamports: bigint } | null = null;
  if (sendingSol) {
    const lamports = parseDecimal(sol, 9);
    if (lamports == null) throw new Error(sol.trim() ? "Use at most 9 decimal places." : "enter an amount");
    if (lamports <= 0n) throw new Error("enter an amount");
    const balance = BigInt(overview.sol || "0");
    if (lamports > balance) throw new Error("Not enough SOL.");
    if (check.kind === "empty" && lamports < ACCOUNT_RENT_LAMPORTS) {
      throw new Error("This amount is too small to create a new account. Send at least 0.00033 SOL, or pick an address that already exists.");
    }
    action = solTransferAction(dest, lamports);
    amountText = `${formatToken(lamports, 9, 9)} SOL`;
    afterText = `${formatToken(balance - lamports, 9, 9)} SOL`;
    symbol = "SOL";
    const purse = findPursePda(b58decode(overview.address)).address;
    const [purseLamports, vaultInfo, sys] = await Promise.all([
      lamportsOf(purse).catch(() => 0n),
      rpc<{ value: { data?: [string, string] } | null }>("getAccountInfo", [overview.address, { encoding: "base64" }]).catch(() => ({ value: null })),
      rentSysvarBytes().catch(() => null),
    ]);
    const purseRent = sys ? rentExemptLamports(sys, 0) : BigInt(PURSE_RENT);
    const vaultDataLen = vaultInfo.value?.data?.[0] ? atob(vaultInfo.value.data[0]).length : VAULT_LEN;
    const vaultRent = sys ? rentExemptLamports(sys, vaultDataLen) : BigInt(VAULT_RENT);
    const vaultLamports = await lamportsOf(b58decode(overview.address)).catch(() => 0n);
    const purseFree = purseLamports > purseRent ? purseLamports - purseRent : 0n;
    const vaultFree = vaultLamports > vaultRent ? vaultLamports - vaultRent : 0n;
    const parts = splitSolSend(lamports, vaultFree, purseFree);
    if (!parts) throw new Error("Not enough SOL.");
    solPlan = {
      purse,
      seedLamports: purseRent,
      seedPurse: parts.some((part) => part.fromPurse) && await purseNeedsSeed(purse),
      parts,
    };
    action = solTransferAction(dest, lamports);
    compile = (feePayer, blockhash, data, vaultKey) => solSpendTx(
      feePayer, vaultKey, dest, purse, blockhash, data, solPlan?.seedPurse ?? false, solPlan?.parts.length === 1 && solPlan.parts[0].fromPurse, purseRent,
    );
  } else {
    const token = overview.tokens.find((row) => row.mint === mint);
    if (!token) throw new Error("This vault does not hold that token.");
    const raw = parseDecimal(sol, token.decimals);
    if (raw == null) throw new Error(sol.trim() ? `Use at most ${token.decimals} decimal places.` : "enter an amount");
    if (raw <= 0n) throw new Error("enter an amount");
    if (raw > BigInt(token.amount)) throw new Error(`Not enough ${token.symbol} for this send.`);
    if (!check.tokenProgram) throw new Error("Could not read that mint.");
    openAta = check.tokenAccount !== "exists";
    ataRent = openAta ? await tokenAccountRent() : 0n;
    if (openAta && BigInt(overview.sol || "0") < ataRent + BigInt(VAULT_RENT)) {
      throw new Error(`Opening the recipient's token account needs ${formatToken(ataRent, 9, 9)} SOL in the vault for rent.`);
    }
    const program = b58decode(check.tokenProgram);
    const source = associatedTokenAddress(b58decode(overview.address), b58decode(mint), program);
    const destAta = associatedTokenAddress(dest, b58decode(mint), program);
    action = splTransferAction(program, source, destAta, raw);
    amountText = `${formatToken(raw, token.decimals, token.decimals)} ${token.symbol}`;
    afterText = `${formatToken(BigInt(token.amount) - raw, token.decimals, token.decimals)} ${token.symbol}`;
    symbol = token.symbol;
    compile = (feePayer, blockhash, data, vault) => splSpendTx(feePayer, vault, source, destAta, program, blockhash, data);
  }

  const nonce = BigInt(overview.nonce);
  const pq = await pqScheme(accountId, index, rec);
  const vault = b58decode(overview.address);
  const payer = await signingIdentity(rec.identityIndex, rec.signingIndex);
  const info = await relayerInfo();
  const rentAction = openAta ? solTransferAction(payer, ataRent) : null;
  const solIxs = solPlan
    ? solPlan.parts.map((part, i) => ({ nonce: nonce + BigInt(i), action: solTransferAction(dest, part.amount) }))
    : null;
  const build = () => compileSigned({
    vault, identityIndex: rec.identityIndex, signingIndex: rec.signingIndex, pq,
    ixs: solIxs ?? (rentAction ? [{ nonce, action: rentAction }, { nonce: nonce + 1n, action }] : [{ nonce, action }]),
    signUser: openAta,
    compile: ({ feePayer, user, blockhash, datas }) => {
      if (openAta) {
        return compileOpeningSend({
          feePayer, user, vault, blockhash, rentData: datas[0], transferData: datas[1],
          source: associatedTokenAddress(vault, b58decode(mint), b58decode(check.tokenProgram!)),
          destAta: associatedTokenAddress(dest, b58decode(mint), b58decode(check.tokenProgram!)),
          owner: dest, mint: b58decode(mint), tokenProgram: b58decode(check.tokenProgram!),
        });
      }
      if (solPlan && solPlan.parts.length > 1) {
        return solSpendMany(feePayer, vault, dest, solPlan.purse, blockhash, datas, solPlan.parts.map((part) => part.fromPurse), solPlan.seedPurse, solPlan.seedLamports);
      }
      return compile(feePayer, blockhash, datas[0], vault);
    },
  });
  const reviewed = await simulateBuilt(build);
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
  if (openAta) lines.push({ label: "Token account rent", value: `${formatToken(ataRent, 9, 9)} SOL from the vault, to open the recipient account` });
  const preview: SolanaPreview = {
    cluster: overview.clusterLabel,
    address: overview.address,
    nonce: overview.nonce,
    lines,
    signatures: pq === "mldsa" ? ["ML-DSA-44"] : ["Ed25519", "Falcon-512"],
    feePayer: info ? "Relayer submits this" : "No relayer set, so this cannot be sent",
    simulation: simulationLine(reviewed.err),
    relayer: info?.url,
  };
  if (reviewed.err || !info) return { ...preview, holdId: "" };
  const holdId = crypto.randomUUID();
  held.set(holdId, {
    bytes: reviewed.bytes,
    preview,
    build,
    book: { accountId, kind: "send", symbol, amount: amountText, to: destText },
  });
  return { ...preview, holdId };
}

async function relayPayload(bytes: Uint8Array, broadcast?: boolean): Promise<string> {
  const holder = await cachedHolderProof(liveImportedSecret()).catch(() => null);
  const transaction = bytesToBase64(bytes);
  const auth = await relayAuth(transaction, holder).catch(() => null);
  return JSON.stringify({
    transaction,
    ...(broadcast === undefined ? {} : { broadcast }),
    ...(holder ? { holder } : {}),
    ...(auth ? { auth } : {}),
  });
}

/** Signs the relay body with the vault identity. The published 0.3.5 build does not send this; the relayer accepts either until RELAY_REQUIRE_REQUEST_AUTH is on. */
async function relayAuth(transaction: string, holder: unknown): Promise<{ identity: string; expires: number; signature: string } | null> {
  if (!isUnlocked()) return null;
  const vaults = (await store.getLocal("solanaVaults")) ?? {};
  const rec = Object.values(vaults)[0];
  if (!rec) return null;
  const keys = await pair(rec.identityIndex, rec.identityIndex);
  const expires = Math.floor(Date.now() / 1000) + 60;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${transaction}\n${JSON.stringify(holder ?? null)}`));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const message = new TextEncoder().encode(`aetherbase-relay-v1\nexpires:${expires}\n${hex}`);
  const signature = signEd25519(message, keys.ed.secretKey);
  keys.ed.secretKey.fill(0);
  return { identity: b58encode(keys.ed.publicKey), expires, signature: b58encode(signature) };
}

async function relay(url: string, bytes: Uint8Array, broadcast: boolean): Promise<{ signature?: string; transaction?: string; error?: string; ok: boolean }> {
  let res: Response;
  try {
    res = await fetch(`${url}/v1/relay`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: await relayPayload(bytes, broadcast),
      signal: AbortSignal.timeout(25_000),
    });
  } catch (error) {
    if (timedOut(error)) throw new Error("The relayer took too long. Try again.");
    throw error;
  }
  const body = await res.json() as { signature?: string; transaction?: string; error?: string };
  return { ...body, ok: res.ok };
}

export async function holderStatus(): Promise<HolderView | { error: string }> {
  try {
    const proof = await cachedHolderProof(liveImportedSecret());
    return await fetchHolderStatus(proof);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("expired")) {
      clearHolderCache();
      try {
        const proof = await cachedHolderProof(liveImportedSecret());
        return await fetchHolderStatus(proof);
      } catch { /* the card says the balance could not be checked */ }
    }
    return { error: HOLDER_COPY.unavailable };
  }
}

export async function sendHeld(holdId: string): Promise<string> {
  const item = held.get(holdId);
  if (!item?.build) throw new Error("This review is no longer available. Go back and review the transaction again.");
  const info = await relayerInfo();
  if (!info) throw new Error("no relayer");
  let signature: string;
  try {
    signature = await submitWithFreshSignature(item.build, async (bytes) => {
      const body = await relay(info.url, bytes, true);
      if (!body.ok || !body.signature) throw new Error(body.error || "the relayer refused the transaction");
      return body.signature;
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(isExpiredSpend(message) ? "This request expired. Try again." : (item.shared && sharedErrorText(message)) || message);
  }
  held.delete(holdId);
  if (item.follow) {
    await waitForSharedConfirm(signature);
    for (const packet of await item.follow()) {
      const next = await relay(info.url, packet, true);
      if (!next.ok || !next.signature) throw new Error(next.error || "the relayer refused the transaction");
      signature = next.signature;
      await waitForSharedConfirm(signature);
    }
  }
  await item.after?.();
  if (item.book) {
    await rememberSolanaActivity({
      ...item.book,
      signature,
      at: Date.now(),
      status: "pending",
    }).catch(() => {});
  }
  return signature;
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
  const batches = priceMintBatches(mints);
  if (!batches.length) return {};
  const out: Record<string, number> = {};
  let loaded = 0;
  for (const ids of batches) {
    try {
      const res = await fetch(`https://lite-api.jup.ag/price/v3?ids=${encodeURIComponent(ids.join(","))}`);
      if (!res.ok) throw new Error("could not load prices");
      const body = await res.json() as Record<string, { usdPrice?: number }>;
      Object.assign(out, readPriceBatch(ids, body));
      loaded += 1;
    } catch {
      // A failed batch leaves those mints unpriced. Later batches still run.
    }
  }
  if (!loaded) throw new Error("could not load prices");
  return out;
}

async function clusterRpc<T>(method: string, params: unknown[]): Promise<T> {
  const url = SOLANA_CLUSTERS[await cluster()].rpc;
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  const body = await res.json() as { result?: T; error?: { message?: string } };
  if (body.error) throw new Error(body.error.message || "RPC error");
  return body.result as T;
}

export async function signatureStatus(signature: string): Promise<{ status: "pending" | "confirmed" | "failed" }> {
  const { isEdgenetTxId, normalizeEdgenetTxId } = await import("@pq-vault/kit");
  let key = signature;
  if (isEdgenetTxId(signature)) {
    try { key = normalizeEdgenetTxId(signature); } catch { key = signature; }
  }
  const base58 = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(key);
  const edgenetId = /^[0-9a-fA-F]{64}$/.test(key);
  if (!base58 && !edgenetId) throw new Error("that is not a signature");
  const res = await clusterRpc<{ value: ({ err: unknown; confirmationStatus?: string } | null)[] }>("getSignatureStatuses", [key ? [key] : [], { searchTransactionHistory: true }]);
  const row = res.value?.[0];
  if (!row) return { status: "pending" };
  if (row.err) return { status: "failed" };
  if (row.confirmationStatus === "confirmed" || row.confirmationStatus === "finalized") return { status: "confirmed" };
  return { status: "pending" };
}

async function rememberSolanaActivity(item: SolanaActivity) {
  const row = { ...item, cluster: item.cluster ?? await cluster() };
  const list = (await store.getLocal("solanaActivity")) ?? [];
  const next = [...list.filter((saved) => saved.signature !== row.signature), row].slice(-20);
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

/** Prefer a vault that is already on chain so a move does not offer Create again. */
export async function pickMoveVault(): Promise<{ id: string; keyIndex: number; label: string; address: string; exists: boolean } | null> {
  const accounts = (await store.getAccounts()).filter((row) => row.origin !== "imported-solana");
  let fallback: { id: string; keyIndex: number; label: string; address: string; exists: boolean } | null = null;
  for (const acc of accounts) {
    const overview = await solanaOverview(acc.keyIndex, acc.id);
    const row = { id: acc.id, keyIndex: acc.keyIndex, label: acc.label, address: overview.address, exists: !!overview.exists };
    if (row.exists) return row;
    if (!fallback) fallback = row;
  }
  return fallback;
}

export async function createVault(index: number, accountId = "", scheme?: PqScheme): Promise<SolanaPreview & { holdId: string }> {
  const settings = await store.getSettings();
  const net = await cluster();
  // Devnet: pure ML-DSA by default. No new Falcon creates. Mainnet create stays hidden until upgrade.
  const want = schemeOf(scheme ?? "mldsa");
  if (want !== "mldsa") {
    throw new Error("New vaults use extra-strong signatures only. Existing older vaults can still move and close.");
  }
  if (!mldsaCreateAllowed(settings.mldsaHybridVaults, net)) {
    if (net === "mainnet-beta") throw new Error("Creating a vault here is not available yet. Use the test network for now.");
    throw new Error("Creating a vault is only available on the test network until the network upgrade.");
  }
  const pq: PqScheme = "mldsa";
  const existing = await solanaOverview(index, accountId);
  if (existing.exists) throw new Error("This vault is already on chain. You can use it now.");
  const id = await identity(index, pq);
  // Fund FULL rent up front so arming a backup key can grow the account without a later top-up.
  const lamports = BigInt(VAULT_RENT_MLDSA_FULL);
  const seed = await seedFromWallet();
  const keys = mldsaFromSeed(seed, index);
  seed.fill(0);
  const pubkey = keys.publicKey;
  const secretWipe = keys.secretKey;
  const rentSol = `${(Number(lamports) / 1e9).toFixed(6).replace(/0+$/, "").replace(/\.$/, "")} SOL`;
  // Keep the system-account secret only for the rent-payer transaction signature.
  const edSecret = id.ed.secretKey.slice();
  id.ed.secretKey.fill(0);
  // Pure ML-DSA create: no Ed25519 vault key. PDA already bound to sha256(domain||pk).
  const data = initMldsaInstruction(pubkey, 0n, lamports);
  secretWipe.fill(0);
  if (accountId) await saveVaultRecord(accountId, { ...(await vaultRecord(accountId, index)), scheme: pq });
  const info = await relayerInfo();
  const preview: SolanaPreview = {
    cluster: SOLANA_CLUSTERS[await cluster()].label,
    address: b58encode(id.pda.address),
    nonce: "0",
    lines: [
      { label: "Action", value: "Create the vault" },
      { label: "Scheme", value: "ML-DSA-44" },
      {
        label: "Rent",
        value: `You pay ${rentSol} of network rent up front (enough for a backup key later). It comes back if you close the vault. The relayer will not cover it.`,
      },
      {
        label: "Signatures",
        value: "Extra-strong signature only. The network fee payer is separate.",
      },
    ],
    signatures: ["ML-DSA-44"],
    feePayer: !info
      ? "No relayer set, so this cannot be sent"
      : "Relayer submits this. You pay the vault rent.",
    relayer: info?.url,
  };
  if (!info) {
    preview.simulation = "No relayer set, so this cannot be sent";
    edSecret.fill(0);
    return { ...preview, holdId: "" };
  }
  const userLamports = await lamportsOf(id.ed.publicKey).catch(() => null);
  if (userLamports == null || userLamports < lamports + 5_000n) {
    preview.simulation = `Simulation: Fund this wallet's Solana key with at least ${rentSol} first. Extra-strong vault rent is paid by you, not the relayer. Nothing was sent.`;
    edSecret.fill(0);
    return { ...preview, holdId: "" };
  }
  const blockhash = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const feePayer = b58decode(info.feePayer);
  const system = b58decode(SYSTEM_PROGRAM);
  const program = b58decode(SOLANA_PROGRAM_ID);
  // Rent payer is still the user's Ed25519 system account (holds SOL). It is not vault authority.
  const rentPayer = id.ed.publicKey;
  const instructions = [{ program, accounts: [rentPayer, id.pda.address, system], data }];
  // Tag 8 grows the account (+10,240 each) then writes the prepared key (~1.09M CU).
  for (let i = 0; i < 3; i++) {
    instructions.push({ program, accounts: [id.pda.address], data: Uint8Array.of(8) });
  }
  const bytes = compileV1({
    signers: [feePayer, rentPayer],
    writableUnsigned: [id.pda.address].filter((key) => !sameBytes(key, rentPayer)),
    readonlyUnsigned: [system, program].filter((key) => !sameBytes(key, feePayer) && !sameBytes(key, rentPayer)),
    blockhash: b58decode(blockhash.value.blockhash),
    instructions,
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
  });
  // Transaction-level signature from the rent-paying system account (not vault auth).
  {
    const sigs = bytes[1]!;
    const messageLen = bytes.length - sigs * 64;
    bytes.set(signEd25519(bytes.subarray(0, messageLen), edSecret), messageLen + 64);
  }
  edSecret.fill(0);
  const heldPreview = await finishHold(preview, bytes, info);
  if (heldPreview.holdId) return heldPreview;
  const sim = heldPreview.simulation ?? "";
  if (/AccountAlreadyInitialized|already in use/i.test(sim)) {
    heldPreview.simulation = "Simulation: This vault is already on chain. You can use it now.";
  } else if (/Custom"\s*:\s*1\b|custom program error: 0x1\b|insufficient lamports|ResultWithNegativeLamports/i.test(sim)) {
    heldPreview.simulation = `Simulation: Not enough SOL on this wallet's Solana key to pay ${rentSol} of rent. Nothing was sent.`;
  } else if (/Custom"\s*:\s*9\b|custom program error: 0x9\b/i.test(sim)) {
    heldPreview.simulation = "Simulation: The vault accounts in this transaction do not match. Nothing was sent. Review it again.";
  } else if (/Custom"\s*:\s*10\b|custom program error: 0xa\b/i.test(sim)) {
    heldPreview.simulation = "Simulation: This vault's rent is too low for the network. Nothing was sent. Review it again.";
  }
  return heldPreview;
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

export async function suggestedChain(): Promise<"solana" | "starknet" | "xlayer" | null> {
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

export async function rememberChain(origin: string, chain: "solana" | "starknet" | "xlayer") {
  const map = { ...((await store.getLocal("dappChains")) ?? {}), [origin]: chain };
  await store.setLocal("dappChains", map);
}

interface JupiterQuoteBody {
  inAmount: string;
  outAmount: string;
  inputMint: string;
  outputMint: string;
  otherAmountThreshold?: string;
  priceImpactPct?: string | number;
  routePlan?: { swapInfo?: { label?: string } }[];
  platformFee?: { amount?: string; feeBps?: number } | null;
  swapUsdValue?: number;
  swapMode?: string;
  timeTaken?: number;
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

const FEE_LOOKUP_FAILED = "Could not read the fee account. Try again.";
const feeAccountCache = new Map<string, { tokenProgram: string; decimals?: number }>();

async function rpcRetry<T>(method: string, params: unknown[]): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await rpc<T>(method, params); }
    catch (error) {
      last = error;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
    }
  }
  throw last instanceof Error ? last : new Error(FEE_LOOKUP_FAILED);
}

/** Mint owner plus whether the fee wallet's account for that token is already on chain. */
async function feeAccountState(feeWallet: string, mint: string): Promise<{ tokenProgram: string; ataExists: boolean; decimals?: number }> {
  const cached = feeAccountCache.get(`${feeWallet}:${mint}`);
  if (cached) return { ...cached, ataExists: true };
  try {
    const mintInfo = await rpcRetry<MintAccountInfo>("getAccountInfo", [mint, { encoding: "jsonParsed" }]);
    const tokenProgram = mintInfo.value?.owner ?? "";
    const known = feeMintDisplay(mint);
    const decimals = mintDecimals(mintInfo.value, known?.decimals);
    if (tokenProgram !== TOKEN_PROGRAM && tokenProgram !== TOKEN_2022_PROGRAM) {
      return { tokenProgram, ataExists: false, decimals };
    }
    const account = swapFeeAccount(feeWallet, mint, tokenProgram);
    const ata = await rpcRetry<{ value: { owner?: string } | null }>("getAccountInfo", [account, { encoding: "base64" }]);
    const ataExists = !!ata.value && ata.value.owner === tokenProgram;
    if (ataExists) feeAccountCache.set(`${feeWallet}:${mint}`, { tokenProgram, decimals });
    return { tokenProgram, ataExists, decimals };
  } catch {
    throw new Error(FEE_LOOKUP_FAILED);
  }
}

async function fetchJupiterQuote(url: string): Promise<JupiterQuoteBody> {
  const res = await fetch(url);
  if (!res.ok) throw new Error("Jupiter did not return a quote");
  return await res.json() as JupiterQuoteBody;
}

/** Direct hop legs first, then a wider route if Jupiter has no direct pair. */
async function quoteHopPair(base: string, inputMint: string, outputMint: string, amount: string, bps: number, version: "V2" | null, slip: number, maxAccounts: number) {
  const once = async (direct: boolean) => {
    const first = await fetchJupiterQuote(`${base}${jupiterQuotePath(inputMint, WSOL, amount, bps, version, slip, undefined, maxAccounts, direct)}`);
    if (!/^[0-9]+$/.test(first.outAmount) || first.outAmount === "0") throw new Error("Jupiter did not return a quote");
    const second = await fetchJupiterQuote(`${base}${jupiterQuotePath(WSOL, outputMint, first.outAmount, 0, null, slip, undefined, maxAccounts, direct)}`);
    return { first, second };
  };
  try { return await once(true); }
  catch { return await once(false); }
}

const FEE_UNCOLLECTED = "This swap cannot collect the Aetherbase fee.";

async function chargedFee(feeWallet: string, inputMint: string, outputMint: string, bps: number) {
  const picked = feeMintForSwap(inputMint, outputMint);
  if (!picked || !feeWallet) throw new Error(FEE_UNCOLLECTED);
  const looked = await feeAccountState(feeWallet, picked.mint);
  const charge = feeCharge({ inputMint, outputMint, feeWallet, tokenProgram: looked.tokenProgram, ataExists: looked.ataExists });
  const display = feeMintDisplay(picked.mint, looked.decimals);
  if (!looked.ataExists) throw new Error(FEE_UNCOLLECTED);
  if (!charge || !display || bps <= 0) throw new Error(FEE_UNCOLLECTED);
  return { picked, looked, charge, display };
}

export async function jupiterQuote(inputMint: string, outputMint: string, amount: string, chargeFee = true, slippageBps = 50) {
  const c = await cluster();
  const base = SOLANA_CLUSTERS[c].jupiter;
  if (!base) throw new Error("Jupiter quotes run on Solana mainnet");
  const tier = chargeFee ? await holderSwapFeeBps(liveImportedSecret()) : null;
  const holderTier = tier?.tierShort;
  const actionsFree = tier?.actionsFree === true;
  const slip = slippageBpsOf(slippageBps);
  const hop = !!tier && tier.bps > 0 && swapNeedsSolHop(inputMint, outputMint);
  if (hop) {
    const feeWallet = configuredSwapFeeWallet();
    const fee = await chargedFee(feeWallet, WSOL, WSOL, tier.bps);
    const { first, second } = await quoteHopPair(base, inputMint, outputMint, amount, tier.bps, fee.charge.instructionVersion, slip, 32);
    const feeAmount = swapFeeRaw(first.outAmount, first.platformFee?.amount, tier.bps, "output");
    return {
      ...second,
      inputMint,
      outputMint,
      inAmount: first.inAmount,
      outAmount: second.outAmount,
      otherAmountThreshold: second.otherAmountThreshold,
      priceImpactPct: combinedPriceImpact(first.priceImpactPct, second.priceImpactPct),
      routePlan: [...(first.routePlan ?? []), ...(second.routePlan ?? [])],
      platformFee: first.platformFee,
      holderTier,
      actionsFree,
      hop: { first, second, feeAccount: fee.charge.account },
      aetherFee: {
        bps: tier.bps,
        amount: feeAmount,
        mint: WSOL,
        account: fee.charge.account,
        symbol: "SOL",
        decimals: 9,
        side: "output" as const,
      },
    };
  }
  const feeWallet = tier && tier.bps > 0 ? configuredSwapFeeWallet() : "";
  const picked = tier && tier.bps > 0 ? feeMintForSwap(inputMint, outputMint) : null;
  const fee = picked && feeWallet ? await chargedFee(feeWallet, inputMint, outputMint, tier!.bps) : null;
  const quoteBps = !tier ? null : tier.bps === 0 ? 0 : fee ? tier.bps : null;
  const path = jupiterQuotePath(inputMint, outputMint, amount, quoteBps, quoteBps && quoteBps > 0 ? fee?.charge.instructionVersion : null, slip);
  const quote = await fetchJupiterQuote(`${base}${path}`);
  if (quoteBps == null || !fee) return { ...quote, aetherFee: null, holderTier, actionsFree };
  const basis = fee.picked.side === "input" ? quote.inAmount : quote.outAmount;
  const reported = fee.picked.side === "output" ? quote.platformFee?.amount : undefined;
  return {
    ...quote,
    holderTier,
    actionsFree,
    aetherFee: {
      bps: quoteBps,
      amount: quoteBps === 0 ? "0" : swapFeeRaw(basis, reported, quoteBps, fee.picked.side),
      mint: fee.picked.mint,
      account: quoteBps > 0 ? fee.charge.account : "",
      symbol: fee.display.symbol,
      decimals: fee.display.decimals,
      side: fee.picked.side,
    },
  };
}

/**
 * A jup.ag order, rebuilt from the public lite quote and swap-instructions
 * APIs. The vault is `userPublicKey`. RFQ and JupiterZ are excluded. The
 * returned transaction is unsigned; the wallet wraps it on the sign request.
 */
export async function jupiterLiteOrder(rawUrl: string, accountId: string, index: number, bodyText = ""): Promise<Record<string, unknown> | null> {
  const query = jupiterOrderQuery(rawUrl, bodyText);
  if (!query) return null;
  const rec = await vaultRecord(accountId, index);
  // The taker is the vault address. A full overview lists every token account
  // and is what was using up the relayer's read budget before this quote ran.
  const id = await identity(rec.identityIndex);
  id.ed.secretKey.fill(0);
  const taker = b58encode(id.pda.address);
  if (!taker) return null;
  const meta = SOLANA_CLUSTERS[await cluster()];
  if (!meta.jupiter) return null;
  const tier = await holderSwapFeeBps(liveImportedSecret());
  const hop = tier.bps > 0 && swapNeedsSolHop(query.inputMint, query.outputMint);
  let quote: JupiterQuoteBody;
  let instructions: ReturnType<typeof quotedSwapInstructions>;
  let lookups: { key: Uint8Array; addresses: Uint8Array[] }[] = [];
  if (hop) {
    const built = await jupiterQuote(query.inputMint, query.outputMint, query.amount, true, query.slippageBps);
    const hopQuote = "hop" in built ? built.hop : null;
    if (!hopQuote) return null;
    const firstIx = await fetch(`${meta.jupiter}/swap/v1/swap-instructions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        quoteResponse: hopQuote.first,
        userPublicKey: taker,
        wrapAndUnwrapSol: false,
        dynamicComputeUnitLimit: false,
        feeAccount: hopQuote.feeAccount,
      }),
    });
    const secondIx = await fetch(`${meta.jupiter}/swap/v1/swap-instructions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        quoteResponse: hopQuote.second,
        userPublicKey: taker,
        wrapAndUnwrapSol: false,
        dynamicComputeUnitLimit: false,
        useTokenLedger: true,
      }),
    });
    if (!firstIx.ok || !secondIx.ok) return null;
    const firstRoute = await firstIx.json() as JupiterSwapInstructions;
    const secondRoute = await secondIx.json() as JupiterSwapInstructions;
    const wsolAta = b58encode(associatedTokenAddress(b58decode(taker), b58decode(WSOL)));
    const openedWsol = !(await accountExists(wsolAta));
    instructions = assembleHopInstructions(firstRoute, secondRoute, openedWsol ? closeHopWsol(taker, taker) : null);
    quote = built;
    const seen = new Set<string>();
    for (const key of [...(firstRoute.addressLookupTableAddresses ?? []), ...(secondRoute.addressLookupTableAddresses ?? [])]) {
      if (seen.has(key)) continue;
      seen.add(key);
      lookups.push({ key: b58decode(key), addresses: await lookupTableAddresses(b58decode(key)) });
    }
  } else {
    const feeWallet = tier.bps > 0 ? configuredSwapFeeWallet() : "";
    const picked = feeMintForSwap(query.inputMint, query.outputMint);
    let looked: Awaited<ReturnType<typeof feeAccountState>> | null = null;
    try { looked = picked && feeWallet ? await feeAccountState(feeWallet, picked.mint) : null; }
    catch (error) { throw error instanceof Error ? error : new Error(FEE_LOOKUP_FAILED); }
    const charge = looked && feeWallet && picked
      ? feeCharge({ inputMint: query.inputMint, outputMint: query.outputMint, feeWallet, tokenProgram: looked.tokenProgram, ataExists: looked.ataExists })
      : null;
    if (tier.bps > 0 && !charge) return null;
    const quoteBps = tier.bps === 0 ? 0 : charge ? tier.bps : null;
    const path = jupiterQuotePath(query.inputMint, query.outputMint, query.amount, quoteBps, quoteBps && quoteBps > 0 ? charge?.instructionVersion : null, query.slippageBps, undefined, 64, false);
    quote = await fetchJupiterQuote(`${meta.jupiter}${path}`);
    const ixBody: Record<string, unknown> = {
      quoteResponse: quote,
      userPublicKey: taker,
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: false,
    };
    if (charge && quoteBps && quoteBps > 0) ixBody.feeAccount = charge.account;
    const ixRes = await fetch(`${meta.jupiter}/swap/v1/swap-instructions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(ixBody),
    });
    if (!ixRes.ok) return null;
    const route = await ixRes.json() as JupiterSwapInstructions;
    instructions = quotedSwapInstructions(route);
    for (const key of route.addressLookupTableAddresses ?? []) {
      lookups.push({ key: b58decode(key), addresses: await lookupTableAddresses(b58decode(key)) });
    }
  }
  const ids = instructions.map((ix) => ix.programId);
  if (rfqRouteMessage(ids)) return null;
  const blockhash = await rpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const tx = compileQuotedSwap({
    vault: b58decode(taker),
    blockhash: b58decode(blockhash.value.blockhash),
    instructions,
    lookups,
  });
  const costs = quotedCosts(instructions);
  const prices = await solanaPrices([query.inputMint, query.outputMint]).catch(() => ({} as Record<string, number>));
  const decimals = await Promise.all([mintDecimalsOf(query.inputMint), mintDecimalsOf(query.outputMint)]);
  const inUsd = usdOf(quote.inAmount, decimals[0], prices[query.inputMint]);
  const outUsd = usdOf(quote.outAmount, decimals[1], prices[query.outputMint]);
  const swapUsd = typeof quote.swapUsdValue === "number" ? quote.swapUsdValue : inUsd;
  return jupiterOrderResponse({
    inputMint: query.inputMint,
    outputMint: query.outputMint,
    taker,
    slippageBps: query.slippageBps,
    quote,
    transaction: bytesToBase64(tx),
    transactionVersion: tx[0] === 0x81 ? 1 : 0,
    lastValidBlockHeight: String(blockhash.value.lastValidBlockHeight),
    inUsdValue: inUsd || swapUsd,
    outUsdValue: outUsd || swapUsd,
    signatureFeeLamports: 5_000,
    prioritizationFeeLamports: costs.prioritizationFeeLamports,
    rentFeeLamports: costs.rentFeeLamports,
    requestId: crypto.randomUUID(),
  });
}

async function mintDecimalsOf(mint: string): Promise<number> {
  if (mint === WSOL) return 9;
  const meta = SOLANA_CLUSTERS[await cluster()];
  if (mint === meta.usdc || mint === USDT_MINT || mint === PYUSD_MINT || mint === CASH_MINT || mint === JUPUSD_MINT || mint === USDG_MINT) return 6;
  const info = await rpc<{ value: { data?: [string, string] } | null }>("getAccountInfo", [mint, { encoding: "base64" }]).catch(() => ({ value: null }));
  const raw = info.value?.data?.[0] ? Uint8Array.from(atob(info.value.data[0]), (ch) => ch.charCodeAt(0)) : new Uint8Array();
  return raw.length > 44 ? raw[44] : 0;
}

function usdOf(raw: string, decimals: number, price: number | undefined): number {
  if (!price || !/^[0-9]+$/.test(raw) || decimals < 0 || decimals > 18) return 0;
  const usd = Number(raw) / 10 ** decimals * price;
  return Number.isFinite(usd) ? usd : 0;
}

const RENT_SYSVAR = "SysvarRent111111111111111111111111111111111";

async function accountExists(address: string): Promise<boolean> {
  try {
    const info = await rpcRetry<{ value: unknown }>("getAccountInfo", [address, { encoding: "base64" }]);
    return !!info.value;
  } catch {
    throw new Error("Could not read this account. Try again.");
  }
}

async function accountSnapshot(address: string): Promise<{ exists: boolean; lamports: bigint; amount: bigint }> {
  const info = await rpc<{ value: { lamports: number; owner?: string; data: [string, string] } | null }>("getAccountInfo", [address, { encoding: "base64" }]).catch(() => ({ value: null }));
  if (!info.value) return { exists: false, lamports: 0n, amount: 0n };
  const raw = Uint8Array.from(atob(info.value.data[0]), (ch) => ch.charCodeAt(0));
  const amount = raw.length >= 72 ? new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getBigUint64(64, true) : 0n;
  return { exists: true, lamports: BigInt(info.value.lamports), amount };
}

async function rentSysvarBytes(): Promise<Uint8Array> {
  const info = await rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [RENT_SYSVAR, { encoding: "base64" }]);
  if (!info.value?.data?.[0]) throw new Error("could not read rent");
  return Uint8Array.from(atob(info.value.data[0]), (ch) => ch.charCodeAt(0));
}

async function tokenAccountRent(): Promise<bigint> {
  return rentExemptLamports(await rentSysvarBytes(), TOKEN_ACCOUNT_SIZE);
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
    const net = await cluster();
    if (net === "edgenet" || net === "vector") return { swept: false };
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
        body: await relayPayload(bytes),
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

export async function prepareSolSwap(index: number, accountId: string, sol: string, slippageBps = 50, given?: unknown, payMint = "", receiveMint = ""): Promise<SolanaPreview & { holdId: string }> {
  const c = await cluster();
  const meta = SOLANA_CLUSTERS[c];
  if (!meta.jupiter) throw new Error("Swaps run on Solana mainnet");
  const slip = slippageBpsOf(slippageBps);
  const inputMint = !payMint || payMint === "SOL" ? WSOL : payMint;
  const outputMintText = receiveMint || meta.usdc;
  if (inputMint !== WSOL) return prepareTokenSwap(index, accountId, sol, slip, inputMint, outputMintText);
  const lamports = parseDecimal(sol, 9);
  if (lamports == null) throw new Error(sol.trim() ? "Use at most 9 decimal places." : "enter an amount");
  if (lamports <= 0n) throw new Error("enter an amount");
  const rec = await vaultRecord(accountId, index);
  const overview = await solanaOverview(rec.identityIndex, accountId);
  if (!overview.exists) throw new Error("this vault is not on chain yet");
  if (lamports > BigInt(overview.sol || "0")) throw new Error("Not enough SOL. Max leaves the vault account its rent.");
  const compile = async (quote: Awaited<ReturnType<typeof jupiterQuote>>) => {
    const { aetherFee, actionsFree, holderTier, ...quoteResponse } = quote;
    const keys = await pair(rec.identityIndex, rec.signingIndex);
    try {
      const vault = b58decode(overview.address);
      const outputMint = b58decode(outputMintText);
      const destination = associatedTokenAddress(vault, outputMint);
      const ixBody: Record<string, unknown> = {
        quoteResponse,
        userPublicKey: b58encode(keys.ed.publicKey),
        destinationTokenAccount: b58encode(destination),
        wrapAndUnwrapSol: true,
        dynamicComputeUnitLimit: false,
        skipUserAccountsRpcCalls: true,
      };
      if (aetherFee?.account) ixBody.feeAccount = aetherFee.account;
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
      const pools = await solPools(overview.address);
      const needSweep = pools.purseFree < plan.withdraw && pools.vaultFree > 0n;
      const info = await relayerInfo();
      const build = () => compileSigned({
        vault, identityIndex: rec.identityIndex, signingIndex: rec.signingIndex, pq: "falcon",
        ixs: needSweep ? [{ nonce, action: solTransferAction(vault, 0n) }, { nonce: nonce + 1n, action }] : [{ nonce, action }],
        signUser: true,
        compile: ({ feePayer, user: signer, blockhash, datas }) => compileSplitSwap({
          feePayer, user: signer, vault, blockhash, withdrawData: datas[datas.length - 1], outputMint, inner,
          closeUserAta,
          sweepLamports: info ? signerRow.lamports : 0n,
          purse: pools.purse,
          sweepData: needSweep ? datas[0] : undefined,
        }),
      });
      const impact = Number(quote.priceImpactPct);
      const after = BigInt(overview.sol || "0") - plan.net;
      const outDecimals = outputMintText === meta.usdc || outputMintText === USDT_MINT ? 6 : outputMintText === WSOL ? 9 : 6;
      const outSymbol = outputMintText === meta.usdc ? "USDC" : outputMintText === USDT_MINT ? "USDT" : outputMintText === WSOL ? "SOL" : "token";
      const tokenRent = plan.net > lamports ? plan.net - lamports : 0n;
      const lines = swapPreviewLines(
        { symbol: "SOL", amount: lamports.toString(), decimals: 9, mint: WSOL },
        { symbol: outSymbol, amount: quote.otherAmountThreshold ?? quote.outAmount, decimals: outDecimals, mint: outputMintText },
        inner.length,
        actionsFree ? undefined : aetherFee ? { amount: aetherFee.amount, decimals: aetherFee.decimals, symbol: aetherFee.symbol, bps: aetherFee.bps } : undefined,
        tokenRent,
      );
      const freeLine = displayedSwapFee(!!actionsFree, aetherFee);
      if (freeLine && actionsFree) lines.push(freeLine);
      const receive = lines.find((line) => line.label === "You receive");
      if (receive) receive.value = `${formatAmount(quote.outAmount, outDecimals)} ${outSymbol}`;
      const receiveAt = lines.findIndex((line) => line.label === "You receive");
      if (receiveAt >= 0) {
        lines.splice(receiveAt + 1, 0, {
          label: "Minimum received",
          value: `${formatAmount(quote.otherAmountThreshold ?? quote.outAmount, outDecimals)} ${outSymbol}`,
        });
      }
      const venue = routeLabel(quote.routePlan);
      const preview: SolanaPreview = {
        cluster: meta.label,
        address: overview.address,
        nonce: overview.nonce,
        lines: [
          ...lines,
          ...(holderTier ? [{ label: HOLDER_COPY.yourTier, value: holderTier }] : []),
          { label: "Price impact", value: formatImpact(impact) },
          { label: "Venue", value: venue },
          { label: "Network fee", value: info ? "Paid by the relayer" : HOLDER_COPY.chainFee },
          { label: "Slippage", value: `${(slip / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%` },
          { label: "Balance after", value: `${formatToken(after < 0n ? 0n : after, 9)} SOL` },
        ],
        signatures: ["Ed25519", "Falcon-512"],
        feePayer: info ? "Relayer submits this" : "No relayer set, so this cannot be sent",
        relayer: info?.url,
      };
      const activity = { amount: `${formatToken(lamports, 9, 9)} SOL to ${outSymbol}`, received: `${formatAmount(quote.outAmount, outDecimals)} ${outSymbol}` };
      return finishHold(preview, build, info, {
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
  const offered = quoteMatchesSpend(given as { inAmount?: string; inputMint?: string; outputMint?: string; outAmount?: string; at?: number }, lamports, WSOL, outputMintText)
    ? stripQuoteClock(given)
    : null;
  const quote = offered ?? await jupiterQuote(WSOL, outputMintText, lamports.toString(), true, slip);
  return compile(quote);
}

/** Token to any mint, including Token-2022. Jupiter runs as vault CPI because the tokens already sit in the vault. */
async function prepareTokenSwap(index: number, accountId: string, amount: string, slip: number, inputMint: string, outputMint: string): Promise<SolanaPreview & { holdId: string }> {
  const rec = await vaultRecord(accountId, index);
  const overview = await solanaOverview(rec.identityIndex, accountId);
  if (!overview.exists) throw new Error("this vault is not on chain yet");
  const token = overview.tokens.find((row) => row.mint === inputMint);
  if (!token) throw new Error("This vault does not hold that token.");
  const raw = parseDecimal(amount, token.decimals);
  if (raw == null || raw <= 0n) throw new Error("enter an amount");
  if (raw > BigInt(token.amount)) throw new Error(`Not enough ${token.symbol} for this swap.`);
  const meta = SOLANA_CLUSTERS[await cluster()];
  const quote = await jupiterQuote(inputMint, outputMint, raw.toString(), true, slip);
  const { aetherFee, actionsFree, holderTier, hop, ...quoteResponse } = quote as typeof quote & { hop?: { first: JupiterQuoteBody; second: JupiterQuoteBody; feeAccount: string } };
  const vault = b58decode(overview.address);
  const outProgram = b58decode(TOKEN_PROGRAM);
  const destination = associatedTokenAddress(vault, b58decode(outputMint), outProgram);
  const fetchRoute = async (body: Record<string, unknown>) => {
    const ixRes = await fetch(`${meta.jupiter}/swap/v1/swap-instructions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!ixRes.ok) throw new Error("Jupiter did not return a route for this pair.");
    return await ixRes.json() as JupiterSwapInstructions;
  };
  let inner: ReturnType<typeof innerSwapInstructions>;
  let hopLegs: ReturnType<typeof innerSwapInstructions>[] | null = null;
  try {
    if (hop) {
      const wsolAta = associatedTokenAddress(vault, b58decode(WSOL));
      const firstRoute = await fetchRoute({
        quoteResponse: hop.first,
        userPublicKey: overview.address,
        destinationTokenAccount: b58encode(wsolAta),
        wrapAndUnwrapSol: false,
        dynamicComputeUnitLimit: false,
        skipUserAccountsRpcCalls: true,
        feeAccount: hop.feeAccount,
      });
      const secondRoute = await fetchRoute({
        quoteResponse: hop.second,
        userPublicKey: overview.address,
        destinationTokenAccount: b58encode(destination),
        wrapAndUnwrapSol: false,
        dynamicComputeUnitLimit: false,
        skipUserAccountsRpcCalls: true,
        useTokenLedger: true,
      });
      if (!secondRoute.tokenLedgerInstruction) throw new Error("Jupiter did not return a route for this pair.");
      const openedWsol = !(await accountExists(b58encode(wsolAta)));
      const close = openedWsol ? closeHopWsol(overview.address, overview.address) : null;
      const firstSetup = hopSetupInstructions(firstRoute);
      const firstSwap = hopSwapInstructions(firstRoute);
      const secondSwap = withoutRepeatedAtaCreates([...firstSetup, ...firstSwap], hopRouteInstructions(secondRoute));
      inner = [...firstSetup, secondRoute.tokenLedgerInstruction, ...firstSwap, ...secondSwap, ...(close ? [close] : [])];
      hopLegs = hopVaultLegs(
        withoutVaultAtaCreates(overview.address, firstSetup),
        secondRoute.tokenLedgerInstruction,
        withoutVaultAtaCreates(overview.address, firstSwap),
        withoutVaultAtaCreates(overview.address, secondSwap),
        close,
      );
      for (const leg of hopLegs) {
        if (leg.length > 8) throw new Error("this route needs more than 8 instructions");
        for (const ix of leg) if (ix.accounts.length > 32) throw new Error("this route uses more than 32 accounts in one instruction");
      }
    } else {
      const ixBody: Record<string, unknown> = {
        quoteResponse,
        userPublicKey: overview.address,
        destinationTokenAccount: b58encode(destination),
        wrapAndUnwrapSol: false,
        dynamicComputeUnitLimit: false,
        skipUserAccountsRpcCalls: true,
      };
      if (aetherFee?.account) ixBody.feeAccount = aetherFee.account;
      const route = await fetchRoute(ixBody);
      inner = innerSwapInstructions(route);
      if (outputMint === WSOL) inner = withSolUnwrap(overview.address, inner);
    }
  }
  catch (e) { throw new Error(e instanceof Error ? e.message : "This route does not fit in the vault."); }
  const routeLegs = (hopLegs ?? [inner]).map((leg) => withoutVaultAtaCreates(overview.address, leg));
  const routeInner = routeLegs[0]!;
  const nonce = BigInt(overview.nonce);
  const pq = await pqScheme(accountId, rec.identityIndex, rec);
  const info = await relayerInfo();
  const payer = await signingIdentity(rec.identityIndex, rec.signingIndex);
  const missing: AtaOpen[] = [];
  for (const open of vaultPaidAtaOpens(overview.address, inner)) {
    const row = await accountSnapshot(open.ata);
    if (row.exists) continue;
    missing.push({
      ata: b58decode(open.ata),
      owner: b58decode(open.owner),
      mint: b58decode(open.mint),
      tokenProgram: b58decode(open.tokenProgram),
    });
  }
  const ataRent = missing.length ? await tokenAccountRent() : 0n;
  const rentTotal = ataRent * BigInt(missing.length);
  if (missing.length && BigInt(overview.sol || "0") < rentTotal) {
    throw new Error(`Opening the output token account needs ${formatToken(rentTotal, 9, 9)} SOL. It is paid from the purse.`);
  }
  const rentAction = missing.length ? solTransferAction(payer, rentTotal) : null;
  const pools = missing.length ? await solPools(overview.address) : null;
  const needSweep = !!pools && pools.purseFree < rentTotal && pools.vaultFree > 0n;
  const sweepAction = needSweep ? solTransferAction(vault, 0n) : null;
  let nextNonce = nonce;
  const swapIxs: { nonce: bigint; action: Uint8Array }[] = [];
  if (sweepAction) { swapIxs.push({ nonce: nextNonce, action: sweepAction }); nextNonce += 1n; }
  if (rentAction) { swapIxs.push({ nonce: nextNonce, action: rentAction }); nextNonce += 1n; }
  for (const leg of routeLegs) {
    swapIxs.push({ nonce: nextNonce, action: swapCpiAction(vault, leg) });
    nextNonce += 1n;
  }
  const build = () => compileSigned({
    vault, identityIndex: rec.identityIndex, signingIndex: rec.signingIndex, pq,
    ixs: swapIxs,
    signUser: missing.length > 0,
    compile: ({ feePayer, user, blockhash, datas }) => {
      try {
        const spendAt = datas.length - routeLegs.length;
        return compileVaultSwap({
          feePayer, vault, blockhash, spendData: datas[spendAt]!, inner: routeInner, lookups: [],
          user, rentData: rentAction ? datas[sweepAction ? 1 : 0] : undefined, opens: missing,
          purse: missing.length ? pools!.purse : undefined,
          sweepData: sweepAction ? datas[0] : undefined,
          follow: routeLegs[1] ? { spendData: datas[spendAt + 1]!, inner: routeLegs[1] } : undefined,
        });
      } catch (e) {
        const text = e instanceof Error ? e.message : String(e);
        if (/1232|4096|too large|lookup|too many addresses/i.test(text)) {
          throw new Error("This route is too large to wrap through the vault. Try a smaller amount or a more direct pair. Address lookup tables cannot be used on this path.");
        }
        throw e;
      }
    },
  });
  const out = outputMint === WSOL ? { symbol: "SOL", decimals: 9 } : mintMeta(outputMint, overview.tokens);
  const outText = formatToken(BigInt(quote.outAmount), out.decimals, out.decimals);
  const preview: SolanaPreview = {
    cluster: meta.label,
    address: overview.address,
    nonce: overview.nonce,
    lines: [
      { label: "You pay", value: `${formatToken(raw, token.decimals, token.decimals)} ${token.symbol}` },
      { label: "You receive", value: `${outText} ${out.symbol}` },
      ...(() => {
        const line = displayedSwapFee(!!actionsFree, aetherFee);
        return line ? [line] : [];
      })(),
      ...(holderTier ? [{ label: HOLDER_COPY.yourTier, value: holderTier }] : []),
      ...(missing.length ? [{ label: "Token account rent", value: `${formatToken(rentTotal, 9, 9)} SOL from the vault, to open the output account` }] : []),
      ...(outputMint === WSOL ? [{ label: "Unwrap", value: "Wrapped SOL is closed into the vault as native SOL" }] : []),
      { label: "Venue", value: routeLabel(quote.routePlan) },
      { label: "Network fee", value: info ? "Paid by the relayer" : HOLDER_COPY.chainFee },
    ],
    signatures: pq === "mldsa" ? ["ML-DSA-44"] : ["Ed25519", "Falcon-512"],
    feePayer: info ? "Relayer submits this" : "No relayer set, so this cannot be sent",
    relayer: info?.url,
  };
  return finishHold(preview, build, info, {
    accountId, kind: "swap", symbol: token.symbol,
    amount: `${formatToken(raw, token.decimals, token.decimals)} ${token.symbol} to ${out.symbol}`,
    received: outText,
  });
}

/** Drop the screen's clock so Jupiter sees the quote it issued. */
function stripQuoteClock(given: unknown): Awaited<ReturnType<typeof jupiterQuote>> {
  const row = { ...(given as Record<string, unknown>) };
  delete row.at;
  return row as Awaited<ReturnType<typeof jupiterQuote>>;
}

function plainSpendError(error: string | undefined): string {
  if (!error) return "";
  if (/custom program error: 0x4\b|"Custom"\s*:\s*4\b/i.test(error)) return "This request expired. Try again.";
  return error;
}

function simText(err: unknown): string {
  if (!err) return "";
  return typeof err === "string" ? err : JSON.stringify(err);
}

function simulationLine(err: unknown): string {
  if (!err) return "Simulation succeeded";
  const loaded = loadedAccountsMessage(err);
  if (loaded) return loaded;
  const plain = plainSpendError(simText(err));
  if (plain !== simText(err)) return plain;
  return `Simulation: ${plain}`;
}

/** Sign for the review. If that signature is already outside the program window, sign once more. */
async function simulateBuilt(build: () => Promise<Uint8Array>, commitment?: "confirmed"): Promise<{ bytes: Uint8Array; err: unknown }> {
  let bytes = await build();
  let err = await simulate(bytes, commitment);
  if (isExpiredSpend(simText(err))) {
    bytes = await build();
    err = await simulate(bytes, commitment);
  }
  return { bytes, err };
}

async function signPreviewOf(owner: string, bytes: Uint8Array): Promise<SignPreviewJson> {
  if (!owner) return unavailablePreview();
  const signal = AbortSignal.timeout(PREVIEW_MS);
  const call: PreviewCall = (method, params) => previewRpc(method, params, signal);
  try {
    const sign = await previewWrapped({
      owner,
      purse: b58encode(findPursePda(b58decode(owner)).address),
      wrapped: bytes,
      requested: [],
      call,
    });
    return previewToJson(sign);
  } catch {
    return unavailablePreview();
  }
}

async function finishHold(preview: SolanaPreview, bytesOrBuild: Uint8Array | (() => Promise<Uint8Array>), info: { url: string } | null, book?: SolanaBook, opts: { shared?: boolean; after?: () => Promise<void>; follow?: () => Promise<Uint8Array[]> } = {}): Promise<SolanaPreview & { holdId: string }> {
  const build = typeof bytesOrBuild === "function" ? bytesOrBuild : async () => bytesOrBuild;
  // Members act seconds after each other, so a shared step is checked against confirmed state.
  const reviewed = await simulateBuilt(build, opts.shared ? "confirmed" : undefined);
  const sharedError = opts.shared && reviewed.err ? sharedErrorText(simText(reviewed.err)) : null;
  preview.simulation = sharedError ? `Simulation: ${sharedError}` : simulationLine(reviewed.err);
  const perk = await holderSwapFeeBps(liveImportedSecret()).catch(() => null);
  preview.actionsFree = perk?.actionsFree === true;
  preview.supplyKnown = perk?.supplyKnown === true;
  // The balance preview reads a vault's own spends. A shared step's lines already say what it does.
  if (!opts.shared) preview.signPreview = await signPreviewOf(preview.address, reviewed.bytes);
  const freeLine = displayedSwapFee(true, null);
  if (preview.actionsFree && freeLine && !preview.lines.some((line) => line.label === freeLine.label && line.value === freeLine.value)) {
    preview.lines.push(freeLine);
  }
  if (reviewed.err || !info) return { ...preview, holdId: "" };
  const holdId = crypto.randomUUID();
  held.set(holdId, { bytes: reviewed.bytes, preview, book, build, ...opts });
  return { ...preview, holdId };
}

async function simulate(bytes: Uint8Array, commitment?: "confirmed"): Promise<unknown> {
  const sim = await rpc<{ value: { err: unknown } }>("simulateTransaction", [
    bytesToBase64(bytes),
    { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, ...(commitment ? { commitment } : {}) },
  ]).catch((e: Error) => ({ value: { err: e.message } }));
  return sim.value.err;
}

interface CloseToken { address: Uint8Array; program: Uint8Array; amount: bigint }

/** Every token account the vault still owns, including empty ones, so close can reclaim their rent. */
async function tokenAccountsForClose(owner: Uint8Array): Promise<CloseToken[]> {
  const c = await cluster();
  const meta = SOLANA_CLUSTERS[c];
  if (await listsEveryToken()) {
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
    heapSize: heapFor(data),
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
    heapSize: heapFor(data),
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
  const pq = await pqScheme(accountId, fallback, rec);
  const meta = SOLANA_CLUSTERS[await cluster()];
  const vault = b58decode(overview.address);
  const info = await relayerInfo();
  const blockhash = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const hashBytes = b58decode(blockhash.value.blockhash);
  const unsignedPayer = await (async () => {
    if (info) return b58decode(info.feePayer);
    const tmp = await pair(rec.identityIndex, rec.signingIndex, pq);
    const pub = tmp.ed.publicKey;
    tmp.ed.secretKey.fill(0);
    return pub;
  })();
  const sigLabels = pq === "mldsa" ? ["ML-DSA-44"] : ["Ed25519", "Falcon-512"];

  if (step.kind === "stage") {
    if (step.index === rec.signingIndex) throw new Error("pick a different key");
    if (pq === "mldsa") {
      const seed = await seedFromWallet();
      const currentKeys = mldsaFromSeed(seed, rec.signingIndex);
      const nextKeys = mldsaFromSeed(seed, step.index);
      seed.fill(0);
      try {
        const message = stageMessageMldsa(vault, currentKeys.publicKey, nextKeys.publicKey);
        const mldsaSig = mldsaSign(message, currentKeys.secretKey);
        const data = stageMldsaInstruction(nextKeys.publicKey, mldsaSig);
        const hash = b58encode(mldsaPendingHash(nextKeys.publicKey));
        const bytes = vaultOnlyTx(unsignedPayer, vault, data, hashBytes);
        const preview = keyPreview(meta.label, overview, [
          { label: "Action", value: step.role === "rotate" ? "Stage a new signing key" : "Stage a recovery key" },
          { label: "Key", value: `${rec.signingIndex} → ${step.index}` },
        ], ["ML-DSA-44"], info?.url);
        const heldPreview = await finishHold(preview, bytes, info);
        return { ...heldPreview, hash, index: step.index };
      } finally {
        currentKeys.secretKey.fill(0);
        nextKeys.secretKey.fill(0);
      }
    }
    // LEGACY Falcon hybrid stage.
    const current = await pair(rec.identityIndex, rec.signingIndex, "falcon");
    const next = await pair(rec.identityIndex, step.index, "falcon");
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
    if (held > BigInt(vaultRentOf(raw))) throw new Error("withdraw the SOL above rent before closing the vault");
    const tokenAccounts = await tokenAccountsForClose(vault);
    if (tokenAccounts.some((row) => row.amount > 0n)) throw new Error("withdraw every token before closing the vault");
    const nonce = BigInt(overview.nonce);
    const build = () => compileSigned({
      vault, identityIndex: rec.identityIndex, signingIndex: rec.signingIndex, pq,
      ixs: [{ nonce, action: CLOSE_VAULT, tag: 6 }],
      signUser: false,
      compile: ({ feePayer, blockhash, datas }) => closeTx(feePayer, vault, rentPayer, tokenAccounts, datas[0], blockhash),
    });
    const preview = keyPreview(meta.label, overview, [
      { label: "Action", value: "Close the vault" },
      { label: "Rent returns to", value: b58encode(rentPayer) },
      { label: "Token accounts closed", value: String(tokenAccounts.length) },
    ], sigLabels, info?.url);
    return finishHold(preview, build, info);
  }

  const nonce = BigInt(overview.nonce);
  let action: Uint8Array;
  let signingIndex = rec.signingIndex;
  let tag = 1;
  let lines: { label: string; value: string }[];
  let expandAfter = false;
  if (step.kind === "rotate") {
    if (!rec.pending || rec.pending.role !== "rotate") throw new Error("stage a new key first");
    action = rotateAction(b58decode(rec.pending.hash));
    lines = [{ label: "Action", value: "Install the staged key" }, { label: "Key", value: `${rec.signingIndex} → ${rec.pending.index}` }];
    expandAfter = pq === "mldsa";
  } else if (step.kind === "setRecovery") {
    if (!rec.pending || rec.pending.role !== "recover") throw new Error("stage a recovery key first");
    const delay = BigInt(Math.max(0, Math.floor(step.delaySlots)));
    action = setRecoveryAction(delay, b58decode(rec.pending.hash));
    lines = [{ label: "Action", value: "Arm recovery" }, { label: "Delay", value: `${delay} slots` }, { label: "Key", value: String(rec.pending.index) }];
    expandAfter = pq === "mldsa";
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
    expandAfter = pq === "mldsa";
  } else {
    action = CANCEL_RECOVERY;
    lines = [{ label: "Action", value: "Cancel recovery" }];
  }
  const build = () => compileSigned({
    vault, identityIndex: rec.identityIndex, signingIndex, pq,
    ixs: [{ nonce, action, tag }],
    signUser: false,
    compile: ({ feePayer, blockhash, datas }) => {
      if (!expandAfter) return vaultOnlyTx(feePayer, vault, datas[0], blockhash);
      // After rotate / arm recovery / finish recovery, tag 8 re-prepares the ML-DSA key.
      const program = b58decode(SOLANA_PROGRAM_ID);
      return compileFitting({
        signers: [feePayer],
        writableUnsigned: [vault],
        readonlyUnsigned: [program],
        blockhash,
        instructions: [
          { program, accounts: [vault], data: datas[0] },
          { program, accounts: [vault], data: Uint8Array.of(8) },
          { program, accounts: [vault], data: Uint8Array.of(8) },
          { program, accounts: [vault], data: Uint8Array.of(8) },
        ],
        computeUnitLimit: V1_COMPUTE_UNITS,
        loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
      });
    },
  });
  const preview = keyPreview(meta.label, overview, lines, sigLabels, info?.url);
  return finishHold(preview, build, info);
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

let importedKey: { secret: Uint8Array; at: number } | null = null;

function liveImportedSecret(): Uint8Array | null {
  if (!importedKey || Date.now() - importedKey.at > 10 * 60 * 1000) return null;
  return importedKey.secret;
}
/** Mints already submitted in this protect session. A stale RPC read must not send them twice. */
let protectMovedMints = new Set<string>();
let protectMovedSol = false;

export function wipeImportedKey() {
  importedKey?.secret.fill(0);
  importedKey = null;
  protectMovedMints = new Set();
  protectMovedSol = false;
}

function rememberImport(secret: Uint8Array) {
  wipeImportedKey();
  importedKey = { secret, at: Date.now() };
}

/** Hold a persisted imported key in memory for the existing protect path. Does not save a second copy. */
export function armImportedProtect(secret: Uint8Array) {
  rememberImport(secret.slice());
}

function currentImport(): Uint8Array {
  if (!importedKey || Date.now() - importedKey.at > 10 * 60 * 1000) {
    wipeImportedKey();
    throw new Error("That key expired. Enter it again. It was kept in memory only, and it was not saved.");
  }
  return importedKey.secret;
}

export async function previewImport(accountId: string, index: number, mnemonic = "", privateKey = ""): Promise<{
  address: string;
  explanation: string;
  sol: string;
  tokens: { mint: string; amount: string; decimals: number; symbol: string; nft: boolean }[];
  batches: number;
}> {
  const derived = mnemonic.trim() ? keyFromMnemonic(mnemonic, 0) : keyFromPrivate(privateKey);
  rememberImport(derived.secretKey);
  const owner = derived.publicKey;
  const sol = await lamportsOf(owner);
  const tokens = await tokenBalances(owner, SOLANA_CLUSTERS[await cluster()].usdc);
  const assets: ImportAsset[] = [
    { kind: "sol", mint: "SOL", amount: sol, decimals: 9, symbol: "SOL" },
    ...tokens.map((row) => ({
      kind: (row.decimals === 0 ? "nft" : "token") as "nft" | "token",
      mint: row.mint, amount: BigInt(row.amount), decimals: row.decimals, symbol: row.symbol,
    })),
  ];
  return {
    address: publicFromSecret(derived.secretKey),
    explanation: QUANTUM_EXPOSURE,
    sol: sol.toString(),
    tokens: tokens.map((row) => ({ ...row, nft: row.decimals === 0 })),
    batches: planSweep(assets).length,
  };
}

export async function runImport(accountId: string, index: number): Promise<{ signatures: string[] }> {
  const secret = currentImport();
  const signatures: string[] = [];
  {
    const rec = await vaultRecord(accountId, index);
    const overview = await solanaOverview(rec.identityIndex, accountId);
    if (!overview.exists) throw new Error("Create the vault first, then move the funds in.");
    const info = await relayerInfo();
    if (!info) throw new Error("no relayer");
    const owner = secret.slice(32);
    const sol = await lamportsOf(owner);
    const tokens = await tokenBalances(owner, SOLANA_CLUSTERS[await cluster()].usdc);
    const assets: ImportAsset[] = [
      { kind: "sol", mint: "SOL", amount: sol, decimals: 9, symbol: "SOL" },
      ...tokens.map((row) => ({ kind: (row.decimals === 0 ? "nft" : "token") as "nft" | "token", mint: row.mint, amount: BigInt(row.amount), decimals: row.decimals, symbol: row.symbol })),
    ];
    const batches = planSweep(assets);
    const ataRent = await tokenAccountRent().catch(() => 754_475n);
    for (const batch of batches) {
      if (batch.sol <= 0n && batch.tokens.length === 0) continue;
      const blockhash = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
      const instructions: { program: Uint8Array; accounts: Uint8Array[]; data: Uint8Array }[] = [];
      const writable = [b58decode(overview.address)];
      const ataProgram = b58decode("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
      const vaultKey = b58decode(overview.address);
      let rentForCreates = 0n;
      for (const token of batch.tokens) {
        const mintInfo = await rpc<{ value: { owner?: string } | null }>("getAccountInfo", [token.mint, { encoding: "base64" }]).catch(() => ({ value: null }));
        const programId = mintInfo.value?.owner === TOKEN_2022_PROGRAM ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM;
        const program = b58decode(programId);
        const mint = b58decode(token.mint);
        const source = associatedTokenAddress(owner, mint, program);
        const destAta = associatedTokenAddress(vaultKey, mint, program);
        instructions.push({ program: ataProgram, accounts: [owner, destAta, vaultKey, mint, b58decode(SYSTEM_PROGRAM), program], data: Uint8Array.of(1) });
        const data = new Uint8Array(9);
        data[0] = 3;
        new DataView(data.buffer).setBigUint64(1, token.amount, true);
        instructions.push({ program, accounts: [source, destAta, owner], data });
        writable.push(source, destAta);
        rentForCreates += ataRent;
      }
      const solNow = batch.sol > 0n ? await lamportsOf(owner) : 0n;
      const solSend = solNow > rentForCreates ? solNow - rentForCreates : 0n;
      if (solSend > 0n) {
        const data = new Uint8Array(12);
        new DataView(data.buffer).setUint32(0, 2, true);
        new DataView(data.buffer).setBigUint64(4, solSend, true);
        instructions.push({ program: b58decode(SYSTEM_PROGRAM), accounts: [owner, vaultKey], data });
      }
      const readonly = [b58decode(SYSTEM_PROGRAM), b58decode(TOKEN_PROGRAM), b58decode(TOKEN_2022_PROGRAM), ataProgram];
      for (const ix of instructions) {
        if (!readonly.some((key) => sameBytes(key, ix.program))) readonly.push(ix.program);
        for (const account of ix.accounts) {
          if (writable.some((key) => sameBytes(key, account)) || sameBytes(account, owner)) continue;
          if (!readonly.some((key) => sameBytes(key, account))) readonly.push(account);
        }
      }
      const bytes = compileV1({
        signers: [b58decode(info.feePayer), owner],
        writableUnsigned: writable.filter((key, i, all) => all.findIndex((item) => sameBytes(item, key)) === i && !sameBytes(key, owner)),
        readonlyUnsigned: readonly.filter((key) => !sameBytes(key, owner) && !writable.some((item) => sameBytes(item, key))),
        blockhash: b58decode(blockhash.value.blockhash),
        instructions,
        computeUnitLimit: V1_COMPUTE_UNITS,
        loadedAccountsDataSizeLimit: SWAP_LOADED_DATA,
      });
      const messageLen = bytes.length - bytes[1] * 64;
      const seed = secret.slice(0, 32);
      try { bytes.set(signEd25519(bytes.subarray(0, messageLen), seed), messageLen + 64); }
      finally { seed.fill(0); }
      const res = await fetch(`${info.url}/v1/relay`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: await relayPayload(bytes),
      });
      const body = await res.json() as { signature?: string; error?: string };
      if (!res.ok || !body.signature) throw new Error(body.error || "the relayer refused the sweep");
      signatures.push(body.signature);
      if (accountId) {
        const { rememberWalletActivity } = await import("./activity.js");
        await rememberWalletActivity({
          id: body.signature,
          accountId,
          chain: "solana",
          cluster: await cluster(),
          kind: "protect",
          action: "Protect",
          summary: "Moved funds into the vault",
          at: Date.now(),
          status: "pending",
          schemeHint: "ed25519",
          signedByAccount: true,
        }).catch(() => {});
      }
    }
  }
  wipeImportedKey();
  return { signatures };
}

function cpiBalanceLines(plan: DappPlan): { label: string; value: string }[] {
  if (plan.kind !== "cpi") return [];
  const lines: { label: string; value: string }[] = [];
  for (const ix of plan.instructions) {
    const id = b58encode(ix.program);
    if (id === SYSTEM_PROGRAM && ix.data.length >= 12) {
      const lamports = new DataView(ix.data.buffer, ix.data.byteOffset + 4, 8).getBigUint64(0, true);
      lines.push({ label: "SOL move", value: `${formatToken(lamports, 9, 9)} SOL` });
    }
    if ((id === TOKEN_PROGRAM || id === TOKEN_2022_PROGRAM) && (ix.data[0] === 3 || ix.data[0] === 12) && ix.data.length >= 9) {
      const amount = new DataView(ix.data.buffer, ix.data.byteOffset + 1, 8).getBigUint64(0, true);
      lines.push({ label: "Token move", value: amount.toString() });
    }
  }
  if (!lines.length) lines.push({ label: "Balance changes", value: "Not listed as a plain transfer. Check the programs and the simulation." });
  return lines;
}

/** Rent of an empty system account, from the rent sysvar. */
async function emptyAccountRent(): Promise<bigint> {
  const sys = await rentSysvarBytes().catch(() => null);
  return sys ? rentExemptLamports(sys, 0) : BigInt(PURSE_RENT);
}

async function purseNeedsSeed(purse: Uint8Array): Promise<boolean> {
  const info = await rpc<{ value: { lamports?: number; data?: [string, string] } | null }>("getAccountInfo", [b58encode(purse), { encoding: "base64" }]);
  if (!info.value) return true;
  const len = info.value.data?.[0] ? atob(info.value.data[0]).length : 0;
  if (len !== 0) throw new Error("The vault purse is not a system account.");
  return BigInt(info.value.lamports ?? 0) < await emptyAccountRent();
}

/** SOL above each account's rent. A Max send can leave the purse at its floor while the data account still holds the rest. */
async function solPools(vaultAddress: string): Promise<{ vaultFree: bigint; purseFree: bigint; purse: Uint8Array; purseRent: bigint }> {
  const vault = b58decode(vaultAddress);
  const purse = findPursePda(vault).address;
  const [purseLamports, vaultLamports, vaultInfo, purseRent] = await Promise.all([
    lamportsOf(purse).catch(() => 0n),
    lamportsOf(vault).catch(() => 0n),
    rpc<{ value: { data?: [string, string] } | null }>("getAccountInfo", [vaultAddress, { encoding: "base64" }]).catch(() => ({ value: null })),
    emptyAccountRent(),
  ]);
  const sys = await rentSysvarBytes().catch(() => null);
  const vaultLen = vaultInfo.value?.data?.[0] ? atob(vaultInfo.value.data[0]).length : VAULT_LEN;
  const vaultRent = sys ? rentExemptLamports(sys, vaultLen) : BigInt(VAULT_RENT);
  return {
    vaultFree: vaultLamports > vaultRent ? vaultLamports - vaultRent : 0n,
    purseFree: purseLamports > purseRent ? purseLamports - purseRent : 0n,
    purse,
    purseRent,
  };
}

async function lookupTableAddresses(key: Uint8Array): Promise<Uint8Array[]> {
  const info = await rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [b58encode(key), { encoding: "base64" }]);
  if (!info.value?.data?.[0]) throw new Error("An address lookup table could not be loaded.");
  const raw = Uint8Array.from(atob(info.value.data[0]), (ch) => ch.charCodeAt(0));
  return lookupAddresses(raw);
}

export async function prepareDappTransactions(accountId: string, index: number, transactions: string[]): Promise<SolanaPreview & { holdId: string; blocked?: string }> {
  const rec = await vaultRecord(accountId, index);
  const overview = await solanaOverview(rec.identityIndex, accountId);
  if (!overview.address) throw new Error(overview.error || "the vault address is not available");
  const vault = b58decode(overview.address);
  const plans: { plan: DappPlan; lookups: AddressLookup[] }[] = [];
  for (const tx of transactions) {
    const bytes = Uint8Array.from(atob(tx), (c) => c.charCodeAt(0));
    let read = readDappTransaction(bytes, vault);
    let lookups: AddressLookup[] = [];
    if (!read.ok && read.lookupKeys?.length) {
      try {
        const tables = [];
        lookups = [];
        for (const key of read.lookupKeys) {
          const addresses = await lookupTableAddresses(key);
          tables.push(addresses);
          lookups.push({ key, addresses });
        }
        read = readDappTransaction(bytes, vault, tables);
      } catch (e) {
        const message = e instanceof Error ? e.message : "An address lookup table could not be loaded.";
        return {
          cluster: overview.clusterLabel, address: overview.address, nonce: overview.nonce,
          lines: [{ label: "Cannot wrap", value: message }],
          signatures: [], feePayer: "", simulation: message, holdId: "", blocked: message,
        };
      }
    }
    if (!read.ok) {
      return {
        cluster: overview.clusterLabel, address: overview.address, nonce: overview.nonce,
        lines: [{ label: "Cannot wrap", value: read.message }],
        signatures: [], feePayer: "", simulation: read.message, holdId: "", blocked: read.message,
      };
    }
    plans.push({ plan: read.plan, lookups });
  }
  const rfqIds = plans.flatMap((item) => item.plan.kind === "cpi"
    ? item.plan.instructions.map((ix) => b58encode(ix.program))
    : []);
  const rfq = rfqRouteMessage(rfqIds);
  if (rfq) {
    return {
      cluster: overview.clusterLabel, address: overview.address, nonce: overview.nonce,
      lines: [{ label: "JupiterZ", value: rfq }],
      signatures: [], feePayer: "", simulation: rfq, holdId: "", blocked: rfq,
    };
  }
  const info = await relayerInfo();
  const pq = await pqScheme(accountId, rec.identityIndex, rec);
  const flags = [];
  let nonce = BigInt(overview.nonce);
  const jobs: { bytes: Uint8Array; build: () => Promise<Uint8Array> }[] = [];
  // Read once, then kept in step with what each transaction in the batch moves.
  let pools: Awaited<ReturnType<typeof solPools>> | null = null;
  for (const item of plans) {
    const purse = findPursePda(vault).address;
    const opened = item.plan.kind === "cpi" ? routeAtaOpens(item.plan.instructions, vault) : [];
    const plan = item.plan.kind === "cpi"
      ? { kind: "cpi" as const, instructions: payWithPurse([...opened, ...item.plan.instructions], vault, purse) }
      : item.plan;
    if (plan.kind === "sol") pools ??= await solPools(overview.address);
    // Short on SOL still builds, so the review shows the program's own refusal.
    const solParts = plan.kind === "sol" && pools
      ? splitSolSend(plan.lamports, pools.vaultFree, pools.purseFree) ?? [{ amount: plan.lamports, fromPurse: true }]
      : [];
    const usesPurse = solParts.some((part) => part.fromPurse) || (plan.kind === "cpi" && plan.instructions.some((ix) => ix.accounts.some((account) => sameBytes(account.key, purse))));
    let action: Uint8Array;
    if (plan.kind === "sol") action = solTransferAction(plan.dest, plan.lamports);
    else if (plan.kind === "spl") action = splTransferAction(plan.program, plan.source, plan.dest, plan.amount);
    else {
      action = swapCpiAction(vault, plan.instructions.map((ix) => ({
        programId: b58encode(ix.program),
        data: bytesToBase64(ix.data),
        accounts: ix.accounts.map((account) => ({ pubkey: b58encode(account.key), isSigner: account.signer, isWritable: account.writable })),
      })), usesPurse ? purse : undefined);
    }
    if (usesPurse) pools ??= await solPools(overview.address);
    const needSweep = usesPurse && plan.kind === "cpi" && !!pools && pools.vaultFree > 0n;
    if (pools) {
      for (const part of solParts) pools[part.fromPurse ? "purseFree" : "vaultFree"] -= part.amount;
      // A purse spend and a sweep both leave the vault account at its rent.
      if (needSweep || solParts.some((part) => part.fromPurse)) {
        pools.purseFree += pools.vaultFree;
        pools.vaultFree = 0n;
      }
    }
    const seedLamports = usesPurse ? await emptyAccountRent() : BigInt(PURSE_RENT);
    const ixNonce = nonce;
    nonce += needSweep ? 2n : BigInt(Math.max(1, solParts.length));
    const tableLookups = item.lookups;
    const build = async () => {
      const seedPurse = usesPurse && await purseNeedsSeed(purse);
      return compileSigned({
      vault, identityIndex: rec.identityIndex, signingIndex: rec.signingIndex, pq,
      ixs: needSweep
        ? [{ nonce: ixNonce, action: solTransferAction(vault, 0n) }, { nonce: ixNonce + 1n, action }]
        : plan.kind === "sol"
          ? solParts.map((part, i) => ({ nonce: ixNonce + BigInt(i), action: solTransferAction(plan.dest, part.amount) }))
          : [{ nonce: ixNonce, action }],
      signUser: false,
      compile: ({ feePayer, blockhash, datas }) => {
        if (plan.kind === "sol") {
          return solParts.length > 1
            ? solSpendMany(feePayer, vault, plan.dest, purse, blockhash, datas, solParts.map((part) => part.fromPurse), seedPurse, seedLamports)
            : solSpendTx(feePayer, vault, plan.dest, purse, blockhash, datas[0], seedPurse, solParts[0].fromPurse, seedLamports);
        }
        if (plan.kind === "spl") return splSpendTx(feePayer, vault, plan.source, plan.dest, plan.program, blockhash, datas[0]);
        if (plan.kind !== "cpi") throw new Error("this transaction cannot be wrapped");
        return compileDappWrap({
          feePayer, vault, purse: usesPurse ? purse : undefined, blockhash, spendData: datas[datas.length - 1],
          inner: plan.instructions.map((ix) => ({
            programId: b58encode(ix.program),
            data: bytesToBase64(ix.data),
            accounts: ix.accounts.map((account) => ({ pubkey: b58encode(account.key), isSigner: account.signer, isWritable: account.writable })),
          })),
          lookups: tableLookups,
          seedPurse,
          seedLamports: Number(seedLamports),
          sweepData: needSweep ? datas[0] : undefined,
        });
      },
    });
    };
    let bytes: Uint8Array;
    try { bytes = await build(); }
    catch (e) {
      const text = e instanceof Error ? e.message : String(e);
      const message = /1232|4096|too large/i.test(text)
        ? "This transaction is too large to wrap through the vault. The larger path holds 4096 bytes, and a route that needs an address lookup table cannot be wrapped."
        : text;
      return {
        cluster: overview.clusterLabel, address: overview.address, nonce: overview.nonce,
        lines: [{ label: "Cannot wrap", value: message }],
        signatures: [], feePayer: "", simulation: message, holdId: "", blocked: message,
      };
    }
    jobs.push({ bytes, build });
    const programs = plan.kind === "cpi" ? plan.instructions.map((ix) => ({ program: b58encode(ix.program), data: ix.data, accounts: ix.accounts.map((a) => b58encode(a.key)) })) : [];
    flags.push(...flagsForInstructions(programs));
  }
  const first = plans[0]?.plan;
  const deltas: TokenDelta[] = first?.kind === "sol"
    ? [{ mint: "SOL", symbol: "SOL", decimals: 9, delta: -first.lamports }]
    : first?.kind === "spl"
      ? [{ mint: "token", symbol: "token", decimals: 0, delta: -first.amount }]
      : [];
  flags.push(...flagsForDeltas(deltas, { SOL: BigInt(overview.sol || "0") }));
  const risk = mergeFlags(flags);
  const swapFee = aetherFeeInRequest(plans.flatMap((item) => item.plan.kind === "cpi" ? item.plan.instructions : []), configuredSwapFeeWallet());
  const lines = [
    ...(first?.kind === "sol"
      ? [
        { label: "Amount", value: `${formatToken(first.lamports, 9, 9)} SOL` },
        { label: "To", value: b58encode(first.dest) },
      ]
      : first?.kind === "spl"
        ? [
          { label: "Amount", value: `${first.amount.toString()} token units` },
          { label: "To", value: b58encode(first.dest) },
        ]
        : []),
    { label: "Transactions", value: String(plans.length) },
    { label: "Action", value: first?.kind === "sol" ? "Send SOL from the vault" : first?.kind === "spl" ? "Send a token from the vault" : "Run a program from the vault" },
    ...risk.map((flag) => ({ label: flag.level === "danger" ? "Risk" : "Check", value: flag.text })),
    { label: "Programs", value: first?.kind === "cpi" ? first.instructions.map((ix) => programName(b58encode(ix.program))).join(", ") : "Vault" },
    ...(first?.kind === "cpi" ? cpiBalanceLines(first) : []),
    ...(swapFee ? [swapFee] : []),
    { label: "Network fee", value: "Paid by the relayer" },
  ];
  const preview: SolanaPreview = {
    cluster: overview.clusterLabel,
    address: overview.address,
    nonce: overview.nonce,
    lines,
    signatures: pq === "mldsa" ? ["ML-DSA-44"] : ["Ed25519", "Falcon-512"],
    feePayer: info ? "Relayer submits this" : "No relayer set, so this cannot be sent",
    relayer: info?.url,
  };
  const blocked = dappHardBlock(risk);
  if (blocked || !info || !jobs.length) {
    return { ...preview, simulation: blocked || preview.simulation || "This transaction cannot be wrapped through the vault.", holdId: "", blocked: blocked || "This transaction cannot be wrapped through the vault." };
  }
  const reviewed = await simulateBuilt(jobs[0].build);
  jobs[0].bytes = reviewed.bytes;
  preview.simulation = simulationLine(reviewed.err);
  if (reviewed.err) preview.lines = [...preview.lines, { label: "Simulation", value: simulationLine(reviewed.err) }];
  const holdId = crypto.randomUUID();
  held.set(holdId, { bytes: reviewed.bytes, build: jobs[0].build, preview, book: { accountId, kind: "send", symbol: "dapp", amount: `${plans.length} request${plans.length === 1 ? "" : "s"}` } });
  for (const extra of jobs.slice(1)) {
    const id = crypto.randomUUID();
    held.set(id, { bytes: extra.bytes, build: extra.build, preview });
    const head = held.get(holdId);
    if (head) head.next = [...(head.next ?? []), id];
  }
  return { ...preview, holdId };
}

export async function sendHeldAll(holdId: string): Promise<string[]> {
  const signed = await signHeldChain(holdId, true);
  return signed.signatures;
}

/** Every transaction in one dApp request, in nonce order. A batch is broadcast in that order. */
export async function signHeldChain(holdId: string, broadcast = false): Promise<{ transactions: string[]; signatures: string[] }> {
  const first = held.get(holdId) as { next?: string[] } | undefined;
  const ids = [holdId, ...(first?.next ?? [])];
  const transactions: string[] = [];
  const signatures: string[] = [];
  for (const id of ids) {
    const signed = await signHeld(id, broadcast || ids.length > 1);
    transactions.push(signed.transaction);
    signatures.push(signed.signature);
    if (ids.length > 1) await waitForSignature(signed.signature);
  }
  return { transactions, signatures };
}

async function waitForSignature(signature: string): Promise<void> {
  for (let i = 0; i < 20; i++) {
    const found = await rpc<unknown>("getTransaction", [signature, { commitment: "confirmed", maxSupportedTransactionVersion: 1 }]).catch(() => null);
    if (found) return;
    await sleep(400);
  }
}

export async function signHeld(holdId: string, broadcast = false): Promise<{ transaction: string; signature: string }> {
  const item = held.get(holdId);
  if (!item?.build) throw new Error("This review is no longer available. Go back and review the transaction again.");
  const parsedHold = parseDappTransaction(item.bytes);
  if (parsedHold.ok && !inspectExpiry(parsedHold.tx).expires) {
    throw new Error("This transaction does not expire. Review it again.");
  }
  const info = await relayerInfo();
  if (!info) throw new Error("no relayer");
  try {
    const signed = await submitWithFreshSignature(item.build, async (bytes) => {
      // Broadcast only when this request asked to send. A sign request returns
      // the wrapped bytes so the page confirms the signature that will land.
      const body = await relay(info.url, bytes, broadcast);
      if (!body.ok || !body.signature || !body.transaction) throw new Error(body.error || "the relayer refused to sign");
      return { transaction: body.transaction, signature: body.signature };
    });
    held.delete(holdId);
    if (item.book) {
      await rememberSolanaActivity({ ...item.book, signature: signed.signature, at: Date.now(), status: "pending" }).catch(() => {});
    }
    return signed;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(isExpiredSpend(message) ? "This request expired. Try again." : message);
  }
}

/** Close one empty vault token account. The rent comes back to the vault. */
export async function prepareCloseToken(index: number, accountId: string, mint: string): Promise<SolanaPreview & { holdId: string }> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) throw new Error("That is not a mint address.");
  const rec = await vaultRecord(accountId, index);
  const overview = await solanaOverview(rec.identityIndex, accountId);
  if (!overview.exists) throw new Error("this vault is not on chain yet");
  let found: { address: string; program: string; amount: bigint; lamports: bigint } | null = null;
  for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    const page = await rpc<{ value: { pubkey: string; account: { lamports?: number; data: { parsed?: { info?: { mint?: string; tokenAmount?: { amount?: string } } } } } }[] }>(
      "getTokenAccountsByOwner",
      [overview.address, { programId }, { encoding: "jsonParsed" }],
    );
    for (const row of page.value ?? []) {
      const info = row.account?.data?.parsed?.info;
      if (info?.mint !== mint) continue;
      found = {
        address: row.pubkey,
        program: programId,
        amount: BigInt(info.tokenAmount?.amount || "0"),
        lamports: BigInt(row.account.lamports ?? 0),
      };
    }
  }
  if (!found) throw new Error("This vault has no token account for that mint.");
  const wrapped = mint === WSOL;
  if (!wrapped && found.amount !== 0n) throw new Error("Send the tokens before closing the account. The rent comes back only when it is empty.");
  const vault = b58decode(overview.address);
  const purse = findPursePda(vault).address;
  const ata = b58decode(found.address);
  const program = b58decode(found.program);
  const action = cpiAction([{
    program,
    data: Uint8Array.of(9),
    accounts: [
      { key: ata, signer: false, writable: true },
      { key: purse, signer: false, writable: true },
      { key: vault, signer: true, writable: false },
    ],
  }], [vault, ata, purse, program]);
  const nonce = BigInt(overview.nonce);
  const pq = await pqScheme(accountId, rec.identityIndex, rec);
  const info = await relayerInfo();
  const seedPurse = await purseNeedsSeed(purse);
  const seedLamports = await emptyAccountRent();
  const build = () => compileSigned({
    vault, identityIndex: rec.identityIndex, signingIndex: rec.signingIndex, pq,
    ixs: [{ nonce, action }],
    signUser: false,
    compile: ({ feePayer, blockhash, datas }) => {
      const system = b58decode(SYSTEM_PROGRAM);
      const vaultProgram = b58decode(SOLANA_PROGRAM_ID);
      const seed = new Uint8Array(12);
      new DataView(seed.buffer).setUint32(0, 2, true);
      new DataView(seed.buffer).setBigUint64(4, seedLamports, true);
      const instructions = seedPurse ? [{ program: system, accounts: [feePayer, purse], data: seed }] : [];
      instructions.push({ program: vaultProgram, accounts: [vault, ata, purse, program], data: datas[0] });
      return compileV1({
        signers: [feePayer],
        writableUnsigned: [vault, ata, purse].filter((key) => !sameBytes(key, feePayer)),
        readonlyUnsigned: [program, vaultProgram, system].filter((key) => !sameBytes(key, feePayer)),
        blockhash,
        instructions,
        computeUnitLimit: V1_COMPUTE_UNITS,
        // Token-2022 is about 1.38 MB. The 512 KiB default cannot load it.
        loadedAccountsDataSizeLimit: found.program === TOKEN_2022_PROGRAM ? SWAP_LOADED_DATA : V1_LOADED_DATA,
        heapSize: heapFor(datas[0]),
      });
    },
  });
  const rentText = `${formatToken(found.lamports, 9, 9)} SOL`;
  const meta = SOLANA_CLUSTERS[await cluster()];
  const preview: SolanaPreview = {
    cluster: meta.label,
    address: overview.address,
    nonce: overview.nonce,
    lines: wrapped
      ? [
        { label: "Action", value: "Unwrap wrapped SOL" },
        { label: "To the vault", value: `${rentText} native SOL` },
        { label: "Network fee", value: "Paid by the relayer" },
      ]
      : [
        { label: "Action", value: "Close an empty token account" },
        { label: "Token account rent", value: `${rentText} returns to your balance` },
        { label: "Network fee", value: "Paid by the relayer" },
      ],
    signatures: pq === "mldsa" ? ["ML-DSA-44"] : ["Ed25519", "Falcon-512"],
    feePayer: info ? "Relayer submits this" : "No relayer set, so this cannot be sent",
    relayer: info?.url,
  };
  return finishHold(preview, build, info, { accountId, kind: "send", symbol: "token", amount: `close ${rentText}` });
}

type HistoryRow = { signature: string; slot: number; time: number | null; status: string; title: string; detail: string; programs?: string[] };

/** One home view used to read twelve full transactions, then do it again on the next visit. */
const historyPages = new Map<string, { at: number; rows: HistoryRow[] }>();
const historyTx = new Map<string, HistoryRow>();
const HISTORY_PAGE_MS = 30_000;
const HISTORY_DETAIL = 3;

function historyPlaceholder(item: { signature: string; slot: number; err: boolean }): HistoryRow {
  return {
    signature: item.signature, slot: item.slot, time: null,
    status: item.err ? "failed" : "confirmed",
    title: "Confirmed on Solana", detail: "Open Solscan for the amount",
  };
}

export async function vaultHistory(accountId: string, index: number): Promise<HistoryRow[]> {
  let address = "";
  try {
    const rec = await vaultRecord(accountId, index);
    const id = await identity(rec.identityIndex);
    id.ed.secretKey.fill(0);
    address = b58encode(id.pda.address);
  } catch {
    return [];
  }
  if (!address) return [];
  const cached = historyPages.get(address);
  if (cached && Date.now() - cached.at < HISTORY_PAGE_MS) return cached.rows;
  let list: { signature: string; slot: number; err: boolean }[] = [];
  try {
    const page = await rpc<{ signature: string; slot: number; err: unknown }[]>("getSignaturesForAddress", [address, { limit: 8 }]);
    list = parseSignatureList(page);
  } catch {
    try {
      const url = SOLANA_CLUSTERS[await cluster()].rpc;
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSignaturesForAddress", params: [address, { limit: 8 }] }) });
      const body = await res.json() as { result?: unknown };
      list = parseSignatureList(body.result);
    } catch (error) {
      if (cached?.rows) return cached.rows;
      throw error instanceof Error ? error : new Error("Could not reach Solana.");
    }
  }
  const meta = SOLANA_CLUSTERS[await cluster()];
  const symbols: Record<string, string> = { [WSOL]: "Wrapped SOL", [meta.usdc]: "USDC", [USDT_MINT]: "USDT" };
  const rows: HistoryRow[] = [];
  let fetched = 0;
  for (const item of list.slice(0, 8)) {
    const known = historyTx.get(item.signature);
    if (known) { rows.push(known); continue; }
    if (fetched >= HISTORY_DETAIL) { rows.push(historyPlaceholder(item)); continue; }
    fetched += 1;
    try {
      const tx = await chainTransaction(item.signature);
      const parsed = tx ? parseChainTransaction(item.signature, tx, address, symbols) : null;
      const row: HistoryRow = parsed && parsed.title !== "Vault transaction"
        ? parsed
        : {
          signature: item.signature, slot: item.slot, time: parsed?.time ?? null,
          status: item.err ? "failed" : "confirmed",
          title: parsed?.title && parsed.title !== "Vault transaction" ? parsed.title : "Confirmed on Solana",
          detail: parsed?.detail && parsed.detail !== "On-chain" ? parsed.detail : "Open Solscan for the amount",
          programs: parsed?.programs,
        };
      if (historyTx.size > 80) historyTx.clear();
      historyTx.set(item.signature, row);
      rows.push(row);
    } catch {
      rows.push(historyPlaceholder(item));
    }
  }
  historyPages.set(address, { at: Date.now(), rows });
  return rows;
}

async function chainTransaction(signature: string): Promise<Parameters<typeof parseChainTransaction>[1] | null> {
  const opts = { encoding: "jsonParsed", maxSupportedTransactionVersion: 1 };
  try {
    const tx = await rpc<Parameters<typeof parseChainTransaction>[1] | null>("getTransaction", [signature, opts]);
    if (tx) return tx;
  } catch { /* the relayer proxy can fail a version-1 read; the public node still has it */ }
  try {
    return await clusterRpc<Parameters<typeof parseChainTransaction>[1] | null>("getTransaction", [signature, opts]);
  } catch {
    return null;
  }
}

export async function solanaMarket(mints: string[]): Promise<Record<string, { usd: number; change24h: number | null }>> {
  const prices = await solanaPrices(mints).catch(() => ({} as Record<string, number>));
  const out: Record<string, { usd: number; change24h: number | null }> = {};
  for (const [mint, usd] of Object.entries(prices)) out[mint] = { usd, change24h: null };
  try {
    const ids = Object.keys(out);
    if (!ids.length) return out;
    for (const batch of priceMintBatches(ids)) {
      const res = await fetch(`https://lite-api.jup.ag/price/v3?ids=${encodeURIComponent(batch.join(","))}`);
      if (!res.ok) continue;
      const body = await res.json() as Record<string, { usdPrice?: number; priceChange24h?: number }>;
      for (const mint of batch) {
        const change = body[mint]?.priceChange24h;
        if (typeof change === "number" && Number.isFinite(change) && out[mint]) out[mint].change24h = change;
      }
    }
  } catch { /* the dollar line stays, without a 24h figure */ }
  return out;
}

export async function tokenChart(mint: string): Promise<number[]> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return [];
  try {
    const res = await fetch(`https://api.geckoterminal.com/api/v2/networks/solana/tokens/${mint}/ohlcv/hour?aggregate=1&limit=24&currency=usd`);
    if (!res.ok) return [];
    const body = await res.json() as { data?: { attributes?: { ohlcv_list?: number[][] } } };
    const rows = body.data?.attributes?.ohlcv_list ?? [];
    return rows.map((row) => Number(row[4])).filter((n) => Number.isFinite(n) && n > 0).reverse();
  } catch {
    return [];
  }
}

export interface SolanaTokenHit { mint: string; symbol: string; name: string; decimals: number; logo?: string }

/** Token search on the Jupiter host the extension already uses for quotes and prices. */
export async function searchSolanaTokens(query: string): Promise<SolanaTokenHit[]> {
  const needle = query.trim().slice(0, 64);
  if (!needle) return [];
  const base = SOLANA_CLUSTERS[await cluster()].jupiter;
  if (!base) return [];
  try {
    const res = await fetch(`${base}/tokens/v2/search?query=${encodeURIComponent(needle)}`);
    if (!res.ok) return [];
    const list = await res.json() as { id?: string; symbol?: string; name?: string; decimals?: number; icon?: string }[];
    if (!Array.isArray(list)) return [];
    const out: SolanaTokenHit[] = [];
    for (const row of list) {
      if (!row.id || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(row.id)) continue;
      const decimals = Number(row.decimals);
      if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) continue;
      const symbol = (row.symbol || row.id.slice(0, 4)).slice(0, 16);
      const name = (row.name || symbol).slice(0, 40);
      const logo = typeof row.icon === "string" && row.icon.startsWith("https://") ? row.icon : undefined;
      out.push({ mint: row.id, symbol, name, decimals, logo });
      if (out.length >= 20) break;
    }
    return out;
  } catch {
    return [];
  }
}

export async function addCustomMint(accountId: string, mint: string): Promise<{ mint: string; symbol: string; decimals: number; program: string }> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) throw new Error("That is not a mint address.");
  const info = await rpc<{ value: { owner?: string; data?: [string, string] } | null }>("getAccountInfo", [mint, { encoding: "base64" }]);
  const owner = info.value?.owner ?? "";
  if (owner !== TOKEN_PROGRAM && owner !== TOKEN_2022_PROGRAM) throw new Error("That account is not an SPL or Token-2022 mint.");
  const raw = Uint8Array.from(atob(info.value?.data?.[0] ?? ""), (ch) => ch.charCodeAt(0));
  if (raw.length < 45) throw new Error("That mint could not be read.");
  const decimals = raw[44];
  let symbol = mint.slice(0, 4);
  try {
    const res = await fetch(`https://lite-api.jup.ag/tokens/v2/search?query=${encodeURIComponent(mint)}`);
    if (res.ok) {
      const list = await res.json() as { symbol?: string; id?: string }[];
      const hit = Array.isArray(list) ? list.find((row) => row.id === mint) : undefined;
      if (hit?.symbol) symbol = hit.symbol;
    }
  } catch { /* the short mint is enough */ }
  const row = { mint, symbol, decimals, program: owner };
  const all = { ...((await store.getLocal("solanaCustomMints")) ?? {}) };
  const have = all[accountId] ?? [];
  all[accountId] = [row, ...have.filter((item) => item.mint !== mint)].slice(0, 40);
  await store.setLocal("solanaCustomMints", all);
  return row;
}

export { DEFAULT_SOLANA_CLUSTER, WSOL };

export interface ProtectMoveView {
  symbol: string;
  mint: string;
  amount: string;
  decimals: number;
}

export interface ProtectReview {
  from: string;
  vault: string;
  moves: ProtectMoveView[];
  batches: number;
  empty: boolean;
  relayer: boolean;
}

export interface ProtectStepResult {
  signature?: string;
  done: boolean;
  wiped: boolean;
  error?: string;
  remaining: number;
}

interface HeldProtect {
  mint: string;
  amount: bigint;
  decimals: number;
  symbol: string;
  account: Uint8Array;
  program: Uint8Array;
}

async function holdingsForProtect(owner: Uint8Array): Promise<{ sol: bigint; tokens: HeldProtect[] }> {
  const sol = protectMovedSol ? 0n : await lamportsOf(owner);
  const tokens: HeldProtect[] = [];
  let listed = false;
  for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    try {
      const page = await rpc<{ value: { pubkey: string; account: { data: { parsed?: { info?: { mint?: string; tokenAmount?: { amount?: string; decimals?: number } } } } } }[] }>(
        "getTokenAccountsByOwner",
        [b58encode(owner), { programId }, { encoding: "jsonParsed" }],
      );
      listed = true;
      for (const row of page.value ?? []) {
        const info = row.account?.data?.parsed?.info;
        const amount = BigInt(info?.tokenAmount?.amount || "0");
        if (!info?.mint || !row.pubkey || amount <= 0n || protectMovedMints.has(info.mint)) continue;
        tokens.push({
          mint: info.mint,
          amount,
          decimals: info.tokenAmount?.decimals ?? 0,
          symbol: symbolFor(info.mint),
          account: b58decode(row.pubkey),
          program: b58decode(programId),
        });
      }
    } catch { /* the other token program may still answer */ }
  }
  if (!listed) {
    const usdcMint = SOLANA_CLUSTERS[await cluster()].usdc;
    for (const row of await usdcBalance(owner, usdcMint)) {
      const amount = BigInt(row.amount);
      if (amount <= 0n || protectMovedMints.has(row.mint)) continue;
      const program = b58decode(TOKEN_PROGRAM);
      const mint = b58decode(row.mint);
      tokens.push({
        mint: row.mint,
        amount,
        decimals: row.decimals,
        symbol: row.symbol,
        account: associatedTokenAddress(owner, mint, program),
        program,
      });
    }
  }
  return { sol, tokens };
}

async function vaultMintSet(vault: string): Promise<Set<string> | null> {
  const have = new Set<string>();
  for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    try {
      const page = await rpc<{ value: { account: { data: { parsed?: { info?: { mint?: string } } } } }[] }>(
        "getTokenAccountsByOwner",
        [vault, { programId }, { encoding: "jsonParsed" }],
      );
      for (const row of page.value ?? []) {
        const mint = row.account?.data?.parsed?.info?.mint;
        if (mint) have.add(mint);
      }
    } catch {
      return null;
    }
  }
  return have;
}

async function protectNeedsCreate(vault: Uint8Array, mint: Uint8Array, program: Uint8Array, known: Set<string> | null): Promise<boolean> {
  const id = b58encode(mint);
  if (known) return !known.has(id);
  const ata = b58encode(associatedTokenAddress(vault, mint, program));
  const info = await rpc<{ value: unknown }>("getAccountInfo", [ata, { encoding: "base64" }]).catch(() => ({ value: null }));
  return !info.value;
}

async function protectTokens(vault: Uint8Array, held: HeldProtect[], known: Set<string> | null, assumeCreate: boolean): Promise<ProtectToken[]> {
  const out: ProtectToken[] = [];
  const decided = new Set<string>();
  for (const row of held) {
    if (row.amount <= 0n) continue;
    const create = decided.has(row.mint)
      ? false
      : assumeCreate
        ? true
        : await protectNeedsCreate(vault, b58decode(row.mint), row.program, known);
    decided.add(row.mint);
    out.push({
      mint: b58decode(row.mint),
      source: row.account,
      amount: row.amount,
      decimals: row.decimals,
      program: row.program,
      createAta: create,
    });
  }
  return out;
}

function signImported(bytes: Uint8Array, secret: Uint8Array) {
  const messageLen = bytes.length - bytes[1] * 64;
  const seed = secret.slice(0, 32);
  try { bytes.set(signEd25519(bytes.subarray(0, messageLen), seed), messageLen + 64); }
  finally { seed.fill(0); }
}

async function relayProtect(url: string, bytes: Uint8Array): Promise<string> {
  const res = await fetch(`${url}/v1/relay`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: await relayPayload(bytes),
  });
  const body = await res.json() as { signature?: string; error?: string };
  if (!res.ok || !body.signature) throw new Error(body.error || "the relayer refused the transfer");
  return body.signature;
}

async function protectVault(accountId: string, index: number): Promise<{ address: string; exists: boolean }> {
  const rec = await vaultRecord(accountId, index);
  const overview = await solanaOverview(rec.identityIndex, accountId);
  return { address: overview.address, exists: overview.exists };
}

function protectMoves(sol: bigint, tokens: HeldProtect[]): ProtectMoveView[] {
  const moves: ProtectMoveView[] = [];
  if (sol > 0n) moves.push({ symbol: "SOL", mint: "SOL", amount: sol.toString(), decimals: 9 });
  for (const row of tokens) {
    if (row.amount <= 0n) continue;
    moves.push({ symbol: row.symbol, mint: row.mint, amount: row.amount.toString(), decimals: row.decimals });
  }
  return moves;
}

/** What a protect move would send. The key stays in memory. Zero balances are left out. */
export async function reviewProtect(accountId: string, index: number): Promise<ProtectReview> {
  const secret = currentImport();
  const from = publicFromSecret(secret);
  const vault = await protectVault(accountId, index);
  if (!vault.exists || !vault.address) throw new Error("Create the vault first, then move the funds in.");
  let info: { url: string; feePayer: string } | null = null;
  try { info = await relayerInfo(); } catch { info = null; }
  const held = await holdingsForProtect(secret.slice(32));
  const known = await vaultMintSet(vault.address);
  const tokens = await protectTokens(b58decode(vault.address), held.tokens, known, known == null);
  const feePayer = info ? b58decode(info.feePayer) : new Uint8Array(32).fill(1);
  const user = secret.slice(32);
  const dest = b58decode(vault.address);
  const hash = new Uint8Array(32).fill(2);
  const batches = held.sol <= 0n && tokens.length === 0
    ? []
    : batchProtect(tokens, held.sol, (chunk, lamports) => compileProtectTransaction({
      feePayer, user, vault: dest, blockhash: hash, tokens: chunk, lamports,
    }));
  if (batches.length === 0) {
    wipeImportedKey();
    if (accountId) await store.clearProtectReminder(accountId);
  }
  return {
    from,
    vault: vault.address,
    moves: protectMoves(held.sol, held.tokens),
    batches: batches.length,
    empty: batches.length === 0,
    relayer: !!info,
  };
}

/**
 * Submit the next protect transaction. SOL is read again immediately before it is
 * included, and the whole balance is sent. The key is wiped when nothing remains.
 */
export async function stepProtect(accountId: string, index: number): Promise<ProtectStepResult> {
  const secret = currentImport();
  const vault = await protectVault(accountId, index);
  if (!vault.exists || !vault.address) throw new Error("Create the vault first, then move the funds in.");
  const info = await relayerInfo();
  if (!info) throw new Error("no relayer");
  const owner = secret.slice(32);
  const held = await holdingsForProtect(owner);
  if (held.sol <= 0n && held.tokens.length === 0) {
    wipeImportedKey();
    if (accountId) await store.clearProtectReminder(accountId);
    return { done: true, wiped: true, remaining: 0 };
  }
  const known = await vaultMintSet(vault.address);
  const tokens = await protectTokens(b58decode(vault.address), held.tokens, known, false);
  const block = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const feePayer = b58decode(info.feePayer);
  const hash = b58decode(block.value.blockhash);
  const dest = b58decode(vault.address);
  const compile = (chunk: ProtectToken[], lamports: bigint) => compileProtectTransaction({
    feePayer, user: owner, vault: dest, blockhash: hash, tokens: chunk, lamports,
  });
  const batches = batchProtect(tokens, held.sol, compile);
  const batch = batches[0];
  if (!batch) {
    wipeImportedKey();
    if (accountId) await store.clearProtectReminder(accountId);
    return { done: true, wiped: true, remaining: 0 };
  }
  let sendingSol = batch.lamports > 0n ? await lamportsOf(owner) : 0n;
  if (protectMovedSol) sendingSol = 0n;
  const sending = batch.tokens;
  if (sendingSol > 0n && sending.length) {
    try { compile(sending, sendingSol); }
    catch { sendingSol = 0n; }
  }
  if (sendingSol <= 0n && sending.length === 0) {
    wipeImportedKey();
    if (accountId) await store.clearProtectReminder(accountId);
    return { done: true, wiped: true, remaining: 0 };
  }
  try {
    const bytes = compile(sending, sendingSol);
    signImported(bytes, secret);
    const signature = await relayProtect(info.url, bytes);
    if (accountId) {
      const { rememberWalletActivity } = await import("./activity.js");
      await rememberWalletActivity({
        id: signature,
        accountId,
        chain: "solana",
        cluster: await cluster(),
        kind: "protect",
        action: "Protect",
        summary: "Moved funds into the vault",
        at: Date.now(),
        status: "pending",
        schemeHint: "ed25519",
        signedByAccount: true,
      }).catch(() => {});
    }
    for (const token of sending) protectMovedMints.add(b58encode(token.mint));
    if (sendingSol > 0n) protectMovedSol = true;
    const finished = batches.length === 1 && (batch.lamports === 0n || sendingSol > 0n);
    if (finished) {
      wipeImportedKey();
      if (accountId) await store.clearProtectReminder(accountId);
    }
    return { signature, done: finished, wiped: finished, remaining: finished ? 0 : Math.max(1, batches.length - 1) };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    return { done: false, wiped: false, error, remaining: batches.length };
  }
}

/** Forget the key and remember, on this account, that the import was not protected. */
export async function deferProtect(accountId: string, index: number, from: string, vault: string) {
  const source = from || (importedKey ? publicFromSecret(importedKey.secret) : "");
  wipeImportedKey();
  let dest = vault;
  if (!dest && accountId) {
    try { dest = (await protectVault(accountId, index)).address; }
    catch { dest = ""; }
  }
  if (accountId && source) await store.setProtectReminder({ accountId, from: source, vault: dest, at: Date.now() });
  return true;
}

export async function protectReminder(accountId: string) {
  const row = await store.protectReminder(accountId);
  return row ? { from: row.from, vault: row.vault } : null;
}

export async function dismissProtect(accountId: string) {
  await store.clearProtectReminder(accountId);
  return true;
}

const PREVIEW_MS = 8_000;

/** One attempt. A timeout or a transport error is a failed preview, not a retry loop. */
async function previewRpc<T>(method: string, params: unknown[], signal: AbortSignal): Promise<T> {
  const url = await rpcUrl();
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "cache-control": "no-cache", pragma: "no-cache" },
      body: JSON.stringify({ jsonrpc: "2.0", id: rpcSeq++, method, params }),
      cache: "no-store",
      signal,
    });
  } catch (error) {
    if (timedOut(error)) throw new Error("timeout");
    throw error;
  }
  let body: { result?: T; error?: { message?: string } } = {};
  try { body = await res.json() as { result?: T; error?: { message?: string } }; }
  catch { throw new Error("RPC error"); }
  if (!res.ok || body.error || body.result === undefined) throw new Error(body.error?.message || "RPC error");
  return body.result;
}

/**
 * Simulate the held vault transaction before the user signs. It is the one that will be
 * sent: the app's own message names the vault as fee payer, which Solana always refuses.
 * A slow or failed RPC still returns the warnings read from the app's request.
 */
export async function previewSolanaSign(holdId: string, owner: string, transactions: string[]): Promise<SignPreviewJson> {
  const signal = AbortSignal.timeout(PREVIEW_MS);
  const call: PreviewCall = (method, params) => previewRpc(method, params, signal);
  const requested: ParsedTx[] = [];
  for (const tx of transactions) {
    const bytes = base64Bytes(tx);
    const parsed = bytes && await parseWithTables(bytes, call).catch(() => null);
    if (parsed) requested.push(parsed);
  }
  const item = held.get(holdId);
  // Later transactions in a batch spend a later vault nonce, so they cannot be simulated
  // until the earlier ones land. A total for only the first would read as the whole request.
  if (!owner || !item || item.next?.length) {
    return previewToJson(previewTransactions({ owner, transactions: [], requested, pre: {}, simulations: [] }));
  }
  const build = item.build;
  return previewToJson(await previewWrapped({
    owner,
    purse: b58encode(findPursePda(b58decode(owner)).address),
    wrapped: item.bytes,
    requested,
    call,
    rebuild: build && (() => new Promise<Uint8Array>((done, fail) => {
      signal.addEventListener("abort", () => fail(new Error("timeout")), { once: true });
      build().then((bytes) => { item.bytes = bytes; done(bytes); }, fail);
    })),
  }));
}

const MEMO_PROGRAM = "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo";

/**
 * Vault Layerswap deposit: the verified transfer plus the swap memo, run by the vault.
 * SOL leaves the purse, because the vault account itself cannot fund a system transfer.
 */
export async function prepareVaultBridgeDeposit(args: {
  index: number;
  accountId: string;
  depositAddress: string;
  amount: bigint;
  mint: string | null;
  memo: string;
}): Promise<SolanaPreview & { holdId: string }> {
  const rec = await vaultRecord(args.accountId, args.index);
  const overview = await solanaOverview(rec.identityIndex, args.accountId);
  if (!overview.exists) throw new Error("this vault is not on chain yet");
  const vault = b58decode(overview.address);
  const deposit = b58decode(args.depositAddress);
  const memoProgram = b58decode(MEMO_PROGRAM);
  const system = b58decode(SYSTEM_PROGRAM);
  const pools = await solPools(overview.address);
  const needSweep = !args.mint && pools.purseFree < args.amount;
  if (!args.mint && pools.purseFree + pools.vaultFree < args.amount) throw new Error("Not enough SOL.");
  if (args.mint) {
    const token = overview.tokens.find((row) => row.mint === args.mint);
    if (!token || BigInt(token.amount) < args.amount) throw new Error("Not enough of that token for this bridge.");
  }
  const sourceAta = args.mint ? associatedTokenAddress(vault, b58decode(args.mint)) : null;
  const destAta = args.mint ? associatedTokenAddress(deposit, b58decode(args.mint)) : null;
  const destInfo = args.mint ? await rpc<{ value: unknown | null }>("getAccountInfo", [b58encode(destAta!), { encoding: "base64" }]) : null;
  if (args.mint && !destInfo?.value) throw new Error("Layerswap's deposit token account is not open.");
  const memoData = new TextEncoder().encode(args.memo);
  const transferData = args.mint
    ? (() => { const data = new Uint8Array(9); data[0] = 3; new DataView(data.buffer).setBigUint64(1, args.amount, true); return data; })()
    : (() => { const data = new Uint8Array(12); new DataView(data.buffer).setUint32(0, 2, true); new DataView(data.buffer).setBigUint64(4, args.amount, true); return data; })();
  const tokenProgram = b58decode(TOKEN_PROGRAM);
  const order = args.mint
    ? [vault, sourceAta!, destAta!, tokenProgram, memoProgram]
    : [vault, pools.purse, deposit, system, memoProgram];
  const action = cpiAction(args.mint ? [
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
  const pq = await pqScheme(args.accountId, rec.identityIndex, rec);
  const sweep = needSweep ? solTransferAction(vault, 0n) : null;
  const build = () => compileSigned({
    vault, identityIndex: rec.identityIndex, signingIndex: rec.signingIndex, pq,
    ixs: sweep ? [{ nonce, action: sweep }, { nonce: nonce + 1n, action }] : [{ nonce, action }],
    signUser: false,
    compile: ({ feePayer, blockhash, datas }) => {
      const program = b58decode(SOLANA_PROGRAM_ID);
      const instructions = [];
      if (sweep) instructions.push({ program, accounts: [vault, vault, system, pools.purse], data: datas[0]! });
      instructions.push({ program, accounts: order, data: datas[sweep ? 1 : 0]! });
      const writable = order.filter((key) => !sameBytes(key, vault) && (args.mint ? sameBytes(key, sourceAta!) || sameBytes(key, destAta!) : sameBytes(key, pools.purse) || sameBytes(key, deposit)));
      const readonly = order.filter((key) => !writable.some((have) => sameBytes(have, key)) && !sameBytes(key, vault));
      return compileV1({
        signers: [feePayer],
        writableUnsigned: [vault, ...writable].filter((key) => !sameBytes(key, feePayer)),
        readonlyUnsigned: [program, ...readonly].filter((key, i, all) => !sameBytes(key, feePayer) && all.findIndex((item) => sameBytes(item, key)) === i),
        blockhash,
        instructions,
        computeUnitLimit: V1_COMPUTE_UNITS,
        loadedAccountsDataSizeLimit: V1_LOADED_DATA,
        heapSize: heapFor(action),
      });
    },
  });
  const reviewed = await simulateBuilt(build);
  const preview: SolanaPreview = {
    cluster: overview.clusterLabel,
    address: overview.address,
    nonce: overview.nonce,
    lines: [
      { label: "Amount", value: args.mint ? `${args.amount} token units` : `${formatToken(args.amount, 9, 9)} SOL` },
      { label: "To", value: args.depositAddress },
      { label: "Memo", value: args.memo },
      { label: "Network fee", value: "Paid by the relayer" },
    ],
    signatures: pq === "mldsa" ? ["ML-DSA-44"] : ["Ed25519", "Falcon-512"],
    feePayer: "Relayer submits this",
    simulation: simulationLine(reviewed.err),
  };
  if (reviewed.err) return { ...preview, holdId: "" };
  const holdId = crypto.randomUUID();
  held.set(holdId, { bytes: reviewed.bytes, preview, build, book: { accountId: args.accountId, kind: "send", symbol: args.mint ? "TOKEN" : "SOL", amount: String(args.amount), to: args.depositAddress } });
  return { ...preview, holdId };
}

// ---------------------------------------------------------------- shared vaults

const SHARED_OFF = "Shared vaults are not available on this network yet. They work on Devnet for now.";

async function waitForSharedConfirm(signature: string, tries = 20, pauseMs = 1_500): Promise<void> {
  for (let i = 0; i < tries; i++) {
    const found = await rpc<{ value: ({ err: unknown; confirmationStatus?: string } | null)[] }>("getSignatureStatuses", [[signature]]).catch(() => null);
    const row = found?.value[0];
    if (row?.err) throw new Error(sharedErrorText(JSON.stringify(row.err)) ?? "The network rejected this. Nothing changed.");
    if (row?.confirmationStatus === "confirmed" || row?.confirmationStatus === "finalized") return;
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
  }
  throw new Error("The network has not confirmed this yet. Check again in a moment.");
}

async function requireShared(): Promise<SolanaCluster> {
  const net = await cluster();
  if (!sharedVaultUiAllowed(net)) throw new Error(SHARED_OFF);
  return net;
}

async function sharedMemberships(accountId: string, net: SolanaCluster): Promise<SharedMembership[]> {
  return (((await store.getLocal("solanaSharedVaults")) ?? {})[accountId] ?? []).filter((row) => row.cluster === net);
}

async function saveMembership(accountId: string, row: SharedMembership) {
  if (!accountId) throw new Error("no account");
  const all = (await store.getLocal("solanaSharedVaults")) ?? {};
  const kept = (all[accountId] ?? []).filter((have) => have.vault !== row.vault || have.cluster !== row.cluster);
  await store.setLocal("solanaSharedVaults", { ...all, [accountId]: [...kept, row] });
}

/**
 * The vault a shared step is for, and the keys that vault knows this account by. A joined vault
 * keeps the key index from the day of joining, so changing this account's own keys does not
 * lock it out of somebody else's vault.
 */
async function sharedTarget(accountId: string, index: number, net: SolanaCluster, vault?: string) {
  const rec = await vaultRecord(accountId, index);
  const pq = await pqScheme(accountId, index, rec);
  const own = await publicKeys(rec.identityIndex, rec.signingIndex, pq);
  if (!vault || vault === own.vault) return { rec, vault: own.vault, signingIndex: rec.signingIndex, me: own.me, pq };
  const joined = (await sharedMemberships(accountId, net)).find((row) => row.vault === vault);
  const signingIndex = joined?.signingIndex ?? rec.signingIndex;
  const scheme = await vaultSchemeOf(vault);
  const me = signingIndex === rec.signingIndex && scheme === pq
    ? own.me
    : (await publicKeys(rec.identityIndex, signingIndex, scheme)).me;
  return { rec, vault, signingIndex, me, pq: scheme };
}

async function vaultSchemeOf(address: string): Promise<PqScheme> {
  try {
    const info = await rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [address, { encoding: "base64" }]);
    if (!info.value?.data?.[0]) return "falcon";
    const raw = Uint8Array.from(atob(info.value.data[0]), (ch) => ch.charCodeAt(0));
    return schemeOfVault(raw) === "mldsa" ? "mldsa" : "falcon";
  } catch {
    return "falcon";
  }
}

async function publicKeys(identityIndex: number, signingIndex: number, pq: PqScheme = "falcon"): Promise<{ vault: string; me: SharedMe }> {
  const id = await pair(identityIndex, signingIndex, pq);
  id.ed.secretKey.fill(0);
  return {
    vault: b58encode(id.pda.address),
    me: { ed: id.ed.publicKey, falcon: id.falconPublic, ...(id.mldsaPublic ? { mldsa: id.mldsaPublic } : {}) },
  };
}

export interface SharedVaultList {
  /** The line this account sends to a vault owner so they can invite it. */
  memberCode: string;
  /** This account's Ed25519 address and key fingerprint, as the member code spells them. */
  ed: string;
  falconHash: string;
  own: string;
  joined: SharedMembership[];
}

export async function sharedVaultList(accountId: string, index: number): Promise<SharedVaultList> {
  const net = await requireShared();
  const own = await sharedTarget(accountId, index, net);
  if (own.pq === "mldsa") {
    const hash = bytesToHex(mldsaPendingHash(own.me.mldsa!));
    const ed = b58encode(sharedMemberId(own.me, "mldsa"));
    return { memberCode: encodeMemberCode({ ed, falconHash: hash, scheme: "mldsa" }), ed, falconHash: hash, own: own.vault, joined: await sharedMemberships(accountId, net) };
  }
  const ed = b58encode(own.me.ed);
  const falconHash = bytesToHex(pendingHash(own.me.ed, own.me.falcon));
  return { memberCode: encodeMemberCode({ ed, falconHash }), ed, falconHash, own: own.vault, joined: await sharedMemberships(accountId, net) };
}

export async function sharedVaultState(accountId: string, index: number, vault?: string): Promise<SharedVaultView> {
  const target = await sharedTarget(accountId, index, await requireShared(), vault);
  return readSharedVault(clusterRpc, target.vault, sharedMemberId(target.me, target.pq));
}

/** Takes a joined vault off this account's list. The account stays a member on chain. */
export async function forgetSharedVault(accountId: string, vault: string) {
  const all = (await store.getLocal("solanaSharedVaults")) ?? {};
  await store.setLocal("solanaSharedVaults", { ...all, [accountId]: (all[accountId] ?? []).filter((row) => row.vault !== vault) });
}

type SharedTarget = Awaited<ReturnType<typeof sharedTarget>>;

async function holdShared(
  target: SharedTarget, net: SolanaCluster,
  prepare: (feePayer: Uint8Array) => Promise<PreparedShared>, after?: () => Promise<void>,
): Promise<SolanaPreview & { holdId: string }> {
  const info = await relayerInfo();
  if (!info) throw new Error("No relayer is set, so this cannot be sent. Add one in Settings, under Solana.");
  const prepared = await prepare(b58decode(info.feePayer));
  const sign = async (message: Uint8Array) => signBoth(target.rec.identityIndex, target.signingIndex, message, target.pq);
  return finishHold({
    cluster: SOLANA_CLUSTERS[net].label,
    address: prepared.vault,
    nonce: "",
    lines: prepared.lines,
    signatures: prepared.signed ? (target.pq === "mldsa" ? ["ML-DSA-44"] : ["Ed25519", "Falcon-512"]) : [],
    feePayer: "Relayer submits this",
    relayer: info.url,
  }, () => prepared.build(sign), info, undefined, {
    shared: true, after,
    follow: prepared.follow ? () => prepared.follow!(sign) : undefined,
  });
}

export async function prepareEnableSharedVault(accountId: string, index: number, threshold: number, invites: MemberCode[]): Promise<SolanaPreview & { holdId: string }> {
  const net = await requireShared();
  const target = await sharedTarget(accountId, index, net);
  return holdShared(target, net, (feePayer) => prepareEnableShared(clusterRpc, target.me, target.vault, threshold, invites, feePayer));
}

export async function prepareSharedMultisig(accountId: string, index: number, step: SharedStep): Promise<SolanaPreview & { holdId: string }> {
  const net = await requireShared();
  const target = await sharedTarget(accountId, index, net, step.vault);
  const after = step.kind === "accept"
    ? () => saveMembership(accountId, { vault: target.vault, signerIndex: step.signerIndex, signingIndex: target.signingIndex, cluster: net })
    : undefined;
  return holdShared(target, net, (feePayer) => prepareSharedStep(clusterRpc, target.me, { ...step, vault: target.vault }, feePayer), after);
}
