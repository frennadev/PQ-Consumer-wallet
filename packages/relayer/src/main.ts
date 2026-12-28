// Starts the relayer. Secrets come from the environment and are never printed.
// This process pays the network fee. The swap fee is Jupiter's platform fee,
// and the holder tier decides how many basis points that fee is.
import { Keypair, PublicKey } from "@solana/web3.js";
import { createServer, listen } from "./server.js";
import { RateLimits } from "./limits.js";
import { VAULT_PROGRAM_ID } from "./policy.js";
import { HolderService } from "./holder.js";

function keypairFromEnv(): Keypair | null {
  const raw = process.env.RELAYER_FEE_PAYER?.trim();
  if (!raw) return null;
  try {
    const bytes = raw.startsWith("[") ? Uint8Array.from(JSON.parse(raw) as number[]) : decodeBase58(raw);
    return Keypair.fromSecretKey(bytes);
  } catch {
    console.error("RELAYER_FEE_PAYER is set but is not a Solana keypair");
    return null;
  }
}

function decodeBase58(text: string): Uint8Array {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const out = [0];
  for (const ch of text) {
    const val = alphabet.indexOf(ch);
    if (val < 0) throw new Error("base58");
    let carry = val;
    for (let i = 0; i < out.length; i++) {
      carry += out[i] * 58;
      out[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry) { out.push(carry & 0xff); carry >>= 8; }
  }
  for (let i = 0; text[i] === "1" && i < text.length - 1; i++) out.push(0);
  return Uint8Array.from(out.reverse());
}

const cluster = process.env.SOLANA_CLUSTER || "mainnet-beta";
const rpcUrl = process.env.SOLANA_RPC_URL?.trim() || null;
const programId = process.env.VAULT_PROGRAM_ID?.trim() || VAULT_PROGRAM_ID;
const feePayer = keypairFromEnv();

const paymasterKey = process.env.PAYMASTER_API_KEY?.trim() || process.env.AVNU_PAYMASTER_API_KEY?.trim() || "";
const paymasterUrl = process.env.PAYMASTER_URL?.trim() || "";
const server = createServer({
  cluster,
  programId,
  feePayer: rpcUrl ? feePayer : null,
  rpcUrl,
  paymaster: paymasterKey ? { url: paymasterUrl, apiKey: paymasterKey } : null,
  holder: new HolderService({
    rpcUrl,
    programId: new PublicKey(programId),
    feeWallet: process.env.AETHER_SWAP_FEE_WALLET,
    allowLegacySwapFees: !/^(0|false|no)$/i.test(process.env.AETHER_ALLOW_LEGACY_SWAP_FEES?.trim() || ""),
  }),
  limits: new RateLimits(
    Number(process.env.RELAY_PER_VAULT_PER_MINUTE || 6),
    Number(process.env.RELAY_GLOBAL_PER_MINUTE || 60),
    Number(process.env.RELAY_INITS_PER_HOUR || 3),
    Date.now,
    Number(process.env.RELAY_RPC_PER_IP_PER_MINUTE || 60),
    Number(process.env.RELAY_PER_IP_PER_MINUTE || 20),
    Number(process.env.RELAY_INITS_PER_IP_PER_HOUR || 3),
    Number(process.env.RELAY_INIT_LAMPORTS_PER_HOUR || 1_000_000_000),
    Number(process.env.RELAY_PROTECT_PER_VAULT_PER_HOUR || 12),
    Number(process.env.RELAY_PROTECT_LAMPORTS_PER_VAULT_PER_DAY || 500_000_000),
    Number(process.env.RELAY_PROTECT_LAMPORTS_PER_IP_PER_HOUR || 200_000_000),
    Number(process.env.RELAY_PROTECT_LAMPORTS_PER_HOUR || 1_000_000_000),
    Number(process.env.RELAY_PROTECT_PER_IP_PER_HOUR || 30),
  ),
});

const port = listen(server);
console.log(`relayer listening on 0.0.0.0:${port} cluster=${cluster} configured=${!!feePayer && !!rpcUrl}`);
