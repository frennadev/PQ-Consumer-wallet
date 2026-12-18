// Live check against https://edgenet.solana.com. Uses a throwaway ML-DSA-44 key.
// Not part of `npm test`.
import {
  EDGENET_SIGNATURE_FEE, ML_DSA_44_SCHEME, buildMlDsaTransfer, mldsa44FromWalletSeed, typedSignerAddress,
} from "../packages/kit/src/edgenet.ts";
import { b58decode, b58encode } from "../packages/extension/src/shared/solana-vault.ts";
import { edgenetExplorerTx, formatLamports } from "../packages/extension/src/shared/solana-net.ts";

const RPC = "https://edgenet.solana.com";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = await res.json() as { result?: T; error?: { message?: string } };
  if (body.error || !res.ok) throw new Error(body.error?.message || `HTTP ${res.status}`);
  return body.result as T;
}

function base64(bytes: Uint8Array): string {
  let bin = "";
  for (const byte of bytes) bin += String.fromCharCode(byte);
  return btoa(bin);
}

async function waitFor(signature: string): Promise<"confirmed" | "failed"> {
  for (let i = 0; i < 40; i++) {
    const row = await rpc<{ value: ({ err: unknown; confirmationStatus?: string } | null)[] }>("getSignatureStatuses", [[signature], { searchTransactionHistory: true }]);
    const item = row.value?.[0];
    if (item?.err) return "failed";
    if (item && (item.confirmationStatus === "confirmed" || item.confirmationStatus === "finalized")) return "confirmed";
    await sleep(1500);
  }
  throw new Error(`timed out waiting for ${signature}`);
}

async function airdrop(address: string): Promise<string> {
  let last = "no attempt";
  for (let i = 0; i < 5; i++) {
    try {
      return await rpc<string>("requestAirdrop", [address, 1_000_000_000]);
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
      if (!/429|rate|limit|airdrop/i.test(last)) throw error;
      await sleep(4_000 * (i + 1));
    }
  }
  throw new Error(last);
}

const wallet = new Uint8Array(64);
crypto.getRandomValues(wallet);
const sender = mldsa44FromWalletSeed(wallet, 0);
const recipient = mldsa44FromWalletSeed(wallet, 1);
const senderAddress = typedSignerAddress(ML_DSA_44_SCHEME, sender.publicKey);
const recipientAddress = typedSignerAddress(ML_DSA_44_SCHEME, recipient.publicKey);
const from = b58encode(senderAddress.address);
const to = b58encode(recipientAddress.address);

const airdropSig = await airdrop(from);
const airdropStatus = await waitFor(airdropSig);
if (airdropStatus !== "confirmed") throw new Error("airdrop failed");
const balance = await rpc<{ value: number }>("getBalance", [from, { commitment: "confirmed" }]);
if (BigInt(balance.value) < 1_000_000n + EDGENET_SIGNATURE_FEE) throw new Error(`balance too low: ${balance.value}`);

const block = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
const built = buildMlDsaTransfer({
  publicKey: sender.publicKey,
  secretKey: sender.secretKey,
  to: recipientAddress.address,
  lamports: 1_000_000n,
  blockhash: b58decode(block.value.blockhash),
});
sender.secretKey.fill(0);
recipient.secretKey.fill(0);
wallet.fill(0);

const wire = base64(built.transaction);
let signature: string;
try {
  signature = await rpc<string>("sendTransaction", [wire, { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 3 }]);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error("preflight failed:", message);
  signature = await rpc<string>("sendTransaction", [wire, { encoding: "base64", skipPreflight: true, maxRetries: 3 }]);
}
const id = /^[0-9a-f]{64}$/.test(signature) ? signature : built.id;
const status = await waitFor(id);
const tx = await rpc<{ meta: { err: unknown } | null } | null>("getTransaction", [id, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 2 }]);
if (status !== "confirmed" || !tx || tx.meta?.err) throw new Error(`transfer did not confirm: ${status}`);

const report = {
  from,
  to,
  lamports: "1000000",
  sol: formatLamports(1_000_000n),
  bytes: built.bytes,
  sizeLabel: `${(Math.round((built.bytes / 1000) * 10) / 10).toFixed(1)} KB`,
  transactionId: id,
  rpcSignature: signature,
  matchesComputedId: id === built.id,
  explorer: edgenetExplorerTx(id),
};
console.log(JSON.stringify(report, null, 2));
