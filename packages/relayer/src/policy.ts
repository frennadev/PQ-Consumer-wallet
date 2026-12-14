// What the relayer is willing to sign. It is the fee payer and nothing else.
// TODO(owner): whether this relayer charges, and how a charge would be collected,
// is undecided (Dec 14, 2026). Do not add a fee, a treasury account, or a payout.
import { ComputeBudgetProgram, PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";

export const VAULT_PROGRAM_ID = "9jt4q4X3mqF7tF9sWzDwJh72kX1yQ8Bn39NTycZJ3rhk";
export const VAULT_LEN = 2180;
/** Same rent formula as the program: (128 + size) * 6960. */
export const VAULT_RENT = (128 + VAULT_LEN) * 6960;
/** An init may ask the relayer for the rent, with a little room if the cluster's rent moves. Not a fee. */
export const MAX_INIT_LAMPORTS = VAULT_RENT * 2;
const COMPUTE = ComputeBudgetProgram.programId.toBase58();

export class RelayRefuse extends Error {}

export interface Inspected {
  /** Vault accounts a spend touches. */
  vaults: string[];
  /** Ed25519 identities an init would create. */
  inits: string[];
  initLamports: number;
}

interface Ix {
  programId: PublicKey;
  keys: PublicKey[];
  data: Uint8Array;
}

function instructionsOf(bytes: Uint8Array, feePayer: PublicKey): Ix[] {
  const asVersioned = () => {
    const tx = VersionedTransaction.deserialize(bytes);
    const message = tx.message;
    if ((message.addressTableLookups?.length ?? 0) > 0) throw new RelayRefuse("address lookup tables are not sponsored");
    if (message.header.numRequiredSignatures !== 1) throw new RelayRefuse("the fee payer must be the only signer");
    const keys = message.staticAccountKeys;
    if (!keys[0]?.equals(feePayer)) throw new RelayRefuse("this relayer is not the fee payer");
    return message.compiledInstructions.map((ix) => ({
      programId: keys[ix.programIdIndex],
      keys: ix.accountKeyIndexes.map((i) => keys[i]),
      data: Uint8Array.from(ix.data),
    }));
  };
  try {
    return asVersioned();
  } catch (e) {
    if (e instanceof RelayRefuse) throw e;
  }
  let tx: Transaction;
  try { tx = Transaction.from(bytes); }
  catch { throw new RelayRefuse("unreadable transaction"); }
  if (tx.signatures.length !== 1) throw new RelayRefuse("the fee payer must be the only signer");
  const message = tx.compileMessage();
  if (!message.accountKeys[0]?.equals(feePayer)) throw new RelayRefuse("this relayer is not the fee payer");
  return message.instructions.map((ix) => ({
    programId: message.accountKeys[ix.programIdIndex],
    keys: ix.accounts.map((i) => message.accountKeys[i]),
    data: Uint8Array.from(message.serialize().length ? ix.data : ix.data),
  }));
}

export function inspect(bytes: Uint8Array, feePayer: PublicKey, programId = new PublicKey(VAULT_PROGRAM_ID)): Inspected {
  const ixs = instructionsOf(bytes, feePayer);
  if (!ixs.length) throw new RelayRefuse("empty transaction");
  const out: Inspected = { vaults: [], inits: [], initLamports: 0 };
  for (const ix of ixs) {
    const id = ix.programId.toBase58();
    if (id === COMPUTE) continue;
    if (!ix.programId.equals(programId)) throw new RelayRefuse("only the vault program is sponsored");
    const tag = ix.data[0];
    if (tag === 0) {
      if (ix.data.length < 946 || ix.keys.length < 2) throw new RelayRefuse("bad vault init");
      const lamports = Number(new DataView(ix.data.buffer, ix.data.byteOffset + 938, 8).getBigUint64(0, true));
      if (lamports > MAX_INIT_LAMPORTS) throw new RelayRefuse("init asks for more than vault rent");
      out.initLamports += lamports;
      out.inits.push(Buffer.from(ix.data.subarray(1, 33)).toString("hex"));
      out.vaults.push(ix.keys[1].toBase58());
    } else if (tag === 1 || tag === 2 || tag === 3 || tag === 4) {
      if (!ix.keys.length) throw new RelayRefuse("vault instruction has no account");
      out.vaults.push(ix.keys[0].toBase58());
    } else {
      throw new RelayRefuse("unknown vault instruction");
    }
  }
  if (!out.vaults.length) throw new RelayRefuse("nothing for the vault to do");
  return out;
}
