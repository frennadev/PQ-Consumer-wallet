// Holder tier for one sponsored transaction. Balances are read from the cluster
// for accounts whose keys just signed a short-lived binding. The swap fee is
// Jupiter's platform fee: the vault program does not charge it. This module
// refuses to sponsor a swap whose Jupiter instruction pays a lower fee than the
// tier, or pays that fee to any account other than the fee wallet's token account.
import { createHash, createPublicKey, verify as verifyEd25519 } from "node:crypto";
import { PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";
import { parseV1 } from "./v1.js";
import { RelayRefuse } from "./policy.js";
import {
  AETHER_DECIMALS, AETHER_MINT, DEFAULT_SWAP_FEE_WALLET, HOLDER_BALANCE_CACHE_MS, HOLDER_COPY,
  HOLDER_MAX_ACCOUNTS, HOLDER_SUPPLY_CACHE_MS, HOLDER_TTL_SEC, QuotaError, SponsoredQuota,
  feeLineLabel, formatRaw, holderMessage, nextLine, pricedTier, quotaMessage, rawForShare, remainingLine,
  standardTier, statusLine, sumBalances, tierForBalance, tierShort, unlimitedHoldText,
  actionsCompletelyFree, freeStatusLine, freeTierShort,
  type TierSpec,
} from "./tiers.js";

const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_2022 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const JUPITER = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const WSOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const PYUSD = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";
const CASH = "CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH";
const JUPUSD = "JuprjznTrTSp2UFa3ZBUFgwdAmtZCq4MQCwysN55USD";
const USDG = "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH";
const FEE_MINTS = [WSOL, USDC, USDT, PYUSD, CASH, JUPUSD, USDG];
const ED25519_SPKI = Buffer.from("302a300506032b6570032100", "hex");
const FALCON_SPEND = 1 + 8 + 8 + 64 + 666;
/** Pure ML-DSA spend header (no Ed25519 vault signature). */
const MLDSA_SPEND = 1 + 8 + 8 + 2420;

/**
 * Jupiter v6 swap instructions that end with platformFeeBps. The fee-account
 * index is the fixed account of that name in jup-ag/jupiter-cpi idl.json.
 * Remaining accounts follow those, so the index does not move.
 */
const SWAP_LAYOUTS: { name: string; feeAccount: number; destMint: number; destToken: number; sourceMint: number | null; user: number; sourceToken: number; ledger: boolean }[] = [
  { name: "route", feeAccount: 6, destMint: 5, destToken: 3, sourceMint: null, user: 1, sourceToken: 2, ledger: false },
  { name: "route_with_token_ledger", feeAccount: 6, destMint: 5, destToken: 3, sourceMint: null, user: 1, sourceToken: 2, ledger: true },
  { name: "shared_accounts_route", feeAccount: 9, destMint: 8, destToken: 6, sourceMint: 7, user: 2, sourceToken: 3, ledger: false },
  { name: "shared_accounts_route_with_token_ledger", feeAccount: 9, destMint: 8, destToken: 6, sourceMint: 7, user: 2, sourceToken: 3, ledger: true },
  { name: "shared_accounts_exact_out_route", feeAccount: 9, destMint: 8, destToken: 6, sourceMint: 7, user: 2, sourceToken: 3, ledger: false },
];

function anchorDisc(name: string): string {
  return createHash("sha256").update(`global:${name}`).digest().subarray(0, 8).toString("hex");
}

const SET_TOKEN_LEDGER = anchorDisc("set_token_ledger");
const LAYOUT_BY_DISC = new Map(SWAP_LAYOUTS.map((row) => [anchorDisc(row.name), row]));

export interface HolderProofAccount {
  address: string;
  /** Base58 Ed25519 signature over the binding message. */
  signature: string;
  /** Set when `address` is the vault PDA of this Ed25519 identity. */
  identity?: string;
}

export interface HolderProof {
  expires: number;
  accounts: HolderProofAccount[];
}

export interface HolderView {
  balance: string;
  supply: string;
  decimals: number;
  tierId: TierSpec["id"];
  tierName: string;
  tierShort: string;
  statusLine: string;
  nextLine: string;
  swapFeeBps: number;
  feeLabel: string;
  dailySponsored: number | null;
  sponsoredToday: number;
  sponsoredRemaining: number | null;
  remainingLine: string | null;
  /** At least 0.5% of supply. Every Aetherbase fee on a wallet action is waived. */
  actionsFree: boolean;
  /** False when the supply read failed and no cached supply is available. */
  supplyKnown: boolean;
}

export interface JupiterIx {
  data: Uint8Array;
  accounts: PublicKey[];
}

interface BalanceRead { amounts: bigint[]; supply: bigint }

export interface HolderOptions {
  rpcUrl: string | null;
  feeWallet?: string;
  programId: PublicKey;
  now?: () => number;
  balances?: (owners: string[]) => Promise<BalanceRead>;
  /**
   * Published 0.3.4 still sends token-to-token swaps with no fee, or with the
   * fee in the output token. Default true so a relayer deploy keeps sponsoring those.
   */
  allowLegacySwapFees?: boolean;
}

function b58decode(text: string): Uint8Array {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const bytes = [0];
  for (const ch of text) {
    const val = alphabet.indexOf(ch);
    if (val < 0) throw new Error("base58");
    let carry = val;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  for (let i = 0; text[i] === "1" && i < text.length - 1; i++) bytes.push(0);
  return Uint8Array.from(bytes.reverse());
}

function verifySignature(message: Uint8Array, signature: Uint8Array, publicKey: Uint8Array): boolean {
  if (publicKey.length !== 32 || signature.length !== 64) return false;
  try {
    const key = createPublicKey({
      key: Buffer.concat([ED25519_SPKI, Buffer.from(publicKey)]),
      format: "der",
      type: "spki",
    });
    return verifyEd25519(null, Buffer.from(message), key, Buffer.from(signature));
  } catch {
    return false;
  }
}

/** Addresses the proof actually controls, sorted. Throws RelayRefuse when the proof is present but bad. */
export function verifyHolderProof(proof: HolderProof, nowSec: number, programId: PublicKey): string[] {
  if (!proof || !Array.isArray(proof.accounts)) throw new RelayRefuse("holder proof is not valid");
  if (proof.accounts.length < 1 || proof.accounts.length > HOLDER_MAX_ACCOUNTS) throw new RelayRefuse("holder proof is not valid");
  if (!Number.isInteger(proof.expires)) throw new RelayRefuse("holder proof is not valid");
    if (proof.expires < nowSec - 30) throw new RelayRefuse("This $AETHER check expired. Review it again.");
  if (proof.expires > nowSec + HOLDER_TTL_SEC) throw new RelayRefuse("holder proof is not valid");
  const addresses = proof.accounts.map((row) => {
    if (!row || typeof row.address !== "string" || typeof row.signature !== "string") throw new RelayRefuse("holder proof is not valid");
    return row.address;
  });
  if (new Set(addresses).size !== addresses.length) throw new RelayRefuse("holder proof is not valid");
  let message: Uint8Array;
  try { message = holderMessage(proof.expires, addresses); }
  catch { throw new RelayRefuse("holder proof is not valid"); }
  for (const row of proof.accounts) {
    let signature: Uint8Array;
    try { signature = b58decode(row.signature); }
    catch { throw new RelayRefuse("holder proof is not valid"); }
    try {
      if (row.identity) {
        const identity = new PublicKey(row.identity);
        const [pda] = PublicKey.findProgramAddressSync([Buffer.from("vault"), identity.toBuffer()], programId);
        if (pda.toBase58() !== row.address) throw new RelayRefuse("holder proof is not valid");
        if (!verifySignature(message, signature, identity.toBytes())) throw new RelayRefuse("holder proof is not valid");
      } else {
        const key = new PublicKey(row.address);
        if (!verifySignature(message, signature, key.toBytes())) throw new RelayRefuse("holder proof is not valid");
      }
    } catch (error) {
      if (error instanceof RelayRefuse) throw error;
      throw new RelayRefuse("holder proof is not valid");
    }
  }
  return [...addresses].sort();
}

export function associatedTokenAddress(owner: PublicKey, mint: PublicKey, tokenProgram: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [owner.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()],
    ATA_PROGRAM,
  )[0];
}

/** Which token pays the platform fee. Only a base token on either side of the swap. */
export function feeMintFor(source: string | null, dest: string | null): string | null {
  for (const mint of FEE_MINTS) {
    if (source === mint || dest === mint) return mint;
  }
  return null;
}

export interface ParsedSwapFee {
  bps: number;
  feeAccount: PublicKey | null;
  sourceMint: string | null;
  destMint: string | null;
  tokenProgram: PublicKey | null;
  user: PublicKey | null;
  sourceToken: PublicKey | null;
  destToken: PublicKey | null;
  inAmount: bigint | null;
  quotedOut: bigint | null;
  ledger: boolean;
}

function preferredMintOn(owner: PublicKey | undefined, tokenAccount: PublicKey | undefined): string | null {
  if (!owner || !tokenAccount) return null;
  for (const mint of FEE_MINTS) {
    const key = new PublicKey(mint);
    for (const program of [TOKEN_PROGRAM, TOKEN_2022]) {
      if (associatedTokenAddress(owner, key, program).equals(tokenAccount)) return mint;
    }
  }
  return null;
}

/** Platform fee encoded at the end of a known Jupiter swap, plus the account that receives it. */
export function readJupiterFee(ix: JupiterIx): ParsedSwapFee | null {
  if (ix.data.length < 9) return null;
  const layout = LAYOUT_BY_DISC.get(Buffer.from(ix.data.subarray(0, 8)).toString("hex"));
  if (!layout) return null;
  const bps = ix.data[ix.data.length - 1] ?? 0;
  const dest = ix.accounts[layout.destMint] ?? null;
  const namedSource = layout.sourceMint == null ? null : ix.accounts[layout.sourceMint] ?? null;
  const sourceMint = namedSource?.toBase58()
    ?? preferredMintOn(ix.accounts[layout.user], ix.accounts[layout.sourceToken]);
  const feeAccount = bps > 0 ? ix.accounts[layout.feeAccount] ?? null : null;
  const tokenProgram = ix.accounts[0] ?? null;
  const amounts = swapAmounts(ix.data, layout.ledger);
  return {
    bps,
    feeAccount,
    sourceMint,
    destMint: dest ? dest.toBase58() : null,
    tokenProgram,
    user: ix.accounts[layout.user] ?? null,
    sourceToken: ix.accounts[layout.sourceToken] ?? null,
    destToken: ix.accounts[layout.destToken] ?? null,
    inAmount: amounts?.inAmount ?? null,
    quotedOut: amounts?.quotedOut ?? null,
    ledger: layout.ledger,
  };
}

/** Amounts sit at the end of a Jupiter route: optional in-amount, quoted out, slippage, fee bps. */
function swapAmounts(data: Uint8Array, ledger: boolean): { inAmount: bigint | null; quotedOut: bigint } | null {
  const need = ledger ? 19 : 27;
  if (data.length < need) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const quotedOut = view.getBigUint64(data.length - 11, true);
  const inAmount = ledger ? null : view.getBigUint64(data.length - 19, true);
  return { inAmount, quotedOut };
}

function ledgerTokenAccount(ix: JupiterIx): PublicKey | null {
  if (ix.data.length < 8) return null;
  if (Buffer.from(ix.data.subarray(0, 8)).toString("hex") !== SET_TOKEN_LEDGER) return null;
  return ix.accounts[1] ?? null;
}

/** Jupiter instruction payloads inside a vault CPI action, and top-level Jupiter instructions. */
export function jupiterInstructions(bytes: Uint8Array, vaultProgram: PublicKey): JupiterIx[] {
  const top = bytes[0] === 0x81 ? parseV1(bytes).instructions : legacyInstructions(bytes);
  const out: JupiterIx[] = [];
  for (const ix of top) {
    if (ix.programId.toBase58() === JUPITER) out.push({ data: ix.data, accounts: ix.keys });
    if (ix.programId.equals(vaultProgram)) out.push(...cpiJupiter(ix.data, ix.keys));
  }
  return out;
}

function legacyInstructions(bytes: Uint8Array): { programId: PublicKey; keys: PublicKey[]; data: Uint8Array }[] {
  try {
    const tx = VersionedTransaction.deserialize(bytes);
    const keys = tx.message.staticAccountKeys;
    return tx.message.compiledInstructions.map((ix) => ({
      programId: keys[ix.programIdIndex] ?? PublicKey.default,
      keys: ix.accountKeyIndexes.map((index) => keys[index] ?? PublicKey.default),
      data: Uint8Array.from(ix.data),
    }));
  } catch { /* legacy */ }
  try {
    const tx = Transaction.from(bytes);
    const message = tx.compileMessage();
    return message.compiledInstructions.map((ix) => ({
      programId: message.accountKeys[ix.programIdIndex] ?? PublicKey.default,
      keys: ix.accountKeyIndexes.map((index) => message.accountKeys[index] ?? PublicKey.default),
      data: Uint8Array.from(ix.data),
    }));
  } catch {
    return [];
  }
}

function cpiJupiter(data: Uint8Array, keys: PublicKey[]): JupiterIx[] {
  if (data[0] !== 1) return [];
  const offset = data.length > MLDSA_SPEND ? MLDSA_SPEND : FALCON_SPEND;
  if (data.length < offset + 2 || data[offset] !== 2) return [];
  let cursor = offset + 1;
  const count = data[cursor] ?? 0;
  cursor += 1;
  const out: JupiterIx[] = [];
  for (let n = 0; n < count; n++) {
    if (cursor + 2 > data.length) return out;
    const programIndex = data[cursor] ?? 0;
    const nAcc = data[cursor + 1] ?? 0;
    cursor += 2;
    const accounts: PublicKey[] = [];
    for (let i = 0; i < nAcc; i++) {
      if (cursor + 2 > data.length) return out;
      const index = data[cursor] ?? 0;
      const key = keys[index];
      if (!key) return out;
      accounts.push(key);
      cursor += 2;
    }
    if (cursor + 2 > data.length) return out;
    const len = data[cursor]! | (data[cursor + 1]! << 8);
    cursor += 2;
    if (cursor + len > data.length) return out;
    const ixData = data.subarray(cursor, cursor + len);
    cursor += len;
    const program = keys[programIndex];
    if (program?.toBase58() === JUPITER) out.push({ data: ixData, accounts });
  }
  return out;
}

function quotaKeys(vaults: string[], proved: string[] | null): string[] {
  const keys = new Set<string>();
  for (const vault of vaults) if (vault) keys.add(`vault:${vault}`);
  if (proved?.length) {
    const sorted = [...proved].sort();
    keys.add(`set:${sorted.join(",")}`);
    for (const address of sorted) keys.add(`acct:${address}`);
  }
  if (!keys.size) keys.add("anon");
  return [...keys];
}

function viewOf(balance: bigint, supply: bigint, sponsoredToday: number, supplyKnown: boolean): HolderView {
  const base = supplyKnown ? tierForBalance(balance, supply) : standardTier();
  const free = supplyKnown && actionsCompletelyFree(balance, supply);
  const tier = free ? pricedTier(balance, supply) : base;
  const cap = tier.dailySponsored;
  const remaining = cap == null ? null : Math.max(0, cap - sponsoredToday);
  return {
    balance: balance.toString(),
    supply: supply.toString(),
    decimals: AETHER_DECIMALS,
    tierId: tier.id,
    tierName: tier.name,
    tierShort: free ? freeTierShort() : tierShort(tier),
    statusLine: !supplyKnown ? HOLDER_COPY.supplyFallback : free ? freeStatusLine() : statusLine(tier),
    nextLine: !supplyKnown ? HOLDER_COPY.supplyFallback : free ? HOLDER_COPY.freeUnlocked : nextLine(tier, supply),
    swapFeeBps: tier.swapFeeBps,
    feeLabel: free ? HOLDER_COPY.freeFee : feeLineLabel(tier.swapFeeBps),
    dailySponsored: cap,
    sponsoredToday,
    sponsoredRemaining: remaining,
    remainingLine: cap == null || remaining == null ? null : remainingLine(remaining, cap),
    actionsFree: free,
    supplyKnown,
  };
}

export class HolderService {
  private quota: SponsoredQuota;
  private now: () => number;
  private feeWallet: PublicKey;
  private allowLegacySwapFees: boolean;
  private perOwner = new Map<string, { at: number; amount: bigint }>();
  private supplyCache: { at: number; raw: bigint } | null = null;
  quotaSnapshot() {
    return this.quota.snapshot();
  }

  restoreQuota(rows: [string, { day: string; count: number }][] | null | undefined) {
    this.quota.restore(rows);
  }

  constructor(private opts: HolderOptions) {
    this.now = opts.now ?? Date.now;
    this.quota = new SponsoredQuota(this.now);
    const wallet = opts.feeWallet?.trim() || DEFAULT_SWAP_FEE_WALLET;
    this.feeWallet = new PublicKey(wallet);
    this.allowLegacySwapFees = opts.allowLegacySwapFees !== false;
  }

  async status(proof: HolderProof | null): Promise<HolderView> {
    const proved = this.readProof(proof);
    const today = this.quota.used(quotaKeys([], proved));
    try {
      const read = await this.balanceOf(proved);
      return viewOf(read.balance, read.supply, today, read.supplyKnown);
    } catch {
      return viewOf(0n, this.supplyCache?.raw ?? 0n, today, false);
    }
  }

  /**
   * Count a Starknet sponsored deploy or upgrade against the same daily tier
   * caps as Solana sponsoring. No Jupiter fee check: Starknet has no swap fee here.
   */
  async admitSponsored(args: { proof: HolderProof | null; address?: string; ip?: string }) {
    const proved = this.readProof(args.proof);
    let supply = 0n;
    let tier = standardTier();
    if (proved) {
      try {
        const read = await this.balanceOf(proved);
        supply = read.supply;
        tier = read.supplyKnown ? pricedTier(read.balance, read.supply) : standardTier();
      } catch {
        tier = standardTier();
        supply = this.supplyCache?.raw ?? 0n;
      }
    }
    const keys = new Set<string>();
    if (args.address) keys.add(`starknet:${args.address}`);
    if (proved?.length) {
      const sorted = [...proved].sort();
      keys.add(`set:${sorted.join(",")}`);
      for (const address of sorted) keys.add(`acct:${address}`);
    }
    if (!keys.size) keys.add("anon");
    if (args.ip && tier.dailySponsored != null) keys.add(`ip:${args.ip}`);
    const list = [...keys];
    try {
      this.quota.assertWithin(list, tier.dailySponsored, supply, this.now());
    } catch (error) {
      if (error instanceof QuotaError) throw new RelayRefuse(error.message);
      throw error;
    }
    this.quota.commit(list, this.now());
  }

  /**
   * Count this sponsored transaction and, when it swaps, require the Jupiter
   * platform fee for the tier. `waiver` is set only after this service already
   * decided the fee route does not fit in the vault.
   */
  async admit(args: { proof: HolderProof | null; vaults: string[]; bytes: Uint8Array; ip?: string }) {
    const proved = this.readProof(args.proof);
    if (proved && args.vaults.length && !args.vaults.every((vault) => proved.includes(vault))) {
      // The binding is for other accounts. It does not raise this vault's tier.
      return this.admit({ ...args, proof: null });
    }
    let balance = 0n;
    let supply = 0n;
    let tier = standardTier();
    if (proved) {
      try {
        const read = await this.balanceOf(proved);
        balance = read.balance;
        supply = read.supply;
        tier = read.supplyKnown ? pricedTier(balance, supply) : standardTier();
      } catch {
        tier = standardTier();
        supply = this.supplyCache?.raw ?? 0n;
      }
    }
    const keys = quotaKeys(args.vaults, proved);
    if (args.ip && tier.dailySponsored != null) keys.push(`ip:${args.ip}`);
    try {
      this.quota.assertWithin(keys, tier.dailySponsored, supply, this.now());
    } catch (error) {
      if (error instanceof QuotaError) throw new RelayRefuse(error.message);
      throw error;
    }
    const swaps = jupiterInstructions(args.bytes, this.opts.programId);
    if (swaps.length) await this.requireFee(swaps, tier.swapFeeBps);
    this.quota.commit(keys, this.now());
  }

  private readProof(proof: HolderProof | null): string[] | null {
    if (!proof) return null;
    try { return verifyHolderProof(proof, Math.floor(this.now() / 1000), this.opts.programId); }
    catch (error) {
      if (error instanceof RelayRefuse && error.message === "This $AETHER check expired. Review it again.") throw error;
      return null;
    }
  }

  private async balanceOf(owners: string[] | null): Promise<{ balance: bigint; supply: bigint; supplyKnown: boolean }> {
    const supply = await this.readSupply();
    if (!owners?.length) return { balance: 0n, supply: supply.raw, supplyKnown: supply.known };
    const amounts: bigint[] = [];
    for (const owner of owners) amounts.push(await this.ownerBalance(owner));
    return { balance: sumBalances(amounts), supply: supply.raw, supplyKnown: supply.known };
  }

  /**
   * Live supply when the cluster answers. A failed read reuses the last good
   * figure. With nothing cached, the share cannot be priced and actions stay
   * on the standard fee.
   */
  private async readSupply(): Promise<{ raw: bigint; known: boolean }> {
    const cached = this.supplyCache;
    if (cached && cached.raw > 0n && this.now() - cached.at < HOLDER_SUPPLY_CACHE_MS) {
      return { raw: cached.raw, known: true };
    }
    try {
      let raw = 0n;
      if (this.opts.balances) raw = (await this.opts.balances([])).supply;
      else if (!this.opts.rpcUrl) return cached && cached.raw > 0n ? { raw: cached.raw, known: true } : { raw: 0n, known: false };
      else raw = await rpcSupply(this.opts.rpcUrl);
      if (raw <= 0n) return cached && cached.raw > 0n ? { raw: cached.raw, known: true } : { raw: 0n, known: false };
      this.supplyCache = { at: this.now(), raw };
      return { raw, known: true };
    } catch {
      if (cached && cached.raw > 0n) return { raw: cached.raw, known: true };
      return { raw: 0n, known: false };
    }
  }

  private async ownerBalance(owner: string): Promise<bigint> {
    const cached = this.perOwner.get(owner);
    if (cached && this.now() - cached.at < HOLDER_BALANCE_CACHE_MS) return cached.amount;
    let amount = 0n;
    if (this.opts.balances) {
      const read = await this.opts.balances([owner]);
      amount = read.amounts[0] ?? 0n;
    } else if (this.opts.rpcUrl) {
      amount = await rpcBalance(this.opts.rpcUrl, owner);
    }
    this.perOwner.set(owner, { at: this.now(), amount });
    return amount;
  }

  private async requireFee(ixs: JupiterIx[], requiredBps: number) {
    const swaps: { ix: JupiterIx; fee: ParsedSwapFee }[] = [];
    let ledgerAccount: PublicKey | null = null;
    let sawSwap = false;
    for (const ix of ixs) {
      const ledger = ledgerTokenAccount(ix);
      if (ledger) {
        if (sawSwap || ledgerAccount) throw new RelayRefuse(HOLDER_COPY.feeMismatch);
        ledgerAccount = ledger;
        continue;
      }
      const fee = readJupiterFee(ix);
      // A 0% tier may use a Jupiter instruction this build does not decode.
      // Any lower tier has to be a known swap whose last byte is the platform fee.
      if (!fee) {
        if (requiredBps > 0) throw new RelayRefuse(HOLDER_COPY.feeUnchecked);
        continue;
      }
      sawSwap = true;
      swaps.push({ ix, fee });
    }
    if (requiredBps === 0) return;
    if (swaps.length === 2) {
      await this.requireHop(swaps[0]!.fee, swaps[1]!.fee, ledgerAccount, requiredBps);
      return;
    }
    if (swaps.length !== 1) throw new RelayRefuse(HOLDER_COPY.feeMismatch);
    const fee = swaps[0]!.fee;
    if (this.allowLegacySwapFees && fee.bps === 0) return;
    if (fee.bps < requiredBps) throw new RelayRefuse(HOLDER_COPY.feeMismatch);
    if (await this.feeAccountMatches(fee)) return;
    if (this.allowLegacySwapFees && await this.legacyFeeAccountMatches(fee)) return;
    throw new RelayRefuse(HOLDER_COPY.feeMismatch);
  }

  /** One paid swap into WSOL, then one unpaid ledger swap out of the same WSOL account. */
  private async requireHop(first: ParsedSwapFee, second: ParsedSwapFee, ledgerAccount: PublicKey | null, requiredBps: number) {
    if (first.bps < requiredBps || first.destMint !== WSOL) throw new RelayRefuse(HOLDER_COPY.feeMismatch);
    if (!(await this.feeAccountMatches(first))) throw new RelayRefuse(HOLDER_COPY.feeMismatch);
    if (second.bps !== 0 || second.sourceMint !== WSOL || !second.ledger) throw new RelayRefuse(HOLDER_COPY.feeMismatch);
    if (!first.user || !second.user || !first.user.equals(second.user)) throw new RelayRefuse(HOLDER_COPY.feeMismatch);
    if (!first.destToken || !second.sourceToken || !first.destToken.equals(second.sourceToken)) throw new RelayRefuse(HOLDER_COPY.feeMismatch);
    if (!ledgerAccount || !ledgerAccount.equals(first.destToken)) throw new RelayRefuse(HOLDER_COPY.feeMismatch);
    if (first.quotedOut == null || first.quotedOut <= 0n) throw new RelayRefuse(HOLDER_COPY.feeMismatch);
    if (second.inAmount != null && second.inAmount > first.quotedOut) throw new RelayRefuse(HOLDER_COPY.feeMismatch);
  }

  private async feeAccountMatches(fee: ParsedSwapFee): Promise<boolean> {
    if (!fee.feeAccount) return false;
    const mintText = feeMintFor(fee.sourceMint, fee.destMint);
    if (!mintText) return false;
    return this.feeAccountForMint(fee, mintText);
  }

  /** 0.3.4 charged the output token when neither side was SOL, USDC, or USDT. */
  private async legacyFeeAccountMatches(fee: ParsedSwapFee): Promise<boolean> {
    if (!fee.feeAccount || !fee.destMint) return false;
    return this.feeAccountForMint(fee, fee.destMint);
  }

  private feeAccountForMint(fee: ParsedSwapFee, mintText: string): boolean {
    if (!fee.feeAccount) return false;
    let mint: PublicKey;
    try { mint = new PublicKey(mintText); }
    catch { return false; }
    const programs = [TOKEN_PROGRAM, TOKEN_2022];
    if (fee.tokenProgram && !programs.some((program) => program.equals(fee.tokenProgram!))) programs.unshift(fee.tokenProgram);
    return programs.some((program) => associatedTokenAddress(this.feeWallet, mint, program).equals(fee.feeAccount!));
  }
}

async function rpc(url: string, method: string, params: unknown[]): Promise<unknown> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = await res.json() as { result?: unknown; error?: { message?: string } };
  if (body.error) throw new RelayRefuse("could not read $AETHER balances");
  return body.result;
}

async function rpcSupply(url: string): Promise<bigint> {
  const result = await rpc(url, "getTokenSupply", [AETHER_MINT]) as { value?: { amount?: string } };
  const amount = result?.value?.amount;
  if (!amount || !/^[0-9]+$/.test(amount)) throw new RelayRefuse("could not read $AETHER balances");
  return BigInt(amount);
}

async function rpcBalance(url: string, owner: string): Promise<bigint> {
  let total = 0n;
  for (const programId of [TOKEN_PROGRAM.toBase58(), TOKEN_2022.toBase58()]) {
    let result: { value?: { account?: { data?: [string, string] } }[] };
    try {
      result = await rpc(url, "getTokenAccountsByOwner", [owner, { programId }, { encoding: "base64" }]) as typeof result;
    } catch {
      continue;
    }
    for (const row of result?.value ?? []) {
      const raw = row.account?.data?.[0];
      if (!raw) continue;
      const data = Buffer.from(raw, "base64");
      if (data.length < 72) continue;
      if (!data.subarray(0, 32).equals(new PublicKey(AETHER_MINT).toBuffer())) continue;
      total += data.readBigUInt64LE(64);
    }
  }
  return total;
}

export { quotaMessage, unlimitedHoldText, rawForShare, formatRaw };
