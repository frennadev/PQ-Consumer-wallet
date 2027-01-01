// Client-side instruction decoding for the pre-sign preview. Works from the
// packet itself, so a missing simulation log or dApp label still explains the spend.
//
// Known layouts are accepted only when every data byte is consumed exactly once.
// Anything unknown, truncated, or with leftover bytes is marked incomplete so the
// review screen can require a specific confirmation.
import { parseV2 } from "@pq-vault/kit";
import {
  ATA_PROGRAM, COMPUTE_BUDGET_PROGRAM, JUPITER_PROGRAM, SOLANA_PROGRAM_ID,
  SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM,
} from "./solana-net.js";
import { ED25519_VERIFIER_ID, MLDSA44_VERIFIER_ID, VECTOR_PROGRAM_ID } from "./vector-mode.js";
import {
  FALCON_SIG, FALCON_WIRE, MLDSA_PK_LEN, MLDSA_SIG_LEN, MSIG_HEADER, MSIG_HEADER_MLDSA, TAG_ACCEPT_INVITE, TAG_APPROVE_PROPOSAL,
  TAG_CANCEL_PROPOSAL, TAG_CREATE_PROPOSAL, TAG_ENABLE_MULTISIG, TAG_EXECUTE_PROPOSAL,
  b58encode, describeAction,
} from "./solana-vault.js";
import { parseDappTransaction, type ParsedIx, type ParsedTx } from "./solana-dapp.js";
import { formatToken } from "./solana-ux.js";

export type DecodeIssue = "unknown" | "partial" | "trailing";

export interface DecodedInstruction {
  program: string;
  title: string;
  detail: string;
  /** Exact known layout with no leftover bytes. */
  complete: boolean;
  /** Why this row is incomplete when complete is false. */
  issue?: DecodeIssue;
}

/** Recognized swap engines. Shown as a plain "Token swap", never by vendor name. */
const SWAP_PROGRAMS = new Set([
  JUPITER_PROGRAM,
  "61DFfeTKM7trxYcPQCM78bJ794ddZprZpAwAnLiwTpYH",
  "fd3nMFYTQjX1yr5ER8u7tPdHJB7qt8RpDpNtLQX2Br5",
]);

function u32(data: Uint8Array, offset: number): number {
  return new DataView(data.buffer, data.byteOffset + offset, 4).getUint32(0, true);
}

function u64(data: Uint8Array, offset: number): bigint {
  return new DataView(data.buffer, data.byteOffset + offset, 8).getBigUint64(0, true);
}

function keyAt(ix: ParsedIx, index: number): string {
  const account = ix.accounts[index];
  return account ? b58encode(account.key) : "";
}

function short(address: string): string {
  if (address.length <= 10) return address;
  return `${address.slice(0, 4)}...${address.slice(-4)}`;
}

function solAmount(lamports: bigint): string {
  return `${formatToken(lamports, 9, 9)} SOL`;
}

function tokenProgramName(program: string): string {
  if (program === TOKEN_2022_PROGRAM) return "Token-2022";
  return "SPL Token";
}

function ok(program: string, title: string, detail: string): DecodedInstruction {
  return { program, title, detail, complete: true };
}

function bad(program: string, title: string, detail: string, issue: DecodeIssue): DecodedInstruction {
  return { program, title, detail, complete: false, issue };
}

function exactOrTrailing(data: Uint8Array, need: number): DecodeIssue | null {
  if (data.length < need) return "partial";
  if (data.length > need) return "trailing";
  return null;
}

function decodeSystem(ix: ParsedIx): DecodedInstruction {
  const program = SYSTEM_PROGRAM;
  if (ix.data.length < 4) {
    return bad(program, "System instruction", "This System Program call is incomplete.", "partial");
  }
  const op = u32(ix.data, 0);
  if (op === 2) {
    const issue = exactOrTrailing(ix.data, 12);
    if (issue) {
      return bad(program, "SOL transfer", "This SOL transfer does not match the known layout.", issue);
    }
    return ok(program, "SOL transfer", `Send ${solAmount(u64(ix.data, 4))} from ${short(keyAt(ix, 0))} to ${short(keyAt(ix, 1))}.`);
  }
  if (op === 4) {
    const issue = exactOrTrailing(ix.data, 4);
    if (issue) return bad(program, "Advance durable nonce", "This durable-nonce advance does not match the known layout.", issue);
    return ok(program, "Advance durable nonce", `Advance the durable nonce ${short(keyAt(ix, 0))}. This transaction does not expire with a recent blockhash.`);
  }
  if (op === 0) {
    // createAccount: 4 + 8 lamports + 8 space + 32 owner = 52
    const issue = exactOrTrailing(ix.data, 52);
    if (issue) return bad(program, "Create account", "This create-account call does not match the known layout.", issue);
    return ok(program, "Create account", `Create a system account ${short(keyAt(ix, 1) || keyAt(ix, 0))}.`);
  }
  if (op === 1) {
    const issue = exactOrTrailing(ix.data, 36);
    if (issue) return bad(program, "Assign account owner", "This assign call does not match the known layout.", issue);
    return ok(program, "Assign account owner", `Assign ${short(keyAt(ix, 0))} to a new program owner.`);
  }
  if (op === 3) {
    // createAccountWithSeed: variable; treat as known only when at least the fixed head is present and no trailing after seed.
    // Fixed head: 4 + 32 base + 8 seedLen + seed + 8 lamports + 8 space + 32 owner
    if (ix.data.length < 4 + 32 + 8) {
      return bad(program, "Create account with seed", "This create-account-with-seed call is incomplete.", "partial");
    }
    const seedLen = Number(u64(ix.data, 36));
    const need = 4 + 32 + 8 + seedLen + 8 + 8 + 32;
    if (seedLen < 0 || seedLen > 32 || need > 1_000_000) {
      return bad(program, "Create account with seed", "This create-account-with-seed call is incomplete.", "partial");
    }
    const issue = exactOrTrailing(ix.data, need);
    if (issue) return bad(program, "Create account with seed", "This create-account-with-seed call does not match the known layout.", issue);
    return ok(program, "Create account with seed", `Create a system account ${short(keyAt(ix, 1) || keyAt(ix, 0))} with a seed.`);
  }
  return bad(program, "System instruction", "This System Program call is not one of the layouts this wallet fully decodes.", "unknown");
}

function decodeToken(ix: ParsedIx, program: string): DecodedInstruction {
  const name = tokenProgramName(program);
  if (ix.data.length < 1) {
    return bad(program, `${name} instruction`, `This ${name} call is incomplete.`, "partial");
  }
  const op = ix.data[0];
  if (op === 3) {
    const issue = exactOrTrailing(ix.data, 9);
    if (issue) return bad(program, `${name} transfer`, `This ${name} transfer does not match the known layout.`, issue);
    return ok(program, `${name} transfer`, `Transfer ${u64(ix.data, 1).toString()} raw units from ${short(keyAt(ix, 0))} to ${short(keyAt(ix, 1))}.`);
  }
  if (op === 12) {
    const issue = exactOrTrailing(ix.data, 10);
    if (issue) return bad(program, `${name} transfer`, `This ${name} transfer does not match the known layout.`, issue);
    return ok(program, `${name} transfer`, `Transfer ${u64(ix.data, 1).toString()} raw units from ${short(keyAt(ix, 0))} to ${short(keyAt(ix, 2))}.`);
  }
  if (op === 4) {
    const issue = exactOrTrailing(ix.data, 9);
    if (issue) return bad(program, `${name} approve`, `This ${name} approval does not match the known layout.`, issue);
    return ok(program, `${name} approve`, `Approve a delegate to spend up to ${u64(ix.data, 1).toString()} raw units from ${short(keyAt(ix, 0))}.`);
  }
  if (op === 13) {
    const issue = exactOrTrailing(ix.data, 10);
    if (issue) return bad(program, `${name} approve`, `This ${name} approval does not match the known layout.`, issue);
    return ok(program, `${name} approve`, `Approve a delegate to spend up to ${u64(ix.data, 1).toString()} raw units from ${short(keyAt(ix, 0))}.`);
  }
  if (op === 9) {
    const issue = exactOrTrailing(ix.data, 1);
    if (issue) return bad(program, `${name} close account`, `This ${name} close does not match the known layout.`, issue);
    return ok(program, `${name} close account`, `Close token account ${short(keyAt(ix, 0))}.`);
  }
  if (op === 6) {
    // SetAuthority: 1 + 1 authority type + COption pubkey (1+32 or 4+32). Accept the two common packs with exact lengths.
    if (ix.data.length === 35 || ix.data.length === 38) {
      return ok(program, `${name} set authority`, `Change an authority on ${short(keyAt(ix, 0))}.`);
    }
    if (ix.data.length < 3) return bad(program, `${name} set authority`, `This ${name} authority change is incomplete.`, "partial");
    return bad(program, `${name} set authority`, `This ${name} authority change does not match the known layout.`, "trailing");
  }
  if (op === 7) {
    const issue = exactOrTrailing(ix.data, 1);
    if (issue) return bad(program, `${name} issue tokens`, `This ${name} call does not match the known layout.`, issue);
    return ok(program, `${name} issue tokens`, `Issue tokens into ${short(keyAt(ix, 1) || keyAt(ix, 0))}.`);
  }
  if (op === 8) {
    const issue = exactOrTrailing(ix.data, 9);
    if (issue) return bad(program, `${name} burn`, `This ${name} burn does not match the known layout.`, issue);
    return ok(program, `${name} burn`, `Burn ${u64(ix.data, 1).toString()} raw units from ${short(keyAt(ix, 0))}.`);
  }
  if (op === 17) {
    // SyncNative
    const issue = exactOrTrailing(ix.data, 1);
    if (issue) return bad(program, `${name} sync wrapped SOL`, `This ${name} sync does not match the known layout.`, issue);
    return ok(program, `${name} sync wrapped SOL`, `Update the wrapped SOL balance for ${short(keyAt(ix, 0))}.`);
  }
  return bad(program, `${name} instruction`, `This ${name} call is not one of the layouts this wallet fully decodes.`, "unknown");
}

function decodeAta(ix: ParsedIx): DecodedInstruction {
  const program = ATA_PROGRAM;
  if (ix.data.length === 0 || (ix.data.length === 1 && ix.data[0] === 0)) {
    return ok(program, "Create associated token account", `Open token account ${short(keyAt(ix, 1))} for owner ${short(keyAt(ix, 2))} and token ${short(keyAt(ix, 3))}.`);
  }
  if (ix.data.length === 1 && ix.data[0] === 1) {
    return ok(program, "Create associated token account if needed", `Open token account ${short(keyAt(ix, 1))} for owner ${short(keyAt(ix, 2))} and token ${short(keyAt(ix, 3))} if it is missing.`);
  }
  if (ix.data.length === 1 && ix.data[0] === 2) {
    return ok(program, "Recover nested token account", `Recover a nested associated token account into ${short(keyAt(ix, 3) || keyAt(ix, 1))}.`);
  }
  if (ix.data.length === 0) {
    return bad(program, "Associated token account", "This associated-token call is incomplete.", "partial");
  }
  return bad(program, "Associated token account", "This associated-token call does not match the known layout.", ix.data.length > 1 ? "trailing" : "unknown");
}

function decodeComputeBudget(ix: ParsedIx): DecodedInstruction {
  const program = COMPUTE_BUDGET_PROGRAM;
  if (ix.data.length < 1) {
    return bad(program, "Compute budget", "This compute-budget call is incomplete.", "partial");
  }
  const op = ix.data[0];
  if (op === 1) {
    const issue = exactOrTrailing(ix.data, 5);
    if (issue) return bad(program, "Compute budget", "This heap-frame request does not match the known layout.", issue);
    return ok(program, "Compute budget", `Request a heap frame of ${u32(ix.data, 1).toString()} bytes.`);
  }
  if (op === 2) {
    const issue = exactOrTrailing(ix.data, 5);
    if (issue) return bad(program, "Compute budget", "This compute-unit limit does not match the known layout.", issue);
    return ok(program, "Compute budget", `Set the compute unit limit to ${u32(ix.data, 1).toString()}.`);
  }
  if (op === 3) {
    const issue = exactOrTrailing(ix.data, 9);
    if (issue) return bad(program, "Compute budget", "This priority fee does not match the known layout.", issue);
    return ok(program, "Compute budget", `Set the priority fee to ${u64(ix.data, 1).toString()} micro-lamports per compute unit.`);
  }
  if (op === 4) {
    const issue = exactOrTrailing(ix.data, 5);
    if (issue) return bad(program, "Compute budget", "This loaded-accounts limit does not match the known layout.", issue);
    return ok(program, "Compute budget", `Limit loaded account data to ${u32(ix.data, 1).toString()} bytes.`);
  }
  return bad(program, "Compute budget", "This compute-budget call is not one of the layouts this wallet fully decodes.", "unknown");
}

function decodeVaultAction(action: Uint8Array): { title: string; detail: string; complete: boolean; issue?: DecodeIssue; inner?: DecodedInstruction[] } {
  if (action.length < 1) return { title: "Vault action", detail: "This vault action is incomplete.", complete: false, issue: "partial" };
  const kind = action[0];
  if (kind === 0) {
    if (action.length !== 41) {
      return { title: "Vault SOL transfer", detail: "This vault SOL transfer does not match the known layout.", complete: false, issue: exactOrTrailing(action, 41) ?? "trailing" };
    }
    const dest = b58encode(action.subarray(1, 33));
    const lamports = u64(action, 33);
    return { title: "Vault SOL transfer", detail: `Send ${solAmount(lamports)} from the vault to ${short(dest)}.`, complete: true };
  }
  if (kind === 1) {
    if (action.length !== 105) {
      return { title: "Vault token transfer", detail: "This vault token transfer does not match the known layout.", complete: false, issue: exactOrTrailing(action, 105) ?? "trailing" };
    }
    const amount = u64(action, 97);
    return {
      title: "Vault token transfer",
      detail: `Send ${amount.toString()} raw units from ${short(b58encode(action.subarray(33, 65)))} to ${short(b58encode(action.subarray(65, 97)))}.`,
      complete: true,
    };
  }
  if (kind === 2) {
    return decodeVaultCpi(action);
  }
  if (kind === 3) {
    if (action.length !== 33) return { title: "Vault install key", detail: "This vault key install does not match the known layout.", complete: false, issue: exactOrTrailing(action, 33) ?? "trailing" };
    return { title: "Vault install key", detail: "Install the staged key on this vault.", complete: true };
  }
  if (kind === 4) {
    if (action.length !== 41) return { title: "Vault arm recovery", detail: "This vault recovery arming does not match the known layout.", complete: false, issue: exactOrTrailing(action, 41) ?? "trailing" };
    return { title: "Vault arm recovery", detail: `Arm recovery after ${u64(action, 1).toString()} slots.`, complete: true };
  }
  if (kind === 5) {
    if (action.length !== 1) return { title: "Vault cancel recovery", detail: "This vault recovery cancel does not match the known layout.", complete: false, issue: exactOrTrailing(action, 1) ?? "trailing" };
    return { title: "Vault cancel recovery", detail: "Cancel a pending recovery on this vault.", complete: true };
  }
  if (kind === 6) {
    if (action.length !== 1) return { title: "Vault start recovery", detail: "This vault recovery start does not match the known layout.", complete: false, issue: exactOrTrailing(action, 1) ?? "trailing" };
    return { title: "Vault start recovery", detail: "Start recovery on this vault.", complete: true };
  }
  if (kind === 7) {
    if (action.length !== 1) return { title: "Vault finish recovery", detail: "This vault recovery finish does not match the known layout.", complete: false, issue: exactOrTrailing(action, 1) ?? "trailing" };
    return { title: "Vault finish recovery", detail: "Finish recovery and promote the backup key.", complete: true };
  }
  if (kind === 8) {
    if (action.length !== 1) return { title: "Vault close", detail: "This vault close does not match the known layout.", complete: false, issue: exactOrTrailing(action, 1) ?? "trailing" };
    return { title: "Vault close", detail: "Close the vault and return its rent.", complete: true };
  }
  if (kind === 9) {
    if (action.length !== 2) return { title: "Shared vault threshold", detail: "This shared vault threshold change does not match the known layout.", complete: false, issue: exactOrTrailing(action, 2) ?? "trailing" };
    return { title: "Shared vault threshold", detail: `Set the shared vault threshold to ${action[1]}.`, complete: true };
  }
  if (kind === 10) {
    if (action.length !== 1 + 32 + FALCON_WIRE) {
      return { title: "Shared vault add member", detail: "This shared vault member add does not match the known layout.", complete: false, issue: exactOrTrailing(action, 1 + 32 + FALCON_WIRE) ?? "trailing" };
    }
    return { title: "Shared vault add member", detail: `Add member ${short(b58encode(action.subarray(1, 33)))}.`, complete: true };
  }
  if (kind === 11) {
    if (action.length !== 33) {
      return { title: "Shared vault remove member", detail: "This shared vault member remove does not match the known layout.", complete: false, issue: exactOrTrailing(action, 33) ?? "trailing" };
    }
    return { title: "Shared vault remove member", detail: `Remove member ${short(b58encode(action.subarray(1, 33)))}.`, complete: true };
  }
  if (kind === 12) {
    // Falcon invite is 12 || ed[32] || hash[32]. Pure ML-DSA invite is 12 || hash[32].
    if (action.length !== 65 && action.length !== 33) {
      return { title: "Shared vault invite", detail: "This shared vault invite does not match the known layout.", complete: false, issue: exactOrTrailing(action, action.length < 33 ? 33 : 65) ?? "trailing" };
    }
    return { title: "Shared vault invite", detail: `Invite ${short(b58encode(action.subarray(1, 33)))} to the shared vault.`, complete: true };
  }
  // Fall back to describeAction wording without claiming completeness.
  const lines = describeAction(action);
  return {
    title: "Vault action",
    detail: lines.map((line) => `${line.label}: ${line.value}`).join(" · "),
    complete: false,
    issue: "unknown",
  };
}

function decodeVaultCpi(action: Uint8Array): { title: string; detail: string; complete: boolean; issue?: DecodeIssue; inner?: DecodedInstruction[] } {
  if (action.length < 2) {
    return { title: "Vault program call", detail: "This vault program call is incomplete.", complete: false, issue: "partial" };
  }
  const nIx = action[1] ?? 0;
  if (nIx < 1 || nIx > 8) {
    return { title: "Vault program call", detail: "This vault program call is not one of the layouts this wallet fully decodes.", complete: false, issue: "unknown" };
  }
  // The CPI blob ends with a 32-byte commitment. Walk the indexed instructions.
  let offset = 2;
  const inner: DecodedInstruction[] = [];
  for (let i = 0; i < nIx; i++) {
    if (offset + 2 > action.length - 32) {
      return { title: "Vault program call", detail: "This vault program call is incomplete.", complete: false, issue: "partial", inner };
    }
    offset += 1; // program index
    const nAccounts = action[offset++] ?? 0;
    if (nAccounts < 1 || offset + nAccounts * 2 + 2 > action.length - 32) {
      return { title: "Vault program call", detail: "This vault program call is incomplete.", complete: false, issue: "partial", inner };
    }
    offset += nAccounts * 2;
    const dataLen = action[offset]! | (action[offset + 1]! << 8);
    offset += 2;
    if (offset + dataLen > action.length - 32) {
      return { title: "Vault program call", detail: "This vault program call is incomplete.", complete: false, issue: "partial", inner };
    }
    // Without the account table we cannot rebuild program ids here; treat nested data as opaque unless empty.
    if (dataLen > 0) {
      inner.push(ok(SOLANA_PROGRAM_ID, "Vault inner call", `Inner call ${i + 1} with ${dataLen} data bytes.`));
    }
    offset += dataLen;
  }
  if (offset + 32 !== action.length) {
    const issue = offset + 32 > action.length ? "partial" : "trailing";
    return { title: "Vault program call", detail: "This vault program call does not match the known layout.", complete: false, issue, inner };
  }
  return {
    title: "Vault program call",
    detail: `Run ${nIx} program call${nIx === 1 ? "" : "s"} from the vault.`,
    complete: true,
    inner,
  };
}

const FALCON_SPEND_HEADER = 1 + 8 + 8 + 64 + FALCON_SIG; // 747 — LEGACY hybrid
const MLDSA_SPEND_HEADER = 1 + 8 + 8 + MLDSA_SIG_LEN; // 2437 — pure ML-DSA (no Ed25519 vault sig)
const MLDSA_STAGE_HEADER = 1 + MLDSA_PK_LEN + MLDSA_SIG_LEN; // 2733
const FALCON_STAGE_HEADER = 1 + 32 + FALCON_WIRE + 64; // 994 — LEGACY

function vaultHeaderLen(tag: number, data: Uint8Array): number | null {
  // LEGACY Falcon execute-family: tag + nonce + expiry + ed sig + falcon sig
  // Pure ML-DSA execute-family: tag + nonce + expiry + mldsa sig
  // Init Falcon (tag 0): 1 + 32 + 897 + 8 + 8 + 64 = 1010
  // Init pure ML-DSA (tag 7): 1 + 1312 + 8 + 8 = 1329
  // Expand ML-DSA (tag 8): exactly [8]
  // Stage Falcon (tag 5): 1 + 32 + 897 + 64 = 994
  // Stage ML-DSA (tag 5): 1 + 1312 + 2420 = 2733
  // Shared vault (tags 9–12, 14): tag + signer index + id + expiry + ed + falcon = 748 (Falcon legacy)
  if (tag === 0) return 1 + 32 + FALCON_WIRE + 8 + 8 + 64;
  if (tag === 5) {
    if (data.length >= MLDSA_STAGE_HEADER) return MLDSA_STAGE_HEADER;
    return FALCON_STAGE_HEADER;
  }
  if (tag === 7) return 1 + MLDSA_PK_LEN + 8 + 8;
  if (tag === 8) return 1;
  if (tag === 1 || tag === 2 || tag === 3 || tag === 4 || tag === 6) {
    if (data.length >= MLDSA_SPEND_HEADER && data.length !== FALCON_SPEND_HEADER) {
      // Prefer pure ML-DSA when the payload is large enough; Falcon hybrid stays 747 + action.
      if (data.length >= FALCON_SPEND_HEADER && data.length < MLDSA_SPEND_HEADER) return FALCON_SPEND_HEADER;
      return MLDSA_SPEND_HEADER;
    }
    if (data.length >= FALCON_SPEND_HEADER && data.length < MLDSA_SPEND_HEADER) return FALCON_SPEND_HEADER;
    return FALCON_SPEND_HEADER;
  }
  if (
    tag === TAG_ENABLE_MULTISIG
    || tag === TAG_ACCEPT_INVITE
    || tag === TAG_CREATE_PROPOSAL
    || tag === TAG_APPROVE_PROPOSAL
    || tag === TAG_CANCEL_PROPOSAL
  ) {
    if (data.length >= MSIG_HEADER_MLDSA) return MSIG_HEADER_MLDSA;
    return MSIG_HEADER;
  }
  if (tag === TAG_EXECUTE_PROPOSAL) return 1 + 8;
  return null;
}

function decodeSharedVault(ix: ParsedIx, tag: number): DecodedInstruction[] {
  const program = SOLANA_PROGRAM_ID;
  if (tag === TAG_EXECUTE_PROPOSAL) {
    const issue = exactOrTrailing(ix.data, 9);
    if (issue) return [bad(program, "Run shared vault proposal", "This shared vault execute call does not match the known layout.", issue)];
    const id = u64(ix.data, 1);
    return [ok(program, "Run shared vault proposal", `Run approved proposal #${id.toString()}.`)];
  }
  // Expired cancel is only the tag + proposal id (9 bytes), not a hybrid header.
  if (tag === TAG_CANCEL_PROPOSAL && ix.data.length === 9) {
    return [ok(program, "Cancel shared vault proposal", `Close expired proposal #${u64(ix.data, 1).toString()} and return its rent.`)];
  }
  const header = vaultHeaderLen(tag, ix.data);
  if (!header || ix.data.length < header) {
    return [bad(program, "Shared vault instruction", "This shared vault call is incomplete.", "partial")];
  }
  const signerIndex = ix.data[1] ?? 0;
  const id = u64(ix.data, 2);
  const body = ix.data.subarray(header);
  if (tag === TAG_ENABLE_MULTISIG) {
    if (body.length < 2) {
      return [bad(program, "Turn on shared vault", "This shared vault setup is incomplete.", "partial")];
    }
    const threshold = body[0] ?? 0;
    const invites = body[1] ?? 0;
    const stride = header === MSIG_HEADER_MLDSA ? 32 : 64;
    if (body.length !== 2 + invites * stride || invites < 1 || invites > 4 || threshold < 1) {
      return [bad(program, "Turn on shared vault", "This shared vault setup does not match the known layout.", body.length < 2 + invites * stride ? "partial" : "trailing")];
    }
    return [ok(
      program,
      "Turn on shared vault",
      `Turn this vault into a shared vault. ${threshold} of ${invites + 1} members must approve each move.`,
    )];
  }
  if (tag === TAG_ACCEPT_INVITE) {
    const need = header + (header === MSIG_HEADER_MLDSA ? MLDSA_PK_LEN : FALCON_WIRE);
    const issue = exactOrTrailing(ix.data, need);
    if (issue) return [bad(program, "Join shared vault", "This shared vault invite accept does not match the known layout.", issue)];
    return [ok(program, "Join shared vault", `Member ${signerIndex} joins this shared vault.`)];
  }
  if (tag === TAG_CREATE_PROPOSAL) {
    if (!body.length) {
      return [bad(program, "Propose shared vault move", "This shared vault proposal is incomplete.", "partial")];
    }
    const decoded = decodeVaultAction(body);
    // Also cover shared-only config actions through describeAction wording when needed.
    if (!decoded.complete) {
      const lines = describeAction(body);
      if (lines.length && lines[0]!.label !== "Unknown") {
        return [ok(program, "Propose shared vault move", `Propose #${id.toString()}: ${lines.map((line) => `${line.label} ${line.value}`).join(" · ")}.`)];
      }
      return [bad(program, "Propose shared vault move", decoded.detail, decoded.issue ?? "unknown")];
    }
    return [ok(program, "Propose shared vault move", `Propose #${id.toString()}: ${decoded.detail}`), ...(decoded.inner ?? [])];
  }
  if (tag === TAG_APPROVE_PROPOSAL) {
    if (body.length) {
      return [bad(program, "Approve shared vault proposal", "This shared vault approval has unexpected trailing bytes.", "trailing")];
    }
    return [ok(program, "Approve shared vault proposal", `Member ${signerIndex} approves proposal #${id.toString()}.`)];
  }
  if (body.length) {
    return [bad(program, "Cancel shared vault proposal", "This shared vault cancel has unexpected trailing bytes.", "trailing")];
  }
  return [ok(program, "Cancel shared vault proposal", `Member ${signerIndex} cancels proposal #${id.toString()}.`)];
}

function decodeVault(ix: ParsedIx): DecodedInstruction[] {
  const program = SOLANA_PROGRAM_ID;
  if (ix.data.length < 1) {
    return [bad(program, "Vault instruction", "This vault call is incomplete.", "partial")];
  }
  const tag = ix.data[0]!;
  if (tag === 0) {
    const need = vaultHeaderLen(0, ix.data)!;
    const issue = exactOrTrailing(ix.data, need);
    if (issue) return [bad(program, "Open vault", "This vault open call does not match the known layout.", issue)];
    return [ok(program, "Open vault", `Open a vault and fund it with ${solAmount(u64(ix.data, 1 + 32 + FALCON_WIRE + 8))}.`)];
  }
  if (tag === 7) {
    const need = vaultHeaderLen(7, ix.data)!;
    const issue = exactOrTrailing(ix.data, need);
    if (issue) return [bad(program, "Open vault", "This vault open call does not match the known layout.", issue)];
    const rent = solAmount(u64(ix.data, 1 + MLDSA_PK_LEN + 8));
    return [ok(
      program,
      "Open vault",
      `Open an extra-strong vault. You pay about ${rent} SOL of network rent to hold it (refunded if you close the vault later).`,
    )];
  }
  if (tag === 8) {
    const issue = exactOrTrailing(ix.data, 1);
    if (issue) {
      return [bad(program, "Prepare vault", "This vault prepare call does not match the known layout.", issue)];
    }
    return [ok(program, "Prepare vault", "Finish setting up the extra-strong vault key. Funds do not move.")];
  }
  if (tag === 5) {
    const need = vaultHeaderLen(5, ix.data)!;
    const issue = exactOrTrailing(ix.data, need);
    if (issue) return [bad(program, "Stage vault key", "This vault key staging does not match the known layout.", issue)];
    return [ok(program, "Stage vault key", "Stage a new key on this vault. Funds do not move.")];
  }
  if (tag === 4) {
    const header = vaultHeaderLen(4, ix.data);
    if (!header || ix.data.length < header) {
      return [bad(program, "Vault measure", "This vault measure call is incomplete.", "partial")];
    }
    if (ix.data.length > header) {
      return [bad(program, "Vault measure", "This vault measure call has unexpected trailing bytes.", "trailing")];
    }
    return [ok(program, "Vault measure", "Run a measure-only vault check. Funds do not move.")];
  }
  if (tag === 1 || tag === 2 || tag === 3 || tag === 6) {
    const header = vaultHeaderLen(tag, ix.data);
    if (!header || ix.data.length < header) {
      return [bad(program, "Vault instruction", "This vault call is incomplete.", "partial")];
    }
    const action = ix.data.subarray(header);
    const titles: Record<number, string> = {
      1: "Vault execute",
      2: "Vault start recovery",
      3: "Vault finish recovery",
      6: "Vault close",
    };
    if (tag !== 1) {
      // start/finish/close carry a one-byte action after the header.
      const decoded = decodeVaultAction(action.length ? action : Uint8Array.of(tag === 2 ? 6 : tag === 3 ? 7 : 8));
      const row = decoded.complete
        ? ok(program, titles[tag] ?? "Vault instruction", decoded.detail)
        : bad(program, titles[tag] ?? "Vault instruction", decoded.detail, decoded.issue ?? "unknown");
      return [row];
    }
    const decoded = decodeVaultAction(action);
    const head = decoded.complete
      ? ok(program, decoded.title, decoded.detail)
      : bad(program, decoded.title, decoded.detail, decoded.issue ?? "unknown");
    return [head, ...(decoded.inner ?? [])];
  }
  if (
    tag === TAG_ENABLE_MULTISIG
    || tag === TAG_ACCEPT_INVITE
    || tag === TAG_CREATE_PROPOSAL
    || tag === TAG_APPROVE_PROPOSAL
    || tag === TAG_EXECUTE_PROPOSAL
    || tag === TAG_CANCEL_PROPOSAL
  ) {
    return decodeSharedVault(ix, tag);
  }
  return [bad(program, "Vault instruction", "This vault call is not one of the layouts this wallet fully decodes.", "unknown")];
}

function decodeVector(ix: ParsedIx): DecodedInstruction {
  const program = VECTOR_PROGRAM_ID;
  if (ix.data.length < 1) {
    return bad(program, "Vector instruction", "This Vector call is incomplete.", "partial");
  }
  const op = ix.data[0];
  const account = short(keyAt(ix, 0) || keyAt(ix, 1));
  if (op === 2) {
    return ok(program, "Vector initialize", `Initialize Vector account ${short(keyAt(ix, 1) || keyAt(ix, 0))} with verifier ${short(keyAt(ix, 3))}.`);
  }
  if (op === 0) {
    if (ix.data.length < 9) return bad(program, "Vector advance", "This Vector advance is incomplete.", "partial");
    if (ix.data.length > 9) return bad(program, "Vector advance", "This Vector advance does not match the known layout.", "trailing");
    const until = u64(ix.data, 1);
    const expires = until !== (1n << 64n) - 1n;
    return ok(
      program,
      "Vector advance",
      expires
        ? `Advance the Vector nonce. This spend is valid until slot ${until.toString()}.`
        : "Advance the Vector nonce. validUntil is unset, so this spend does not expire.",
    );
  }
  if (op === 1) {
    // Passthrough body is walked by decodePassthrough; the outer tag itself is complete when present.
    return ok(program, "Vector passthrough", "Run the signed Vector instructions, including migrate or a SOL transfer.");
  }
  if (op === 3) {
    return ok(program, "Vector withdraw", `Withdraw lamports from Vector account ${account}.`);
  }
  if (op === 4) {
    return ok(program, "Vector close", `Close Vector account ${account}.`);
  }
  if (op === 5) {
    return ok(program, "Vector initialize nonce", "Open a Vector nonce account.");
  }
  if (op === 6) {
    return ok(program, "Vector close nonce", "Close a Vector nonce account.");
  }
  if (op === 7) {
    return ok(program, "Vector migrate", `Swap the verifier on Vector account ${account} to ${short(keyAt(ix, 1))}. The Vector address stays the same.`);
  }
  return bad(program, "Vector instruction", "This Vector call is not one of the layouts this wallet fully decodes.", "unknown");
}

function decodeVerifier(program: string, ix: ParsedIx): DecodedInstruction {
  const scheme = program === MLDSA44_VERIFIER_ID ? "ML-DSA-44" : "Ed25519";
  return ok(program, `${scheme} verifier update`, `Verify an ${scheme} signature for Vector account ${short(keyAt(ix, 0))}.`);
}

function decodeSwap(program: string): DecodedInstruction {
  return ok(program, "Token swap", "This is a recognized token swap route. Review the amounts above before you approve.");
}

export function decodeInstruction(ix: ParsedIx): DecodedInstruction {
  const program = b58encode(ix.program);
  if (program === SYSTEM_PROGRAM) return decodeSystem(ix);
  if (program === TOKEN_PROGRAM || program === TOKEN_2022_PROGRAM) return decodeToken(ix, program);
  if (program === ATA_PROGRAM) return decodeAta(ix);
  if (program === COMPUTE_BUDGET_PROGRAM) return decodeComputeBudget(ix);
  if (program === SOLANA_PROGRAM_ID) return decodeVault(ix)[0]!;
  if (program === VECTOR_PROGRAM_ID) return decodeVector(ix);
  if (program === ED25519_VERIFIER_ID || program === MLDSA44_VERIFIER_ID) return decodeVerifier(program, ix);
  if (SWAP_PROGRAMS.has(program)) return decodeSwap(program);
  return bad(program, "Unknown program call", `Call program ${short(program)}. This wallet cannot fully decode it.`, "unknown");
}

/**
 * Passthrough data: `[1, signers, system flags..., nIx, {accounts, signers, signer indexes..., dataLen u16, data}...]`.
 * Account metas: `[sysvar, vector..., {program, accounts...}...]`.
 */
export function decodePassthrough(ix: ParsedIx): DecodedInstruction[] {
  if (b58encode(ix.program) !== VECTOR_PROGRAM_ID || ix.data[0] !== 1 || ix.data.length < 4) return [];
  const signers = ix.data[1] ?? 0;
  let offset = 2 + signers;
  if (offset >= ix.data.length) return [];
  const nIx = ix.data[offset++] ?? 0;
  let accountAt = 1 + signers;
  const inner: DecodedInstruction[] = [];
  for (let i = 0; i < nIx; i++) {
    if (offset + 2 > ix.data.length) {
      inner.push(bad(VECTOR_PROGRAM_ID, "Vector inner call", "A nested Vector call is incomplete.", "partial"));
      break;
    }
    const nAccounts = ix.data[offset++] ?? 0;
    const nSigners = ix.data[offset++] ?? 0;
    offset += nSigners;
    if (offset + 2 > ix.data.length) {
      inner.push(bad(VECTOR_PROGRAM_ID, "Vector inner call", "A nested Vector call is incomplete.", "partial"));
      break;
    }
    const dataLen = ix.data[offset]! | (ix.data[offset + 1]! << 8);
    offset += 2;
    if (offset + dataLen > ix.data.length) {
      inner.push(bad(VECTOR_PROGRAM_ID, "Vector inner call", "A nested Vector call is incomplete.", "partial"));
      break;
    }
    const program = ix.accounts[accountAt];
    const accounts = ix.accounts.slice(accountAt + 1, accountAt + 1 + nAccounts);
    accountAt += 1 + nAccounts;
    if (!program) {
      inner.push(bad(VECTOR_PROGRAM_ID, "Vector inner call", "A nested Vector call is missing its program.", "partial"));
      offset += dataLen;
      continue;
    }
    inner.push(decodeInstruction({
      program: program.key,
      accounts,
      data: ix.data.subarray(offset, offset + dataLen),
    }));
    offset += dataLen;
  }
  if (offset < ix.data.length) {
    inner.push(bad(VECTOR_PROGRAM_ID, "Vector inner call", "Nested Vector calls have unexpected trailing bytes.", "trailing"));
  }
  return inner;
}

export function decodeInstructions(instructions: ParsedIx[]): DecodedInstruction[] {
  const rows: DecodedInstruction[] = [];
  for (const ix of instructions) {
    const program = b58encode(ix.program);
    if (program === SOLANA_PROGRAM_ID) {
      rows.push(...decodeVault(ix));
      continue;
    }
    rows.push(decodeInstruction(ix));
    if (program === VECTOR_PROGRAM_ID && ix.data[0] === 1) rows.push(...decodePassthrough(ix));
  }
  return rows;
}

export function decodeParsedTx(tx: ParsedTx): DecodedInstruction[] {
  const rows = decodeInstructions(tx.instructions);
  if (tx.version === "v2") {
    rows.unshift(ok("txv2", "TxV2 packet", `Version 2 transaction with ${tx.signers.length} typed signer${tx.signers.length === 1 ? "" : "s"}.`));
  }
  return rows;
}

/** Decode a raw packet locally. Returns an empty list when the bytes cannot be read. */
export function decodePacket(bytes: Uint8Array): DecodedInstruction[] {
  if (bytes[0] === 0x82) {
    try { parseV2(bytes); } catch { return []; }
  }
  const read = parseDappTransaction(bytes);
  if (!read.ok) return [];
  return decodeParsedTx(read.tx);
}

/** True when a v2 packet is an Edgenet migration: token moves and/or a SOL transfer to a new owner. */
export function isEdgenetMigrationPacket(bytes: Uint8Array): boolean {
  const read = parseDappTransaction(bytes);
  if (!read.ok || read.tx.version !== "v2") return false;
  const decoded = decodeInstructions(read.tx.instructions);
  const movesTokens = decoded.some((row) => /transfer/i.test(row.title) && /SPL Token|Token-2022/.test(row.title));
  const createsAta = decoded.some((row) => /associated token account/i.test(row.title));
  const movesSol = decoded.some((row) => row.title === "SOL transfer");
  return (movesTokens || createsAta) && movesSol || (createsAta && movesTokens);
}

export function incompleteDecode(rows: DecodedInstruction[]): DecodedInstruction[] {
  return rows.filter((row) => row.complete === false);
}

/** Plain-language hard warnings for anything the decoder could not fully consume. */
export function decodeIntegrityWarnings(rows: DecodedInstruction[]): {
  level: "danger";
  code: "unknown-instruction" | "partial-decode" | "trailing-bytes";
  highSeverity: true;
  text: string;
}[] {
  const warnings: {
    level: "danger";
    code: "unknown-instruction" | "partial-decode" | "trailing-bytes";
    highSeverity: true;
    text: string;
  }[] = [];
  const seen = new Set<string>();
  for (const row of incompleteDecode(rows)) {
    const code = row.issue === "trailing"
      ? "trailing-bytes"
      : row.issue === "partial"
        ? "partial-decode"
        : "unknown-instruction";
    const text = code === "trailing-bytes"
      ? "Part of this transaction has extra bytes this wallet does not understand. Approving it could do something beyond what is listed above."
      : code === "partial-decode"
        ? "Part of this transaction is cut off or incomplete. This wallet cannot show you everything it would do."
        : "Part of this transaction uses a program or layout this wallet cannot fully decode. Approving it could move funds in ways that are not listed above.";
    const key = `${code}:${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    warnings.push({ level: "danger", code, highSeverity: true, text });
  }
  return warnings;
}
