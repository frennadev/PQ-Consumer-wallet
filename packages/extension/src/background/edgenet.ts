// Edgenet reads and native ML-DSA-44 transfers. This file never calls the
// mainnet relayer and never builds a vault transaction.
import {
  ED25519_SCHEME, EDGENET_FEE_LAMPORTS, EDGENET_LOADED_DATA, EDGENET_RENT_LAMPORTS, EDGENET_RPC,
  MLDSA_SCHEME, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID,
  associatedTokenAddress, compileEdgenetMigration, compileEdgenetTransfer, edgenetExplorerTx,
  edgenetKeypair, edgenetTxIdFromPacket, formatTxBytes, migrationFeeLamports, normalizeEdgenetTxId,
  signEdgenetTransfer, signV2, solanaEd25519, type MigrationToken,
} from "@pq-vault/kit";
import { isUnlocked, sessionSeed } from "./wallet.js";
import { b58decode, b58encode } from "../shared/solana-vault.js";
import { parseDecimal } from "../shared/solana-ux.js";
import { SOLANA_CLUSTERS, WSOL } from "../shared/solana-net.js";

const AIRDROP_LAMPORTS = 1_000_000_000n;
const SCHEME_LABEL = "ML-DSA-44 (Native v2)";
const MIGRATE_SCHEME = "Ed25519 to ML-DSA-44 (Native v2)";
const TOKEN_ACCOUNT_RENT_FALLBACK = 2_039_280n;
const MIGRATE_COMPUTE_UNITS = 200_000;

export interface EdgenetOverview {
  cluster: "edgenet";
  clusterLabel: string;
  address: string;
  classicAddress: string;
  sol: string;
  classicSol: string;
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

export interface EdgenetMigratePreview {
  cluster: "Edgenet";
  from: string;
  to: string;
  lamports: string;
  amount: string;
  tokens: { mint: string; amount: string; decimals: number; program: string }[];
  creates: number;
  bytes: number;
  size: string;
  scheme: string;
  fee: string;
  feePayer: string;
  holdId: string;
}

interface Hold {
  index: number;
  to: Uint8Array;
  lamports: bigint;
}

interface MigrateHold {
  index: number;
  sourcePaysFee: boolean;
  lamports: bigint;
  tokens: MigrationToken[];
}

const held = new Map<string, Hold>();
const migrateHeld = new Map<string, MigrateHold>();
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

function txIdOf(value: string): string {
  try { return normalizeEdgenetTxId(value); }
  catch { return value; }
}

function explorerHref(id: string): string {
  try { return edgenetExplorerTx(id); }
  catch {
    return `https://explorer.solana.com/tx/${id}?cluster=custom&customUrl=https%3A%2F%2Fedgenet.solana.com`;
  }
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

async function keys(index: number) {
  if (!(await isUnlocked())) throw new Error("locked");
  // sessionSeed() is the unlocked seed itself. Deriving from it must not wipe it.
  const seed = await sessionSeed();
  const pq = edgenetKeypair(seed, index);
  const classic = solanaEd25519(seed, index);
  return { pq, classic };
}

function decodeAddress(text: string): Uint8Array {
  let raw: Uint8Array;
  try { raw = b58decode(text.trim()); }
  catch { throw new Error("That is not a Solana address."); }
  if (raw.length !== 32) throw new Error("That is not a Solana address.");
  return raw;
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export async function edgenetOverview(index = 0): Promise<EdgenetOverview> {
  const pair = await keys(index);
  pair.pq.secretKey.fill(0);
  pair.classic.secretKey.fill(0);
  const address = b58encode(pair.pq.address);
  const classicAddress = b58encode(pair.classic.publicKey);
  try {
    const [lamports, classicLamports] = await Promise.all([lamportsOf(address), lamportsOf(classicAddress)]);
    return {
      cluster: "edgenet",
      clusterLabel: "Edgenet · Testnet",
      address,
      classicAddress,
      sol: lamports.toString(),
      classicSol: classicLamports.toString(),
    };
  } catch (error) {
    return {
      cluster: "edgenet",
      clusterLabel: "Edgenet · Testnet",
      address,
      classicAddress,
      sol: "0",
      classicSol: "0",
      error: error instanceof Error ? error.message : "Could not reach Edgenet.",
    };
  }
}

export async function edgenetAirdrop(index = 0): Promise<{ signature: string; href: string }> {
  const pair = await keys(index);
  pair.pq.secretKey.fill(0);
  pair.classic.secretKey.fill(0);
  const address = b58encode(pair.pq.address);
  const signature = txIdOf(await rpc<string>("requestAirdrop", [address, Number(AIRDROP_LAMPORTS)]));
  if (typeof signature !== "string" || signature.length < 32) throw new Error("Edgenet did not return an airdrop transaction.");
  return { signature, href: explorerHref(signature) };
}

export async function edgenetHistory(index = 0): Promise<EdgenetHistoryRow[]> {
  const pair = await keys(index);
  pair.pq.secretKey.fill(0);
  pair.classic.secretKey.fill(0);
  const address = b58encode(pair.pq.address);
  const rows = await rpc<{ signature: string; err: unknown; confirmationStatus?: string }[]>(
    "getSignaturesForAddress",
    [address, { limit: 8, commitment: "confirmed" }],
  );
  const listed = Array.isArray(rows) ? rows : [];
  return Promise.all(listed.map(async (row) => {
    const id = txIdOf(row.signature);
    let title = "Transaction";
    let amount = "";
    try {
      const tx = await rpc<{
        meta?: { fee?: number; preBalances?: number[]; postBalances?: number[]; err?: unknown } | null;
        transaction?: { message?: { accountKeys?: unknown[] }; signatures?: string[] };
      } | null>("getTransaction", [id, { maxSupportedTransactionVersion: 2, commitment: "confirmed", encoding: "json" }]);
      const keys = (tx?.transaction?.message?.accountKeys ?? []).map((key) => {
        if (typeof key === "string") return key;
        if (key && typeof key === "object" && "pubkey" in key) return String((key as { pubkey?: unknown }).pubkey ?? "");
        return "";
      });
      const at = keys.indexOf(address);
      const pre = tx?.meta?.preBalances?.[at];
      const post = tx?.meta?.postBalances?.[at];
      if (at >= 0 && typeof pre === "number" && typeof post === "number") {
        const delta = BigInt(post) - BigInt(pre);
        amount = `${solText(delta)} SOL`;
        title = delta < 0n ? "Sent" : delta > 0n ? "Received" : "Transaction";
      }
    } catch { /* the id is still worth showing */ }
    const failed = row.err != null;
    return {
      id,
      title,
      detail: [failed ? "Failed" : "Confirmed", amount].filter(Boolean).join(" · "),
      status: failed ? "failed" as const : "confirmed" as const,
      href: explorerHref(id),
    };
  }));
}

export async function edgenetPrepare(index: number, to: string, sol: string): Promise<EdgenetPreview> {
  const dest = decodeAddress(to);
  const lamports = parseDecimal(sol, 9);
  if (lamports == null || lamports <= 0n) throw new Error("Enter an amount.");
  const pair = await keys(index);
  try {
    if (b58encode(dest) === b58encode(pair.pq.address)) throw new Error("Choose a different address.");
    const address = b58encode(pair.pq.address);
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
      feePayer: pair.pq.address,
      recipient: dest,
      lamports,
      blockhash: b58decode(block.value.blockhash),
      bump: pair.pq.bump,
      publicKey: pair.pq.publicKey,
    });
    const signed = signEdgenetTransfer(packet, pair.pq.secretKey, pair.pq.address);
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
    pair.pq.secretKey.fill(0);
    pair.classic.secretKey.fill(0);
  }
}

export function edgenetDrop(holdId: string) {
  held.delete(holdId);
  migrateHeld.delete(holdId);
}

export async function edgenetSend(holdId: string): Promise<{ id: string; bytes: number; size: string; href: string; scheme: string }> {
  const item = held.get(holdId);
  if (!item) throw new Error("This review expired. Start the transfer again.");
  held.delete(holdId);
  const pair = await keys(item.index);
  try {
    const block = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
    const packet = compileEdgenetTransfer({
      feePayer: pair.pq.address,
      recipient: item.to,
      lamports: item.lamports,
      blockhash: b58decode(block.value.blockhash),
      bump: pair.pq.bump,
      publicKey: pair.pq.publicKey,
    });
    const signed = signEdgenetTransfer(packet, pair.pq.secretKey, pair.pq.address);
    const localId = edgenetTxIdFromPacket(signed);
    const sent = await rpc<string>("sendTransaction", [bytesB64(signed), {
      encoding: "base64",
      skipPreflight: false,
      preflightCommitment: "confirmed",
      maxRetries: 3,
    }]);
    const id = txIdOf(typeof sent === "string" && sent.length >= 32 ? sent : localId);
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
    return { id, bytes: signed.length, size: formatTxBytes(signed.length), href: explorerHref(id), scheme: SCHEME_LABEL };
  } finally {
    pair.pq.secretKey.fill(0);
    pair.classic.secretKey.fill(0);
  }
}

interface TokenAccount {
  address: Uint8Array;
  mint: Uint8Array;
  owner: Uint8Array;
  amount: bigint;
  decimals: number;
  program: Uint8Array;
  space: number;
}

function parseTokenAccount(address: Uint8Array, ownerProgram: string, data: Uint8Array, space: number): TokenAccount | null {
  if (data.length < 72) return null;
  if (ownerProgram !== TOKEN_PROGRAM_ID && ownerProgram !== TOKEN_2022_PROGRAM_ID) return null;
  const mint = data.subarray(0, 32);
  const owner = data.subarray(32, 64);
  const amount = new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(64, true);
  return {
    address,
    mint,
    owner,
    amount,
    decimals: 0,
    program: b58decode(ownerProgram),
    space,
  };
}

async function mintDecimals(mint: string): Promise<number> {
  const info = await rpc<{ value: { data?: { parsed?: { info?: { decimals?: number } } } | [string, string] } | null }>(
    "getAccountInfo",
    [mint, { encoding: "jsonParsed", commitment: "confirmed" }],
  ).catch(() => ({ value: null }));
  const parsed = info?.value?.data;
  if (parsed && !Array.isArray(parsed) && typeof parsed.parsed?.info?.decimals === "number") return parsed.parsed.info.decimals;
  return 0;
}

async function accountBytes(address: string): Promise<{ owner: string; data: Uint8Array; space: number; lamports: number } | null> {
  const info = await rpc<{ value: { owner: string; data: [string, string]; lamports: number; space?: number } | null }>(
    "getAccountInfo",
    [address, { encoding: "base64", commitment: "confirmed" }],
  );
  if (!info?.value) return null;
  const raw = Uint8Array.from(atob(info.value.data[0] || ""), (ch) => ch.charCodeAt(0));
  return { owner: info.value.owner, data: raw, space: info.value.space ?? raw.length, lamports: info.value.lamports };
}

async function discoverTokens(owner: Uint8Array): Promise<TokenAccount[]> {
  const ownerText = b58encode(owner);
  const found = new Map<string, TokenAccount>();
  const consider = async (address: string) => {
    if (found.has(address)) return;
    const row = await accountBytes(address);
    if (!row) return;
    const parsed = parseTokenAccount(b58decode(address), row.owner, row.data, row.space);
    if (!parsed || !same(parsed.owner, owner) || parsed.amount <= 0n) return;
    parsed.decimals = await mintDecimals(b58encode(parsed.mint));
    found.set(address, parsed);
  };

  const knownMints = [SOLANA_CLUSTERS.edgenet.usdc, WSOL];
  for (const mint of knownMints) {
    for (const program of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
      const ata = associatedTokenAddress({
        owner,
        mint: b58decode(mint),
        tokenProgram: b58decode(program),
        allowOwnerOffCurve: true,
      });
      await consider(b58encode(ata));
    }
  }

  try {
    const page = await rpc<{ value: { account: { data: { parsed?: { info?: { mint?: string } } } }; pubkey: string }[] }>(
      "getTokenAccountsByOwner",
      [ownerText, { programId: TOKEN_PROGRAM_ID }, { encoding: "jsonParsed" }],
    );
    for (const row of page.value ?? []) if (row.pubkey) await consider(row.pubkey);
  } catch { /* Edgenet's public RPC does not offer this method. History still finds accounts. */ }
  try {
    const page = await rpc<{ value: { pubkey: string }[] }>(
      "getTokenAccountsByOwner",
      [ownerText, { programId: TOKEN_2022_PROGRAM_ID }, { encoding: "jsonParsed" }],
    );
    for (const row of page.value ?? []) if (row.pubkey) await consider(row.pubkey);
  } catch { /* same fallback */ }

  try {
    const sigs = await rpc<{ signature: string }[]>("getSignaturesForAddress", [ownerText, { limit: 20, commitment: "confirmed" }]);
    for (const row of Array.isArray(sigs) ? sigs : []) {
      const id = txIdOf(row.signature);
      const tx = await rpc<{
        meta?: { postTokenBalances?: { mint?: string; owner?: string; accountIndex?: number }[] } | null;
        transaction?: { message?: { accountKeys?: unknown[] } };
      } | null>("getTransaction", [id, { encoding: "jsonParsed", maxSupportedTransactionVersion: 2, commitment: "confirmed" }]).catch(() => null);
      const keys = (tx?.transaction?.message?.accountKeys ?? []).map((key) => {
        if (typeof key === "string") return key;
        if (key && typeof key === "object" && "pubkey" in key) return String((key as { pubkey?: unknown }).pubkey ?? "");
        return "";
      });
      for (const bal of tx?.meta?.postTokenBalances ?? []) {
        if (bal.owner !== ownerText || typeof bal.accountIndex !== "number") continue;
        const address = keys[bal.accountIndex];
        if (address) await consider(address);
      }
    }
  } catch { /* known ATAs still migrate */ }

  return [...found.values()];
}

async function rentFor(space: number): Promise<bigint> {
  try {
    const value = await rpc<number>("getMinimumBalanceForRentExemption", [space]);
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return BigInt(Math.trunc(value));
  } catch { /* use the classic token-account rent measured on Edgenet */ }
  return space <= 165 ? TOKEN_ACCOUNT_RENT_FALLBACK : TOKEN_ACCOUNT_RENT_FALLBACK;
}

async function buildMigration(index: number): Promise<{
  pair: Awaited<ReturnType<typeof keys>>;
  preview: Omit<EdgenetMigratePreview, "holdId">;
  hold: MigrateHold;
  signed: Uint8Array;
}> {
  const pair = await keys(index);
  try {
    const source = pair.classic.publicKey;
    const dest = pair.pq.address;
    const sourceText = b58encode(source);
    const destText = b58encode(dest);
    const [sourceSol, destSol, tokens] = await Promise.all([
      lamportsOf(sourceText),
      lamportsOf(destText),
      discoverTokens(source),
    ]);
    const planned: MigrationToken[] = [];
    let ataRent = 0n;
    for (const token of tokens) {
      const destAta = associatedTokenAddress({
        owner: dest,
        mint: token.mint,
        tokenProgram: token.program,
        allowOwnerOffCurve: true,
      });
      const existing = await accountBytes(b58encode(destAta));
      const createAta = !existing;
      if (createAta) ataRent += await rentFor(Math.max(token.space, 165));
      planned.push({
        mint: token.mint,
        source: token.address,
        amount: token.amount,
        decimals: token.decimals,
        program: token.program,
        createAta,
      });
    }

    if (sourceSol <= 0n && !planned.length) {
      throw new Error("Nothing to migrate. The Ed25519 wallet has no SOL or tokens on Edgenet.");
    }

    const sourceFee = BigInt(migrationFeeLamports(true));
    const destFee = BigInt(migrationFeeLamports(false));
    const sourcePaysFee = sourceSol >= sourceFee + ataRent;
    if (!sourcePaysFee && destSol < destFee + ataRent) {
      throw new Error("Need Edgenet SOL on the Ed25519 wallet or the ML-DSA-44 wallet to pay the fee and token-account rent.");
    }

    const fee = sourcePaysFee ? sourceFee : destFee;
    const lamports = sourcePaysFee
      ? (sourceSol > sourceFee + ataRent ? sourceSol - sourceFee - ataRent : 0n)
      : sourceSol;
    if (lamports <= 0n && !planned.length) {
      throw new Error("Nothing to migrate. The Ed25519 wallet has no SOL or tokens on Edgenet.");
    }

    const destInfo = await accountBytes(destText);
    if (!destInfo && lamports > 0n && lamports < BigInt(EDGENET_RENT_LAMPORTS)) {
      throw new Error(`The ML-DSA-44 address needs at least ${solText(BigInt(EDGENET_RENT_LAMPORTS))} SOL to open.`);
    }

    const block = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
    const compiled = compileEdgenetMigration({
      feePayer: sourcePaysFee ? source : dest,
      source,
      dest,
      destBump: pair.pq.bump,
      destPublicKey: pair.pq.publicKey,
      sourcePaysFee,
      lamports,
      tokens: planned,
      blockhash: b58decode(block.value.blockhash),
      computeUnitLimit: MIGRATE_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: EDGENET_LOADED_DATA,
    });
    const secrets = sourcePaysFee
      ? [{ address: source, scheme: ED25519_SCHEME, secretKey: pair.classic.secretKey }]
      : [
        { address: dest, scheme: MLDSA_SCHEME, secretKey: pair.pq.secretKey },
        { address: source, scheme: ED25519_SCHEME, secretKey: pair.classic.secretKey },
      ];
    const signed = signV2(compiled.packet, secrets);
    const sim = await rpc<{ value: { err: unknown } }>("simulateTransaction", [bytesB64(signed), {
      encoding: "base64",
      sigVerify: true,
      commitment: "confirmed",
      replaceRecentBlockhash: false,
    }]);
    if (sim.value.err) throw new Error("Edgenet rejected this migration in simulation.");
    return {
      pair,
      signed,
      hold: { index, sourcePaysFee, lamports, tokens: planned },
      preview: {
        cluster: "Edgenet",
        from: sourceText,
        to: destText,
        lamports: lamports.toString(),
        amount: `${solText(lamports)} SOL`,
        tokens: planned.map((token) => ({
          mint: b58encode(token.mint),
          amount: token.amount.toString(),
          decimals: token.decimals,
          program: b58encode(token.program),
        })),
        creates: planned.filter((token) => token.createAta).length,
        bytes: signed.length,
        size: formatTxBytes(signed.length),
        scheme: MIGRATE_SCHEME,
        fee: `${solText(fee)} SOL`,
        feePayer: sourcePaysFee ? sourceText : destText,
      },
    };
  } catch (error) {
    pair.pq.secretKey.fill(0);
    pair.classic.secretKey.fill(0);
    throw error;
  }
}

export async function edgenetMigratePrepare(index = 0): Promise<EdgenetMigratePreview> {
  const built = await buildMigration(index);
  try {
    const holdId = crypto.randomUUID();
    migrateHeld.set(holdId, built.hold);
    return { ...built.preview, holdId };
  } finally {
    built.pair.pq.secretKey.fill(0);
    built.pair.classic.secretKey.fill(0);
  }
}

export async function edgenetMigrateSend(holdId: string): Promise<{ id: string; bytes: number; size: string; href: string; scheme: string }> {
  const item = migrateHeld.get(holdId);
  if (!item) throw new Error("This review expired. Start the migration again.");
  migrateHeld.delete(holdId);
  const pair = await keys(item.index);
  try {
    const block = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
    const compiled = compileEdgenetMigration({
      feePayer: item.sourcePaysFee ? pair.classic.publicKey : pair.pq.address,
      source: pair.classic.publicKey,
      dest: pair.pq.address,
      destBump: pair.pq.bump,
      destPublicKey: pair.pq.publicKey,
      sourcePaysFee: item.sourcePaysFee,
      lamports: item.lamports,
      tokens: item.tokens,
      blockhash: b58decode(block.value.blockhash),
      computeUnitLimit: MIGRATE_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: EDGENET_LOADED_DATA,
    });
    const secrets = item.sourcePaysFee
      ? [{ address: pair.classic.publicKey, scheme: ED25519_SCHEME, secretKey: pair.classic.secretKey }]
      : [
        { address: pair.pq.address, scheme: MLDSA_SCHEME, secretKey: pair.pq.secretKey },
        { address: pair.classic.publicKey, scheme: ED25519_SCHEME, secretKey: pair.classic.secretKey },
      ];
    const signed = signV2(compiled.packet, secrets);
    const localId = edgenetTxIdFromPacket(signed);
    const sent = await rpc<string>("sendTransaction", [bytesB64(signed), {
      encoding: "base64",
      skipPreflight: false,
      preflightCommitment: "confirmed",
      maxRetries: 3,
    }]);
    const id = txIdOf(typeof sent === "string" && sent.length >= 32 ? sent : localId);
    const accountId = String((await (await import("./store.js")).getLocal("selectedId")) ?? "");
    if (accountId) {
      const { rememberWalletActivity } = await import("./activity.js");
      await rememberWalletActivity({
        id,
        accountId,
        chain: "solana",
        cluster: "edgenet",
        kind: "edgenet-migrate",
        action: "Migrate",
        summary: "Ed25519 to ML-DSA-44",
        at: Date.now(),
        status: "pending",
        schemeHint: "mldsa",
        signedByAccount: true,
      }).catch(() => {});
    }
    return { id, bytes: signed.length, size: formatTxBytes(signed.length), href: explorerHref(id), scheme: MIGRATE_SCHEME };
  } finally {
    pair.pq.secretKey.fill(0);
    pair.classic.secretKey.fill(0);
  }
}
