import { parseChainTransaction, parseSignatureList, type ChainActivity } from "../../../extension/src/shared/solana-history";
import { rpc } from "./rpc";
import { symbolFor } from "./tokens";

export async function loadActivity(address: string): Promise<ChainActivity[]> {
  const list = await rpc<unknown>("getSignaturesForAddress", [address, { limit: 20 }]);
  const rows = parseSignatureList(list);
  const times = new Map<string, number>();
  if (Array.isArray(list)) {
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const signature = String((item as { signature?: unknown }).signature ?? "");
      const blockTime = (item as { blockTime?: unknown }).blockTime;
      if (signature && typeof blockTime === "number") times.set(signature, blockTime * 1000);
    }
  }
  const out: ChainActivity[] = [];
  for (const row of rows) {
    try {
      const raw = await rpc<unknown>("getTransaction", [row.signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1 }]);
      const parsed = parseChainTransaction(row.signature, raw as never, address, {
        EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC",
      });
      if (parsed) {
        out.push(parsed.time == null && times.has(row.signature) ? { ...parsed, time: times.get(row.signature)! } : parsed);
        continue;
      }
    } catch {
      /* keep a short row when the body cannot be read */
    }
    out.push({
      signature: row.signature,
      slot: row.slot,
      time: times.get(row.signature) ?? null,
      status: row.err ? "failed" : "confirmed",
      title: row.err ? "Failed transaction" : "Transaction",
      detail: row.signature.slice(0, 8),
      programs: [],
    });
  }
  return out;
}

export function activitySymbol(mint: string): string {
  return symbolFor(mint);
}
