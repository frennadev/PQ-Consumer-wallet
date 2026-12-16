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

interface ParsedTx {
  slot?: number;
  blockTime?: number | null;
  meta?: { err?: unknown } | null;
  transaction?: { message?: { instructions?: ParsedIx[] } };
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

/** One confirmed (or failed) transaction, as the activity list shows it. */
export function parseChainTransaction(signature: string, body: ParsedTx, vault: string): ChainActivity | null {
  if (!signature || !body || typeof body !== "object") return null;
  const instructions = body.transaction?.message?.instructions ?? [];
  const programs = [...new Set(instructions.map((ix) => ix.programId || ix.program || "").filter(Boolean))];
  const hit = instructions.map((ix) => ixTitle(ix, vault)).find((row) => row);
  const failed = body.meta?.err != null;
  return {
    signature,
    slot: Number(body.slot) || 0,
    time: typeof body.blockTime === "number" ? body.blockTime * 1000 : null,
    status: failed ? "failed" : "confirmed",
    title: hit?.title ?? (failed ? "Failed transaction" : "Vault transaction"),
    detail: hit?.detail ?? (programs.length ? programs.slice(0, 3).join(", ") : "On-chain"),
    programs,
  };
}

export function parseSignatureList(value: unknown): { signature: string; slot: number; err: boolean }[] {
  if (!Array.isArray(value)) return [];
  const out: { signature: string; slot: number; err: boolean }[] = [];
  for (const row of value) {
    if (!row || typeof row !== "object") continue;
    const signature = String((row as { signature?: unknown }).signature ?? "");
    if (!signature) continue;
    out.push({
      signature,
      slot: Number((row as { slot?: unknown }).slot) || 0,
      err: (row as { err?: unknown }).err != null,
    });
  }
  return out;
}
