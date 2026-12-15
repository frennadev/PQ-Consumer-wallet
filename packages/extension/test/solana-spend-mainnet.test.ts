// Read-only mainnet simulations. Nothing is sent. Skipped unless PQ_V1_SIMULATE=1.
import { describe, expect, it } from "vitest";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519";
import { falconKeygen, falconSign, padFalconSignature } from "@pq-vault/kit";
import { ATA_PROGRAM, DEFAULT_SWAP_FEE_WALLET, SOLANA_PROGRAM_ID, TOKEN_PROGRAM, WSOL } from "../src/shared/solana-net.js";
import { associatedTokenAddress, b58encode, findVaultPda, initMessage, solTransferAction, spendMessage } from "../src/shared/solana-vault.js";
import { V1_COMPUTE_UNITS, V1_LOADED_DATA, V1_PACKET, compileV1 } from "../src/shared/solana-v1.js";
import {
  compileSplitSwap, innerSwapInstructions, jupiterQuotePath, rentExemptLamports, swapFeeAccount, swapWithdrawLamports,
  type JupiterSwapInstructions,
} from "../src/shared/solana-swap.js";

const RELAYER = "https://aether-relayer.onrender.com/v1/rpc";
const FEE_PAYER = new PublicKey("D5661mMz9jxv93g22qDXLiELeCkf57EdgXfyYM2QaGpG");
const LIVE_VAULT = "9rp9vF3SVs52D7QRHoPi9nWdbWfRkRa8N3oXcMQYGxXn";
const LIVE_SIGNER = "FSYfc37e5b14BwNYAimnNKxSy7URRkUJC4uG52VLFphs";
const DEST = new PublicKey("FELEZByJchYDpUbvedvoiVXYVtfgKtFS3u1FShpyxjAT");
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

function scrub(text: string): string {
  return text.replace(/https?:\/\/\S+/g, "[rpc]");
}

async function rpc(method: string, params: unknown[]): Promise<unknown> {
  const res = await fetch(RELAYER, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    cache: "no-store",
  });
  const text = await res.text();
  if (!res.ok) throw new Error(scrub(`rpc ${res.status}: ${text.slice(0, 180)}`));
  return JSON.parse(text) as unknown;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const n = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function u64(n: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, true);
  return out;
}

async function lamportsOf(address: string): Promise<number> {
  const info = await rpc("getAccountInfo", [address, { encoding: "base64" }]) as {
    result?: { value?: { lamports?: number } | null };
  };
  return info.result?.value?.lamports ?? 0;
}

async function simulate(bytes: Uint8Array, addresses?: string[]): Promise<{ err: unknown; units?: number; logs: string[]; accounts: ({ lamports: number } | null)[] }> {
  const config: Record<string, unknown> = { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true };
  if (addresses?.length) config.accounts = { addresses, encoding: "base64" };
  const simulated = await rpc("simulateTransaction", [
    Buffer.from(bytes).toString("base64"),
    config,
  ]) as { result?: { value?: { err: unknown; unitsConsumed?: number; logs?: string[]; accounts?: ({ lamports: number } | null)[] } }; error?: { message?: string } };
  if (simulated.error) throw new Error(scrub(simulated.error.message || "simulation was refused"));
  const logs = simulated.result?.value?.logs ?? [];
  return {
    err: simulated.result?.value?.err ?? null,
    units: simulated.result?.value?.unitsConsumed,
    logs,
    accounts: simulated.result?.value?.accounts ?? [],
  };
}

describe.skipIf(!process.env.PQ_V1_SIMULATE)("mainnet spend and swap", () => {
  it("reads the live vault and a 0.005 SOL first spend succeeds under a 1.4M compute budget", async () => {
    const info = await rpc("getAccountInfo", [LIVE_VAULT, { encoding: "base64" }]) as {
      result?: { value?: { lamports?: number; owner?: string } };
    };
    const lamports = info.result?.value?.lamports ?? 0;
    expect(info.result?.value?.owner).toBe(SOLANA_PROGRAM_ID);
    expect(lamports).toBeGreaterThan(8_000_000);
    console.log(`live vault ${(lamports / 1e9).toFixed(8)} SOL`);

    const secretKey = ed25519.utils.randomPrivateKey();
    const publicKey = ed25519.getPublicKey(secretKey);
    const falcon = falconKeygen(crypto.getRandomValues(new Uint8Array(48)));
    const program = new PublicKey(SOLANA_PROGRAM_ID).toBytes();
    const rent = 23_858_880n;
    const initMsg = initMessage(program, publicKey, falcon.publicKey, 0n, rent);
    const initSig = ed25519.sign(initMsg, secretKey);
    const initData = new Uint8Array(1 + 32 + falcon.publicKey.length + 8 + 8 + 64);
    initData[0] = 0;
    initData.set(publicKey, 1);
    initData.set(falcon.publicKey, 33);
    new DataView(initData.buffer).setBigUint64(33 + falcon.publicKey.length + 8, rent, true);
    initData.set(initSig, initData.length - 64);
    const vault = findVaultPda(publicKey, program).address;
    const dest = DEST.toBytes();
    const action = solTransferAction(dest, 5_000_000n);
    const message = spendMessage(vault, 1, 0n, 0n, action);
    const edSig = ed25519.sign(message, secretKey);
    const falconSig = padFalconSignature(falconSign(message, falcon.secretKey));
    const spendData = concat(Uint8Array.of(1), u64(0n), u64(0n), edSig, falconSig, action);
    const fund = new Uint8Array(12);
    fund[0] = 2;
    new DataView(fund.buffer).setBigUint64(4, 20_000_000n, true);
    const block = await rpc("getLatestBlockhash", [{ commitment: "confirmed" }]) as {
      result?: { value?: { blockhash?: string } };
    };
    const hash = new PublicKey(block.result!.value!.blockhash!).toBytes();
    const system = SystemProgram.programId.toBytes();
    const accounts = {
      signers: [FEE_PAYER.toBytes()],
      writableUnsigned: [vault, dest],
      readonlyUnsigned: [system, program],
      blockhash: hash,
      instructions: [
        { program, accounts: [FEE_PAYER.toBytes(), vault, system], data: initData },
        { program: system, accounts: [FEE_PAYER.toBytes(), vault], data: fund },
        { program, accounts: [vault, dest, system], data: spendData },
      ],
      loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    };
    const starved = compileV1({ ...accounts, computeUnitLimit: 200_000 });
    const starvedSim = await simulate(starved);
    expect(JSON.stringify(starvedSim.err)).toContain("ProgramFailedToComplete");
    const funded = compileV1({ ...accounts, computeUnitLimit: V1_COMPUTE_UNITS });
    expect(funded[0]).toBe(0x81);
    expect(funded.length).toBeLessThanOrEqual(V1_PACKET);
    const ok = await simulate(funded);
    expect(ok.err).toBeNull();
    expect(ok.units ?? 0).toBeGreaterThan(300_000);
    console.log(`first spend ${funded.length} bytes, units ${ok.units}, live vault ${(lamports / 1e9).toFixed(8)} SOL`);
  }, 120_000);

  it("simulates a 0.01 SOL to USDC swap and leaves the signer at zero", async () => {
    const feeAta = swapFeeAccount(DEFAULT_SWAP_FEE_WALLET, WSOL);
    const liveVault = await lamportsOf(LIVE_VAULT);
    const liveSigner = await lamportsOf(LIVE_SIGNER);
    const liveFee = await lamportsOf(feeAta);
    console.log(`live pre vault ${liveVault} signer ${liveSigner} feeAta ${liveFee}`);

    const rentInfo = await rpc("getAccountInfo", ["SysvarRent111111111111111111111111111111111", { encoding: "base64" }]) as {
      result?: { value?: { data?: [string, string] } };
    };
    const sysvar = Buffer.from(rentInfo.result?.value?.data?.[0] ?? "", "base64");
    const tokenRent = rentExemptLamports(sysvar, 165);
    expect(tokenRent).toBe(754_475n);

    const secretKey = ed25519.utils.randomPrivateKey();
    const publicKey = ed25519.getPublicKey(secretKey);
    const falcon = falconKeygen(crypto.getRandomValues(new Uint8Array(48)));
    const program = new PublicKey(SOLANA_PROGRAM_ID).toBytes();
    const vaultRent = 23_858_880n;
    const vault = findVaultPda(publicKey, program).address;
    const input = 10_000_000n;
    const funded = 30_000_000n;
    const path = jupiterQuotePath(WSOL, USDC, input.toString(), 80);
    const quote = await (await fetch(`https://lite-api.jup.ag${path}`)).json() as { outAmount?: string; platformFee?: { amount?: string } };
    expect(Number(quote.outAmount)).toBeGreaterThan(500_000);
    const outputMint = new PublicKey(USDC).toBytes();
    const destination = associatedTokenAddress(vault, outputMint);
    const feeAccount = feeAta;
    const ixRes = await fetch("https://lite-api.jup.ag/swap/v1/swap-instructions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        quoteResponse: quote,
        userPublicKey: b58encode(publicKey),
        destinationTokenAccount: b58encode(destination),
        wrapAndUnwrapSol: true,
        dynamicComputeUnitLimit: false,
        skipUserAccountsRpcCalls: true,
        feeAccount,
      }),
    });
    const route = await ixRes.json() as JupiterSwapInstructions;
    expect(ixRes.ok).toBe(true);
    const inner = innerSwapInstructions(route);
    const plan = swapWithdrawLamports({
      input, rent: tokenRent, vaultAtaExists: true, userAtaExists: false, wsolAtaExists: false,
    });
    expect(plan.net).toBe(input);
    const initMsg = initMessage(program, publicKey, falcon.publicKey, 0n, vaultRent);
    const initSig = ed25519.sign(initMsg, secretKey);
    const initData = new Uint8Array(1 + 32 + falcon.publicKey.length + 8 + 8 + 64);
    initData[0] = 0;
    initData.set(publicKey, 1);
    initData.set(falcon.publicKey, 33);
    new DataView(initData.buffer).setBigUint64(33 + falcon.publicKey.length + 8, vaultRent, true);
    initData.set(initSig, initData.length - 64);
    const action = solTransferAction(publicKey, plan.withdraw);
    const message = spendMessage(vault, 1, 0n, 0n, action);
    const edSig = ed25519.sign(message, secretKey);
    const falconSig = padFalconSignature(falconSign(message, falcon.secretKey));
    const withdrawData = concat(Uint8Array.of(1), u64(0n), u64(0n), edSig, falconSig, action);
    const block = await rpc("getLatestBlockhash", [{ commitment: "confirmed" }]) as {
      result?: { value?: { blockhash?: string } };
    };
    const hash = new PublicKey(block.result!.value!.blockhash!).toBytes();
    const system = SystemProgram.programId.toBytes();
    const fund = new Uint8Array(12);
    fund[0] = 2;
    new DataView(fund.buffer).setBigUint64(4, funded, true);
    const ataProgram = new PublicKey(ATA_PROGRAM).toBytes();
    const tokenProgram = new PublicKey(TOKEN_PROGRAM).toBytes();
    const bytes = compileSplitSwap({
      feePayer: FEE_PAYER.toBytes(),
      user: publicKey,
      vault,
      blockhash: hash,
      withdrawData,
      outputMint,
      inner,
      closeUserAta: true,
      sweepLamports: 0n,
      leading: [
        { program, accounts: [FEE_PAYER.toBytes(), vault, system], data: initData },
        { program: system, accounts: [FEE_PAYER.toBytes(), vault], data: fund },
        { program: ataProgram, accounts: [FEE_PAYER.toBytes(), destination, vault, outputMint, system, tokenProgram], data: Uint8Array.of(1) },
      ],
    });
    expect(bytes[0]).toBe(0x81);
    expect(bytes[1]).toBe(2);
    expect(bytes.length).toBeLessThanOrEqual(V1_PACKET);
    const userAta = b58encode(associatedTokenAddress(publicKey, outputMint));
    const feePre = await lamportsOf(feeAta);
    const sim = await simulate(bytes, [b58encode(vault), b58encode(publicKey), feeAta, userAta]);
    const post = (i: number) => sim.accounts[i]?.lamports ?? 0;
    const vaultPre = Number(vaultRent + funded);
    const vaultDelta = post(0) - vaultPre;
    const feeDelta = post(2) - feePre;
    if (sim.err) {
      console.log("swap sim", bytes.length, scrub(JSON.stringify(sim.err)), "out", quote.outAmount);
      for (const line of sim.logs) console.log(scrub(line));
    }
    console.log(`sim vault pre ${vaultPre} post ${post(0)} delta ${vaultDelta}`);
    console.log(`sim signer pre 0 post ${post(1)}`);
    console.log(`sim feeAta pre ${feePre} post ${post(2)} delta ${feeDelta}`);
    console.log(`sim userAta post ${post(3)} bytes ${bytes.length} units ${sim.units}`);
    expect(sim.err).toBeNull();
    expect(post(1)).toBe(0);
    expect(post(3)).toBe(0);
    expect(vaultDelta).toBe(-Number(input));
    expect(feeDelta).toBe(80_000);
    expect(sim.units ?? 0).toBeGreaterThan(0);
    expect(sim.units ?? 0).toBeLessThanOrEqual(V1_COMPUTE_UNITS);
  }, 120_000);
});
