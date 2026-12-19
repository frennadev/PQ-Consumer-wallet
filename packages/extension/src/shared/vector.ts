// Blueshift Vector prototype: Devnet accounts, Ed25519 then ML-DSA-44.
// Instruction building uses @blueshift-gg/vector 0.2.0-rc.1. The Ed25519 and
// ML-DSA-44 key packages are not published; these signers match
// github.com/blueshift-gg/vector-ed25519 and vector-mldsa44 (sdk/ts).
import { ed25519 } from "@noble/curves/ed25519";
import { slip10Ed25519, signEd25519 } from "@pq-vault/kit";
import {
  createV1Transaction,
  deserializeVectorAccount,
  execute,
  vector,
  verifierKey,
  type Account,
  type Executed,
  type Key,
  type SignBytes,
} from "@blueshift-gg/vector";
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  type VersionedTransaction,
} from "@solana/web3.js";
import { mldsaSign, vectorMldsaFromSeed } from "./mldsa.js";
import {
  COMPUTE_BUDGET_PROGRAM_ID,
  ED25519_EXECUTE_CU,
  ED25519_VERIFIER_ID,
  MIGRATE_CU,
  MLDSA44_VERIFIER_ID,
  MLDSA_EXECUTE_CU,
  VECTOR_HEAP,
  VECTOR_INIT_CU,
  VECTOR_LOADED_DATA,
  VECTOR_PROGRAM_ID,
} from "./vector-mode.js";

const HARDENED = 0x80000000;
const ED25519_SIGNATURE_LEN = 64;
const MLDSA44_SIGNATURE_LEN = 2420;
const MLDSA44_PUBLIC_LEN = 1312;
/** Public key plus the expansion the verifier stores. Matches vector-mldsa44. */
const MLDSA44_IDENTITY_LEN = 21856;

export interface VectorKeyMaterial {
  publicKey: Uint8Array;
  /** 32-byte Ed25519 seed, or the ML-DSA secret. Caller wipes it. */
  secretKey: Uint8Array;
}

export interface VectorKeys {
  /** m/44'/501'/${index}'/1' — not the vault key at change index 0. */
  ed25519: VectorKeyMaterial;
  mldsa44: VectorKeyMaterial;
}

function exactly(length: number, bytes: Uint8Array, what: string): Uint8Array {
  if (bytes.length !== length) throw new Error(`${what} is ${length} bytes, got ${bytes.length}`);
  return Uint8Array.from(bytes);
}

/** Ed25519 verifier key. The private key signs `"vector:" || digest` elsewhere. */
export function ed25519Signer(publicKey: Uint8Array): Key {
  return verifierKey({
    verifier: new PublicKey(ED25519_VERIFIER_ID),
    signatureLength: ED25519_SIGNATURE_LEN,
    identity: exactly(32, publicKey, "An Ed25519 public key"),
  });
}

/** ML-DSA-44 (FIPS 204) verifier key. The account stores the expanded key on chain. */
export function mldsa44Signer(publicKey: Uint8Array): Key {
  return verifierKey({
    verifier: new PublicKey(MLDSA44_VERIFIER_ID),
    signatureLength: MLDSA44_SIGNATURE_LEN,
    identity: exactly(MLDSA44_PUBLIC_LEN, publicKey, "An ML-DSA-44 public key"),
    identityLength: MLDSA44_IDENTITY_LEN,
  });
}

/**
 * The account at `address` that now holds `key`. A migrated account keeps the
 * address of its first key, so this is not the address `key` would derive.
 */
export function atAddress<U>(address: PublicKey, key: Key<U>): Account<U> {
  return vector(key, address);
}

/** Create the account. One instruction for Ed25519. The fee payer pays rent. */
export function initialize(feePayer: PublicKey, account: Account): TransactionInstruction[] {
  return account.initialize(feePayer);
}

/**
 * `Migrate`, then the new key's `initialize` at the same address. The first
 * instruction is signed by the current key through `execute`. The rest can
 * ride in `after`. The new key does not sign.
 */
export function migrate(feePayer: PublicKey, account: Account, nextKey: Key): TransactionInstruction[] {
  return account.migrate(feePayer, nextKey);
}

export function deriveVectorKeys(seed: Uint8Array, index: number): VectorKeys {
  if (seed.length < 16) throw new Error("missing wallet seed");
  if (!Number.isInteger(index) || index < 0 || index >= 2 ** 31) throw new Error("bad account index");
  const secretKey = slip10Ed25519(seed, [44 + HARDENED, 501 + HARDENED, index + HARDENED, 1 + HARDENED]);
  const mldsa = vectorMldsaFromSeed(seed, index);
  return {
    ed25519: { secretKey, publicKey: ed25519.getPublicKey(secretKey) },
    mldsa44: mldsa,
  };
}

export function ed25519VectorAccount(publicKey: Uint8Array): Account {
  return vector(ed25519Signer(publicKey));
}

/** Ed25519 account, or the same address after it has moved to ML-DSA-44. */
export function accountForVerifier(
  verifier: "Ed25519" | "ML-DSA-44",
  edPublic: Uint8Array,
  mldsaPublic: Uint8Array,
): Account {
  const current = ed25519VectorAccount(edPublic);
  if (verifier === "Ed25519") return current;
  return atAddress(current.address, mldsa44Signer(mldsaPublic));
}

export function signVectorEd25519(secretKey: Uint8Array): SignBytes {
  return (message) => signEd25519(message, secretKey);
}

export function signVectorMldsa(secretKey: Uint8Array): SignBytes {
  return (message) => mldsaSign(message, secretKey);
}

export function computeBudgetLimit(units: number): TransactionInstruction {
  if (!Number.isInteger(units) || units < 1 || units > 1_400_000) throw new Error("compute unit limit is out of range");
  const ix = ComputeBudgetProgram.setComputeUnitLimit({ units });
  if (ix.programId.toBase58() !== COMPUTE_BUDGET_PROGRAM_ID) throw new Error("compute budget program id changed");
  return ix;
}

export interface VectorTransferParams {
  account: Account;
  sign: SignBytes;
  nonce: Uint8Array;
  feePayer: PublicKey;
  to: PublicKey;
  lamports: bigint;
  /** Set for ML-DSA-44. Ed25519's verifier is about 5K CU and does not need this instruction. */
  computeUnits?: number;
  validUntil?: bigint;
}

/** A System transfer from the account's system address, authorized by `execute`. */
export function buildVectorSolTransfer(params: VectorTransferParams): Promise<Executed> {
  if (params.lamports <= 0n) throw new Error("Enter an amount of SOL.");
  const transfer = SystemProgram.transfer({
    fromPubkey: params.account.systemAddress,
    toPubkey: params.to,
    lamports: params.lamports,
  });
  const before = params.computeUnits ? [computeBudgetLimit(params.computeUnits)] : [];
  return execute({
    signers: [{ ...params.account.at(params.nonce), sign: params.sign }],
    feePayer: params.feePayer,
    instructions: [transfer],
    before,
    validUntil: params.validUntil,
  });
}

export interface VectorMigration extends Executed {
  address: PublicKey;
  systemAddress: PublicKey;
  next: Account;
}

/**
 * Rotate the account to ML-DSA-44. The address and system address in the
 * result are the account's addresses from before the call.
 */
export async function buildVectorMigrate(params: {
  current: Account;
  nextKey: Key;
  sign: SignBytes;
  nonce: Uint8Array;
  feePayer: PublicKey;
  validUntil?: bigint;
}): Promise<VectorMigration> {
  const next = atAddress(params.current.address, params.nextKey);
  if (!next.address.equals(params.current.address)) throw new Error("migration changed the Vector address");
  if (!next.systemAddress.equals(params.current.systemAddress)) throw new Error("migration changed the system address");
  const [first, ...after] = migrate(params.feePayer, params.current, params.nextKey);
  const executed = await execute({
    signers: [{ ...params.current.at(params.nonce), sign: params.sign }],
    feePayer: params.feePayer,
    instructions: [first],
    before: [computeBudgetLimit(MIGRATE_CU)],
    after,
    validUntil: params.validUntil,
  });
  return { ...executed, address: next.address, systemAddress: next.systemAddress, next };
}

export function readVectorAccount(data: Uint8Array): {
  initialized: boolean;
  verifier: "Ed25519" | "ML-DSA-44" | "other" | "uninitialized";
  nonce: Uint8Array | null;
} {
  if (data.length < 112 || data.subarray(0, 32).every((byte) => byte === 0)) {
    return { initialized: false, verifier: "uninitialized", nonce: null };
  }
  const account = deserializeVectorAccount(data);
  const id = account.verifier.toBase58();
  const verifier = id === ED25519_VERIFIER_ID ? "Ed25519" : id === MLDSA44_VERIFIER_ID ? "ML-DSA-44" : "other";
  return { initialized: true, verifier, nonce: account.nonce };
}

export function limitsFor(kind: "init" | "fund" | "ed25519" | "mldsa" | "migrate"): {
  computeUnitLimit: number;
  loadedAccountsDataSizeLimit: number;
  heapSize?: number;
} {
  if (kind === "mldsa") {
    return { computeUnitLimit: MLDSA_EXECUTE_CU, loadedAccountsDataSizeLimit: VECTOR_LOADED_DATA, heapSize: VECTOR_HEAP };
  }
  if (kind === "migrate") {
    return { computeUnitLimit: MIGRATE_CU, loadedAccountsDataSizeLimit: VECTOR_LOADED_DATA, heapSize: VECTOR_HEAP };
  }
  return {
    computeUnitLimit: kind === "ed25519" ? ED25519_EXECUTE_CU : kind === "init" ? VECTOR_INIT_CU : 50_000,
    loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
  };
}

export function compileVectorTransaction(params: {
  feePayer: PublicKey;
  instructions: TransactionInstruction[];
  recentBlockhash: string;
  kind: "init" | "fund" | "ed25519" | "mldsa" | "migrate";
}): VersionedTransaction {
  return createV1Transaction({
    feePayer: params.feePayer,
    instructions: params.instructions,
    recentBlockhash: params.recentBlockhash,
    limits: limitsFor(params.kind),
  });
}

export function systemFundInstruction(from: PublicKey, to: PublicKey, lamports: bigint): TransactionInstruction {
  if (lamports <= 0n) throw new Error("Enter an amount of SOL.");
  return SystemProgram.transfer({ fromPubkey: from, toPubkey: to, lamports });
}

export { VECTOR_PROGRAM_ID, ED25519_VERIFIER_ID, MLDSA44_VERIFIER_ID, MLDSA_EXECUTE_CU, MIGRATE_CU };
