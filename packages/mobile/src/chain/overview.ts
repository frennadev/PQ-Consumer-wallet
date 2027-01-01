import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "../../../extension/src/shared/solana-net";
import {
  PURSE_RENT,
  VAULT_LEN,
  VAULT_RENT,
  schemeOfVault,
  b58decode,
  b58encode,
  findPursePda,
  readNonce,
  spendableVaultSol,
} from "../../../extension/src/shared/solana-vault";
import { rentExemptLamports } from "../../../extension/src/shared/solana-swap";
import { clusterMeta } from "./config";
import { networkOf } from "./networks";
import { base64ToBytes, rpc } from "./rpc";
import { nameFor, solRow, symbolFor, type TokenRow } from "./tokens";

export interface Overview {
  address: string;
  exists: boolean;
  imported: boolean;
  sol: string;
  nonce: string;
  tokens: TokenRow[];
  error?: string;
  scheme?: "falcon" | "mldsa";
}

const RENT_SYSVAR = "SysvarRent111111111111111111111111111111111";

async function lamportsOf(address: string): Promise<bigint> {
  const sol = await rpc<{ value: number }>("getBalance", [address]);
  if (typeof sol?.value !== "number" || !Number.isFinite(sol.value) || sol.value < 0) {
    throw new Error("Could not read the SOL balance.");
  }
  return BigInt(Math.trunc(sol.value));
}

async function tokenBalances(owner: string): Promise<TokenRow[]> {
  const tokens: TokenRow[] = [];
  for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    try {
      const page = await rpc<{
        value: { account: { data: { parsed?: { info?: { mint?: string; tokenAmount?: { amount?: string; decimals?: number } } } } } }[];
      }>("getTokenAccountsByOwner", [owner, { programId }, { encoding: "jsonParsed" }]);
      for (const row of page.value ?? []) {
        const info = row.account?.data?.parsed?.info;
        const amount = info?.tokenAmount?.amount;
        if (!info?.mint || amount == null || amount === "") continue;
        tokens.push({
          mint: info.mint,
          amount: String(amount),
          decimals: info.tokenAmount?.decimals ?? 0,
          symbol: symbolFor(info.mint),
          name: nameFor(info.mint),
        });
      }
    } catch {
      /* a public node may refuse the scan; SOL still shows */
    }
  }
  return tokens;
}

export async function vaultOverview(address: string): Promise<Overview> {
  const base: Overview = { address, exists: false, imported: false, sol: "0", nonce: "0", tokens: [] };
  try {
    const info = await rpc<{ value: { lamports: number; data: [string, string] } | null }>("getAccountInfo", [
      address,
      { encoding: "base64" },
    ]);
    if (info.value) {
      base.exists = true;
      const vault = b58decode(address);
      const purse = b58encode(findPursePda(vault).address);
      const purseLamports = await lamportsOf(purse);
      const vaultLamports = BigInt(info.value.lamports);
      const raw = base64ToBytes(info.value.data[0] ?? "");
      let vaultRent = BigInt(VAULT_RENT);
      let purseRent = BigInt(PURSE_RENT);
      try {
        const rent = await rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [RENT_SYSVAR, { encoding: "base64" }]);
        if (rent.value?.data?.[0]) {
          const sys = base64ToBytes(rent.value.data[0]);
          vaultRent = rentExemptLamports(sys, raw.length);
          purseRent = rentExemptLamports(sys, 0);
        }
      } catch {
        /* keep the program's rent constants */
      }
      base.sol = String(spendableVaultSol(vaultLamports, purseLamports, vaultRent, purseRent));
      if (raw.length >= VAULT_LEN) base.nonce = readNonce(raw).toString();
      base.scheme = schemeOfVault(raw);
    }
    base.tokens = [solRow(base.sol), ...(await tokenBalances(address))];
    return base;
  } catch (error) {
    return { ...base, error: error instanceof Error ? error.message : String(error), tokens: [solRow("0")] };
  }
}

export async function importedOverview(address: string): Promise<Overview> {
  const base: Overview = { address, exists: true, imported: true, sol: "0", nonce: "0", tokens: [] };
  try {
    const lamports = await lamportsOf(address);
    base.sol = String(lamports);
    base.tokens = [solRow(base.sol), ...(await tokenBalances(address))];
    return base;
  } catch (error) {
    return { ...base, error: error instanceof Error ? error.message : String(error), tokens: [solRow("0")] };
  }
}

export async function pricesFor(mints: string[]): Promise<Record<string, number>> {
  const quotes = await marketQuotes(mints);
  return quotes.prices;
}

export async function marketQuotes(mints: string[]): Promise<{ prices: Record<string, number>; changes: Record<string, number> }> {
  const ids = [...new Set(mints.filter((mint) => mint && networkOf(mint) === "solana"))];
  if (!ids.length) return { prices: {}, changes: {} };
  try {
    const res = await fetch(`https://lite-api.jup.ag/price/v3?ids=${ids.map(encodeURIComponent).join(",")}`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return { prices: {}, changes: {} };
    const body = (await res.json()) as Record<string, { usdPrice?: number; priceChange24h?: number }>;
    const prices: Record<string, number> = {};
    const changes: Record<string, number> = {};
    for (const id of ids) {
      const price = body[id]?.usdPrice;
      if (typeof price === "number" && Number.isFinite(price) && price > 0) prices[id] = price;
      const change = body[id]?.priceChange24h;
      if (typeof change === "number" && Number.isFinite(change)) changes[id] = change;
    }
    return { prices, changes };
  } catch {
    return { prices: {}, changes: {} };
  }
}

export function portfolioDelta(
  overview: Partial<Overview> & Pick<Overview, "tokens">,
  prices: Record<string, number>,
  changes: Record<string, number>,
): { usd: number; pct: number } | null {
  let now = 0;
  let prev = 0;
  let priced = false;
  for (const token of overview.tokens) {
    const key = token.mint === "SOL" ? "So11111111111111111111111111111111111111112" : token.mint;
    const price = prices[key];
    if (price == null) continue;
    const value = (Number(token.amount) / 10 ** token.decimals) * price;
    now += value;
    const change = changes[key];
    prev += typeof change === "number" && Number.isFinite(change) ? value / (1 + change / 100) : value;
    priced = true;
  }
  if (!priced) return null;
  const usd = now - prev;
  const pct = prev > 0 ? (usd / prev) * 100 : 0;
  return { usd, pct };
}

export function overviewUsd(overview: Overview, prices: Record<string, number>): number | null {
  if (clusterMeta().label !== "Mainnet") return null;
  let total = 0;
  let priced = false;
  for (const token of overview.tokens) {
    const key = token.mint === "SOL" ? "So11111111111111111111111111111111111111112" : token.mint;
    const price = prices[key];
    if (price == null) continue;
    priced = true;
    total += (Number(token.amount) / 10 ** token.decimals) * price;
  }
  return priced ? total : null;
}
