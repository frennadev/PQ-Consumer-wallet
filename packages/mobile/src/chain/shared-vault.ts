import {
  MODE_MULTISIG,
  PROP_ACTIVE,
  TAG_APPROVE_PROPOSAL,
  TAG_CANCEL_PROPOSAL,
  TAG_ENABLE_MULTISIG,
  approvalsNeeded,
  approvedMemberLabels,
  b58decode,
  b58encode,
  describeAction,
  enableMultisigBody,
  expiryFor,
  findMsigPda,
  findProposalPda,
  findVaultPda,
  multisigInstruction,
  msigMessage,
  pendingHash,
  proposalActionHash,
  proposalIsCurrent,
  readMode,
  readMsigMembers,
  readMsigState,
  readNonce,
  readProposal,
  readRecoveryReady,
} from "../../../extension/src/shared/solana-vault";
import { SOLANA_PROGRAM_ID, SYSTEM_PROGRAM } from "../../../extension/src/shared/solana-net";
import { compileV1, V1_COMPUTE_UNITS, V1_LOADED_DATA } from "../../../extension/src/shared/solana-v1";
import type { VaultKeys } from "../crypto/keys";
import { signVaultMessage } from "../crypto/keys";
import { vaultOverview } from "./overview";
import { buildHolderProof } from "./holder";
import { relayerInfo, relay } from "./relayer";
import { base64ToBytes, rpc } from "./rpc";
import type { Preview } from "./vault";

export interface SharedInviteInput {
  ed: string;
  falconHash: string;
}

export interface SharedProposalView {
  id: string;
  threshold: number;
  approvedBy: string[];
  lines: { label: string; value: string }[];
}

export interface SharedVaultSnapshot {
  shared: boolean;
  recoveryPending: boolean;
  recoveryReadySlot: string | null;
  proposals: SharedProposalView[];
}

function hexTo32(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  if (clean.length !== 64 || !/^[0-9a-f]+$/.test(clean)) throw new Error("Fingerprint must be 64 hex characters.");
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function accountBytes(address: Uint8Array): Promise<Uint8Array | null> {
  const info = await rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [b58encode(address), { encoding: "base64" }]);
  return info.value?.data?.[0] ? base64ToBytes(info.value.data[0]) : null;
}

async function compileMsigInstruction(
  keys: VaultKeys,
  args: { tag: number; signerIndex: number; id: bigint; body: Uint8Array; signedHash?: Uint8Array },
): Promise<Uint8Array> {
  const [genesis, slot] = await Promise.all([
    rpc<string>("getGenesisHash", []),
    rpc<number>("getSlot", [{ commitment: "confirmed" }]),
  ]);
  const expiry = expiryFor(BigInt(slot));
  const program = b58decode(SOLANA_PROGRAM_ID);
  const clusterId = b58decode(genesis);
  const message = msigMessage(program, clusterId, keys.vault, args.tag, args.signerIndex, args.id, expiry, args.signedHash ?? args.body, !!args.signedHash);
  const signed = signVaultMessage(keys, message);
  return multisigInstruction(args.tag, args.signerIndex, args.id, expiry, signed.edSig, signed.falcon, args.body);
}

export async function falconInviteFingerprint(keys: VaultKeys): Promise<string> {
  const hash = pendingHash(keys.edPublic, keys.falconPublic);
  return Buffer.from(hash).toString("hex");
}

export async function listSharedProposals(keys: VaultKeys): Promise<SharedVaultSnapshot> {
  const vault = findVaultPda(keys.edPublic).address;
  const vaultRaw = await accountBytes(vault);
  const ready = vaultRaw ? readRecoveryReady(vaultRaw) : 0n;
  const recovery = {
    recoveryPending: ready !== 0n,
    recoveryReadySlot: ready === 0n ? null : ready.toString(),
  };
  if (!vaultRaw || readMode(vaultRaw) !== MODE_MULTISIG) {
    return { shared: false, proposals: [], ...recovery };
  }
  const msig = findMsigPda(vault).address;
  const msigRaw = await accountBytes(msig);
  if (!msigRaw) return { shared: true, proposals: [], ...recovery };
  const members = readMsigMembers(msigRaw);
  const state = readMsigState(msigRaw);
  const proposals: SharedProposalView[] = [];
  for (let id = 0n; id < state.nextProposal; id++) {
    const addr = findProposalPda(vault, state.generation, id).address;
    const propRaw = await accountBytes(addr);
    if (!propRaw) continue;
    const view = readProposal(propRaw);
    if (view.status !== PROP_ACTIVE || !proposalIsCurrent(view, state)) continue;
    const threshold = approvalsNeeded(view, state);
    const approvedBy = approvedMemberLabels(view.approvalMask, members);
    proposals.push({
      id: id.toString(),
      threshold,
      approvedBy,
      lines: [
        { label: "Proposal", value: `#${id}` },
        { label: "Approvals", value: `${approvedBy.length} of ${threshold}` },
        { label: "Approved by", value: approvedBy.length ? approvedBy.join(", ") : "Nobody yet" },
        ...describeAction(view.action),
      ],
    });
  }
  return { shared: true, proposals, ...recovery };
}

export async function enableSharedVault(
  keys: VaultKeys,
  threshold: number,
  invites: SharedInviteInput[],
): Promise<{ preview: Preview; signature: string }> {
  const overview = await vaultOverview(keys.address);
  if (!overview.exists) throw new Error("Create the vault on chain first.");
  const vaultRaw = await accountBytes(keys.vault);
  if (!vaultRaw) throw new Error("Create the vault on chain first.");
  const nonce = readNonce(vaultRaw);
  const program = b58decode(SOLANA_PROGRAM_ID);
  const system = b58decode(SYSTEM_PROGRAM);
  const msig = findMsigPda(keys.vault).address;
  const body = enableMultisigBody(
    threshold,
    invites.map((row) => ({ ed: b58decode(row.ed), falconHash: hexTo32(row.falconHash) })),
  );
  const data = await compileMsigInstruction(keys, {
    tag: TAG_ENABLE_MULTISIG,
    signerIndex: 0,
    id: nonce,
    body,
  });
  const info = await relayerInfo();
  const blockhash = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const feePayer = b58decode(info.feePayer);
  const bytes = compileV1({
    signers: [feePayer],
    writableUnsigned: [keys.vault, msig],
    readonlyUnsigned: [system, program],
    blockhash: b58decode(blockhash.value.blockhash),
    instructions: [{ program, accounts: [keys.vault, msig, feePayer, system], data }],
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: V1_LOADED_DATA,
  });
  const signature = await relay(bytes, buildHolderProof(keys));
  return {
    preview: {
      lines: [
        { label: "Action", value: "Turn this vault into a shared vault" },
        { label: "Approvals needed", value: String(threshold) },
        { label: "Members invited", value: String(invites.length) },
      ],
      signatures: ["Ed25519", "Falcon-512"],
      feePayer: "Relayer submits this and may fund the shared vault account",
    },
    signature,
  };
}

export async function prepareSharedProposalStep(
  keys: VaultKeys,
  step: { kind: "approve" | "cancel"; proposalId: string },
): Promise<{ preview: Preview; signature: string }> {
  const proposalId = BigInt(step.proposalId);
  const vault = keys.vault;
  const msig = findMsigPda(vault).address;
  const msigRaw = await accountBytes(msig);
  if (!msigRaw) throw new Error("This vault is not shared.");
  const proposal = findProposalPda(vault, readMsigState(msigRaw).generation, proposalId).address;
  const propRaw = await accountBytes(proposal);
  if (!propRaw) throw new Error("Proposal not found.");
  const prop = readProposal(propRaw);
  const tag = step.kind === "approve" ? TAG_APPROVE_PROPOSAL : TAG_CANCEL_PROPOSAL;
  const program = b58decode(SOLANA_PROGRAM_ID);
  const data = await compileMsigInstruction(keys, {
    tag,
    signerIndex: 0,
    id: proposalId,
    body: new Uint8Array(),
    signedHash: proposalActionHash(prop.generation, prop.action),
  });
  const info = await relayerInfo();
  const blockhash = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const feePayer = b58decode(info.feePayer);
  const accounts = step.kind === "cancel"
    ? [vault, msig, proposal, feePayer]
    : [vault, msig, proposal];
  const bytes = compileV1({
    signers: [feePayer],
    writableUnsigned: accounts.filter((key) => key !== program),
    readonlyUnsigned: [program],
    blockhash: b58decode(blockhash.value.blockhash),
    instructions: [{ program, accounts, data }],
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: V1_LOADED_DATA,
  });
  const signature = await relay(bytes, buildHolderProof(keys));
  return {
    preview: {
      lines: [
        { label: "Action", value: step.kind === "approve" ? "Approve a proposal" : "Cancel a proposal" },
        { label: "Proposal", value: `#${step.proposalId}` },
      ],
      signatures: ["Ed25519", "Falcon-512"],
      feePayer: "Relayer submits this",
    },
    signature,
  };
}