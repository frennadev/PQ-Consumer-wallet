import { signEd25519 } from "../../../kit/src/solana";
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM, mldsaCreateAllowed } from "../../../extension/src/shared/solana-net";
import { getCluster } from "./config";
import { batchProtect, compileProtectTransaction, type ProtectToken } from "../../../extension/src/shared/solana-protect";
import { associatedTokenAddress, b58decode, b58encode } from "../../../extension/src/shared/solana-vault";
import { formatToken } from "../../../extension/src/shared/solana-ux";
import { importedOverview } from "./overview";
import { relayerInfo, relay } from "./relayer";
import { rpc } from "./rpc";
import { nameFor, symbolFor } from "./tokens";
import { vaultOverview } from "./overview";
import type { VaultKeys } from "../crypto/keys";
import { createVault } from "./vault";

export interface ProtectMove {
  symbol: string;
  mint: string;
  amount: string;
  decimals: number;
}

export interface ProtectReview {
  from: string;
  vault: string;
  moves: ProtectMove[];
  batches: number;
  empty: boolean;
}

interface HeldProtect {
  mint: string;
  amount: bigint;
  decimals: number;
  symbol: string;
  account: Uint8Array;
  program: Uint8Array;
}

async function holdings(owner: string): Promise<{ sol: bigint; tokens: HeldProtect[] }> {
  const overview = await importedOverview(owner);
  const tokens: HeldProtect[] = [];
  for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    try {
      const page = await rpc<{
        value: { pubkey: string; account: { data: { parsed?: { info?: { mint?: string; tokenAmount?: { amount?: string; decimals?: number } } } } } }[];
      }>("getTokenAccountsByOwner", [owner, { programId }, { encoding: "jsonParsed" }]);
      for (const row of page.value ?? []) {
        const info = row.account?.data?.parsed?.info;
        const amount = BigInt(info?.tokenAmount?.amount || "0");
        if (!info?.mint || !row.pubkey || amount <= 0n) continue;
        tokens.push({
          mint: info.mint,
          amount,
          decimals: info.tokenAmount?.decimals ?? 0,
          symbol: symbolFor(info.mint),
          account: b58decode(row.pubkey),
          program: b58decode(programId),
        });
      }
    } catch {
      /* the other token program may still answer */
    }
  }
  return { sol: BigInt(overview.sol || "0"), tokens };
}

async function vaultMints(vault: string): Promise<Set<string>> {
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
      /* treat as unknown */
    }
  }
  return have;
}

async function protectTokens(vault: Uint8Array, held: HeldProtect[], known: Set<string>): Promise<ProtectToken[]> {
  const out: ProtectToken[] = [];
  const decided = new Set<string>();
  for (const row of held) {
    if (row.amount <= 0n) continue;
    const create = decided.has(row.mint) ? false : !known.has(row.mint);
    decided.add(row.mint);
    if (create) {
      const ata = associatedTokenAddress(vault, b58decode(row.mint), row.program);
      const info = await rpc<{ value: unknown }>("getAccountInfo", [b58encode(ata), { encoding: "base64" }]).catch(() => ({ value: null }));
      out.push({
        mint: b58decode(row.mint),
        source: row.account,
        amount: row.amount,
        decimals: row.decimals,
        program: row.program,
        createAta: !info.value,
      });
    } else {
      out.push({
        mint: b58decode(row.mint),
        source: row.account,
        amount: row.amount,
        decimals: row.decimals,
        program: row.program,
        createAta: false,
      });
    }
  }
  return out;
}

function signImported(bytes: Uint8Array, secret: Uint8Array) {
  const messageLen = bytes.length - bytes[1]! * 64;
  const seed = secret.slice(0, 32);
  try {
    bytes.set(signEd25519(bytes.subarray(0, messageLen), seed), messageLen + 64);
  } finally {
    seed.fill(0);
  }
}

export async function reviewProtectMove(from: string, vault: string): Promise<ProtectReview> {
  const held = await holdings(from);
  const known = await vaultMints(vault);
  const tokens = await protectTokens(b58decode(vault), held.tokens, known);
  const feePayer = new Uint8Array(32).fill(1);
  const user = b58decode(from);
  const dest = b58decode(vault);
  const hash = new Uint8Array(32).fill(2);
  const batches =
    held.sol <= 0n && tokens.length === 0
      ? []
      : batchProtect(tokens, held.sol, (chunk, lamports) =>
          compileProtectTransaction({ feePayer, user, vault: dest, blockhash: hash, tokens: chunk, lamports }),
        );
  const moves: ProtectMove[] = [];
  if (held.sol > 0n) moves.push({ symbol: "SOL", mint: "SOL", amount: held.sol.toString(), decimals: 9 });
  for (const row of held.tokens) {
    moves.push({ symbol: row.symbol || nameFor(row.mint), mint: row.mint, amount: row.amount.toString(), decimals: row.decimals });
  }
  return { from, vault, moves, batches: batches.length, empty: batches.length === 0 };
}

export async function ensureVaultReady(keys: VaultKeys, flag = false): Promise<void> {
  const overview = await vaultOverview(keys.address);
  if (overview.exists) return;
  if (!mldsaCreateAllowed(flag, getCluster())) {
    throw new Error("Creating a vault is only available on the test network until the network upgrade.");
  }
  await createVault(keys, "mldsa", flag);
}

export async function stepProtectMove(secret: Uint8Array, from: string, vault: string): Promise<{ signature?: string; done: boolean; remaining: number }> {
  const held = await holdings(from);
  if (held.sol <= 0n && held.tokens.length === 0) return { done: true, remaining: 0 };
  const known = await vaultMints(vault);
  const tokens = await protectTokens(b58decode(vault), held.tokens, known);
  const info = await relayerInfo();
  const block = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const feePayer = b58decode(info.feePayer);
  const hash = b58decode(block.value.blockhash);
  const user = b58decode(from);
  const dest = b58decode(vault);
  const compile = (chunk: ProtectToken[], lamports: bigint) =>
    compileProtectTransaction({ feePayer, user, vault: dest, blockhash: hash, tokens: chunk, lamports });
  const batches = batchProtect(tokens, held.sol, compile);
  const batch = batches[0];
  if (!batch) return { done: true, remaining: 0 };
  let sendingSol = batch.lamports;
  const sending = batch.tokens;
  if (sendingSol > 0n && sending.length) {
    try {
      compile(sending, sendingSol);
    } catch {
      sendingSol = 0n;
    }
  }
  if (sendingSol <= 0n && sending.length === 0) return { done: true, remaining: 0 };
  const bytes = compile(sending, sendingSol);
  signImported(bytes, secret);
  const signature = await relay(bytes, null);
  const left = await holdings(from);
  const remaining = (left.sol > 0n ? 1 : 0) + left.tokens.length;
  return { signature, done: remaining === 0, remaining };
}

export function moveText(row: ProtectMove): string {
  return row.mint === "SOL" ? `${formatToken(BigInt(row.amount), 9)} SOL` : `${formatToken(BigInt(row.amount), row.decimals)} ${row.symbol}`;
}
