/**
 * Local-validator 2-of-3 shared vault E2E through client codecs + relayer.
 * Program id: 83f9vre57gMgqwA6dUEXuNKozrXgpSaX8jrku9vxBUa9 (not mainnet).
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { falconKeygen, falconSign } from "../packages/kit/src/falcon_ref.ts";
import {
  CANCEL_RECOVERY, FALCON_SIG, MSIG_RENT, PROP_RENT, START_RECOVERY, VAULT_RENT,
  TAG_ACCEPT_INVITE, TAG_APPROVE_PROPOSAL, TAG_CANCEL_PROPOSAL, TAG_CREATE_PROPOSAL,
  TAG_ENABLE_MULTISIG, TAG_EXECUTE_PROPOSAL,
  b58decode, b58encode, enableMultisigBody, executeProposalData, expiryFor,
  findMsigPda, findProposalPda, findVaultPda, initMessage, multisigInstruction, msigMessage,
  pendingHash, proposalActionHash, readMsigState, readNonce, readProposal, readRecoveryReady,
  setRecoveryAction, solTransferAction, stageInstruction, stageMessage, spendMessageV2,
} from "../packages/extension/src/shared/solana-vault.ts";
import { SYSTEM_PROGRAM } from "../packages/extension/src/shared/solana-net.ts";
import { compileV1, V1_COMPUTE_UNITS, V1_LOADED_DATA } from "../packages/extension/src/shared/solana-v1.ts";

const RPC = process.env.SOLANA_RPC_URL || "http://127.0.0.1:8899";
const RELAYER = process.env.RELAYER_URL || "http://127.0.0.1:8787";
const PROGRAM_ID = "83f9vre57gMgqwA6dUEXuNKozrXgpSaX8jrku9vxBUa9";
const program = b58decode(PROGRAM_ID);
const system = b58decode(SYSTEM_PROGRAM);

const report: Record<string, unknown> = { programId: PROGRAM_ID, cluster: "local-validator", steps: [] as unknown[] };

function falconSeed(index: number): Uint8Array {
  const seed = new Uint8Array(48);
  for (let i = 0; i < 48; i++) seed[i] = (i * 17 + index + 9) & 0xff;
  return seed;
}

function padFalcon(sig: Uint8Array): Uint8Array {
  if (sig[0] !== 0x39) throw new Error("bad falcon sig");
  const out = new Uint8Array(FALCON_SIG);
  out.set(sig);
  return out;
}

function edKey(seedByte: number) {
  const seed = new Uint8Array(32).fill(seedByte);
  return { seed, publicKey: ed25519.getPublicKey(seed), secretKey: seed };
}

function member(index: number, edSeed: number) {
  const ed = edKey(edSeed);
  const falcon = falconKeygen(falconSeed(index));
  return { index, ed, falcon, vault: findVaultPda(ed.publicKey, program).address };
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
  const info = await rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [b58encode(addr), { encoding: "base64" }]);
  if (!info.value?.data?.[0]) return null;
  return Uint8Array.from(Buffer.from(info.value.data[0], "base64"));
}

async function blockhash(): Promise<Uint8Array> {
  const latest = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  return b58decode(latest.value.blockhash);
}

async function genesis(): Promise<Uint8Array> {
  return b58decode(await rpc<string>("getGenesisHash", []));
}

async function slot(): Promise<bigint> {
  return BigInt(await rpc<number>("getSlot", [{ commitment: "confirmed" }]));
}

async function relay(bytes: Uint8Array, label: string): Promise<{ signature: string; cu: number | null }> {
  const info = await fetch(`${RELAYER}/v1/info`).then((r) => r.json()) as { feePayer: string; programId: string };
  if (info.programId !== PROGRAM_ID) throw new Error(`relayer program mismatch ${info.programId}`);
  const res = await fetch(`${RELAYER}/v1/relay`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ transaction: Buffer.from(bytes).toString("base64") }),
  });
  const body = await res.json() as { ok?: boolean; signature?: string; error?: string };
  if (!res.ok || !body.signature) {
    const sim = await rpc<{ value?: { err?: unknown; logs?: string[] } }>("simulateTransaction", [
      Buffer.from(bytes).toString("base64"),
      { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true },
    ]);
    console.error(JSON.stringify({ label, relayError: body.error || res.status, sim }, null, 2));
    throw new Error(`${label} relay failed: ${body.error || res.status}`);
  }
  // Wait for confirmation and read CU.
  let cu: number | null = null;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 200));
    const tx = await rpc<{ meta?: { computeUnitsConsumed?: number; err?: unknown } } | null>(
      "getTransaction",
      [body.signature, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" }],
    );
    if (tx?.meta) {
      if (tx.meta.err) throw new Error(`${label} landed with err ${JSON.stringify(tx.meta.err)}`);
      cu = tx.meta.computeUnitsConsumed ?? null;
      break;
    }
  }
  const step = { label, signature: body.signature, cu };
  (report.steps as unknown[]).push(step);
  console.log(JSON.stringify(step));
  return { signature: body.signature, cu };
}

function feePayerFromInfo(info: { feePayer: string }): Uint8Array {
  return b58decode(info.feePayer);
}

async function main() {
  const info = await fetch(`${RELAYER}/v1/info`).then((r) => r.json()) as { feePayer: string; programId: string };
  const feePayer = feePayerFromInfo(info);
  const clusterId = await genesis();
  report.genesis = b58encode(clusterId);

  // Distinct ed seeds each run so PDAs stay free on a reused local ledger.
  const seedBase = Number(process.env.E2E_SEED_BASE || String((Date.now() % 200) + 20));
  report.seedBase = seedBase;
  const owner = member(0, seedBase);
  const member1 = member(1, seedBase + 1);
  const member2 = member(2, seedBase + 2);
  const backup = member(3, seedBase + 3);
  const dest = edKey(seedBase + 80).publicKey;

  owner.vault = findVaultPda(owner.ed.publicKey, program).address;
  console.log("vault", b58encode(owner.vault));

  // --- create vault ---
  {
    const lamports = BigInt(VAULT_RENT);
    const msg = initMessage(program, owner.ed.publicKey, owner.falcon.publicKey, 0n, lamports);
    const edSig = ed25519.sign(msg, owner.ed.secretKey);
    const data = new Uint8Array(1 + 32 + 897 + 8 + 8 + 64);
    data[0] = 0;
    data.set(owner.ed.publicKey, 1);
    data.set(owner.falcon.publicKey, 33);
    new DataView(data.buffer).setBigUint64(33 + 897, 0n, true);
    new DataView(data.buffer).setBigUint64(33 + 897 + 8, lamports, true);
    data.set(edSig, 33 + 897 + 16);
    const bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [owner.vault],
      readonlyUnsigned: [system, program],
      blockhash: await blockhash(),
      instructions: [{ program, accounts: [feePayer, owner.vault, system], data }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    });
    await relay(bytes, "create-vault");
  }

  // Fund the vault above rent so later SOL transfers can succeed.
  {
    const { execFileSync } = await import("node:child_process");
    const out = execFileSync("solana", [
      "transfer", b58encode(owner.vault), "0.02",
      "--allow-unfunded-recipient",
      "--url", RPC,
      "--keypair", "/tmp/aether-devnet/deployer.json",
    ], { encoding: "utf8" });
    const signature = (out.match(/Signature: (\w+)/) || [])[1] || out.trim();
    (report.steps as unknown[]).push({ label: "fund-vault", signature, cu: null });
    console.log(JSON.stringify({ label: "fund-vault", signature, cu: null }));
  }

  // --- stage + arm recovery (before shared mode) ---
  {
    const msg = stageMessage(owner.vault, owner.ed.publicKey, backup.ed.publicKey, backup.falcon.publicKey);
    const edSig = ed25519.sign(msg, owner.ed.secretKey);
    const data = stageInstruction(backup.ed.publicKey, backup.falcon.publicKey, edSig);
    const bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [owner.vault],
      readonlyUnsigned: [program],
      blockhash: await blockhash(),
      instructions: [{ program, accounts: [owner.vault], data }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    });
    await relay(bytes, "stage-recovery");
  }
  {
    const action = setRecoveryAction(2n, pendingHash(backup.ed.publicKey, backup.falcon.publicKey));
    const nonce = readNonce((await accountData(owner.vault))!);
    const exp = expiryFor(await slot());
    const msg = spendMessageV2(program, clusterId, owner.vault, 1, nonce, exp, action);
    const edSig = ed25519.sign(msg, owner.ed.secretKey);
    const pq = padFalcon(falconSign(msg, owner.falcon.secretKey));
    const data = new Uint8Array(1 + 8 + 8 + 64 + FALCON_SIG + action.length);
    data[0] = 1;
    new DataView(data.buffer).setBigUint64(1, nonce, true);
    new DataView(data.buffer).setBigUint64(9, exp, true);
    data.set(edSig, 17);
    data.set(pq, 81);
    data.set(action, 81 + FALCON_SIG);
    const bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [owner.vault],
      readonlyUnsigned: [program],
      blockhash: await blockhash(),
      instructions: [{ program, accounts: [owner.vault], data }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    });
    await relay(bytes, "arm-recovery");
  }

  const msig = findMsigPda(owner.vault, program).address;

  // --- enable 2-of-3 ---
  {
    const invites = [
      { ed: member1.ed.publicKey, falconHash: pendingHash(member1.ed.publicKey, member1.falcon.publicKey) },
      { ed: member2.ed.publicKey, falconHash: pendingHash(member2.ed.publicKey, member2.falcon.publicKey) },
    ];
    const body = enableMultisigBody(2, invites);
    const nonce = readNonce((await accountData(owner.vault))!);
    const exp = expiryFor(await slot());
    const msg = msigMessage(program, clusterId, owner.vault, TAG_ENABLE_MULTISIG, 0, nonce, exp, body);
    const edSig = ed25519.sign(msg, owner.ed.secretKey);
    const pq = padFalcon(falconSign(msg, owner.falcon.secretKey));
    const data = multisigInstruction(TAG_ENABLE_MULTISIG, 0, nonce, exp, edSig, pq, body);
    const bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [owner.vault, msig],
      readonlyUnsigned: [system, program],
      blockhash: await blockhash(),
      instructions: [{ program, accounts: [owner.vault, msig, feePayer, system], data }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    });
    await relay(bytes, "enable-shared");
  }
  const { generation } = readMsigState((await accountData(msig))!);

  // --- accept invites ---
  for (const m of [member1, member2]) {
    const exp = expiryFor(await slot());
    const msg = msigMessage(program, clusterId, owner.vault, TAG_ACCEPT_INVITE, m.index, 0n, exp, m.falcon.publicKey);
    const edSig = ed25519.sign(msg, m.ed.secretKey);
    const pq = padFalcon(falconSign(msg, m.falcon.secretKey));
    const data = multisigInstruction(TAG_ACCEPT_INVITE, m.index, 0n, exp, edSig, pq, m.falcon.publicKey);
    const bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [owner.vault, msig],
      readonlyUnsigned: [program],
      blockhash: await blockhash(),
      instructions: [{ program, accounts: [owner.vault, msig], data }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    });
    await relay(bytes, `accept-member-${m.index}`);
  }

  // --- propose SOL transfer ---
  let transferProposalId = 0n;
  {
    // Dest is a fresh system account: transfer must cover rent-exempt minimum.
    const action = solTransferAction(dest, 1_000_000n);
    const msigRaw = (await accountData(msig))!;
    transferProposalId = readMsigState(msigRaw).nextProposal;
    const proposal = findProposalPda(owner.vault, generation, transferProposalId, program).address;
    const exp = expiryFor(await slot());
    const msg = msigMessage(program, clusterId, owner.vault, TAG_CREATE_PROPOSAL, 0, transferProposalId, exp, proposalActionHash(generation, action), true);
    const edSig = ed25519.sign(msg, owner.ed.secretKey);
    const pq = padFalcon(falconSign(msg, owner.falcon.secretKey));
    const data = multisigInstruction(TAG_CREATE_PROPOSAL, 0, transferProposalId, exp, edSig, pq, action);
    const bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [owner.vault, msig, proposal],
      readonlyUnsigned: [system, program],
      blockhash: await blockhash(),
      instructions: [{ program, accounts: [owner.vault, msig, proposal, feePayer, system], data }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    });
    await relay(bytes, "propose-sol-transfer");
  }

  // --- approve by member 1 ---
  {
    const proposal = findProposalPda(owner.vault, generation, transferProposalId, program).address;
    const prop = readProposal((await accountData(proposal))!);
    const body = proposalActionHash(generation, prop.action);
    const exp = expiryFor(await slot());
    const msg = msigMessage(program, clusterId, owner.vault, TAG_APPROVE_PROPOSAL, 1, transferProposalId, exp, body, true);
    const edSig = ed25519.sign(msg, member1.ed.secretKey);
    const pq = padFalcon(falconSign(msg, member1.falcon.secretKey));
    const data = multisigInstruction(TAG_APPROVE_PROPOSAL, 1, transferProposalId, exp, edSig, pq);
    const bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [owner.vault, msig, proposal],
      readonlyUnsigned: [program],
      blockhash: await blockhash(),
      instructions: [{ program, accounts: [owner.vault, msig, proposal], data }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    });
    await relay(bytes, "approve-transfer");
  }

  // --- execute transfer ---
  {
    const proposal = findProposalPda(owner.vault, generation, transferProposalId, program).address;
    const data = executeProposalData(transferProposalId);
    const bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [owner.vault, dest, msig, proposal],
      readonlyUnsigned: [system, program],
      blockhash: await blockhash(),
      instructions: [{ program, accounts: [owner.vault, dest, system, msig, proposal, feePayer], data }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    });
    await relay(bytes, "execute-transfer");
  }

  // --- propose then cancel ---
  let cancelProposalId = 0n;
  {
    const action = solTransferAction(dest, 500n);
    const msigRaw = (await accountData(msig))!;
    cancelProposalId = readMsigState(msigRaw).nextProposal;
    const proposal = findProposalPda(owner.vault, generation, cancelProposalId, program).address;
    const exp = expiryFor(await slot());
    const msg = msigMessage(program, clusterId, owner.vault, TAG_CREATE_PROPOSAL, 0, cancelProposalId, exp, proposalActionHash(generation, action), true);
    const edSig = ed25519.sign(msg, owner.ed.secretKey);
    const pq = padFalcon(falconSign(msg, owner.falcon.secretKey));
    const data = multisigInstruction(TAG_CREATE_PROPOSAL, 0, cancelProposalId, exp, edSig, pq, action);
    const bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [owner.vault, msig, proposal],
      readonlyUnsigned: [system, program],
      blockhash: await blockhash(),
      instructions: [{ program, accounts: [owner.vault, msig, proposal, feePayer, system], data }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    });
    await relay(bytes, "propose-for-cancel");
  }
  {
    const proposal = findProposalPda(owner.vault, generation, cancelProposalId, program).address;
    const prop = readProposal((await accountData(proposal))!);
    const body = proposalActionHash(generation, prop.action);
    const exp = expiryFor(await slot());
    const msg = msigMessage(program, clusterId, owner.vault, TAG_CANCEL_PROPOSAL, 0, cancelProposalId, exp, body, true);
    const edSig = ed25519.sign(msg, owner.ed.secretKey);
    const pq = padFalcon(falconSign(msg, owner.falcon.secretKey));
    const data = multisigInstruction(TAG_CANCEL_PROPOSAL, 0, cancelProposalId, exp, edSig, pq);
    const bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [owner.vault, msig, proposal],
      readonlyUnsigned: [program],
      blockhash: await blockhash(),
      instructions: [{ program, accounts: [owner.vault, msig, proposal, feePayer], data }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    });
    await relay(bytes, "cancel-proposal");
  }

  // --- start recovery with backup, then cancel via threshold proposal ---
  {
    const raw = (await accountData(owner.vault))!;
    const nonce = readNonce(raw);
    const exp = expiryFor(await slot());
    const action = START_RECOVERY;
    const msg = spendMessageV2(program, clusterId, owner.vault, 2, nonce, exp, action);
    const edSig = ed25519.sign(msg, backup.ed.secretKey);
    const pq = padFalcon(falconSign(msg, backup.falcon.secretKey));
    const data = new Uint8Array(1 + 8 + 8 + 64 + FALCON_SIG + action.length);
    data[0] = 2;
    new DataView(data.buffer).setBigUint64(1, nonce, true);
    new DataView(data.buffer).setBigUint64(9, exp, true);
    data.set(edSig, 17);
    data.set(pq, 81);
    data.set(action, 81 + FALCON_SIG);
    const bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [owner.vault],
      readonlyUnsigned: [program],
      blockhash: await blockhash(),
      instructions: [{ program, accounts: [owner.vault], data }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    });
    await relay(bytes, "start-recovery");
    const ready = readRecoveryReady((await accountData(owner.vault))!);
    report.recoveryReadySlot = ready.toString();
    if (ready === 0n) throw new Error("recovery ready not set");
  }

  let recoveryCancelId = 0n;
  {
    const action = CANCEL_RECOVERY;
    const msigRaw = (await accountData(msig))!;
    recoveryCancelId = readMsigState(msigRaw).nextProposal;
    const proposal = findProposalPda(owner.vault, generation, recoveryCancelId, program).address;
    const exp = expiryFor(await slot());
    const msg = msigMessage(program, clusterId, owner.vault, TAG_CREATE_PROPOSAL, 0, recoveryCancelId, exp, proposalActionHash(generation, action), true);
    const edSig = ed25519.sign(msg, owner.ed.secretKey);
    const pq = padFalcon(falconSign(msg, owner.falcon.secretKey));
    const data = multisigInstruction(TAG_CREATE_PROPOSAL, 0, recoveryCancelId, exp, edSig, pq, action);
    const bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [owner.vault, msig, proposal],
      readonlyUnsigned: [system, program],
      blockhash: await blockhash(),
      instructions: [{ program, accounts: [owner.vault, msig, proposal, feePayer, system], data }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    });
    await relay(bytes, "propose-recovery-cancel");
  }
  {
    const proposal = findProposalPda(owner.vault, generation, recoveryCancelId, program).address;
    const prop = readProposal((await accountData(proposal))!);
    const body = proposalActionHash(generation, prop.action);
    const exp = expiryFor(await slot());
    const msg = msigMessage(program, clusterId, owner.vault, TAG_APPROVE_PROPOSAL, 1, recoveryCancelId, exp, body, true);
    const edSig = ed25519.sign(msg, member1.ed.secretKey);
    const pq = padFalcon(falconSign(msg, member1.falcon.secretKey));
    const data = multisigInstruction(TAG_APPROVE_PROPOSAL, 1, recoveryCancelId, exp, edSig, pq);
    const bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [owner.vault, msig, proposal],
      readonlyUnsigned: [program],
      blockhash: await blockhash(),
      instructions: [{ program, accounts: [owner.vault, msig, proposal], data }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    });
    await relay(bytes, "approve-recovery-cancel");
  }
  {
    const proposal = findProposalPda(owner.vault, generation, recoveryCancelId, program).address;
    const data = executeProposalData(recoveryCancelId);
    const bytes = compileV1({
      signers: [feePayer],
      writableUnsigned: [owner.vault, msig, proposal],
      readonlyUnsigned: [program],
      blockhash: await blockhash(),
      instructions: [{ program, accounts: [owner.vault, msig, proposal, feePayer], data }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    });
    await relay(bytes, "execute-recovery-cancel");
    const ready = readRecoveryReady((await accountData(owner.vault))!);
    report.recoveryReadyAfterCancel = ready.toString();
    if (ready !== 0n) throw new Error("recovery cancel did not clear ready");
  }

  report.rents = { MSIG_RENT, PROP_RENT, VAULT_RENT };
  console.log("E2E_OK");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
