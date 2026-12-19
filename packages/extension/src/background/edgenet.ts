// Edgenet reads and native ML-DSA-44 transfers. This file never calls the
// mainnet relayer and never builds a vault transaction.
import {
  EDGENET_FEE_LAMPORTS, EDGENET_RENT_LAMPORTS, EDGENET_RPC,
  compileEdgenetTransfer, edgenetExplorerTx, edgenetKeypair, edgenetTxId, formatTxBytes,
  signEdgenetTransfer, v2Message,
} from "@pq-vault/kit";
import { isUnlocked, sessionSeed } from "./wallet.js";
import { b58decode, b58encode } from "../shared/solana-vault.js";
import { parseDecimal } from "../shared/solana-ux.js";

const AIRDROP_LAMPORTS = 1_000_000_000n;
const SCHEME_LABEL = "ML-DSA-44 (Native v2)";

export interface EdgenetOverview {
  cluster: "edgenet";
  clusterLabel: string;
  address: string;
  sol: string;
  error?: string;
}

export interface EdgenetHistoryRow {
  id: string;
  title: string;
  detail: string;
  status: "confirmed" | "failed";
  href: string;
}

export interface EdgenetPreview {
  cluster: "Edgenet";
  address: string;
  to: string;
  lamports: string;
  amount: string;
  bytes: number;
  size: string;
  scheme: string;
  fee: string;
  holdId: string;
}

interface Hold {
  index: number;
  to: Uint8Array;
  lamports: bigint;
}

const held = new Map<string, Hold>();
let rpcSeq = 1;

function bytesB64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function solText(lamports: bigint): string {
  const neg = lamports < 0n;
  const v = neg ? -lamports : lamports;
  const whole = v / 1_000_000_000n;
  const frac = (v % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  const text = frac ? `${whole.toString()}.${frac}` : whole.toString();
  return neg ? `-${text}` : text;
}

function rateLimited(status: number, message: string): boolean {
  return status === 429 || /too many|rate limit|airdrop limit|limit reached/i.test(message);
}

function friendlyRpc(status: number, message: string): string {
  if (rateLimited(status, message)) return "The faucet is limiting requests right now. Wait a little and try again.";
  const text = message.trim();
  if (!text) return "Edgenet did not accept that request. Try again.";
  return text.length > 280 ? `${text.slice(0, 280)}…` : text;
}

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  let wait = 700;
  let last = "Edgenet did not answer.";
  for (let attempt = 0; attempt < 3; attempt++) {
    let res: Response;
    try {
      res = await fetch(EDGENET_RPC, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: rpcSeq++, method, params }),
        cache: "no-store",
        signal: AbortSignal.timeout(25_000),
      });
    } catch (error) {
      const name = error && typeof error === "object" && "name" in error ? String((error as { name?: string }).name) : "";
      if (name === "TimeoutError" || name === "AbortError") throw new Error("Edgenet took too long to answer. Try again.");
      throw error;
    }
    let body: { result?: T; error?: { message?: string } } = {};
    try { body = await res.json() as { result?: T; error?: { message?: string } }; }
    catch { body = {}; }
    const message = body.error?.message || "";
    if (rateLimited(res.status, message) || body.error || !res.ok) {
      last = friendlyRpc(res.status, message);
      if (rateLimited(res.status, message) && attempt < 2) {
        await new Promise((r) => setTimeout(r, wait));
        wait *= 2;
        continue;
      }
      throw new Error(last);
    }
    return body.result as T;
  }
  throw new Error(last);
}

async function lamportsOf(address: string): Promise<bigint> {
  const sol = await rpc<{ value: number }>("getBalance", [address, { commitment: "confirmed" }]);
  if (typeof sol?.value !== "number" || !Number.isFinite(sol.value) || sol.value < 0) {
    throw new Error("Could not read the Edgenet balance.");
  }
  return BigInt(Math.trunc(sol.value));
}

async function keypair(index: number) {
  if (!(await isUnlocked())) throw new Error("locked");
  const seed = await sessionSeed();
  return edgenetKeypair(seed, index);
}

function decodeAddress(text: string): Uint8Array {
  let raw: Uint8Array;
  try { raw = b58decode(text.trim()); }
  catch { throw new Error("That is not a Solana address."); }
  if (raw.length !== 32) throw new Error("That is not a Solana address.");
  return raw;
}

export async function edgenetOverview(index = 0): Promise<EdgenetOverview> {
  const key = await keypair(index);
  key.secretKey.fill(0);
  const address = b58encode(key.address);
  try {
    const lamports = await lamportsOf(address);
    return { cluster: "edgenet", clusterLabel: "Edgenet · Testnet", address, sol: lamports.toString() };
  } catch (error) {
    return {
      cluster: "edgenet",
      clusterLabel: "Edgenet · Testnet",
      address,
      sol: "0",
      error: error instanceof Error ? error.message : "Could not reach Edgenet.",
    };
  }
}

export async function edgenetAirdrop(index = 0): Promise<{ signature: string; href: string }> {
  const key = await keypair(index);
  key.secretKey.fill(0);
  const address = b58encode(key.address);
  const signature = await rpc<string>("requestAirdrop", [address, Number(AIRDROP_LAMPORTS)]);
  if (typeof signature !== "string" || signature.length < 32) throw new Error("Edgenet did not return an airdrop transaction.");
  return { signature, href: edgenetExplorerTx(signature) };
}

export async function edgenetHistory(index = 0): Promise<EdgenetHistoryRow[]> {
  const key = await keypair(index);
  key.secretKey.fill(0);
  const address = b58encode(key.address);
  const rows = await rpc<{ signature: string; err: unknown; confirmationStatus?: string }[]>(
    "getSignaturesForAddress",
    [address, { limit: 8, commitment: "confirmed" }],
  );
  const listed = Array.isArray(rows) ? rows : [];
  return Promise.all(listed.map(async (row) => {
    let title = "Transaction";
    let amount = "";
    try {
      const tx = await rpc<{
        meta?: { fee?: number; preBalances?: number[]; postBalances?: number[]; err?: unknown } | null;
        transaction?: { message?: { accountKeys?: string[] } };
      } | null>("getTransaction", [row.signature, { maxSupportedTransactionVersion: 2, commitment: "confirmed", encoding: "json" }]);
      const keys = tx?.transaction?.message?.accountKeys ?? [];
      const at = keys.indexOf(address);
      const pre = tx?.meta?.preBalances?.[at];
      const post = tx?.meta?.postBalances?.[at];
      if (at >= 0 && typeof pre === "number" && typeof post === "number") {
        const delta = BigInt(post) - BigInt(pre);
        amount = `${solText(delta)} SOL`;
        title = delta < 0n ? "Sent" : delta > 0n ? "Received" : "Transaction";
      }
    } catch { /* the signature is still worth showing */ }
    const failed = row.err != null;
    return {
      id: row.signature,
      title,
      detail: [failed ? "Failed" : "Confirmed", amount].filter(Boolean).join(" · "),
      status: failed ? "failed" as const : "confirmed" as const,
      href: edgenetExplorerTx(row.signature),
    };
  }));
}

export async function edgenetPrepare(index: number, to: string, sol: string): Promise<EdgenetPreview> {
  const dest = decodeAddress(to);
  const lamports = parseDecimal(sol, 9);
  if (lamports == null || lamports <= 0n) throw new Error("Enter an amount.");
  const key = await keypair(index);
  try {
    if (b58encode(dest) === b58encode(key.address)) throw new Error("Choose a different address.");
    const address = b58encode(key.address);
    const balance = await lamportsOf(address);
    const spendable = balance > BigInt(EDGENET_RENT_LAMPORTS + EDGENET_FEE_LAMPORTS)
      ? balance - BigInt(EDGENET_RENT_LAMPORTS + EDGENET_FEE_LAMPORTS)
      : 0n;
    if (lamports > spendable) throw new Error(`Not enough test SOL. You can send up to ${solText(spendable)} SOL.`);
    const info = await rpc<{ value: { lamports: number } | null }>("getAccountInfo", [b58encode(dest), { commitment: "confirmed", encoding: "base64" }]);
    if (!info?.value && lamports < BigInt(EDGENET_RENT_LAMPORTS)) {
      throw new Error(`A new address needs at least ${solText(BigInt(EDGENET_RENT_LAMPORTS))} SOL.`);
    }
    const block = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
    const packet = compileEdgenetTransfer({
      feePayer: key.address,
      recipient: dest,
      lamports,
      blockhash: b58decode(block.value.blockhash),
      bump: key.bump,
      publicKey: key.publicKey,
    });
    const signed = signEdgenetTransfer(packet, key.secretKey, key.address);
    const sim = await rpc<{ value: { err: unknown } }>("simulateTransaction", [bytesB64(signed), {
      encoding: "base64",
      sigVerify: true,
      commitment: "confirmed",
      replaceRecentBlockhash: false,
    }]);
    if (sim.value.err) throw new Error("Edgenet rejected this transfer in simulation.");
    const holdId = crypto.randomUUID();
    held.set(holdId, { index, to: dest, lamports });
    return {
      cluster: "Edgenet",
      address,
      to: b58encode(dest),
      lamports: lamports.toString(),
      amount: `${solText(lamports)} SOL`,
      bytes: signed.length,
      size: formatTxBytes(signed.length),
      scheme: SCHEME_LABEL,
      fee: `${solText(BigInt(EDGENET_FEE_LAMPORTS))} SOL`,
      holdId,
    };
  } finally {
    key.secretKey.fill(0);
  }
}

export function edgenetDrop(holdId: string) {
  held.delete(holdId);
}

export async function edgenetSend(holdId: string): Promise<{ id: string; bytes: number; size: string; href: string; scheme: string }> {
  const item = held.get(holdId);
  if (!item) throw new Error("This review expired. Start the transfer again.");
  held.delete(holdId);
  const key = await keypair(item.index);
  try {
    const block = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
    const packet = compileEdgenetTransfer({
      feePayer: key.address,
      recipient: item.to,
      lamports: item.lamports,
      blockhash: b58decode(block.value.blockhash),
      bump: key.bump,
      publicKey: key.publicKey,
    });
    const signed = signEdgenetTransfer(packet, key.secretKey, key.address);
    const localId = edgenetTxId(v2Message(signed));
    const sent = await rpc<string>("sendTransaction", [bytesB64(signed), {
      encoding: "base64",
      skipPreflight: false,
      preflightCommitment: "confirmed",
      maxRetries: 3,
    }]);
    const id = typeof sent === "string" && sent.length >= 32 ? sent : localId;
    const accountId = String((await (await import("./store.js")).getLocal("selectedId")) ?? "");
    if (accountId) {
      const { rememberWalletActivity } = await import("./activity.js");
      await rememberWalletActivity({
        id,
        accountId,
        chain: "solana",
        cluster: "edgenet",
        kind: "edgenet-send",
        action: "Send",
        summary: `${solText(item.lamports)} SOL`,
        at: Date.now(),
        status: "pending",
        schemeHint: "mldsa",
        signedByAccount: true,
      }).catch(() => {});
    }
    return { id, bytes: signed.length, size: formatTxBytes(signed.length), href: edgenetExplorerTx(id), scheme: SCHEME_LABEL };
  } finally {
    key.secretKey.fill(0);
  }
}
