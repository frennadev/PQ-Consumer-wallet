// Solana reads and vault spends. Spends are hybrid only: Ed25519 and Falcon-512,
// both over the vault message, then the relayer pays the network fee. This file
// never signs a Starknet transaction and never sends a transaction itself when
// the relayer URL is empty.
import { falconSign, padFalconSignature, signEd25519, solanaEd25519 } from "@pq-vault/kit";
import * as store from "./store.js";
import { keysFor, isUnlocked, sessionSeed } from "./wallet.js";
import {
  DEFAULT_SOLANA_CLUSTER, SOLANA_CLUSTERS, SOLANA_PROGRAM_ID, SYSTEM_PROGRAM, WSOL,
  solanaClusterOf, type SolanaCluster,
} from "../shared/solana-net.js";
import {
  FALCON_SIG, VAULT_LEN, VAULT_RENT, associatedTokenAddress, b58decode, b58encode, describeAction, findVaultPda,
  initMessage, isVaultDomain, readNonce, solTransferAction, spendMessage,
} from "../shared/solana-vault.js";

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

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const url = SOLANA_CLUSTERS[await cluster()].rpc;
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = await res.json() as { result?: T; error?: { message?: string } };
  if (body.error) throw new Error(body.error.message || "RPC error");
  return body.result as T;
}

async function identity(index: number) {
  const seedBytes = await seedFromWallet();
  const ed = solanaEd25519(seedBytes, index);
  const keys = await keysFor("pq", index);
  const pda = findVaultPda(ed.publicKey);
  return { ed, falconPublic: keys.falconPublicKey, falconSecret: keys.falconSecretKey, pda };
}

async function seedFromWallet(): Promise<Uint8Array> {
  return sessionSeed();
}

export async function solanaOverview(index = 0): Promise<SolanaOverview> {
  const c = await cluster();
  const meta = SOLANA_CLUSTERS[c];
  const base: SolanaOverview = {
    cluster: c, clusterLabel: meta.label, programId: SOLANA_PROGRAM_ID,
    address: "", exists: false, sol: "0", nonce: "0", tokens: [],
  };
  if (!(await isUnlocked())) return { ...base, error: "locked" };
  try {
    const id = await identity(index);
    id.ed.secretKey.fill(0);
    base.address = b58encode(id.pda.address);
    const usdcAta = b58encode(associatedTokenAddress(id.pda.address, b58decode(meta.usdc)));
    const [info, usdc] = await Promise.all([
      rpc<{ value: { lamports: number; data: [string, string] } | null }>("getAccountInfo", [base.address, { encoding: "base64" }]),
      rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [usdcAta, { encoding: "base64" }]).catch(() => ({ value: null })),
    ]);
    if (info.value) {
      base.exists = true;
      base.sol = String(info.value.lamports);
      const raw = Uint8Array.from(atob(info.value.data[0]), (ch) => ch.charCodeAt(0));
      if (raw.length >= VAULT_LEN) base.nonce = readNonce(raw).toString();
    }
    // getTokenAccountsByOwner is blocked on the public RPC. USDC is read from its own account.
    if (usdc.value) {
      const raw = Uint8Array.from(atob(usdc.value.data[0]), (ch) => ch.charCodeAt(0));
      if (raw.length >= 72) {
        const amount = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getBigUint64(64, true);
        if (amount > 0n) base.tokens = [{ mint: meta.usdc, amount: amount.toString(), decimals: 6, symbol: "USDC" }];
      }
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
}

interface Held {
  bytes: Uint8Array;
  preview: SolanaPreview;
}

const held = new Map<string, Held>();

async function relayerInfo(): Promise<{ url: string; feePayer: string } | null> {
  const url = (await store.getSettings()).relayerUrl?.replace(/\/$/, "");
  if (!url) return null;
  const res = await fetch(`${url}/v1/info`);
  if (!res.ok) throw new Error("the relayer did not answer");
  const info = await res.json() as { feePayer?: string; programId?: string };
  if (!info.feePayer || info.programId !== SOLANA_PROGRAM_ID) throw new Error("the relayer is for a different program");
  return { url, feePayer: info.feePayer };
}

function legacyTransfer(feePayer: Uint8Array, vault: Uint8Array, dest: Uint8Array, blockhash: Uint8Array, data: Uint8Array): Uint8Array {
  return compileLegacy({
    signers: [feePayer],
    writableUnsigned: [vault, dest],
    readonlyUnsigned: [b58decode(SYSTEM_PROGRAM), b58decode(SOLANA_PROGRAM_ID)],
    blockhash,
    instructions: [{ program: b58decode(SOLANA_PROGRAM_ID), accounts: [vault, dest, b58decode(SYSTEM_PROGRAM)], data }],
  });
}

function compileLegacy(tx: {
  signers: Uint8Array[];
  writableUnsigned: Uint8Array[];
  readonlyUnsigned: Uint8Array[];
  blockhash: Uint8Array;
  instructions: { program: Uint8Array; accounts: Uint8Array[]; data: Uint8Array }[];
}): Uint8Array {
  const keys = [...tx.signers, ...tx.writableUnsigned, ...tx.readonlyUnsigned];
  const index = (k: Uint8Array) => keys.findIndex((a) => a.every((b, i) => b === k[i]));
  const header = Uint8Array.of(tx.signers.length, 0, tx.readonlyUnsigned.length);
  const accounts = concatBytes(compact(keys.length), ...keys);
  const ixs = tx.instructions.map((ix) => concatBytes(
    u8b(index(ix.program)),
    compact(ix.accounts.length),
    Uint8Array.from(ix.accounts.map(index)),
    compact(ix.data.length),
    ix.data,
  ));
  const message = concatBytes(header, accounts, tx.blockhash, compact(ixs.length), ...ixs);
  const sigs = concatBytes(compact(tx.signers.length), ...tx.signers.map(() => new Uint8Array(64)));
  return concatBytes(sigs, message);
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function compact(n: number): Uint8Array {
  if (n < 128) return Uint8Array.of(n);
  return Uint8Array.of((n & 0x7f) | 0x80, n >> 7);
}
const u8b = (n: number) => Uint8Array.of(n);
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

async function signBoth(index: number, message: Uint8Array) {
  if (isVaultDomain(message) && message.length < 20) throw new Error("refusing a bare vault domain");
  const id = await identity(index);
  const edSig = signEd25519(message, id.ed.secretKey);
  id.ed.secretKey.fill(0);
  const falcon = padFalconSignature(falconSign(message, id.falconSecret));
  return { edSig, falcon, pda: id.pda.address, edPublic: id.ed.publicKey, falconPublic: id.falconPublic };
}

export async function prepareSolTransfer(index: number, to: string, sol: string): Promise<SolanaPreview & { holdId: string }> {
  const dest = b58decode(to);
  if (dest.length !== 32) throw new Error("that is not a Solana address");
  const lamports = BigInt(Math.round(Number(sol) * 1e9));
  if (lamports <= 0n) throw new Error("enter an amount");
  const overview = await solanaOverview(index);
  if (!overview.exists) throw new Error("this vault is not on chain yet");
  const action = solTransferAction(dest, lamports);
  const nonce = BigInt(overview.nonce);
  const message = spendMessage(b58decode(overview.address), 1, nonce, 0n, action);
  const signed = await signBoth(index, message);
  const data = concatBytes(
    Uint8Array.of(1), u64(nonce), u64(0n), signed.edSig, signed.falcon, action,
  );
  if (signed.falcon.length !== FALCON_SIG) throw new Error("bad falcon signature");
  const blockhash = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const info = await relayerInfo();
  const feePayer = info ? b58decode(info.feePayer) : signed.edPublic;
  const bytes = legacyTransfer(feePayer, signed.pda, dest, b58decode(blockhash.value.blockhash), data);
  const sim = await rpc<{ value: { err: unknown; logs?: string[] } }>("simulateTransaction", [
    bytesToBase64(bytes),
    { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true },
  ]).catch((e: Error) => ({ value: { err: e.message, logs: [] as string[] } }));
  const preview: SolanaPreview = {
    cluster: overview.clusterLabel,
    address: overview.address,
    nonce: overview.nonce,
    lines: describeAction(action),
    signatures: ["Ed25519", "Falcon-512"],
    feePayer: info ? "Relayer (pays the network fee)" : "No relayer set, so this cannot be sent",
    simulation: sim.value.err ? `Simulation: ${JSON.stringify(sim.value.err)}` : "Simulation succeeded",
    relayer: info?.url,
  };
  if (sim.value.err || !info) {
    return { ...preview, holdId: "" };
  }
  const holdId = crypto.randomUUID();
  held.set(holdId, { bytes, preview });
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
  return body.signature;
}

export function dropHeld(holdId: string) {
  held.delete(holdId);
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
  if (!info) throw new Error("a relayer has to pay the rent for a new vault, and none is set");
  const blockhash = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const bytes = compileLegacy({
    signers: [b58decode(info.feePayer)],
    writableUnsigned: [id.pda.address],
    readonlyUnsigned: [b58decode(SYSTEM_PROGRAM), program],
    blockhash: b58decode(blockhash.value.blockhash),
    instructions: [{
      program,
      accounts: [b58decode(info.feePayer), id.pda.address, b58decode(SYSTEM_PROGRAM)],
      data,
    }],
  });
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
    feePayer: "Relayer (pays the network fee and the rent)",
    relayer: info.url,
  };
  const holdId = crypto.randomUUID();
  held.set(holdId, { bytes, preview });
  return { ...preview, holdId };
}

/** A dapp message. Vault-domain bytes are refused so this cannot become a spend. */
export async function signSolanaMessage(index: number, message: Uint8Array): Promise<Uint8Array> {
  if (isVaultDomain(message)) throw new Error("this message is a vault authorization, so it is not signed here");
  const id = await identity(index);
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

export async function jupiterQuote(inputMint: string, outputMint: string, amount: string) {
  const c = await cluster();
  const base = SOLANA_CLUSTERS[c].jupiter;
  if (!base) throw new Error("Jupiter quotes run on Solana mainnet");
  const url = `${base}/swap/v1/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amount}&slippageBps=50`;
  const res = await fetch(url);
  if (!res.ok) throw new Error("Jupiter did not return a quote");
  return res.json() as Promise<{ inAmount: string; outAmount: string; inputMint: string; outputMint: string }>;
}

export { DEFAULT_SOLANA_CLUSTER, WSOL };
