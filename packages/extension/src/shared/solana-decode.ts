// Client-side instruction decoding for the pre-sign preview. Works from the
// packet itself, so a missing simulation log or dApp label still explains the spend.
import { parseV2 } from "@pq-vault/kit";
import { ATA_PROGRAM, COMPUTE_BUDGET_PROGRAM, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "./solana-net.js";
import { ED25519_VERIFIER_ID, MLDSA44_VERIFIER_ID, VECTOR_PROGRAM_ID } from "./vector-mode.js";
import { b58encode } from "./solana-vault.js";
import { parseDappTransaction, type ParsedIx, type ParsedTx } from "./solana-dapp.js";
import { formatToken } from "./solana-ux.js";

export interface DecodedInstruction {
  program: string;
  title: string;
  detail: string;
}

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

function decodeSystem(ix: ParsedIx): DecodedInstruction {
  const program = SYSTEM_PROGRAM;
  if (ix.data.length >= 4) {
    const op = u32(ix.data, 0);
    if (op === 2 && ix.data.length >= 12) {
      return {
        program,
        title: "SOL transfer",
        detail: `Send ${solAmount(u64(ix.data, 4))} from ${short(keyAt(ix, 0))} to ${short(keyAt(ix, 1))}.`,
      };
    }
    if (op === 4) {
      return {
        program,
        title: "Advance durable nonce",
        detail: `Advance the durable nonce ${short(keyAt(ix, 0))}. This transaction does not expire with a recent blockhash.`,
      };
    }
    if (op === 0) {
      return { program, title: "Create account", detail: `Create a system account ${short(keyAt(ix, 1) || keyAt(ix, 0))}.` };
    }
    if (op === 1) {
      return { program, title: "Assign account owner", detail: `Assign ${short(keyAt(ix, 0))} to a new program owner.` };
    }
  }
  return { program, title: "System instruction", detail: "A System Program instruction." };
}

function decodeToken(ix: ParsedIx, program: string): DecodedInstruction {
  const name = tokenProgramName(program);
  const op = ix.data[0];
  if ((op === 3 || op === 12) && ix.data.length >= 9) {
    const amount = u64(ix.data, 1);
    const dest = op === 12 ? keyAt(ix, 2) : keyAt(ix, 1);
    const source = keyAt(ix, 0);
    return {
      program,
      title: `${name} transfer`,
      detail: `Transfer ${amount.toString()} raw units from ${short(source)} to ${short(dest)}.`,
    };
  }
  if ((op === 4 || op === 13) && ix.data.length >= 9) {
    return {
      program,
      title: `${name} approve`,
      detail: `Approve a delegate to spend from ${short(keyAt(ix, 0))}.`,
    };
  }
  if (op === 9) {
    return { program, title: `${name} close account`, detail: `Close token account ${short(keyAt(ix, 0))}.` };
  }
  return { program, title: `${name} instruction`, detail: `A ${name} instruction.` };
}

function decodeAta(ix: ParsedIx): DecodedInstruction {
  const op = ix.data[0] ?? 0;
  const title = op === 1 ? "Create associated token account if needed" : "Create associated token account";
  return {
    program: ATA_PROGRAM,
    title,
    detail: `Open token account ${short(keyAt(ix, 1))} for owner ${short(keyAt(ix, 2))} and mint ${short(keyAt(ix, 3))}.`,
  };
}

function decodeVector(ix: ParsedIx): DecodedInstruction {
  const op = ix.data[0];
  const account = short(keyAt(ix, 0) || keyAt(ix, 1));
  if (op === 7) {
    const verifier = short(keyAt(ix, 1));
    return {
      program: VECTOR_PROGRAM_ID,
      title: "Vector migrate",
      detail: `Swap the verifier on Vector account ${account} to ${verifier}. The Vector address stays the same.`,
    };
  }
  if (op === 2) {
    return {
      program: VECTOR_PROGRAM_ID,
      title: "Vector initialize",
      detail: `Initialize Vector account ${short(keyAt(ix, 1) || keyAt(ix, 0))} with verifier ${short(keyAt(ix, 3))}.`,
    };
  }
  if (op === 0 && ix.data.length >= 9) {
    const until = u64(ix.data, 1);
    const expires = until !== (1n << 64n) - 1n;
    return {
      program: VECTOR_PROGRAM_ID,
      title: "Vector advance",
      detail: expires
        ? `Advance the Vector nonce. This spend is valid until slot ${until.toString()}.`
        : "Advance the Vector nonce. validUntil is unset, so this spend does not expire.",
    };
  }
  if (op === 1) {
    return {
      program: VECTOR_PROGRAM_ID,
      title: "Vector passthrough",
      detail: "Run the signed Vector instructions, including migrate or a SOL transfer.",
    };
  }
  if (op === 3) {
    return { program: VECTOR_PROGRAM_ID, title: "Vector withdraw", detail: `Withdraw lamports from Vector account ${account}.` };
  }
  if (op === 4) {
    return { program: VECTOR_PROGRAM_ID, title: "Vector close", detail: `Close Vector account ${account}.` };
  }
  if (op === 5) {
    return { program: VECTOR_PROGRAM_ID, title: "Vector initialize nonce", detail: "Open a Vector nonce account." };
  }
  if (op === 6) {
    return { program: VECTOR_PROGRAM_ID, title: "Vector close nonce", detail: "Close a Vector nonce account." };
  }
  return { program: VECTOR_PROGRAM_ID, title: "Vector instruction", detail: "A Blueshift Vector instruction." };
}

function decodeVerifier(program: string, ix: ParsedIx): DecodedInstruction {
  const scheme = program === MLDSA44_VERIFIER_ID ? "ML-DSA-44" : "Ed25519";
  return {
    program,
    title: `${scheme} verifier update`,
    detail: `Verify an ${scheme} signature for Vector account ${short(keyAt(ix, 0))}.`,
  };
}

export function decodeInstruction(ix: ParsedIx): DecodedInstruction {
  const program = b58encode(ix.program);
  if (program === SYSTEM_PROGRAM) return decodeSystem(ix);
  if (program === TOKEN_PROGRAM || program === TOKEN_2022_PROGRAM) return decodeToken(ix, program);
  if (program === ATA_PROGRAM) return decodeAta(ix);
  if (program === COMPUTE_BUDGET_PROGRAM) {
    return { program, title: "Compute budget", detail: "Set the compute unit limit or priority fee for this transaction." };
  }
  if (program === VECTOR_PROGRAM_ID) return decodeVector(ix);
  if (program === ED25519_VERIFIER_ID || program === MLDSA44_VERIFIER_ID) return decodeVerifier(program, ix);
  return {
    program,
    title: "Program instruction",
    detail: `Call program ${short(program)}.`,
  };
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
    if (offset + 2 > ix.data.length) break;
    const nAccounts = ix.data[offset++] ?? 0;
    const nSigners = ix.data[offset++] ?? 0;
    offset += nSigners;
    if (offset + 2 > ix.data.length) break;
    const dataLen = ix.data[offset]! | (ix.data[offset + 1]! << 8);
    offset += 2;
    if (offset + dataLen > ix.data.length) break;
    const program = ix.accounts[accountAt];
    const accounts = ix.accounts.slice(accountAt + 1, accountAt + 1 + nAccounts);
    accountAt += 1 + nAccounts;
    if (!program) continue;
    inner.push(decodeInstruction({
      program: program.key,
      accounts,
      data: ix.data.subarray(offset, offset + dataLen),
    }));
    offset += dataLen;
  }
  return inner;
}

export function decodeInstructions(instructions: ParsedIx[]): DecodedInstruction[] {
  const rows: DecodedInstruction[] = [];
  for (const ix of instructions) {
    rows.push(decodeInstruction(ix));
    if (b58encode(ix.program) === VECTOR_PROGRAM_ID && ix.data[0] === 1) rows.push(...decodePassthrough(ix));
  }
  return rows;
}

export function decodeParsedTx(tx: ParsedTx): DecodedInstruction[] {
  const rows = decodeInstructions(tx.instructions);
  if (tx.version === "v2") {
    const schemes = tx.signers.length;
    rows.unshift({
      program: "txv2",
      title: "TxV2 packet",
      detail: `Version 2 transaction with ${schemes} typed signer${schemes === 1 ? "" : "s"}.`,
    });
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
