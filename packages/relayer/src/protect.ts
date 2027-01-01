// A protect move: the imported key transfers SOL and tokens into one vault.
// The relayer pays the network fee and, only when asked, the rent for that vault's
// new token accounts. Nothing else may spend the relayer.
import { PublicKey } from "@solana/web3.js";
import { RelayRefuse, type Inspected } from "./policy.js";
import type { ParsedV1 } from "./v1.js";

const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";
const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const ATA_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

/** Transfers in one protect transaction. */
export const MAX_PROTECT_TRANSFERS = 8;
/** New token accounts in one protect transaction. */
export const MAX_PROTECT_ATAS = 8;
/**
 * Counted against the budget for each create. Above the rent of a classic token
 * account (about 0.00204 SOL) and below a large Token-2022 account. Not a charge.
 */
export const PROTECT_ATA_BUDGET = 5_000_000;
/** Network fee counted for the two signatures. Not a charge. */
export const PROTECT_TX_FEE = 10_000;
/** Priority fee on a protect transaction. The general cap is higher; this one is not. */
export const MAX_PROTECT_PRIORITY = 50_000n;

export type AccountDataLoader = (key: PublicKey) => Promise<Uint8Array | null>;

const ATA_PROGRAM = new PublicKey(ATA_PROGRAM_ID);

function tokenProgram(id: string): boolean {
  return id === TOKEN_PROGRAM_ID || id === TOKEN_2022_PROGRAM_ID;
}

/**
 * True when every instruction is a system transfer, a checked token transfer,
 * or an associated-token create paid by the fee payer, and there is at least
 * one checked token transfer. The import sweep uses a plain token transfer and
 * pays its own creates, so it does not match.
 */
export function isProtectTransaction(parsed: ParsedV1): boolean {
  if (parsed.numRequiredSignatures !== 2) return false;
  const feePayer = parsed.addresses[0];
  const user = parsed.addresses[1];
  if (!feePayer || !user || user.equals(feePayer)) return false;
  let checked = 0;
  for (const ix of parsed.instructions) {
    const id = ix.programId.toBase58();
    if (id === SYSTEM_PROGRAM_ID) {
      if (ix.data.length !== 12 || ix.data[0] !== 2) return false;
      continue;
    }
    if (tokenProgram(id)) {
      if (ix.data[0] !== 12) return false;
      checked += 1;
      continue;
    }
    if (id === ATA_PROGRAM_ID) {
      if (ix.data.length !== 1 || (ix.data[0] !== 0 && ix.data[0] !== 1)) return false;
      if (!ix.keys[0]?.equals(feePayer)) return false;
      continue;
    }
    return false;
  }
  return checked > 0;
}

function ataOf(owner: PublicKey, mint: PublicKey, program: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [owner.toBuffer(), program.toBuffer(), mint.toBuffer()],
    ATA_PROGRAM,
  )[0];
}

/**
 * The destination of every transfer is one vault, or that vault's associated
 * token account. Creates are funded by the relayer and must pair with a transfer
 * of the same mint. The vault account must be owned by the vault program.
 */
export async function inspectProtect(
  parsed: ParsedV1,
  feePayer: PublicKey,
  programId: PublicKey,
  accountOwner?: (key: PublicKey) => Promise<string | null>,
  accountData?: AccountDataLoader,
): Promise<Inspected> {
  const user = parsed.addresses[1];
  if (!user || user.equals(feePayer)) throw new RelayRefuse("the protect signer is not allowed");
  if (!accountOwner) throw new RelayRefuse("protect destination was not checked");
  if (parsed.priorityFeeLamports != null && parsed.priorityFeeLamports > MAX_PROTECT_PRIORITY) {
    throw new RelayRefuse("compute budget is too high");
  }

  let vault: PublicKey | null = null;
  const remember = (key: PublicKey) => {
    if (key.equals(feePayer) || key.equals(user)) throw new RelayRefuse("the protect must pay the vault");
    if (!vault) vault = key;
    else if (!vault.equals(key)) throw new RelayRefuse("the protect must pay one vault");
  };

  let transfers = 0;
  let atas = 0;
  let sol = 0;
  const created = new Set<string>();
  const transferred = new Set<string>();

  // The SOL destination and any new token account name the vault. Token
  // transfers are checked after that, because they do not carry the vault key.
  for (const ix of parsed.instructions) {
    const id = ix.programId.toBase58();
    if (ix.keys.some((key, index) => key.equals(feePayer) && !(id === ATA_PROGRAM_ID && index === 0))) {
      throw new RelayRefuse("the protect would spend the relayer's SOL");
    }
    if (id === SYSTEM_PROGRAM_ID) {
      if (sol) throw new RelayRefuse("a protect may transfer SOL once");
      if (ix.data.length !== 12 || ix.keys.length !== 2) throw new RelayRefuse("bad protect");
      const view = new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength);
      if (view.getUint32(0, true) !== 2) throw new RelayRefuse("bad protect");
      const lamports = view.getBigUint64(4, true);
      if (lamports <= 0n) throw new RelayRefuse("bad protect");
      if (!ix.keys[0]?.equals(user) || !ix.keys[1]) throw new RelayRefuse("the protect must come from the imported key");
      remember(ix.keys[1]);
      sol += 1;
    } else if (id === ATA_PROGRAM_ID) {
      if (atas >= MAX_PROTECT_ATAS) throw new RelayRefuse("too many new token accounts");
      if (ix.data.length !== 1 || (ix.data[0] !== 0 && ix.data[0] !== 1) || ix.keys.length !== 6) throw new RelayRefuse("bad protect");
      const payer = ix.keys[0];
      const ata = ix.keys[1];
      const owner = ix.keys[2];
      const mint = ix.keys[3];
      const system = ix.keys[4];
      const token = ix.keys[5];
      if (!payer?.equals(feePayer) || !ata || !owner || !mint || !system || !token) throw new RelayRefuse("bad protect");
      if (system.toBase58() !== SYSTEM_PROGRAM_ID || !tokenProgram(token.toBase58())) throw new RelayRefuse("bad protect");
      if (!ata.equals(ataOf(owner, mint, token))) throw new RelayRefuse("the token account is not the vault's");
      remember(owner);
      created.add(`${mint.toBase58()}:${token.toBase58()}`);
      atas += 1;
    } else if (!tokenProgram(id)) {
      throw new RelayRefuse("only the vault program is sponsored");
    }
  }

  for (const ix of parsed.instructions) {
    const id = ix.programId.toBase58();
    if (!tokenProgram(id)) continue;
    if (transfers >= MAX_PROTECT_TRANSFERS) throw new RelayRefuse("too many transfers");
    if (ix.data.length !== 10 || ix.data[0] !== 12 || ix.keys.length !== 4) throw new RelayRefuse("the imported key may only transfer");
    const source = ix.keys[0];
    const mint = ix.keys[1];
    const dest = ix.keys[2];
    const authority = ix.keys[3];
    if (!source || !mint || !dest || !authority?.equals(user)) throw new RelayRefuse("the imported key must sign the transfer");
    if (source.equals(user) || source.equals(feePayer) || dest.equals(feePayer) || dest.equals(source)) throw new RelayRefuse("bad protect");
    const view = new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength);
    const amount = view.getBigUint64(1, true);
    const decimals = ix.data[9];
    if (amount <= 0n || decimals > 18) throw new RelayRefuse("bad protect");
    let owner = vault;
    if (!owner) {
      const data = accountData ? await accountData(dest) : null;
      if (!data || data.length < 64) throw new RelayRefuse("protect destination was not checked");
      owner = new PublicKey(data.subarray(32, 64));
      remember(owner);
    }
    if (!owner) throw new RelayRefuse("protect destination was not checked");
    if (!dest.equals(ataOf(owner, mint, ix.programId))) throw new RelayRefuse("the token account is not the vault's");
    transferred.add(`${mint.toBase58()}:${id}`);
    transfers += 1;
  }

  if (!vault || transfers < 1) throw new RelayRefuse("nothing for the vault to do");
  for (const id of created) {
    if (!transferred.has(id)) throw new RelayRefuse("a new token account needs a transfer");
  }
  const owner = await accountOwner(vault);
  if (owner !== programId.toBase58()) throw new RelayRefuse("the protect must pay a vault");
  const priority = parsed.priorityFeeLamports == null ? 0 : Number(parsed.priorityFeeLamports);
  const rentLamports = PROTECT_TX_FEE + atas * PROTECT_ATA_BUDGET + priority;
  return { vaults: [vault.toBase58()], inits: [], initLamports: 0, proposalCreates: 0, protect: { rentLamports }, sponsorLamports: rentLamports };
}
