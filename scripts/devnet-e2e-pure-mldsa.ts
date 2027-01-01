/**
 * Devnet pure ML-DSA e2e.
 *
 * Usage (from the repo root):
 *
 *   DEVNET_RPC_URL=https://api.devnet.solana.com \
 *   PAYER_KEYPAIR=$HOME/.config/solana/id.json \
 *   PROGRAM_ID=D4LxXhFwRtM8F8FtcpzzkYbg5Vt7AaYuRBavfZwGWrT3 \
 *   npx tsx scripts/devnet-e2e-pure-mldsa.ts
 *
 * Prefer PROGRAM_ID=<already deployed Devnet program>. Deploy that program with
 * `scripts/devnet-deploy-pure-mldsa.sh` (~1.2 SOL). When PROGRAM_ID is set, this
 * script only needs vault / shared-config / member rents plus fees.
 * If PROGRAM_ID is unset, it builds with `--features devnet` and deploys, so the
 * payer must also cover program rent (~1.2 SOL more).
 *
 * Throwaway ed25519 signers are fresh random keypairs each run (never fixed seeds).
 * They are written to a local run file. Before funding, the destination must be
 * absent or system-owned with zero data. Transfers are simulated first. Leftover
 * SOL on throwaway signers is refunded to the payer at the end.
 *
 * Does not request an airdrop. Exits if the payer is underfunded.
 *
 * Flow: create+prepare, SOL move, SPL token move, recovery start/finish+shrink,
 * shared 2-of-3 where a member proposes and the owner approves.
 * Prints every signature as JSON.
 *
 * Not mainnet. Does not touch FUJP….
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mldsaFromSeed, mldsaSign } from "../packages/extension/src/shared/mldsa.ts";
import {
  FINISH_RECOVERY, MLDSA_SIG_LEN, MPREP_LEN, MPREP_RENT, MSIG_RENT_ML, PROP_RENT, START_RECOVERY,
  TAG_ACCEPT_INVITE, TAG_APPROVE_PROPOSAL, TAG_CREATE_PROPOSAL, TAG_ENABLE_MULTISIG, TAG_EXECUTE_PROPOSAL,
  VAULT_LEN_MLDSA, VAULT_LEN_MLDSA_FULL, VAULT_RENT_MLDSA_FULL,
  associatedTokenAddress, b58decode, b58encode, enableMultisigBodyMldsa, executeProposalData, expiryFor,
  findMprepPda, findMsigPda, findProposalPda, findVaultPda, initMldsaInstruction, mldsaPendingHash, mldsaVaultId,
  msigMessage, multisigInstructionMldsa, proposalActionHash, readMsigState, readNonce, setRecoveryAction, solTransferAction, spendInstruction,
  spendMessageV2, splTransferAction, stageMessageMldsa, stageMldsaInstruction,
} from "../packages/extension/src/shared/solana-vault.ts";
import { ATA_PROGRAM, SYSTEM_PROGRAM, TOKEN_PROGRAM } from "../packages/extension/src/shared/solana-net.ts";
import { compileV1, V1_COMPUTE_UNITS } from "../packages/extension/src/shared/solana-v1.ts";

const require = createRequire(import.meta.url);
const { PublicKey, Keypair, Connection, SystemProgram, Transaction, sendAndConfirmTransaction } = require("@solana/web3.js");

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RPC = process.env.DEVNET_RPC_URL;
const PAYER_PATH = process.env.PAYER_KEYPAIR;
const SOLANA_BIN = process.env.SOLANA_BIN || `${process.env.HOME}/.local/share/solana/install/active_release/bin`;
const RUN_ID = new Date().toISOString().replace(/[:.]/g, "-");
const RUN_FILE = `/tmp/devnet-e2e-pure-mldsa-run-${RUN_ID}.json`;

if (!RPC) {
  console.error("Set DEVNET_RPC_URL to the Devnet RPC.");
  process.exit(1);
}
if (!PAYER_PATH) {
  console.error("Set PAYER_KEYPAIR to a JSON keypair path.");
  process.exit(1);
}

const report: Record<string, unknown> = { cluster: "devnet", runFile: RUN_FILE, steps: [] as unknown[] };
const signatures: Record<string, string> = {};
const system = b58decode(SYSTEM_PROGRAM);
const tokenProgram = b58decode(TOKEN_PROGRAM);
const connection = new Connection(RPC, "confirmed");

type EdThrowaway = { name: string; publicKey: Uint8Array; secretKey: Uint8Array; keypair: InstanceType<typeof Keypair> };
const throwaways: EdThrowaway[] = [];
const runSecrets: Record<string, unknown> = { runId: RUN_ID, createdAt: new Date().toISOString(), ed25519: {}, mldsaSeeds: {} };

function note(step: string, extra: Record<string, unknown> = {}) {
  const row = { step, ...extra, at: new Date().toISOString() };
  (report.steps as unknown[]).push(row);
  console.log(JSON.stringify(row));
}

function u8(n: number) { return Uint8Array.of(n); }

function saveRunFile() {
  writeFileSync(RUN_FILE, JSON.stringify(runSecrets, null, 2));
}

function freshEd(name: string): EdThrowaway {
  const keypair = Keypair.generate();
  const secretKey = keypair.secretKey.slice(0, 32);
  const entry: EdThrowaway = { name, publicKey: keypair.publicKey.toBytes(), secretKey, keypair };
  throwaways.push(entry);
  (runSecrets.ed25519 as Record<string, unknown>)[name] = {
    address: keypair.publicKey.toBase58(),
    secretKey: Array.from(keypair.secretKey),
  };
  saveRunFile();
  return entry;
}

function freshMldsa(name: string, index: number) {
  const seed = randomBytes(32);
  (runSecrets.mldsaSeeds as Record<string, unknown>)[name] = {
    seed: Array.from(seed),
    index,
  };
  saveRunFile();
  return mldsaFromSeed(seed, index);
}

async function rpc<T>(method: string, params: unknown[] = []): Promise<T> {
  const res = await fetch(RPC!, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const json = await res.json() as { result?: T; error?: { message: string } };
  if (json.error) throw new Error(`${method}: ${json.error.message}`);
  return json.result as T;
}

async function accountInfo(addr: Uint8Array | string) {
  const key = typeof addr === "string" ? addr : b58encode(addr);
  return rpc<{ value: { data: [string, string]; owner: string; lamports: number } | null }>("getAccountInfo", [
    key,
    { encoding: "base64", commitment: "confirmed" },
  ]);
}

async function accountData(addr: Uint8Array): Promise<Uint8Array | null> {
  const info = await accountInfo(addr);
  if (!info.value?.data?.[0]) return null;
  return Uint8Array.from(Buffer.from(info.value.data[0], "base64"));
}

/** Destination must not exist, or be system-owned with empty data (safe to fund). */
async function assertFundable(addr: Uint8Array | InstanceType<typeof PublicKey>, label: string) {
  const key = addr instanceof PublicKey ? addr : new PublicKey(addr);
  const info = await accountInfo(key.toBase58());
  if (!info.value) return;
  const dataLen = Buffer.from(info.value.data[0] || "", "base64").length;
  if (info.value.owner !== SYSTEM_PROGRAM || dataLen !== 0) {
    throw new Error(
      `${label} ${key.toBase58()} is not fundable: owner=${info.value.owner} dataLen=${dataLen}. ` +
      "Refuse to transfer into a non-system or data-carrying account.",
    );
  }
}

async function simulateAndSend(tx: InstanceType<typeof Transaction>, signers: InstanceType<typeof Keypair>[], label: string) {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  tx.feePayer = signers[0]!.publicKey;
  tx.recentBlockhash = blockhash;
  tx.lastValidBlockHeight = lastValidBlockHeight;
  const sim = await connection.simulateTransaction(tx, signers);
  if (sim.value.err) {
    throw new Error(`${label} simulation failed: ${JSON.stringify(sim.value.err)} logs=${JSON.stringify(sim.value.logs)}`);
  }
  const sig = await sendAndConfirmTransaction(connection, tx, signers, { commitment: "confirmed" });
  signatures[label] = sig;
  note(label, { signature: sig });
  return sig;
}

async function transferLamports(
  payer: InstanceType<typeof Keypair>,
  to: Uint8Array | InstanceType<typeof PublicKey>,
  lamports: number,
  label: string,
) {
  const dest = to instanceof PublicKey ? to : new PublicKey(to);
  const tx = new Transaction().add(SystemProgram.transfer({
    fromPubkey: payer.publicKey,
    toPubkey: dest,
    lamports,
  }));
  return simulateAndSend(tx, [payer], label);
}

/** Fund a fresh ed25519 throwaway: must be absent or system-owned with empty data. */
async function fundSystemAccount(
  payer: InstanceType<typeof Keypair>,
  to: Uint8Array | InstanceType<typeof PublicKey>,
  lamports: number,
  label: string,
) {
  await assertFundable(to, label);
  return transferLamports(payer, to, lamports, label);
}

async function sendRaw(bytes: Uint8Array, label: string): Promise<string> {
  const sim = await rpc<{ value: { err: unknown; logs: string[] | null } }>("simulateTransaction", [
    Buffer.from(bytes).toString("base64"),
    { encoding: "base64", commitment: "confirmed", sigVerify: false },
  ]);
  if (sim.value.err) {
    throw new Error(`${label} simulation failed: ${JSON.stringify(sim.value.err)} logs=${JSON.stringify(sim.value.logs)}`);
  }
  const sig = await rpc<string>("sendTransaction", [Buffer.from(bytes).toString("base64"), { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed" }]);
  for (let i = 0; i < 60; i++) {
    const st = await rpc<{ value: Array<{ confirmationStatus?: string; err: unknown }> }>("getSignatureStatuses", [[sig], { searchTransactionHistory: true }]);
    const row = st.value[0];
    if (row?.err) throw new Error(`${label} failed: ${JSON.stringify(row.err)}`);
    if (row?.confirmationStatus === "confirmed" || row?.confirmationStatus === "finalized") {
      signatures[label] = sig;
      note(label, { signature: sig });
      return sig;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${label} not confirmed: ${sig}`);
}

function signTx(bytes: Uint8Array, ...secrets: Uint8Array[]) {
  const sigs = bytes[1]!;
  const messageLen = bytes.length - sigs * 64;
  const message = bytes.subarray(0, messageLen);
  for (let i = 0; i < secrets.length; i++) {
    bytes.set(ed25519.sign(message, secrets[i]!), messageLen + i * 64);
  }
  return bytes;
}

async function refundThrowaways(payer: InstanceType<typeof Keypair>) {
  const refunds: { name: string; address: string; lamports: number; signature?: string }[] = [];
  for (const entry of throwaways) {
    const info = await accountInfo(entry.publicKey);
    if (!info.value) {
      refunds.push({ name: entry.name, address: b58encode(entry.publicKey), lamports: 0 });
      continue;
    }
    if (info.value.owner !== SYSTEM_PROGRAM) {
      refunds.push({ name: entry.name, address: b58encode(entry.publicKey), lamports: info.value.lamports });
      note("refund_skip_non_system", { name: entry.name, owner: info.value.owner, lamports: info.value.lamports });
      continue;
    }
    const lamports = info.value.lamports;
    if (lamports <= 0) {
      refunds.push({ name: entry.name, address: b58encode(entry.publicKey), lamports: 0 });
      continue;
    }
    // Payer covers the fee so the throwaway can return its full balance.
    const tx = new Transaction().add(SystemProgram.transfer({
      fromPubkey: entry.keypair.publicKey,
      toPubkey: payer.publicKey,
      lamports,
    }));
    const sig = await simulateAndSend(tx, [payer, entry.keypair], `refund_${entry.name}`);
    refunds.push({ name: entry.name, address: b58encode(entry.publicKey), lamports, signature: sig });
  }
  report.refunds = refunds;
}

function which(name: string): string {
  const local = `${SOLANA_BIN}/${name}`;
  if (existsSync(local)) return local;
  return name;
}

function run(cmd: string, args: string[], cwd = ROOT) {
  const out = spawnSync(cmd, args, { cwd, encoding: "utf8", env: process.env });
  if (out.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} failed:\n${out.stdout}\n${out.stderr}`);
  }
  return `${out.stdout}\n${out.stderr}`;
}

async function deployFresh(payerPath: string): Promise<string> {
  const cargo = which("cargo-build-sbf");
  const solana = which("solana");
  const manifest = readFileSync(resolve(ROOT, "solana/vault/Cargo.toml"), "utf8");
  if (!/^\s*devnet\s*=/m.test(manifest)) {
    throw new Error("Vault crate has no `devnet` feature yet. Pull the program change that bakes Devnet CLUSTER_ID, then run again.");
  }
  note("build_program", { feature: "devnet" });
  run(cargo, ["--manifest-path", "solana/vault/Cargo.toml", "--features", "devnet"], ROOT);
  const elf = resolve(ROOT, "solana/target/deploy/aether_vault.so");
  if (!existsSync(elf)) throw new Error(`built program missing at ${elf}`);
  const deployed = run(solana, ["program", "deploy", elf, "--url", RPC!, "--keypair", payerPath, "--commitment", "confirmed"]);
  const hit = deployed.match(/Program Id:\s+(\S+)/);
  if (!hit) throw new Error(`deploy did not print a program id:\n${deployed}`);
  note("deploy_program", { programId: hit[1] });
  return hit[1]!;
}

async function fundCheck(payer: InstanceType<typeof PublicKey>, need: bigint) {
  const have = BigInt(await connection.getBalance(payer));
  report.payerLamports = have.toString();
  report.neededLamports = need.toString();
  if (have < need) {
    console.error(`Payer ${payer.toBase58()} has ${have} lamports and needs at least ${need}. Fund the account and run again. This script does not request an airdrop.`);
    process.exit(1);
  }
}

async function main() {
  note("run_file", { path: RUN_FILE });
  const payerSecret = Uint8Array.from(JSON.parse(readFileSync(PAYER_PATH!, "utf8")));
  const payer = Keypair.fromSecretKey(payerSecret);
  const feePayer = payer.publicKey.toBytes();
  const feeSeed = payer.secretKey.slice(0, 32);

  const deploy = !process.env.PROGRAM_ID;
  const mintRent = BigInt(await connection.getMinimumBalanceForRentExemption(82));
  const ataRent = BigInt(await connection.getMinimumBalanceForRentExemption(165));
  // Precise ops budget: vault FULL rent + MultisigConfig + two member keys +
  // one proposal + token scratch (mint + 2 ATAs) + vault working SOL + tx fees.
  const vaultWorkingSol = 5_000_000n;
  const txFees = 8_000_000n;
  const opsBudget = {
    vaultFullRent: BigInt(VAULT_RENT_MLDSA_FULL),
    msigConfig: BigInt(MSIG_RENT_ML),
    memberKeys: 2n * BigInt(MPREP_RENT),
    proposal: BigInt(PROP_RENT),
    tokenMint: mintRent,
    tokenAtas: 2n * ataRent,
    vaultWorkingSol,
    fees: txFees,
  };
  const opsNeed = Object.values(opsBudget).reduce((a, b) => a + b, 0n);
  const deployNeed = 1_200_000_000n;
  const rentNeed = opsNeed + (deploy ? deployNeed : 0n);
  report.opsBudget = Object.fromEntries(Object.entries(opsBudget).map(([k, v]) => [k, v.toString()]));
  report.opsNeedLamports = opsNeed.toString();
  report.opsNeedSol = Number(opsNeed) / 1e9;
  if (deploy) report.deployNeedLamports = deployNeed.toString();
  note("ops_budget", {
    ...Object.fromEntries(Object.entries(opsBudget).map(([k, v]) => [k, v.toString()])),
    totalLamports: opsNeed.toString(),
    totalSol: Number(opsNeed) / 1e9,
    deployExtraLamports: deploy ? deployNeed.toString() : "0",
  });
  await fundCheck(payer.publicKey, rentNeed);

  const PROGRAM_ID = process.env.PROGRAM_ID || await deployFresh(PAYER_PATH!);
  if (PROGRAM_ID === "FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK") {
    throw new Error("Refusing the mainnet program id. Pass a Devnet program built with --features devnet, or leave PROGRAM_ID unset to deploy a fresh one.");
  }
  report.programId = PROGRAM_ID;
  const program = b58decode(PROGRAM_ID);
  PROGRAM_BYTES = program;
  const genesis = b58decode(await rpc<string>("getGenesisHash", []));
  report.genesis = b58encode(genesis);
  if (report.genesis !== "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG") {
    throw new Error(`RPC genesis is ${report.genesis}, not Devnet. This script only runs on Devnet.`);
  }

  const rentPayer = freshEd("rent_payer");
  const owner = freshMldsa("owner", 0);
  const vault = findVaultPda(mldsaVaultId(owner.publicKey), program).address;
  const rentLamports = BigInt(VAULT_RENT_MLDSA_FULL);
  runSecrets.vaultAddress = b58encode(vault);
  saveRunFile();

  await fundSystemAccount(payer, rentPayer.publicKey, Number(rentLamports), "fund_rent_payer");
  note("fund_rent_payer_address", { address: b58encode(rentPayer.publicKey), lamports: Number(rentLamports) });

  {
    const data = initMldsaInstruction(owner.publicKey, 0n, rentLamports);
    const blockhash = b58decode((await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash);
    const instructions = [
      { program, accounts: [rentPayer.publicKey, vault, system], data },
      { program, accounts: [vault], data: u8(8) },
      { program, accounts: [vault], data: u8(8) },
      { program, accounts: [vault], data: u8(8) },
    ];
    const bytes = compileV1({
      signers: [feePayer, rentPayer.publicKey],
      writableUnsigned: [vault],
      readonlyUnsigned: [system, program],
      blockhash,
      instructions,
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
    });
    signTx(bytes, feeSeed, rentPayer.secretKey);
    await sendRaw(bytes, "create_and_prepare");
    const dataOnChain = await accountData(vault);
    if (!dataOnChain) throw new Error("vault missing after create");
    note("vault_ready", { address: b58encode(vault), len: dataOnChain.length, scheme: dataOnChain[9] ?? null });
  }

  // Vault is program-owned after create; system transfer only adds lamports.
  await transferLamports(payer, vault, Number(vaultWorkingSol), "fund_vault_sol");

  const spend = async (signer: { secretKey: Uint8Array }, tag: number, action: Uint8Array, accounts: Uint8Array[], label: string, extraIx: { program: Uint8Array; accounts: Uint8Array[]; data: Uint8Array }[] = []) => {
    const vaultNow = await accountData(vault);
    if (!vaultNow) throw new Error("vault missing before spend");
    const nonce = readNonce(vaultNow);
    const expiry = expiryFor(BigInt(await rpc<number>("getSlot", [{ commitment: "confirmed" }])));
    const msg = spendMessageV2(program, genesis, vault, tag, nonce, expiry, action);
    const data = spendInstruction(tag, nonce, expiry, action, { scheme: "mldsa", pqSig: mldsaSign(msg, signer.secretKey) });
    const blockhash = b58decode((await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash);
    const instructions = [{ program, accounts, data }, ...extraIx];
    const bytes = compileV1({
      signers: [feePayer],
      ...classifyAccounts(feePayer, instructions),
      blockhash,
      instructions,
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
    });
    signTx(bytes, feeSeed);
    await sendRaw(bytes, label);
  };

  {
    const dest = freshEd("sol_move_dest");
    await spend(owner, 1, solTransferAction(dest.publicKey, 1_000_000n), [vault, dest.publicKey, system], "sol_move");
  }

  {
    const mint = freshEd("token_mint").keypair;
    await assertFundable(mint.publicKey, "token_mint");
    const destOwner = freshEd("token_dest_owner");
    const vaultAta = associatedTokenAddress(vault, mint.publicKey.toBytes(), tokenProgram);
    const destAta = associatedTokenAddress(destOwner.publicKey, mint.publicKey.toBytes(), tokenProgram);
    const createMint = new Transaction()
      .add(SystemProgram.createAccount({
        fromPubkey: payer.publicKey,
        newAccountPubkey: mint.publicKey,
        lamports: Number(mintRent),
        space: 82,
        programId: new PublicKey(TOKEN_PROGRAM),
      }))
      .add({
        keys: [
          { pubkey: mint.publicKey, isSigner: false, isWritable: true },
          { pubkey: new PublicKey("SysvarRent111111111111111111111111111111111"), isSigner: false, isWritable: false },
        ],
        programId: new PublicKey(TOKEN_PROGRAM),
        data: Buffer.concat([Buffer.from([0, 6]), payer.publicKey.toBuffer(), Buffer.from([0, 0, 0, 0])]),
      });
    await simulateAndSend(createMint, [payer, mint], "create_token");
    note("create_token_mint", { token: mint.publicKey.toBase58() });

    const openAtas = new Transaction()
      .add(ataIx(payer.publicKey, vaultAta, vault, mint.publicKey.toBytes()))
      .add(ataIx(payer.publicKey, destAta, destOwner.publicKey, mint.publicKey.toBytes()))
      .add({
        keys: [
          { pubkey: mint.publicKey, isSigner: false, isWritable: true },
          { pubkey: new PublicKey(vaultAta), isSigner: false, isWritable: true },
          { pubkey: payer.publicKey, isSigner: true, isWritable: false },
        ],
        programId: new PublicKey(TOKEN_PROGRAM),
        data: mintToData(1_000_000n),
      });
    await simulateAndSend(openAtas, [payer], "open_token_accounts");

    const action = splTransferAction(tokenProgram, vaultAta, destAta, 250_000n);
    await spend(owner, 1, action, [vault, vaultAta, destAta, tokenProgram], "spl_move");
  }

  {
    const backup = freshMldsa("backup", 0);
    const stageMsg = stageMessageMldsa(vault, owner.publicKey, backup.publicKey);
    const stageData = stageMldsaInstruction(backup.publicKey, mldsaSign(stageMsg, owner.secretKey));
    let blockhash = b58decode((await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash);
    let bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [vault],
      readonlyUnsigned: [program],
      blockhash,
      instructions: [
        { program, accounts: [vault], data: stageData },
        { program, accounts: [vault], data: u8(8) },
        { program, accounts: [vault], data: u8(8) },
        { program, accounts: [vault], data: u8(8) },
      ],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
    });
    signTx(bytes, feeSeed);
    await sendRaw(bytes, "stage_backup");

    await spend(owner, 1, setRecoveryAction(0n, mldsaPendingHash(backup.publicKey)), [vault], "arm_recovery");

    blockhash = b58decode((await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash);
    bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [vault],
      readonlyUnsigned: [program],
      blockhash,
        instructions: [
          { program, accounts: [vault], data: u8(8) },
          { program, accounts: [vault], data: u8(8) },
          { program, accounts: [vault], data: u8(8) },
        ],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
    });
    signTx(bytes, feeSeed);
    await sendRaw(bytes, "expand_backup");
    note("backup_size", { bytes: (await accountData(vault))?.length ?? null, full: VAULT_LEN_MLDSA_FULL });

    await spend(backup, 2, START_RECOVERY, [vault], "start_recovery");
    await spend(backup, 3, FINISH_RECOVERY, [vault], "finish_recovery", [
      { program, accounts: [vault], data: u8(8) },
      { program, accounts: [vault], data: u8(8) },
      { program, accounts: [vault], data: u8(8) },
    ]);
    const after = await accountData(vault);
    note("recovery_size", { bytes: after?.length ?? null, shrunk: VAULT_LEN_MLDSA });
    if (after?.length !== VAULT_LEN_MLDSA) throw new Error(`finish_recovery should shrink to ${VAULT_LEN_MLDSA}, got ${after?.length}`);

    const member1 = freshMldsa("member1", 0);
    const member2 = freshMldsa("member2", 0);
    const active = backup;
    const msig = findMsigPda(vault, program).address;
    const enableBody = enableMultisigBodyMldsa(2, [mldsaPendingHash(member1.publicKey), mldsaPendingHash(member2.publicKey)]);
    const enableId = readNonce((await accountData(vault))!);
    const enableExpiry = expiryFor(BigInt(await rpc<number>("getSlot", [{ commitment: "confirmed" }])));
    const enableMsg = msigMessage(program, genesis, vault, TAG_ENABLE_MULTISIG, 0, enableId, enableExpiry, enableBody);
    const enableSig = mldsaSign(enableMsg, active.secretKey);
    if (enableSig.length !== MLDSA_SIG_LEN) throw new Error("bad enable sig");
    const enableData = multisigInstructionMldsa(
      TAG_ENABLE_MULTISIG, 0, enableId, enableExpiry, enableSig, enableBody,
    );
    blockhash = b58decode((await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash);
    bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [vault, msig],
      readonlyUnsigned: [system, program],
      blockhash,
      instructions: [{ program, accounts: [vault, msig, feePayer, system], data: enableData }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
    });
    signTx(bytes, feeSeed);
    await sendRaw(bytes, "shared_enable_2of3");
    note("shared_msig_ready", { address: b58encode(msig), len: (await accountData(msig))?.length ?? null });

    async function acceptMember(index: number, keys: { publicKey: Uint8Array; secretKey: Uint8Array }) {
      const mprep = findMprepPda(vault, index, program).address;
      const expiry = expiryFor(BigInt(await rpc<number>("getSlot", [{ commitment: "confirmed" }])));
      const body = keys.publicKey;
      const msg = msigMessage(program, genesis, vault, TAG_ACCEPT_INVITE, index, 0n, expiry, body);
      const sig = mldsaSign(msg, keys.secretKey);
      const data = multisigInstructionMldsa(
        TAG_ACCEPT_INVITE, index, 0n, expiry, sig, body,
      );
      let hash = b58decode((await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash);
      let packet = compileV1({
        signers: [feePayer],
        writableUnsigned: [vault, msig, mprep],
        readonlyUnsigned: [system, program],
        blockhash: hash,
        instructions: [{ program, accounts: [vault, msig, mprep, feePayer, system], data }],
        computeUnitLimit: V1_COMPUTE_UNITS,
        loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
      });
      signTx(packet, feeSeed);
      await sendRaw(packet, `shared_accept_park_${index}`);
      await transferLamports(payer, mprep, MPREP_RENT, `shared_mprep_fund_${index}`);
      hash = b58decode((await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash);
      packet = compileV1({
        signers: [feePayer],
        writableUnsigned: [mprep],
        readonlyUnsigned: [program],
        blockhash: hash,
        instructions: [
          { program, accounts: [mprep], data: u8(8) },
          { program, accounts: [mprep], data: u8(8) },
        ],
        computeUnitLimit: V1_COMPUTE_UNITS,
        loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
      });
      signTx(packet, feeSeed);
      await sendRaw(packet, `shared_mprep_expand_${index}`);
      note(`shared_mprep_size_${index}`, { bytes: (await accountData(mprep))?.length ?? null, ready: MPREP_LEN });
      hash = b58decode((await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash);
      packet = compileV1({
        signers: [feePayer],
        writableUnsigned: [vault, msig, mprep],
        readonlyUnsigned: [system, program],
        blockhash: hash,
        instructions: [{ program, accounts: [vault, msig, mprep, feePayer, system], data }],
        computeUnitLimit: V1_COMPUTE_UNITS,
        loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
      });
      signTx(packet, feeSeed);
      await sendRaw(packet, `shared_accept_confirm_${index}`);
      return mprep;
    }

    const mprep1 = await acceptMember(1, member1);
    await acceptMember(2, member2);

    const dest = freshEd("shared_exec_dest");
    const action = solTransferAction(dest.publicKey, 500_000n);
    const msigNow = await accountData(msig);
    if (!msigNow) throw new Error("msig missing before proposal");
    const { generation, nextProposal: proposalId } = readMsigState(msigNow);
    note("shared_proposal_ids", { generation: generation.toString(), proposalId: proposalId.toString() });
    const proposal = findProposalPda(vault, generation, proposalId, program).address;
    const createExpiry = expiryFor(BigInt(await rpc<number>("getSlot", [{ commitment: "confirmed" }])));
    const actionHash = proposalActionHash(generation, action);
    const createMsg = msigMessage(program, genesis, vault, TAG_CREATE_PROPOSAL, 1, proposalId, createExpiry, actionHash, true);
    const createData = multisigInstructionMldsa(
      TAG_CREATE_PROPOSAL, 1, proposalId, createExpiry, mldsaSign(createMsg, member1.secretKey), action,
    );
    blockhash = b58decode((await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash);
    bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [vault, msig, proposal, mprep1],
      readonlyUnsigned: [system, program],
      blockhash,
      instructions: [{ program, accounts: [vault, msig, proposal, feePayer, system, mprep1], data: createData }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
    });
    signTx(bytes, feeSeed);
    await sendRaw(bytes, "shared_member_create_proposal");

    const approveExpiry = expiryFor(BigInt(await rpc<number>("getSlot", [{ commitment: "confirmed" }])));
    const approveMsg = msigMessage(program, genesis, vault, TAG_APPROVE_PROPOSAL, 0, proposalId, approveExpiry, actionHash, true);
    const approveData = multisigInstructionMldsa(
      TAG_APPROVE_PROPOSAL, 0, proposalId, approveExpiry, mldsaSign(approveMsg, active.secretKey),
    );
    blockhash = b58decode((await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash);
    bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [vault, proposal],
      readonlyUnsigned: [msig, program],
      blockhash,
      instructions: [{ program, accounts: [vault, msig, proposal], data: approveData }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
    });
    signTx(bytes, feeSeed);
    await sendRaw(bytes, "shared_owner_approve");

    const execData = executeProposalData(proposalId);
    blockhash = b58decode((await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash);
    bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [vault, dest.publicKey, msig, proposal],
      readonlyUnsigned: [system, program],
      blockhash,
      instructions: [{ program, accounts: [vault, dest.publicKey, system, msig, proposal, feePayer], data: execData }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
    });
    signTx(bytes, feeSeed);
    await sendRaw(bytes, "shared_execute");
    note("shared_2of3_complete", { dest: b58encode(dest.publicKey) });
    void TAG_EXECUTE_PROPOSAL;
  }

  await refundThrowaways(payer);
  report.signatures = signatures;
  const out = "/tmp/devnet-e2e-pure-mldsa.json";
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ok: true, programId: PROGRAM_ID, runFile: RUN_FILE, opsNeedLamports: report.opsNeedLamports, opsNeedSol: report.opsNeedSol, signatures, refunds: report.refunds }, null, 2));
}

function accountsSame(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

function classifyAccounts(feePayer: Uint8Array, instructions: { program: Uint8Array; accounts: Uint8Array[]; data: Uint8Array }[]) {
  const readonlyFixed = [programIdBytes(), system, tokenProgram];
  const writable: Uint8Array[] = [];
  const readonly: Uint8Array[] = [];
  const seen = new Set<string>();
  const mark = (key: Uint8Array, asReadonly: boolean) => {
    if (accountsSame(key, feePayer)) return;
    const id = Buffer.from(key).toString("hex");
    if (seen.has(id)) return;
    seen.add(id);
    (asReadonly ? readonly : writable).push(key);
  };
  for (const ix of instructions) {
    mark(ix.program, true);
    for (const key of ix.accounts) mark(key, readonlyFixed.some((fixed) => accountsSame(fixed, key)));
  }
  return { writableUnsigned: writable, readonlyUnsigned: readonly };
}

let PROGRAM_BYTES: Uint8Array | null = null;
function programIdBytes() {
  if (!PROGRAM_BYTES) throw new Error("program id is not set");
  return PROGRAM_BYTES;
}

function ataIx(payer: InstanceType<typeof PublicKey>, ata: Uint8Array, owner: Uint8Array, mint: Uint8Array) {
  return {
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: new PublicKey(ata), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(owner), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(mint), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(SYSTEM_PROGRAM), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(TOKEN_PROGRAM), isSigner: false, isWritable: false },
    ],
    programId: new PublicKey(ATA_PROGRAM),
    data: Buffer.alloc(0),
  };
}

function mintToData(amount: bigint) {
  const data = Buffer.alloc(9);
  data[0] = 7;
  data.writeBigUInt64LE(amount, 1);
  return data;
}

main().catch((err) => {
  console.error(err);
  writeFileSync("/tmp/devnet-e2e-pure-mldsa.json", JSON.stringify({ ...report, signatures, error: String(err) }, null, 2));
  process.exit(1);
});
