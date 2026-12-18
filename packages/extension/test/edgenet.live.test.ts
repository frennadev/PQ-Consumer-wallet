// Live Edgenet transfer. Skipped unless LIVE=1. Uses a fresh throwaway ML-DSA-44 key.
import { describe, expect, it } from "vitest";
import {
  EDGENET_RPC, compileEdgenetTransfer, edgenetExplorerTx, edgenetKeypair, edgenetTxId,
  formatTxBytes, signEdgenetTransfer, v2Message,
} from "@pq-vault/kit";
import { b58decode, b58encode } from "../src/shared/solana-vault.js";

const RPC = EDGENET_RPC;

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = await res.json() as { result?: T; error?: { message?: string } };
  if (body.error) throw new Error(body.error.message || method);
  return body.result as T;
}

async function waitFor(id: string, tries = 40): Promise<"confirmed" | "failed"> {
  for (let i = 0; i < tries; i++) {
    const row = await rpc<{ value: ({ err: unknown; confirmationStatus?: string } | null)[] }>("getSignatureStatuses", [[id], { searchTransactionHistory: true }]);
    const status = row.value?.[0];
    if (status?.err) return "failed";
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return "confirmed";
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error(`not confirmed: ${id}`);
}

describe.runIf(process.env.LIVE === "1")("Edgenet live ML-DSA-44 transfer", () => {
  it("airdrops, signs a v2 transfer, and lands it", async () => {
    const seed = crypto.getRandomValues(new Uint8Array(64));
    const from = edgenetKeypair(seed, 0);
    const to = edgenetKeypair(seed, 1);
    const fromAddr = b58encode(from.address);
    const toAddr = b58encode(to.address);
    console.log("from", fromAddr);
    console.log("to", toAddr);

    let airdrop = "";
    let last = "";
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        airdrop = await rpc<string>("requestAirdrop", [fromAddr, 1_000_000_000]);
        break;
      } catch (error) {
        last = error instanceof Error ? error.message : String(error);
        if (!/limit|too many|rate|429/i.test(last) || attempt === 3) throw error;
        await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
      }
    }
    expect(airdrop.length).toBeGreaterThan(32);
    expect(await waitFor(airdrop)).toBe("confirmed");
    const balance = await rpc<{ value: number }>("getBalance", [fromAddr, { commitment: "confirmed" }]);
    expect(balance.value).toBeGreaterThanOrEqual(1_000_000_000);

    const block = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
    const lamports = 1_000_000n;
    const packet = compileEdgenetTransfer({
      feePayer: from.address,
      recipient: to.address,
      lamports,
      blockhash: b58decode(block.value.blockhash),
      bump: from.bump,
      publicKey: from.publicKey,
    });
    const signed = signEdgenetTransfer(packet, from.secretKey, from.address);
    from.secretKey.fill(0);
    to.secretKey.fill(0);
    const localId = edgenetTxId(v2Message(signed));
    let bin = "";
    for (const b of signed) bin += String.fromCharCode(b);
    const sent = await rpc<string>("sendTransaction", [btoa(bin), {
      encoding: "base64",
      skipPreflight: false,
      preflightCommitment: "confirmed",
    }]);
    expect(sent).toBe(localId);
    expect(await waitFor(sent)).toBe("confirmed");
    const tx = await rpc<{ meta?: { err: unknown }; version?: number } | null>("getTransaction", [sent, { maxSupportedTransactionVersion: 2, commitment: "confirmed" }]);
    expect(tx?.meta?.err ?? null).toBeNull();
    expect(tx?.version).toBe(2);
    const received = await rpc<{ value: number }>("getBalance", [toAddr, { commitment: "confirmed" }]);
    expect(received.value).toBe(Number(lamports));
    console.log(JSON.stringify({
      txid: sent,
      bytes: signed.length,
      size: formatTxBytes(signed.length),
      explorer: edgenetExplorerTx(sent),
    }));
  }, 180_000);
});
