// Edgenet reads and native ML-DSA-44 transfers. This never calls the relayer and
// never builds a vault transaction. The fee payer is the typed-signer address.
import {
  EDGENET_COMPUTE_UNITS, EDGENET_LOADED_DATA, EDGENET_SIGNATURE_FEE, ML_DSA_44_SCHEME, ML_DSA_44_TYPED_LEN,
  buildMlDsaTransfer, compileV2Message, formatTxSize, mldsa44FromWalletSeed, systemTransferData, typedSignerAddress,
} from "@pq-vault/kit";
import { isUnlocked, sessionSeed } from "./wallet.js";
import * as store from "./store.js";
import { b58decode, b58encode } from "../shared/solana-vault.js";
import { EDGENET_RPC, edgenetExplorerTx, formatLamports } from "../shared/solana-net.js";

const AIRDROP_LAMPORTS = 1_000_000_000n;
const SCHEME_LABEL = "ML-DSA-44 (Native v2)";

export interface EdgenetAccount {
  address: string;
  sol: string;
  clusterLabel: string;
}

export interface EdgenetPreview {
  holdId: string;
  address: string;
  to: string;
  lamports: string;
  amount: string;
  fee: string;
  bytes: number;
  sizeLabel: string;
  scheme: string;
  cluster: string;
}

export interface EdgenetSent {
  signature: string;
  bytes: number;
  sizeLabel: string;
  explorer: string;
}

export interface EdgenetHistoryRow {
  signature: string;
  status: "confirmed" | "failed";
  title: string;
  detail: string;
  explorer: string;
}

interface Hold {
  accountId: string;
  index: number;
  to: Uint8Array;
  lamports: bigint;
}

const holds = new Map<string, Hold>();

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

async function identityIndex(accountId: string, fallback: number): Promise<number> {
  if (!accountId) return fallback;
  const all = (await store.getLocal("solanaVaults")) ?? {};
  const rec = all[accountId];
  return rec?.identityIndex ?? fallback;
}

async function signer(accountId: string, index: number): Promise<{ publicKey: Uint8Array; secretKey: Uint8Array; address: Uint8Array; bump: number }> {
  if (!(await isUnlocked())) throw new Error("locked");
  const seed = await sessionSeed();
  const keys = mldsa44FromWalletSeed(seed, await identityIndex(accountId, index));
  try {
    const found = typedSignerAddress(ML_DSA_44_SCHEME, keys.publicKey);
    return { publicKey: keys.publicKey, secretKey: keys.secretKey, address: found.address, bump: found.bump };
  } catch (error) {
    keys.secretKey.fill(0);
    throw error;
  }
}

let rpcSeq = 1;

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  let res: Response;
  try {
    res = await fetch(EDGENET_RPC, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: rpcSeq++, method, params }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new Error("Could not reach Solana Edgenet. Try again.");
  }
  let body: { result?: T; error?: { message?: string } } = {};
  try { body = await res.json() as { result?: T; error?: { message?: string } }; }
  catch { body = {}; }
  if (body.error || !res.ok) throw new Error(body.error?.message || "Edgenet did not answer.");
  return body.result as T;
}

function friendlyRpc(error: unknown, fallback: string): Error {
  const message = error instanceof Error ? error.message : String(error);
  if (/429|too many requests|rate limit|airdrop limit/i.test(message)) {
    return new Error("The Edgenet faucet is limiting requests. Wait a minute and try again.");
  }
  if (/blockhash not found/i.test(message)) return new Error("The network's recent blockhash expired. Review again.");
  if (/insufficient/i.test(message)) return new Error("Not enough test SOL for this amount and the network fee.");
  if (/^Could not reach|^The Edgenet|^Not enough|^Enter |^That |^Request |^This address|^Choose |^locked$/.test(message)) {
    return error instanceof Error ? error : new Error(message);
  }
  if (message && message.length < 180 && !/[{}]/.test(message)) return new Error(message);
  return new Error(fallback);
}

async function balanceOf(address: string): Promise<bigint> {
  const row = await rpc<number | { value: number }>("getBalance", [address, { commitment: "confirmed" }]);
  const lamports = typeof row === "number" ? row : row.value;
  return BigInt(lamports ?? 0);
}

async function rentExempt(): Promise<bigint> {
  const lamports = await rpc<number>("getMinimumBalanceForRentExemption", [0, { commitment: "confirmed" }]);
  return BigInt(lamports);
}

function addressOf(account: { publicKey: Uint8Array; secretKey: Uint8Array; address: Uint8Array }): string {
  const text = b58encode(account.address);
  account.secretKey.fill(0);
  return text;
}

export async function account(accountId: string, index: number): Promise<EdgenetAccount> {
  const keys = await signer(accountId, index);
  const address = addressOf(keys);
  let sol = "0";
  try { sol = (await balanceOf(address)).toString(); }
  catch (error) {
    throw friendlyRpc(error, "Could not read the Edgenet balance. Try again.");
  }
  return { address, sol, clusterLabel: "Edgenet · Testnet" };
}

export async function airdrop(accountId: string, index: number): Promise<{ signature: string; explorer: string }> {
  const keys = await signer(accountId, index);
  const address = addressOf(keys);
  try {
    const signature = await rpc<string>("requestAirdrop", [address, Number(AIRDROP_LAMPORTS)]);
    if (!signature) throw new Error("Edgenet did not return a transaction id.");
    return { signature, explorer: edgenetExplorerTx(signature) };
  } catch (error) {
    throw friendlyRpc(error, "The Edgenet faucet did not send test SOL. Try again in a minute.");
  }
}

export async function prepare(accountId: string, index: number, toText: string, solText: string): Promise<EdgenetPreview> {
  const lamports = parseSol(solText);
  if (lamports === null || lamports <= 0n) throw new Error("Enter an amount of SOL.");
  let to: Uint8Array;
  try { to = b58decode(toText.trim()); }
  catch { throw new Error("Enter a Solana address."); }
  if (to.length !== 32) throw new Error("Enter a Solana address.");

  const keys = await signer(accountId, index);
  const from = b58encode(keys.address);
  try {
    if (b58encode(to) === from) throw new Error("Choose a different address. This one is the sender.");
    const [balance, rent, dest] = await Promise.all([
      balanceOf(from),
      rentExempt(),
      rpc<{ value: { lamports: number } | null }>("getAccountInfo", [b58encode(to), { encoding: "base64", commitment: "confirmed" }]).catch(() => ({ value: null })),
    ]);
    if (balance < lamports + EDGENET_SIGNATURE_FEE) {
      throw new Error(`Not enough test SOL. This address has ${formatLamports(balance)} SOL, and the fee is ${formatLamports(EDGENET_SIGNATURE_FEE)} SOL.`);
    }
    const left = balance - lamports - EDGENET_SIGNATURE_FEE;
    if (left !== 0n && left < rent) {
      throw new Error(`Leave the address empty or keep at least ${formatLamports(rent)} SOL in it.`);
    }
    if (!dest.value && lamports < rent) {
      throw new Error(`A new address needs at least ${formatLamports(rent)} SOL.`);
    }
    const message = compileV2Message({
      signers: [keys.address],
      writableUnsigned: [to],
      readonlyUnsigned: [new Uint8Array(32)],
      blockhash: new Uint8Array(32),
      instructions: [{ program: new Uint8Array(32), accounts: [keys.address, to], data: systemTransferData(lamports) }],
      computeUnitLimit: EDGENET_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: EDGENET_LOADED_DATA,
    });
    const bytes = message.length + ML_DSA_44_TYPED_LEN;
    const holdId = crypto.randomUUID();
    holds.set(holdId, { accountId, index, to, lamports });
    return {
      holdId,
      address: from,
      to: b58encode(to),
      lamports: lamports.toString(),
      amount: formatLamports(lamports),
      fee: formatLamports(EDGENET_SIGNATURE_FEE),
      bytes,
      sizeLabel: formatTxSize(bytes),
      scheme: SCHEME_LABEL,
      cluster: "Edgenet · Testnet",
    };
  } catch (error) {
    throw friendlyRpc(error, "Could not prepare this transfer. Try again.");
  } finally {
    keys.secretKey.fill(0);
  }
}

export function drop(holdId: string): boolean {
  return holds.delete(holdId);
}

export async function send(holdId: string): Promise<EdgenetSent> {
  const hold = holds.get(holdId);
  if (!hold) throw new Error("Review this transfer again.");
  const keys = await signer(hold.accountId, hold.index);
  try {
    const block = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
    const built = buildMlDsaTransfer({
      publicKey: keys.publicKey,
      secretKey: keys.secretKey,
      to: hold.to,
      lamports: hold.lamports,
      blockhash: b58decode(block.value.blockhash),
    });
    const wire = bytesToBase64(built.transaction);
    let signature: string;
    try {
      signature = await rpc<string>("sendTransaction", [wire, { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 3 }]);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/not supported|unsupported|deserialize|version 2|invalid transaction version/i.test(message)) throw error;
      signature = await rpc<string>("sendTransaction", [wire, { encoding: "base64", skipPreflight: true, maxRetries: 3 }]);
    }
    holds.delete(holdId);
    const id = /^[0-9a-f]{64}$/.test(signature) ? signature : built.id;
    return { signature: id, bytes: built.bytes, sizeLabel: formatTxSize(built.bytes), explorer: edgenetExplorerTx(id) };
  } catch (error) {
    throw friendlyRpc(error, "Edgenet did not accept this transfer. Nothing was confirmed.");
  } finally {
    keys.secretKey.fill(0);
  }
}

export async function status(signature: string): Promise<{ status: "pending" | "confirmed" | "failed" }> {
  const row = await rpc<{ value: ({ err: unknown; confirmationStatus?: string } | null)[] }>("getSignatureStatuses", [[signature], { searchTransactionHistory: true }]);
  const item = row.value?.[0];
  if (!item) return { status: "pending" };
  if (item.err) return { status: "failed" };
  if (item.confirmationStatus === "confirmed" || item.confirmationStatus === "finalized") return { status: "confirmed" };
  return { status: "pending" };
}

export async function history(accountId: string, index: number): Promise<EdgenetHistoryRow[]> {
  const keys = await signer(accountId, index);
  const address = addressOf(keys);
  const rows = await rpc<{ signature: string; err: unknown; confirmationStatus?: string }[]>("getSignaturesForAddress", [address, { limit: 8, commitment: "confirmed" }]);
  const detailed = await Promise.all(rows.map(async (row) => {
    const failed = row.err != null;
    const explorer = edgenetExplorerTx(row.signature);
    try {
      const tx = await rpc<{
        meta: { fee?: number; preBalances?: number[]; postBalances?: number[]; err: unknown } | null;
        transaction: { message: { accountKeys: string[]; instructions: { accounts: number[]; data: string; programIdIndex: number }[] } };
      } | null>("getTransaction", [row.signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 2 }]);
      const meta = tx?.meta;
      const keys = tx?.transaction?.message?.accountKeys ?? [];
      const at = keys.indexOf(address);
      if (!meta || at < 0 || !meta.preBalances || !meta.postBalances) {
        return { signature: row.signature, status: failed ? "failed" as const : "confirmed" as const, title: failed ? "Failed" : "Transaction", detail: failed ? "Edgenet rejected it" : "Confirmed", explorer };
      }
      const delta = BigInt(meta.postBalances[at]) - BigInt(meta.preBalances[at]);
      const fee = BigInt(meta.fee ?? 0);
      let title = "Transaction";
      if (delta > 0n) title = `Received ${formatLamports(delta)} SOL`;
      else if (-delta > fee) title = `Sent ${formatLamports(-delta - fee)} SOL`;
      else if (delta < 0n) title = `Fee ${formatLamports(-delta)} SOL`;
      const other = counterparty(tx.transaction.message, address);
      const detail = `${failed || meta.err ? "Failed" : "Confirmed"}${other ? ` · ${other.slice(0, 4)}…${other.slice(-4)}` : ""}`;
      return { signature: row.signature, status: failed || meta.err ? "failed" as const : "confirmed" as const, title, detail, explorer };
    } catch {
      return { signature: row.signature, status: failed ? "failed" as const : "confirmed" as const, title: failed ? "Failed" : "Transaction", detail: failed ? "Edgenet rejected it" : "Confirmed", explorer };
    }
  }));
  return detailed;
}

function counterparty(message: { accountKeys: string[]; instructions: { accounts: number[]; programIdIndex: number }[] }, self: string): string {
  const ix = message.instructions[0];
  if (!ix) return "";
  for (const index of ix.accounts) {
    const key = message.accountKeys[index];
    if (key && key !== self) return key;
  }
  return "";
}

function parseSol(text: string): bigint | null {
  const trimmed = text.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  const [whole, frac = ""] = trimmed.split(".");
  if (frac.length > 9 || whole.length > 12) return null;
  return BigInt(whole + frac.padEnd(9, "0"));
}
