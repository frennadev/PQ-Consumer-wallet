// On-chain history for a vault, from getTransaction jsonParsed. Not limited to
// transactions this wallet recorded locally.
export interface ChainActivity {
  signature: string;
  slot: number;
  time: number | null;
  status: "confirmed" | "failed";
  title: string;
  detail: string;
  programs: string[];
}

interface ParsedIx {
  program?: string;
  programId?: string;
  parsed?: { type?: string; info?: Record<string, unknown> };
}

interface TokenBal {
  mint?: string;
  owner?: string;
  uiTokenAmount?: { amount?: string; decimals?: number };
}

interface ParsedTx {
  slot?: number;
  blockTime?: number | null;
  meta?: {
    err?: unknown;
    fee?: number;
    preBalances?: number[];
    postBalances?: number[];
    preTokenBalances?: TokenBal[];
    postTokenBalances?: TokenBal[];
    innerInstructions?: { instructions?: ParsedIx[] }[];
  } | null;
  transaction?: { message?: { accountKeys?: unknown[]; instructions?: ParsedIx[] } };
  result?: ParsedTx;
}

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const WSOL = "So11111111111111111111111111111111111111112";

function units(raw: bigint, decimals: number): string {
  const neg = raw < 0n;
  const abs = neg ? -raw : raw;
  const scale = 10n ** BigInt(Math.max(0, decimals));
  const whole = abs / scale;
  const frac = (abs % scale).toString().padStart(Math.max(0, decimals), "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole.toString()}${frac ? `.${frac}` : ""}`;
}

function keyAt(keys: unknown[] | undefined, index: number): string {
  const row = keys?.[index];
  if (typeof row === "string") return row;
  if (row && typeof row === "object" && "pubkey" in row) return String((row as { pubkey?: unknown }).pubkey ?? "");
  return "";
}

function tokenName(mint: string, symbols?: Record<string, string>): string {
  if (mint === WSOL) return "Wrapped SOL";
  if (symbols?.[mint]) return symbols[mint];
  if (mint === USDC) return "USDC";
  if (mint === USDT) return "USDT";
  return mint.slice(0, 4);
}

function amountText(raw: unknown): string {
  if (typeof raw === "number" && Number.isFinite(raw)) return String(raw);
  if (typeof raw === "string" && raw) return raw;
  return "";
}

function ixTitle(ix: ParsedIx, vault: string): { title: string; detail: string } | null {
  const info = ix.parsed?.info ?? {};
  const type = ix.parsed?.type ?? "";
  const program = ix.program ?? "";
  if (program === "system" && type === "transfer") {
    const lamports = amountText(info.lamports);
    const sol = lamports ? (Number(lamports) / 1e9).toString() : "";
    const out = info.source === vault;
    return {
      title: out ? `Sent ${sol} SOL` : `Received ${sol} SOL`,
      detail: out ? `To ${String(info.destination ?? "")}` : `From ${String(info.source ?? "")}`,
    };
  }
  if ((program === "spl-token" || program === "spl-token-2022") && (type === "transfer" || type === "transferChecked")) {
    const amount = amountText(info.amount ?? info.tokenAmount);
    const out = info.authority === vault || info.source === vault;
    return {
      title: out ? `Sent token ${amount}` : `Received token ${amount}`,
      detail: out ? `To ${String(info.destination ?? "")}` : `From ${String(info.source ?? "")}`,
    };
  }
  if (type === "approve" || type === "approveChecked") {
    return { title: "Token approval", detail: `Delegate ${String(info.delegate ?? "")}` };
  }
  if (type === "setAuthority") {
    return { title: "Authority change", detail: String(info.authorityType ?? "authority") };
  }
  return null;
}

/** One confirmed (or failed) transaction, as the activity list shows it. `symbols` maps a mint to a ticker. */
export function parseChainTransaction(signature: string, raw: ParsedTx, vault: string, symbols?: Record<string, string>): ChainActivity | null {
  if (!signature || !raw || typeof raw !== "object") return null;
  const body = raw.result && typeof raw.result === "object" ? raw.result : raw;
  const message = body.transaction?.message;
  const keys = message?.accountKeys;
  const instructions = [
    ...(message?.instructions ?? []),
    ...(body.meta?.innerInstructions ?? []).flatMap((group) => group.instructions ?? []),
  ];
  const programs = [...new Set(instructions.map((ix) => ix.programId || ix.program || "").filter(Boolean))];
  const hit = instructions.map((ix) => ixTitle(ix, vault)).find((row) => row);
  const failed = body.meta?.err != null;
  const vaultIndex = (keys ?? []).findIndex((_, i) => keyAt(keys, i) === vault);
  const pre = body.meta?.preBalances ?? [];
  const post = body.meta?.postBalances ?? [];
  const solDelta = vaultIndex >= 0 && pre[vaultIndex] != null && post[vaultIndex] != null
    ? BigInt(post[vaultIndex]!) - BigInt(pre[vaultIndex]!)
    : 0n;
  const moved = new Map<string, { delta: bigint; decimals: number }>();
  const apply = (rows: TokenBal[] | undefined, sign: 1n | -1n) => {
    for (const row of rows ?? []) {
      if (row.owner !== vault || !row.mint) continue;
      const amount = BigInt(row.uiTokenAmount?.amount || "0");
      const cur = moved.get(row.mint) ?? { delta: 0n, decimals: row.uiTokenAmount?.decimals ?? 0 };
      cur.delta += sign * amount;
      cur.decimals = row.uiTokenAmount?.decimals ?? cur.decimals;
      moved.set(row.mint, cur);
    }
  };
  apply(body.meta?.preTokenBalances, -1n);
  apply(body.meta?.postTokenBalances, 1n);
  const tokens = [...moved.entries()].filter(([, row]) => row.delta !== 0n);
  const ownerDelta = (mint: string) => {
    const byOwner = new Map<string, bigint>();
    const add = (rows: TokenBal[] | undefined, sign: 1n | -1n) => {
      for (const row of rows ?? []) {
        if (row.mint !== mint || !row.owner || row.owner === vault) continue;
        byOwner.set(row.owner, (byOwner.get(row.owner) ?? 0n) + sign * BigInt(row.uiTokenAmount?.amount || "0"));
      }
    };
    add(body.meta?.preTokenBalances, -1n);
    add(body.meta?.postTokenBalances, 1n);
    return byOwner;
  };
  const tokenWho = (mint: string, outgoing: boolean) => {
    let best = "";
    let bestAbs = 0n;
    for (const [owner, delta] of ownerDelta(mint)) {
      const abs = outgoing ? delta : -delta;
      if (abs > bestAbs) { bestAbs = abs; best = owner; }
    }
    return best;
  };
  const other = (wantGain: boolean) => {
    let best = "";
    let bestAbs = 0n;
    const n = Math.max(pre.length, post.length);
    for (let i = 0; i < n; i++) {
      if (i === vaultIndex) continue;
      const delta = BigInt(post[i] ?? 0) - BigInt(pre[i] ?? 0);
      const abs = wantGain ? delta : -delta;
      if (abs > bestAbs) { bestAbs = abs; best = keyAt(keys, i); }
    }
    return best;
  };
  let title = hit?.title;
  let detail = hit?.detail;
  const gained = tokens.find(([, row]) => row.delta > 0n);
  const spent = tokens.find(([, row]) => row.delta < 0n);
  if (spent && gained) {
    // Rent for the output token account also leaves the vault as SOL. That is not the swap input.
    title = `Swapped ${units(-spent[1].delta, spent[1].decimals)} ${tokenName(spent[0], symbols)} for ${units(gained[1].delta, gained[1].decimals)} ${tokenName(gained[0], symbols)}`;
    detail = "Swap";
  } else if (solDelta < 0n && gained) {
    title = `Swapped ${units(-solDelta, 9)} SOL for ${units(gained[1].delta, gained[1].decimals)} ${tokenName(gained[0], symbols)}`;
    detail = "Swap";
  } else if (solDelta > 0n && spent) {
    title = `Swapped ${units(-spent[1].delta, spent[1].decimals)} ${tokenName(spent[0], symbols)} for ${units(solDelta, 9)} SOL`;
    detail = "Swap";
  } else if (tokens.length === 1) {
    const [mint, row] = tokens[0];
    const out = row.delta < 0n;
    title = `${out ? "Sent" : "Received"} ${units(out ? -row.delta : row.delta, row.decimals)} ${tokenName(mint, symbols)}`;
    const who = tokenWho(mint, out);
    detail = who ? `${out ? "To" : "From"} ${who}` : (hit?.detail || (out ? "Sent" : "Received"));
  } else if (solDelta !== 0n) {
    const out = solDelta < 0n;
    title = `${out ? "Sent" : "Received"} ${units(out ? -solDelta : solDelta, 9)} SOL`;
    const who = out ? other(true) : other(false);
    detail = hit?.detail ?? (who ? `${out ? "To" : "From"} ${who}` : "SOL");
  }
  return {
    signature,
    slot: Number(body.slot) || 0,
    time: typeof body.blockTime === "number" ? body.blockTime * 1000 : null,
    status: failed ? "failed" : "confirmed",
    title: title ?? (failed ? "Failed transaction" : "Vault transaction"),
    detail: detail ?? (programs.length ? programs.slice(0, 3).join(", ") : "On-chain"),
    programs,
  };
}

export function parseSignatureList(value: unknown): { signature: string; slot: number; err: boolean }[] {
  if (!Array.isArray(value)) return [];
  const out: { signature: string; slot: number; err: boolean }[] = [];
  for (const row of value) {
    if (!row || typeof row !== "object") continue;
    let signature = String((row as { signature?: unknown }).signature ?? "");
    if (!signature) continue;
    if (/^[0-9a-fA-F]{64}$/.test(signature)) signature = signature.toLowerCase();
    out.push({
      signature,
      slot: Number((row as { slot?: unknown }).slot) || 0,
      err: (row as { err?: unknown }).err != null,
    });
  }
  return out;
}
