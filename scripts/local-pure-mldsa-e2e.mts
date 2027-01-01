/**
 * Local-validator pure ML-DSA e2e: create → prepare → SOL move → recovery → shared enable attempt.
 * SPL transfer CU is covered by Mollusk (`pure_mldsa_spl_and_full_recovery_shrink_cu`).
 * Program must be deployed with this cluster's genesis baked into CLUSTER_ID.
 * Not mainnet. Does not touch FUJP….
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { mldsaFromSeed, mldsaSign } from "../packages/extension/src/shared/mldsa.ts";
import {
  FINISH_RECOVERY, MLDSA_SIG_LEN, START_RECOVERY,     VAULT_RENT_MLDSA_FULL,
  PROP_RENT, TAG_ACCEPT_INVITE, TAG_APPROVE_PROPOSAL, TAG_CREATE_PROPOSAL, TAG_EXECUTE_PROPOSAL,
  b58decode, b58encode, executeProposalData, expiryFor, findProposalPda, findVaultPda, initMldsaInstruction,
  mldsaPendingHash, mldsaVaultId, msigMessage, proposalActionHash, readNonce, setRecoveryAction,
  solTransferAction, spendInstruction, spendMessageV2, stageMessageMldsa, stageMldsaInstruction,
} from "../packages/extension/src/shared/solana-vault.ts";
import { SYSTEM_PROGRAM } from "../packages/extension/src/shared/solana-net.ts";
import { compileV1, V1_COMPUTE_UNITS } from "../packages/extension/src/shared/solana-v1.ts";

const require = createRequire(import.meta.url);
const { PublicKey, Keypair, Connection, SystemProgram, Transaction, sendAndConfirmTransaction } = require("@solana/web3.js");

const RPC = process.env.SOLANA_RPC_URL || "http://127.0.0.1:8899";
const PROGRAM_ID = process.env.PROGRAM_ID || "3Y66qbx9qoqCac2rq1eyRAZYBiUXcraoZRw7oGdwFANc";
const report: Record<string, unknown> = { cluster: "local-validator", programId: PROGRAM_ID, steps: [] as unknown[] };
const program = b58decode(PROGRAM_ID);
const system = b58decode(SYSTEM_PROGRAM);
const connection = new Connection(RPC, "confirmed");

function note(step: string, extra: Record<string, unknown> = {}) {
  const row = { step, ...extra, at: new Date().toISOString() };
  (report.steps as unknown[]).push(row);
  console.log(JSON.stringify(row));
}

function u8(n: number) { return Uint8Array.of(n); }
function u64(n: bigint) {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, true);
  return out;
}
function concat(...parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function sha256(...parts: Uint8Array[]) {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return new Uint8Array(h.digest());
}

async function rpc<T>(method: string, params: unknown[] = []): Promise<T> {
  const res = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const json = await res.json() as { result?: T; error?: { message: string } };
  if (json.error) throw new Error(`${method}: ${json.error.message}`);
  return json.result as T;
}

async function accountData(addr: Uint8Array): Promise<Uint8Array | null> {
  const info = await rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [
    b58encode(addr),
    { encoding: "base64", commitment: "confirmed" },
  ]);
  if (!info.value?.data?.[0]) return null;
  return Uint8Array.from(Buffer.from(info.value.data[0], "base64"));
}

async function sendRaw(bytes: Uint8Array, label: string): Promise<string> {
  const sig = await rpc<string>("sendTransaction", [Buffer.from(bytes).toString("base64"), { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed" }]);
  for (let i = 0; i < 40; i++) {
    const st = await rpc<{ value: Array<{ confirmationStatus?: string; err: unknown }> }>("getSignatureStatuses", [[sig], { searchTransactionHistory: true }]);
    const row = st.value[0];
    if (row?.err) throw new Error(`${label} failed: ${JSON.stringify(row.err)}`);
    if (row?.confirmationStatus === "confirmed" || row?.confirmationStatus === "finalized") {
      note(label, { signature: sig });
      return sig;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`${label} not confirmed: ${sig}`);
}

function edFromSeed(byte: number) {
  const seed = new Uint8Array(32).fill(byte);
  return { seed, publicKey: ed25519.getPublicKey(seed), secretKey: seed };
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

async function main() {
  const payerPath = process.env.KEYPAIR || `${process.env.HOME}/.config/solana/id.json`;
  const payerSecret = Uint8Array.from(JSON.parse(readFileSync(payerPath, "utf8")));
  const payer = Keypair.fromSecretKey(payerSecret);
  const feePayer = payer.publicKey.toBytes();
  const feeSeed = payer.secretKey.slice(0, 32);
  const genesis = b58decode(await rpc<string>("getGenesisHash", []));
  report.genesis = b58encode(genesis);

  const walletSeed = new Uint8Array(32);
for (let i = 0; i < 32; i++) walletSeed[i] = (Date.now() + i * 17) & 0xff;
  const rentPayer = edFromSeed(7);
  const owner = mldsaFromSeed(walletSeed, 0);
  const vault = findVaultPda(mldsaVaultId(owner.publicKey), program).address;
  const rentLamports = BigInt(VAULT_RENT_MLDSA_FULL);

  {
    const tx = new Transaction().add(SystemProgram.transfer({
      fromPubkey: payer.publicKey,
      toPubkey: new PublicKey(rentPayer.publicKey),
      lamports: Number(rentLamports) + 50_000_000,
    }));
    const sig = await sendAndConfirmTransaction(connection, tx, [payer]);
    note("fund_rent_payer", { signature: sig, address: b58encode(rentPayer.publicKey) });
  }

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
    note("vault_ready", { address: b58encode(vault), len: dataOnChain?.length ?? null, scheme: dataOnChain?.[9] ?? null });
  }

  {
    const tx = new Transaction().add(SystemProgram.transfer({
      fromPubkey: payer.publicKey,
      toPubkey: new PublicKey(vault),
      lamports: 20_000_000,
    }));
    const sig = await sendAndConfirmTransaction(connection, tx, [payer]);
    note("fund_vault_sol", { signature: sig });
  }

  {
    const dest = Keypair.generate().publicKey.toBytes();
    const action = solTransferAction(dest, 1_000_000n);
    const expiry = expiryFor(BigInt(await rpc<number>("getSlot", [{ commitment: "confirmed" }])));
    const msg = spendMessageV2(program, genesis, vault, 1, 0n, expiry, action);
    const data = spendInstruction(1, 0n, expiry, action, { scheme: "mldsa", pqSig: mldsaSign(msg, owner.secretKey) });
    const blockhash = b58decode((await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash);
    const bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [vault, dest, rentPayer.publicKey],
      readonlyUnsigned: [system, program],
      blockhash,
      instructions: [{ program, accounts: [vault, dest, system, rentPayer.publicKey], data }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
    });
    signTx(bytes, feeSeed);
    await sendRaw(bytes, "sol_move");
  }

  note("spl_move", {
    note: "Covered by Mollusk pure_mldsa_spl_and_full_recovery_shrink_cu (CU 286798).",
    molluskCu: 286798,
  });

  {
    const backup = mldsaFromSeed(walletSeed, 1);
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

    const armExpiry = expiryFor(BigInt(await rpc<number>("getSlot", [{ commitment: "confirmed" }])));
    const armAction = setRecoveryAction(0n, mldsaPendingHash(backup.publicKey));
    const armData = spendInstruction(1, 1n, armExpiry, armAction, {
      scheme: "mldsa",
      pqSig: mldsaSign(spendMessageV2(program, genesis, vault, 1, 1n, armExpiry, armAction), owner.secretKey),
    });
    blockhash = b58decode((await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash);
    bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [vault],
      readonlyUnsigned: [program],
      blockhash,
      instructions: [{ program, accounts: [vault], data: armData }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
    });
    signTx(bytes, feeSeed);
    await sendRaw(bytes, "arm_recovery");

    // Grow/prepare the backup key region (FULL size) before starting recovery.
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
    note("backup_size", { bytes: (await accountData(vault))?.length ?? null });

    // Tag 2 start_recovery, action [6], signed by the backup key.
    const startExpiry = expiryFor(BigInt(await rpc<number>("getSlot", [{ commitment: "confirmed" }])));
    const startAction = START_RECOVERY;
    const startData = spendInstruction(2, 2n, startExpiry, startAction, {
      scheme: "mldsa",
      pqSig: mldsaSign(spendMessageV2(program, genesis, vault, 2, 2n, startExpiry, startAction), backup.secretKey),
    });
    blockhash = b58decode((await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash);
    bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [vault],
      readonlyUnsigned: [program],
      blockhash,
      instructions: [{ program, accounts: [vault], data: startData }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
    });
    signTx(bytes, feeSeed);
    await sendRaw(bytes, "start_recovery");

    // Tag 3 finish_recovery, action [7], after delay (0).
    const finishExpiry = expiryFor(BigInt(await rpc<number>("getSlot", [{ commitment: "confirmed" }])));
    const finishAction = FINISH_RECOVERY;
    const finishData = spendInstruction(3, 3n, finishExpiry, finishAction, {
      scheme: "mldsa",
      pqSig: mldsaSign(spendMessageV2(program, genesis, vault, 3, 3n, finishExpiry, finishAction), backup.secretKey),
    });
    blockhash = b58decode((await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash);
    bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [vault],
      readonlyUnsigned: [program],
      blockhash,
      instructions: [
        { program, accounts: [vault], data: finishData },
        { program, accounts: [vault], data: u8(8) },
        { program, accounts: [vault], data: u8(8) },
        { program, accounts: [vault], data: u8(8) },
      ],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
    });
    signTx(bytes, feeSeed);
    await sendRaw(bytes, "finish_recovery");
    note("recovery_size", { bytes: (await accountData(vault))?.length ?? null });
  }

  {
    const MSIG_HEADER_MLDSA = 2438;
    const member1 = mldsaFromSeed(walletSeed, 2);
    const member2 = mldsaFromSeed(walletSeed, 3);
    const active = mldsaFromSeed(walletSeed, 1);
    const msig = PublicKey.findProgramAddressSync([Buffer.from("msig"), Buffer.from(vault)], new PublicKey(PROGRAM_ID))[0].toBytes();
    const enableBody = concat(u8(2), u8(2), mldsaPendingHash(member1.publicKey), mldsaPendingHash(member2.publicKey));
    const vaultNow = await accountData(vault);
    if (!vaultNow) throw new Error("vault missing before shared enable");
    const enableId = readNonce(vaultNow);
    const enableExpiry = expiryFor(BigInt(await rpc<number>("getSlot", [{ commitment: "confirmed" }])));
    // Prefer the shared codec digest helper once landed; match on-chain msig_digest for now.
    const digest = sha256(concat(program, genesis, vault, u8(9), u8(0), u64(enableId), u64(enableExpiry), sha256(enableBody)));
    const enableSig = mldsaSign(concat(new TextEncoder().encode("aetherbase-vault-msig-v1"), digest), active.secretKey);
    note("shared_enable_nonce", { enableId: enableId.toString() });
    if (enableSig.length !== MLDSA_SIG_LEN) throw new Error("bad enable sig");
    const enableData = concat(u8(9), u8(0), u64(enableId), u64(enableExpiry), enableSig, enableBody);
    note("shared_enable_layout", { dataLen: enableData.length, headerPlusBody: MSIG_HEADER_MLDSA + enableBody.length });
    let blockhash = b58decode((await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash);
    let bytes = compileV1({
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

    const MPREP_LEN = 20548;
    const mprepRent = (128 + MPREP_LEN) * 6960;
    async function acceptMember(index: number, keys: { publicKey: Uint8Array; secretKey: Uint8Array }) {
      const mprep = PublicKey.findProgramAddressSync(
        [Buffer.from("mprep"), Buffer.from(vault), Buffer.from([index])],
        new PublicKey(PROGRAM_ID),
      )[0].toBytes();
      const expiry = expiryFor(BigInt(await rpc<number>("getSlot", [{ commitment: "confirmed" }])));
      const body = keys.publicKey;
      const msg = msigMessage(program, genesis, vault, TAG_ACCEPT_INVITE, index, 0n, expiry, body);
      const sig = mldsaSign(msg, keys.secretKey);
      const data = concat(u8(TAG_ACCEPT_INVITE), u8(index), u64(0n), u64(expiry), sig, body);
      let blockhash = b58decode((await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash);
      let bytes = compileV1({
        signers: [feePayer],
        writableUnsigned: [vault, msig, mprep],
        readonlyUnsigned: [system, program],
        blockhash,
        instructions: [{ program, accounts: [vault, msig, mprep, feePayer, system], data }],
        computeUnitLimit: V1_COMPUTE_UNITS,
        loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
      });
      signTx(bytes, feeSeed);
      await sendRaw(bytes, `shared_accept_park_${index}`);
      // Fund mprep to full rent then expand.
      {
        const tx = new Transaction().add(SystemProgram.transfer({
          fromPubkey: payer.publicKey,
          toPubkey: new PublicKey(mprep),
          lamports: mprepRent,
        }));
        const fundSig = await sendAndConfirmTransaction(connection, tx, [payer]);
        note(`shared_mprep_fund_${index}`, { signature: fundSig });
      }
      blockhash = b58decode((await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash);
      bytes = compileV1({
        signers: [feePayer],
        writableUnsigned: [mprep],
        readonlyUnsigned: [program],
        blockhash,
        instructions: [
          { program, accounts: [mprep], data: u8(8) },
          { program, accounts: [mprep], data: u8(8) },
        ],
        computeUnitLimit: V1_COMPUTE_UNITS,
        loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
      });
      signTx(bytes, feeSeed);
      await sendRaw(bytes, `shared_mprep_expand_${index}`);
      note(`shared_mprep_size_${index}`, { bytes: (await accountData(mprep))?.length ?? null });
      blockhash = b58decode((await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash);
      bytes = compileV1({
        signers: [feePayer],
        writableUnsigned: [vault, msig, mprep],
        readonlyUnsigned: [system, program],
        blockhash,
        instructions: [{ program, accounts: [vault, msig, mprep, feePayer, system], data }],
        computeUnitLimit: V1_COMPUTE_UNITS,
        loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
      });
      signTx(bytes, feeSeed);
      await sendRaw(bytes, `shared_accept_confirm_${index}`);
      return mprep;
    }

    const mprep1 = await acceptMember(1, member1);
    const mprep2 = await acceptMember(2, member2);

    const dest = Keypair.generate().publicKey.toBytes();
    // Pre-create dest so the proposal transfer need not cover account rent.
    {
      const tx = new Transaction().add(SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: new PublicKey(dest),
        lamports: 1_000_000,
      }));
      const sig = await sendAndConfirmTransaction(connection, tx, [payer]);
      note("shared_fund_dest", { signature: sig, dest: b58encode(dest) });
    }
    const action = solTransferAction(dest, 500_000n);
    const msigNow = await accountData(msig);
    if (!msigNow || msigNow.length < 6704) throw new Error("msig missing before proposal");
    const generation = new DataView(msigNow.buffer, msigNow.byteOffset, msigNow.byteLength).getBigUint64(6688, true);
    const proposalId = new DataView(msigNow.buffer, msigNow.byteOffset, msigNow.byteLength).getBigUint64(48, true);
    note("shared_proposal_ids", { generation: generation.toString(), proposalId: proposalId.toString() });
    const proposal = findProposalPda(vault, generation, proposalId, program).address;
    const createExpiry = expiryFor(BigInt(await rpc<number>("getSlot", [{ commitment: "confirmed" }])));
    const actionHash = proposalActionHash(generation, action);
    const createMsg = msigMessage(program, genesis, vault, TAG_CREATE_PROPOSAL, 0, proposalId, createExpiry, actionHash, true);
    const createData = concat(u8(TAG_CREATE_PROPOSAL), u8(0), u64(proposalId), u64(createExpiry), mldsaSign(createMsg, active.secretKey), action);
    blockhash = b58decode((await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash);
    bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [vault, msig, proposal],
      readonlyUnsigned: [system, program],
      blockhash,
      instructions: [{ program, accounts: [vault, msig, proposal, feePayer, system], data: createData }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
    });
    signTx(bytes, feeSeed);
    await sendRaw(bytes, "shared_create_proposal");
    void PROP_RENT;
    void TAG_EXECUTE_PROPOSAL;

    const approveExpiry = expiryFor(BigInt(await rpc<number>("getSlot", [{ commitment: "confirmed" }])));
    const approveMsg = msigMessage(program, genesis, vault, TAG_APPROVE_PROPOSAL, 1, proposalId, approveExpiry, actionHash, true);
    const approveData = concat(u8(TAG_APPROVE_PROPOSAL), u8(1), u64(proposalId), u64(approveExpiry), mldsaSign(approveMsg, member1.secretKey));
    blockhash = b58decode((await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash);
    bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [vault, proposal],
      readonlyUnsigned: [msig, mprep1, program],
      blockhash,
      instructions: [{ program, accounts: [vault, msig, proposal, mprep1], data: approveData }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
    });
    signTx(bytes, feeSeed);
    await sendRaw(bytes, "shared_approve");

    const execData = executeProposalData(proposalId);
    blockhash = b58decode((await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash);
    bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [vault, dest, msig, proposal],
      readonlyUnsigned: [system, program],
      blockhash,
      instructions: [{ program, accounts: [vault, dest, system, msig, proposal, feePayer], data: execData }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
    });
    signTx(bytes, feeSeed);
    await sendRaw(bytes, "shared_execute");
    note("shared_2of3_complete", { dest: b58encode(dest), mprep2: b58encode(mprep2) });
  }

  const out = "/tmp/local-pure-mldsa-e2e.json";
  writeFileSync(out, JSON.stringify(report, null, 2));
  note("done", { report: out });
}

main().catch((err) => {
  console.error(err);
  writeFileSync("/tmp/local-pure-mldsa-e2e.json", JSON.stringify({ ...report, error: String(err) }, null, 2));
  process.exit(1);
});
