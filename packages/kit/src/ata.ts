// Associated token accounts. ML-DSA-44 typed-signer addresses are off-curve
// PDAs, so derivation must allow an off-curve owner. Passing true is also
// correct for on-curve Ed25519 owners and yields the same address.
import { ed25519 } from "@noble/curves/ed25519";
import { sha256 } from "@noble/hashes/sha2";
import { b58decode } from "./b58.js";

export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const ATA_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

const TOKEN_PROGRAM = b58decode(TOKEN_PROGRAM_ID);
const ATA_PROGRAM = b58decode(ATA_PROGRAM_ID);
const PDA_MARK = new TextEncoder().encode("ProgramDerivedAddress");

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function onCurve(bytes: Uint8Array): boolean {
  try {
    const api = ed25519 as {
      Point?: { fromBytes: (b: Uint8Array) => unknown };
      ExtendedPoint?: { fromHex: (b: Uint8Array | string) => unknown };
    };
    if (api.Point?.fromBytes) {
      api.Point.fromBytes(bytes);
      return true;
    }
    if (api.ExtendedPoint?.fromHex) {
      api.ExtendedPoint.fromHex(bytes);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function findProgramAddress(seeds: Uint8Array[], programId: Uint8Array): Uint8Array {
  if (programId.length !== 32) throw new Error("program id must be 32 bytes");
  for (let bump = 255; bump >= 0; bump--) {
    const hash = sha256(concat(...seeds, Uint8Array.of(bump), programId, PDA_MARK));
    if (!onCurve(hash)) return hash;
  }
  throw new Error("no program address");
}

export interface AssociatedTokenAddressArgs {
  owner: Uint8Array;
  mint: Uint8Array;
  tokenProgram?: Uint8Array;
  /**
   * Allow a PDA or ML-DSA-44 owner. Defaults to true. `@solana/spl-token`
   * defaults this to false and throws TokenOwnerOffCurveError for those owners.
   */
  allowOwnerOffCurve?: boolean;
}

/** Associated token account for owner + mint. Token-2022 needs its program id. */
export function associatedTokenAddress(args: AssociatedTokenAddressArgs): Uint8Array {
  if (args.owner.length !== 32 || args.mint.length !== 32) throw new Error("bad token address");
  const allow = args.allowOwnerOffCurve !== false;
  if (!allow && !onCurve(args.owner)) throw new Error("owner is off curve");
  const program = args.tokenProgram ?? TOKEN_PROGRAM;
  if (program.length !== 32) throw new Error("bad token program");
  return findProgramAddress([args.owner, program, args.mint], ATA_PROGRAM);
}

export function ownerIsOffCurve(owner: Uint8Array): boolean {
  return owner.length === 32 && !onCurve(owner);
}
