import { SOLANA_PROGRAM_ID } from "../../../extension/src/shared/solana-net";
import { getRelayerUrl } from "./config";
import { bytesToBase64 } from "./rpc";
import type { HolderProof } from "./holder";

export async function relayerInfo(): Promise<{ url: string; feePayer: string }> {
  const url = getRelayerUrl();
  const res = await fetch(`${url}/v1/info`);
  if (!res.ok) throw new Error("the relayer did not answer");
  const info = (await res.json()) as { feePayer?: string; programId?: string };
  if (!info.feePayer || info.programId !== SOLANA_PROGRAM_ID) throw new Error("the relayer is for a different program");
  return { url, feePayer: info.feePayer };
}

export async function relay(bytes: Uint8Array, holder: HolderProof | null, broadcast = true): Promise<string> {
  const { url } = await relayerInfo();
  const res = await fetch(`${url}/v1/relay`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      transaction: bytesToBase64(bytes),
      broadcast,
      ...(holder ? { holder } : {}),
    }),
  });
  const body = (await res.json()) as { signature?: string; error?: string };
  if (!res.ok || !body.signature) throw new Error(body.error || "the relayer refused the transaction");
  return body.signature;
}
