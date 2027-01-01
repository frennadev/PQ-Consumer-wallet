// Starts the relayer. Secrets come from the environment and are never printed.
// This process pays the network fee. The swap fee is Jupiter's platform fee,
// and the holder tier decides how many basis points that fee is.
import { Keypair, PublicKey } from "@solana/web3.js";
import { createServer, listen } from "./server.js";
import { RateLimits } from "./limits.js";
import { VAULT_PROGRAM_ID } from "./policy.js";
import { HolderService } from "./holder.js";
import { storeFromEnv } from "./store.js";
import { readSponsorEnv, StarknetSponsor } from "./starknet-sponsor.js";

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
const starknetRpcUrl = process.env.STARKNET_RPC_URL?.trim() || null;
const programId = process.env.VAULT_PROGRAM_ID?.trim() || VAULT_PROGRAM_ID;
const feePayer = keypairFromEnv();

const paymasterKey = process.env.PAYMASTER_API_KEY?.trim() || process.env.AVNU_PAYMASTER_API_KEY?.trim() || "";
const paymasterUrl = process.env.PAYMASTER_URL?.trim() || "";
const holder = new HolderService({
  rpcUrl,
  programId: new PublicKey(programId),
  feeWallet: process.env.AETHER_SWAP_FEE_WALLET,
  allowLegacySwapFees: !/^(0|false|no)$/i.test(process.env.AETHER_ALLOW_LEGACY_SWAP_FEES?.trim() || ""),
});
const limits = new RateLimits(
  Number(process.env.RELAY_PER_VAULT_PER_MINUTE || 6),
  Number(process.env.RELAY_GLOBAL_PER_MINUTE || 60),
  Number(process.env.RELAY_INITS_PER_HOUR || 3),
  Date.now,
  Number(process.env.RELAY_RPC_PER_IP_PER_MINUTE || 60),
  Number(process.env.RELAY_PER_IP_PER_MINUTE || 20),
  Number(process.env.RELAY_INITS_PER_IP_PER_HOUR || 3),
    Number(process.env.RELAY_INIT_LAMPORTS_PER_HOUR || 200_000_000),
  Number(process.env.RELAY_PROTECT_PER_VAULT_PER_HOUR || 12),
  Number(process.env.RELAY_PROTECT_LAMPORTS_PER_VAULT_PER_DAY || 500_000_000),
  Number(process.env.RELAY_PROTECT_LAMPORTS_PER_IP_PER_HOUR || 200_000_000),
  Number(process.env.RELAY_PROTECT_LAMPORTS_PER_HOUR || 1_000_000_000),
  Number(process.env.RELAY_PROTECT_PER_IP_PER_HOUR || 30),
  30,
  120,
  Number(process.env.RELAY_SPONSORED_LAMPORTS_PER_HOUR || 20_000_000),
  Number(process.env.RELAY_RPC_GLOBAL_PER_MINUTE || 300),
  Number(process.env.RELAY_HOLDER_PER_IP_PER_MINUTE || 30),
  Number(process.env.RELAY_HOLDER_GLOBAL_PER_MINUTE || 120),
  Number(process.env.RELAY_SIMULATE_PER_IP_PER_MINUTE || 10),
);
limits.configureProposalLimits({
  proposalsPerVaultPerHour: Number(process.env.RELAY_PROPOSALS_PER_VAULT_PER_HOUR || 24),
  proposalsPerSignerPerHour: Number(process.env.RELAY_PROPOSALS_PER_SIGNER_PER_HOUR || 24),
  proposalsPerIpPerHour: Number(process.env.RELAY_PROPOSALS_PER_IP_PER_HOUR || 48),
  proposalsGlobalPerHour: Number(process.env.RELAY_PROPOSALS_GLOBAL_PER_HOUR || 240),
});

const sponsorEnv = readSponsorEnv();
let starknetSponsor: StarknetSponsor | null = null;
if (sponsorEnv) {
  if (!starknetRpcUrl) {
    console.warn("starknetSponsor=false reason=missing-rpc");
  } else {
    limits.configureStarknetSponsor({
      friPerHour: sponsorEnv.friPerHour,
      deploysPerIpPerDay: sponsorEnv.deploysPerIpPerDay,
    });
    starknetSponsor = new StarknetSponsor({
      privateKey: sponsorEnv.privateKey,
      address: sponsorEnv.address,
      rpcUrl: starknetRpcUrl,
      maxFeeFri: sponsorEnv.maxFeeFri,
      minBalanceFri: sponsorEnv.minBalanceFri,
    });
    await starknetSponsor.warm();
    // Refresh availability on a timer. Never logs secrets.
    setInterval(() => { void starknetSponsor?.isAvailable(); }, 5 * 60_000).unref?.();
  }
} else if (process.env.STARKNET_SPONSOR_ENABLED?.trim() === "1") {
  // Enabled but incomplete config already warned inside readSponsorEnv.
} else {
  console.log("starknetSponsor=false");
}

const state = storeFromEnv();
if (state) {
  const raw = await state.load().catch(() => null);
  if (raw) {
    try {
      const saved = JSON.parse(raw) as { limits?: ReturnType<RateLimits["snapshot"]>; quota?: [string, { day: string; count: number }][] };
      limits.restore(saved.limits);
      holder.restoreQuota(saved.quota);
    } catch { /* a bad file starts empty */ }
  }
}
const server = createServer({
  cluster,
  programId,
  feePayer: rpcUrl ? feePayer : null,
  rpcUrl,
  starknetRpcUrl,
  paymaster: paymasterKey ? { url: paymasterUrl, apiKey: paymasterKey } : null,
  starknetSponsor,
  holder,
  limits,
  requireRequestAuth: /^(1|true|yes)$/i.test(process.env.RELAY_REQUIRE_REQUEST_AUTH?.trim() || ""),
  requireOrigin: /^(1|true|yes)$/i.test(process.env.RELAY_REQUIRE_ORIGIN?.trim() || ""),
  persist: state ? async () => {
    await state.save(JSON.stringify({ limits: limits.snapshot(), quota: holder.quotaSnapshot() }));
  } : undefined,
});

const port = listen(server);
console.log(`relayer listening on 0.0.0.0:${port} cluster=${cluster} configured=${!!feePayer && !!rpcUrl} starknetRpc=${!!starknetRpcUrl}`);
