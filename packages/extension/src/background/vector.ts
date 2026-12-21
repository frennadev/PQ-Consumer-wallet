// Devnet-only Blueshift Vector prototype. Never calls the mainnet relayer and
// never builds a Falcon vault transaction. The fee payer is a separate
// Ed25519 key from the vault's spending key. It pays rent and fees.
import { Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { isUnlocked, sessionSeed } from "./wallet.js";
import { parseDecimal } from "../shared/solana-ux.js";
import {
  accountForVerifier,
  buildVectorMigrate,
  buildVectorSolTransfer,
  compileVectorTransaction,
  deriveVectorKeys,
  ed25519VectorAccount,
  initialize,
  mldsa44Signer,
  readVectorAccount,
  signVectorEd25519,
  signVectorMldsa,
  systemFundInstruction,
  type VectorKeys,
} from "../shared/vector.js";
import {
  ED25519_VERIFIER_ID,
  MLDSA44_VERIFIER_ID,
  MLDSA_EXECUTE_CU,
  VECTOR_DEVNET_RPC,
  VECTOR_PROGRAM_ID,
  VECTOR_PROTOTYPE_LABEL,
  vectorExplorerTx,
} from "../shared/vector-mode.js";
import { inspectExpiry } from "../shared/solana-expiry.js";
import { parseDappTransaction } from "../shared/solana-dapp.js";
import { vectorMigrateReview, type VectorMigrateReview } from "../shared/vector-review.js";
import type { SignPreviewJson } from "../shared/solana-preview.js";

const AIRDROP_LAMPORTS = 1_000_000_000;
const BPF_LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";

export interface ProgramPresence {
  id: string;
  deployed: boolean;
}

export interface VectorOverview {
  cluster: "devnet";
  label: string;
  vectorAddress: string;
  systemAddress: string;
  feePayer: string;
  vectorLamports: string;
  systemLamports: string;
  feePayerLamports: string;
  verifier: "Ed25519" | "ML-DSA-44" | "other" | "uninitialized";
  initialized: boolean;
  programs: { vector: ProgramPresence; ed25519: ProgramPresence; mldsa44: ProgramPresence };
  error?: string;
}

export interface VectorReceipt {
  signature: string;
  href: string;
}

export interface VectorMigrationReceipt extends VectorReceipt {
  address: string;
  systemAddress: string;
  systemLamportsBefore: string;
  systemLamportsAfter: string;
  vectorLamportsBefore: string;
  vectorLamportsAfter: string;
  verifier: "ML-DSA-44";
  addressUnchanged: true;
  systemAddressUnchanged: true;
}

export interface VectorMigratePreview extends VectorMigrateReview {
  holdId: string;
  feePayer: string;
  preview: SignPreviewJson;
}

interface MigrateHold {
  index: number;
  address: string;
  systemAddress: string;
  systemLamportsBefore: string;
  vectorLamportsBefore: string;
}

const migrateHeld = new Map<string, MigrateHold>();

interface AccountInfo {
  lamports: number;
  owner: string;
  executable: boolean;
  data: Uint8Array | null;
}

let rpcSeq = 1;

function bytesB64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function b64ToBytes(text: string): Uint8Array {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function rateLimited(status: number, message: string): boolean {
  return status === 429 || /too many|rate limit|airdrop limit|limit reached/i.test(message);
}

function friendlyRpc(status: number, message: string): string {
  if (rateLimited(status, message)) return "Devnet is limiting requests right now. Wait a little and try again.";
  const text = message.replace(/^Transaction simulation failed:\s*/i, "").trim();
  if (!text) return "Devnet did not accept that request. Try again.";
  return text.length > 320 ? `${text.slice(0, 320)}…` : text;
}

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  let wait = 700;
  let last = "Devnet did not answer.";
  for (let attempt = 0; attempt < 3; attempt++) {
    let res: Response;
    try {
      res = await fetch(VECTOR_DEVNET_RPC, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: rpcSeq++, method, params }),
        cache: "no-store",
        signal: AbortSignal.timeout(25_000),
      });
    } catch (error) {
      const name = error && typeof error === "object" && "name" in error ? String((error as { name?: string }).name) : "";
      if (name === "TimeoutError" || name === "AbortError") throw new Error("Devnet took too long to answer. Try again.");
      throw error;
    }
    let body: { result?: T; error?: { message?: string } } = {};
    try { body = await res.json() as { result?: T; error?: { message?: string } }; }
    catch { body = {}; }
    const message = body.error?.message || "";
    if (body.error || !res.ok) {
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

function parseInfo(row: { lamports?: number; owner?: string; executable?: boolean; data?: [string, string] } | null): AccountInfo | null {
  if (!row || typeof row.lamports !== "number") return null;
  const data = Array.isArray(row.data) && typeof row.data[0] === "string" ? b64ToBytes(row.data[0]) : null;
  return {
    lamports: row.lamports,
    owner: row.owner || "",
    executable: row.executable === true,
    data,
  };
}

async function accountsOf(addresses: string[]): Promise<(AccountInfo | null)[]> {
  const result = await rpc<{ value: ({ lamports?: number; owner?: string; executable?: boolean; data?: [string, string] } | null)[] }>(
    "getMultipleAccounts",
    [addresses, { encoding: "base64", commitment: "confirmed" }],
  );
  return (result?.value ?? []).map((row) => parseInfo(row));
}

function lamportsOf(info: AccountInfo | null): bigint {
  return BigInt(info?.lamports ?? 0);
}

function deployed(info: AccountInfo | null): boolean {
  return !!info && info.executable && info.owner === BPF_LOADER;
}

async function withKeys<T>(index: number, run: (keys: VectorKeys) => Promise<T>): Promise<T> {
  if (!(await isUnlocked())) throw new Error("locked");
  const seed = await sessionSeed();
  const keys = deriveVectorKeys(seed, index);
  try {
    return await run(keys);
  } finally {
    keys.ed25519.secretKey.fill(0);
    keys.ed25519.publicKey.fill(0);
    keys.mldsa44.secretKey.fill(0);
    keys.mldsa44.publicKey.fill(0);
  }
}

function addressesOf(keys: VectorKeys) {
  const account = ed25519VectorAccount(keys.ed25519.publicKey);
  return {
    account,
    feePayer: new PublicKey(keys.ed25519.publicKey),
    vectorAddress: String(account.address.toBase58()),
    systemAddress: String(account.systemAddress.toBase58()),
    feePayerAddress: String(new PublicKey(keys.ed25519.publicKey).toBase58()),
  };
}

async function slot(): Promise<bigint> {
  const value = await rpc<number>("getSlot", [{ commitment: "confirmed" }]);
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error("Could not read the Devnet slot.");
  return BigInt(Math.trunc(value));
}

async function compileSigned(secret: Uint8Array, instructions: TransactionInstruction[], kind: "init" | "fund" | "ed25519" | "mldsa" | "migrate"): Promise<Uint8Array> {
  const payer = await Keypair.fromSeed(secret);
  try {
    const block = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
    const hash = block?.value?.blockhash;
    if (!hash) throw new Error("Devnet did not return a blockhash.");
    const tx = compileVectorTransaction({
      feePayer: payer.publicKey,
      instructions,
      recentBlockhash: hash,
      kind,
    });
    await tx.sign([payer]);
    const bytes = tx.serialize();
    const parsed = parseDappTransaction(bytes);
    if (parsed.ok) {
      const expiry = inspectExpiry(parsed.tx);
      if (!expiry.expires) throw new Error("Refusing to sign a Vector transaction that does not expire.");
    }
    return bytes;
  } finally {
    payer.secretKey.fill(0);
  }
}

async function sendSigned(secret: Uint8Array, instructions: TransactionInstruction[], kind: "init" | "fund" | "ed25519" | "mldsa" | "migrate"): Promise<string> {
  const bytes = await compileSigned(secret, instructions, kind);
  const signature = await rpc<string>("sendTransaction", [bytesB64(bytes), { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 3 }]);
  if (typeof signature !== "string" || signature.length < 32) throw new Error("Devnet did not return a signature.");
  await confirm(signature);
  return signature;
}

async function confirm(signature: string): Promise<void> {
  for (let i = 0; i < 20; i++) {
    const status = await rpc<{ value: ({ confirmationStatus?: string; err: unknown } | null)[] }>(
      "getSignatureStatuses",
      [[signature], { searchTransactionHistory: true }],
    );
    const row = status?.value?.[0];
    if (row?.err) throw new Error("Devnet rejected the transaction. The fee payer was charged only if it landed; check the explorer.");
    if (row && (row.confirmationStatus === "confirmed" || row.confirmationStatus === "finalized")) return;
    await new Promise((r) => setTimeout(r, 800));
  }
  throw new Error(`Devnet has not confirmed the transaction yet. Check ${vectorExplorerTx(signature)}`);
}

function solAmount(text: string): bigint {
  const lamports = parseDecimal(text, 9);
  if (lamports == null || lamports <= 0n) throw new Error("Enter an amount of SOL, like 0.001.");
  return lamports;
}

function recipient(text: string): PublicKey {
  try {
    const key = new PublicKey(text.trim());
    if (key.toBytes().length !== 32) throw new Error("short");
    return key;
  } catch {
    throw new Error("That is not a Solana address.");
  }
}

export async function vectorOverview(index = 0): Promise<VectorOverview> {
  return withKeys(index, async (keys) => {
    const { vectorAddress, systemAddress, feePayerAddress } = addressesOf(keys);
    const base = {
      cluster: "devnet" as const,
      label: VECTOR_PROTOTYPE_LABEL,
      vectorAddress,
      systemAddress,
      feePayer: feePayerAddress,
      programs: {
        vector: { id: VECTOR_PROGRAM_ID, deployed: false },
        ed25519: { id: ED25519_VERIFIER_ID, deployed: false },
        mldsa44: { id: MLDSA44_VERIFIER_ID, deployed: false },
      },
    };
    try {
      const [vectorInfo, systemInfo, feeInfo, programInfo, edInfo, mlInfo] = await accountsOf([
        vectorAddress, systemAddress, feePayerAddress, VECTOR_PROGRAM_ID, ED25519_VERIFIER_ID, MLDSA44_VERIFIER_ID,
      ]);
      const ownedByVector = !!vectorInfo && vectorInfo.owner === VECTOR_PROGRAM_ID && vectorInfo.data;
      const read = ownedByVector && vectorInfo.data ? readVectorAccount(vectorInfo.data) : { initialized: false, verifier: "uninitialized" as const, nonce: null };
      return {
        ...base,
        vectorLamports: lamportsOf(vectorInfo).toString(),
        systemLamports: lamportsOf(systemInfo).toString(),
        feePayerLamports: lamportsOf(feeInfo).toString(),
        verifier: read.verifier,
        initialized: read.initialized,
        programs: {
          vector: { id: VECTOR_PROGRAM_ID, deployed: deployed(programInfo) },
          ed25519: { id: ED25519_VERIFIER_ID, deployed: deployed(edInfo) },
          mldsa44: { id: MLDSA44_VERIFIER_ID, deployed: deployed(mlInfo) },
        },
      };
    } catch (error) {
      return {
        ...base,
        vectorLamports: "0",
        systemLamports: "0",
        feePayerLamports: "0",
        verifier: "uninitialized",
        initialized: false,
        error: error instanceof Error ? error.message : "Could not reach Devnet.",
      };
    }
  });
}

export async function vectorAirdrop(index = 0): Promise<VectorReceipt> {
  return withKeys(index, async (keys) => {
    const { feePayerAddress } = addressesOf(keys);
    const signature = await rpc<string>("requestAirdrop", [feePayerAddress, AIRDROP_LAMPORTS]);
    if (typeof signature !== "string" || signature.length < 32) throw new Error("Devnet did not return an airdrop transaction.");
    await confirm(signature).catch(() => {});
    return { signature, href: vectorExplorerTx(signature) };
  });
}

export async function vectorFund(index = 0, sol: string): Promise<VectorReceipt> {
  const lamports = solAmount(sol);
  return withKeys(index, async (keys) => {
    const { feePayer, systemAddress } = addressesOf(keys);
    const [feeInfo] = await accountsOf([feePayer.toBase58()]);
    if (lamportsOf(feeInfo) < lamports + 10_000n) throw new Error("The fee payer does not have enough Devnet SOL. Airdrop to it first.");
    const signature = await sendSigned(keys.ed25519.secretKey, [systemFundInstruction(feePayer, new PublicKey(systemAddress), lamports)], "fund");
    return { signature, href: vectorExplorerTx(signature) };
  });
}

export async function vectorInitialize(index = 0): Promise<VectorReceipt> {
  return withKeys(index, async (keys) => {
    const { account, feePayer, vectorAddress } = addressesOf(keys);
    const [vectorInfo, feeInfo, programInfo] = await accountsOf([vectorAddress, feePayer.toBase58(), VECTOR_PROGRAM_ID]);
    if (!deployed(programInfo)) {
      throw new Error("The Vector program is not on Devnet yet, so initialize cannot land. The verifiers are deployed and still in audit.");
    }
    if (vectorInfo && vectorInfo.owner === VECTOR_PROGRAM_ID && vectorInfo.data && readVectorAccount(vectorInfo.data).initialized) {
      throw new Error("This Vector account is already initialized.");
    }
    if (lamportsOf(feeInfo) < 20_000_000n) throw new Error("Airdrop Devnet SOL to the fee payer first. It pays the rent and the fee.");
    const signature = await sendSigned(keys.ed25519.secretKey, initialize(feePayer, account), "init");
    return { signature, href: vectorExplorerTx(signature) };
  });
}

export async function vectorTransfer(index = 0, to: string, sol: string): Promise<VectorReceipt & { verifier: "Ed25519" | "ML-DSA-44" }> {
  const lamports = solAmount(sol);
  const destination = recipient(to);
  return withKeys(index, async (keys) => {
    const { feePayer, vectorAddress, systemAddress } = addressesOf(keys);
    const [vectorInfo, systemInfo, feeInfo] = await accountsOf([vectorAddress, systemAddress, feePayer.toBase58()]);
    if (!vectorInfo?.data || vectorInfo.owner !== VECTOR_PROGRAM_ID) throw new Error("Initialize the Vector account first.");
    const read = readVectorAccount(vectorInfo.data);
    if (!read.initialized || !read.nonce) throw new Error("The Vector account is not ready to sign yet.");
    if (read.verifier !== "Ed25519" && read.verifier !== "ML-DSA-44") throw new Error("This account's verifier is not Ed25519 or ML-DSA-44.");
    if (lamportsOf(systemInfo) < lamports) throw new Error("The Vector system address does not have enough Devnet SOL. Fund it from the fee payer.");
    if (lamportsOf(feeInfo) < 10_000n) throw new Error("The fee payer needs a little Devnet SOL to pay the fee. Airdrop first.");
    const account = accountForVerifier(read.verifier, keys.ed25519.publicKey, keys.mldsa44.publicKey);
    if (account.address.toBase58() !== vectorAddress) throw new Error("The Vector address changed while building the transfer.");
    const sign = read.verifier === "ML-DSA-44" ? signVectorMldsa(keys.mldsa44.secretKey) : signVectorEd25519(keys.ed25519.secretKey);
    const built = await buildVectorSolTransfer({
      account,
      sign,
      nonce: read.nonce,
      feePayer,
      to: destination,
      lamports,
      computeUnits: read.verifier === "ML-DSA-44" ? MLDSA_EXECUTE_CU : undefined,
      validUntil: (await slot()) + 150n,
    });
    const signature = await sendSigned(keys.ed25519.secretKey, built.instructions, read.verifier === "ML-DSA-44" ? "mldsa" : "ed25519");
    const accountId = String((await (await import("./store.js")).getLocal("selectedId")) ?? "");
    if (accountId) {
      const { rememberWalletActivity } = await import("./activity.js");
      await rememberWalletActivity({
        id: signature,
        accountId,
        chain: "solana",
        cluster: "vector",
        kind: "vector-transfer",
        action: "Send",
        summary: `${sol} SOL`,
        at: Date.now(),
        status: "confirmed",
        schemeHint: read.verifier === "ML-DSA-44" ? "mldsa" : "ed25519",
        signedByAccount: true,
      }).catch(() => {});
    }
    return { signature, href: vectorExplorerTx(signature), verifier: read.verifier };
  });
}

async function buildMigratePacket(index: number, keys: VectorKeys): Promise<{
  bytes: Uint8Array;
  hold: MigrateHold;
  preview: VectorMigratePreview;
}> {
  const { feePayer, vectorAddress, systemAddress } = addressesOf(keys);
  const [vectorInfo, systemInfo, feeInfo, programInfo] = await accountsOf([
    vectorAddress, systemAddress, feePayer.toBase58(), VECTOR_PROGRAM_ID,
  ]);
  if (!deployed(programInfo)) throw new Error("The Vector program is not on Devnet yet, so migrate cannot land.");
  if (!vectorInfo?.data || vectorInfo.owner !== VECTOR_PROGRAM_ID) throw new Error("Initialize the Vector account with Ed25519 first.");
  const read = readVectorAccount(vectorInfo.data);
  if (!read.initialized || !read.nonce) throw new Error("The Vector account is not ready to upgrade yet.");
  if (read.verifier !== "Ed25519") throw new Error(read.verifier === "ML-DSA-44" ? "This account already uses ML-DSA-44." : "This account is not controlled by Ed25519.");
  if (lamportsOf(feeInfo) < 160_000_000n) {
    throw new Error("The fee payer needs about 0.16 SOL on Devnet. It pays the rent for the larger ML-DSA-44 key. Airdrop first.");
  }
  const current = ed25519VectorAccount(keys.ed25519.publicKey);
  const built = await buildVectorMigrate({
    current,
    nextKey: mldsa44Signer(keys.mldsa44.publicKey),
    sign: signVectorEd25519(keys.ed25519.secretKey),
    nonce: read.nonce,
    feePayer,
    validUntil: (await slot()) + 150n,
  });
  if (built.address.toBase58() !== vectorAddress || built.systemAddress.toBase58() !== systemAddress) {
    throw new Error("Refusing to submit a migration that would change the address.");
  }
  const bytes = await compileSigned(keys.ed25519.secretKey, built.instructions, "migrate");
  const review = vectorMigrateReview(bytes, vectorAddress, systemAddress, feePayer.toBase58());
  if (review.addressBefore !== review.addressAfter || review.systemAddressBefore !== review.systemAddressAfter) {
    throw new Error("Refusing to submit a migration that would change the address.");
  }
  return {
    bytes,
    hold: {
      index,
      address: vectorAddress,
      systemAddress,
      systemLamportsBefore: lamportsOf(systemInfo).toString(),
      vectorLamportsBefore: lamportsOf(vectorInfo).toString(),
    },
    preview: {
      ...review,
      holdId: "",
      feePayer: feePayer.toBase58(),
    },
  };
}

export async function vectorMigratePrepare(index = 0): Promise<VectorMigratePreview> {
  return withKeys(index, async (keys) => {
    const built = await buildMigratePacket(index, keys);
    const holdId = crypto.randomUUID();
    migrateHeld.set(holdId, built.hold);
    return { ...built.preview, holdId };
  });
}

export function vectorMigrateDrop(holdId: string): void {
  migrateHeld.delete(holdId);
}

export async function vectorMigrateSend(holdId: string): Promise<VectorMigrationReceipt> {
  const item = migrateHeld.get(holdId);
  if (!item) throw new Error("This review expired. Start the upgrade again.");
  migrateHeld.delete(holdId);
  return vectorMigrate(item.index, item);
}

export async function vectorMigrate(index = 0, held?: MigrateHold): Promise<VectorMigrationReceipt> {
  return withKeys(index, async (keys) => {
    const built = await buildMigratePacket(index, keys);
    const hold = held ?? built.hold;
    if (built.hold.address !== hold.address || built.hold.systemAddress !== hold.systemAddress) {
      throw new Error("Refusing to submit a migration that would change the address.");
    }
    const signature = await rpcSend(built.bytes);
    await confirm(signature);
    const accountId = String((await (await import("./store.js")).getLocal("selectedId")) ?? "");
    if (accountId) {
      const { rememberWalletActivity } = await import("./activity.js");
      await rememberWalletActivity({
        id: signature,
        accountId,
        chain: "solana",
        cluster: "vector",
        kind: "vector-migrate",
        action: "Vector Migrate",
        summary: "Ed25519 to ML-DSA-44",
        at: Date.now(),
        status: "confirmed",
        schemeHint: "mldsa",
        signedByAccount: true,
      }).catch(() => {});
    }
    const [vectorAfter, systemAfter] = await accountsOf([hold.address, hold.systemAddress]);
    const afterRead = vectorAfter?.data ? readVectorAccount(vectorAfter.data) : { verifier: "uninitialized" as const };
    if (afterRead.verifier !== "ML-DSA-44") {
      throw new Error(`The migration was submitted (${signature}) but the account is not showing ML-DSA-44 yet. Check ${vectorExplorerTx(signature)}`);
    }
    return {
      signature,
      href: vectorExplorerTx(signature),
      address: hold.address,
      systemAddress: hold.systemAddress,
      systemLamportsBefore: hold.systemLamportsBefore,
      systemLamportsAfter: lamportsOf(systemAfter).toString(),
      vectorLamportsBefore: hold.vectorLamportsBefore,
      vectorLamportsAfter: lamportsOf(vectorAfter).toString(),
      verifier: "ML-DSA-44",
      addressUnchanged: true,
      systemAddressUnchanged: true,
    };
  });
}

async function rpcSend(bytes: Uint8Array): Promise<string> {
  const signature = await rpc<string>("sendTransaction", [bytesB64(bytes), { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 3 }]);
  if (typeof signature !== "string" || signature.length < 32) throw new Error("Devnet did not return a signature.");
  return signature;
}
