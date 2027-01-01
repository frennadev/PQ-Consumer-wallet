// Self-hosted Starknet gas sponsoring. The relayer's own account pays STRK to
 // deploy a new OpenZeppelin account through the UDC, or to submit a classical
 // account's SNIP-9 V2 upgrade. Secrets never leave the process and are never
 // written to a response or a log line.
 import { createHash, randomBytes } from "node:crypto";
 import {
   Account,
   CallData,
   RpcProvider,
   constants,
   hash,
   num,
   outsideExecution,
   OutsideExecutionVersion,
   shortString,
   typedData,
   type Call,
   type OutsideExecutionOptions,
   type OutsideTransaction,
   type TypedData,
 } from "starknet";
 import { RelayRefuse } from "./policy.js";
 
/** Plain OpenZeppelin account class (same hash on Sepolia and mainnet). */
export const OZ_ACCOUNT_CLASS = "0x05b4b537eaa2399e3aa99c4e2e0208ebd6c71bc1467938cd52c798c601e43564";

/**
 * HybridMigratableAccount V2 (SNIP-9). Keep in sync with packages/kit/src/release.ts
 * HYBRID_V2_CLASS. Relayer does not depend on the kit package.
 */
export const HYBRID_V2_CLASS = "0x5744885e1bc963980214b9a2462d0825f1299ab2faec5cd085469844518247";
 
 const HYBRID_CLASS = {
   sepolia: "0x5faf94f20ce4b58b22805b4199b889adb302904301890d3d723bea7b62a9f72",
   mainnet: "0x5045c724cbb4f395231cbdfe41bfd5ca2799a97ac5cd8331356613581fb40d8",
 } as const;
 
 const VERIFIERS = {
   sepolia: [
     "0x2255fc213bf39d1df2129c9e068b363f2b11a27b70b4b2c48df8ea4275f1c92", // shake-baseline
     "0x333aa6a603a1edcf37867d774d65220528e684ed496f5d8a73ce24fcafb0fb1", // shake-pf-small-v1
   ],
   mainnet: [
     "0x57ee28a53d97b8a6d209cbbce454767546abad45332f32e394028b59c987a4c",
     "0x4321d51ad923202d31007b907a1bd39dcba06bb7e0cf090aadb33c1fbdd451b",
   ],
 } as const;
 
const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const ETH = "0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7";
const AVNU_EXCHANGE = {
  mainnet: "0x4270219d365d6b017231b52e92b3fb5d7c8378b05e9abc97724537a80e93b0f",
  sepolia: "0x2c56e8b00dbe2a71e57472685378fc8988bba947e9a99b26a00fade2b4fe7c2",
} as const;
const UPGRADE_SELECTOR = hash.getSelectorFromName("upgrade");
const MIGRATE_SELECTOR = hash.getSelectorFromName("migrate");
const TRANSFER_SELECTOR = hash.getSelectorFromName("transfer");
const APPROVE_SELECTOR = hash.getSelectorFromName("approve");
const INCREASE_ALLOWANCE_SELECTOR = hash.getSelectorFromName("increase_allowance");
const INCREASE_ALLOWANCE_CAMEL_SELECTOR = hash.getSelectorFromName("increaseAllowance");
const MULTI_ROUTE_SWAP_SELECTOR = hash.getSelectorFromName("multi_route_swap");
const ROTATE_FALCON_SELECTOR = hash.getSelectorFromName("rotate_falcon_public_key");
const ROTATE_ECDSA_SELECTOR = hash.getSelectorFromName("rotate_ecdsa_public_key");
const VALID_SIGNATURE = BigInt(shortString.encodeShortString("VALID"));
const VALIDATED_SIGNATURE = BigInt(shortString.encodeShortString("VALIDATED"));
 
 const FALCON_FELT_COUNT = 29;
 const PROOF_FELT_COUNT = 62;
 const BUILD_TTL_MS = 15 * 60_000;
 const BALANCE_CACHE_MS = 5 * 60_000;
 const FEE_PRICE_MARGIN = 1.5;
 
 export type SponsorNetwork = "mainnet" | "sepolia";
 
 export interface SponsorCall {
   to?: string;
   selector?: string;
   contractAddress?: string;
   entrypoint?: string;
   calldata?: unknown;
 }
 
 export interface DeployRequest {
   address: string;
   classHash: string;
   salt: string;
   calldata: string[];
   network: SponsorNetwork;
 }
 
export interface UpgradeBuildRequest {
  address: string;
  calls: SponsorCall[];
  network: SponsorNetwork;
}

export interface TxBuildRequest {
  address: string;
  calls: SponsorCall[];
  network: SponsorNetwork;
}
 
 export interface StarknetSponsorOptions {
   privateKey: string;
   address: string;
   rpcUrl: string;
   maxFeeFri: bigint;
   minBalanceFri: bigint;
   now?: () => number;
   /** Test double. Production builds an Account against rpcUrl. */
   account?: Account;
   provider?: RpcProvider;
   randomNonce?: () => string;
 }
 
 export interface SponsorSnapshot {
   builds?: never;
   balance?: { at: number; fri: string } | null;
 }
 
interface StoredBuild {
  id: string;
  address: string;
  network: SponsorNetwork;
  typedData: TypedData;
  outside: OutsideTransaction;
  expires: number;
  used: boolean;
  kind: "tx" | "upgrade";
}
 
 function sameFelt(a: string | bigint, b: string | bigint): boolean {
   try { return BigInt(a) === BigInt(b); }
   catch { return false; }
 }
 
 function asHex(value: string | number | bigint): string {
   return num.toHex(value);
 }
 
 function normalizeFelt(value: unknown): string {
   if (typeof value === "number" || typeof value === "bigint") return asHex(value);
   if (typeof value !== "string" || !value) throw new RelayRefuse("bad call");
   if (/^0x[0-9a-fA-F]+$/.test(value) || /^[0-9]+$/.test(value)) return asHex(BigInt(value));
   throw new RelayRefuse("bad call");
 }
 
 function normalizeCalldata(raw: unknown): string[] {
   if (!Array.isArray(raw)) throw new RelayRefuse("bad call");
   return raw.map((item) => normalizeFelt(item));
 }
 
 function callTarget(call: SponsorCall): string {
   const to = call.to ?? call.contractAddress;
   if (typeof to !== "string" || !to) throw new RelayRefuse("bad call");
   return normalizeFelt(to);
 }
 
 function callSelector(call: SponsorCall): string {
   if (typeof call.selector === "string" && call.selector) {
     if (/^0x[0-9a-fA-F]+$/.test(call.selector) || /^[0-9]+$/.test(call.selector)) return normalizeFelt(call.selector);
     return hash.getSelectorFromName(call.selector);
   }
   if (typeof call.entrypoint === "string" && call.entrypoint) return hash.getSelectorFromName(call.entrypoint);
   throw new RelayRefuse("bad call");
 }
 
 function chainId(network: SponsorNetwork): string {
   return network === "sepolia" ? constants.StarknetChainId.SN_SEPOLIA : constants.StarknetChainId.SN_MAIN;
 }
 
 function hybridClass(network: SponsorNetwork): string {
   return HYBRID_CLASS[network];
 }
 
 function allowedVerifiers(network: SponsorNetwork): readonly string[] {
   return VERIFIERS[network];
 }
 
 export function scrubSponsorText(text: string, secrets: string[]): string {
   let out = text.replace(/https?:\/\/\S+/g, "[rpc]");
   for (const secret of secrets) {
     if (secret && out.includes(secret)) out = out.split(secret).join("[key]");
   }
   return out;
 }
 
 export function expectedDeployAddress(salt: string, classHash: string, calldata: string[]): string {
   return asHex(hash.calculateContractAddressFromHash(salt, classHash, calldata, 0));
 }
 
 /** Throws RelayRefuse when the deploy body is not a plain OZ account this wallet creates. */
 export function assertDeployShape(req: DeployRequest): { salt: string; classHash: string; calldata: string[]; address: string } {
   if (req.network !== "mainnet" && req.network !== "sepolia") throw new RelayRefuse("network is not allowed");
   let salt: string;
   let classHash: string;
   let address: string;
   let calldata: string[];
   try {
     salt = normalizeFelt(req.salt);
     classHash = normalizeFelt(req.classHash);
     address = normalizeFelt(req.address);
     calldata = normalizeCalldata(req.calldata);
   } catch (error) {
     if (error instanceof RelayRefuse) throw error;
     throw new RelayRefuse("bad deploy");
   }
   if (!sameFelt(classHash, OZ_ACCOUNT_CLASS)) throw new RelayRefuse("class is not allowed");
   if (calldata.length !== 1 || !sameFelt(calldata[0]!, salt)) throw new RelayRefuse("constructor is not allowed");
   const expected = expectedDeployAddress(salt, OZ_ACCOUNT_CLASS, [salt]);
   if (!sameFelt(address, expected)) throw new RelayRefuse("address does not match class and salt");
   return { salt, classHash: OZ_ACCOUNT_CLASS, calldata: [salt], address: expected };
 }
 
 function assertFelt(value: string): void {
   BigInt(value);
 }
 
 function isAllowedVerifier(network: SponsorNetwork, value: string): boolean {
   return allowedVerifiers(network).some((row) => sameFelt(row, value));
 }
 
 /**
  * Migration shape from packages/kit/src/account.ts migrationCalls.
  * OZ: upgrade(hybrid) then migrate(ecdsa, falcon[], verifier, proof[]).
  * Argent: upgrade(hybrid, len, ...migrationArgs).
  */
 export function assertMigrationCalls(address: string, calls: SponsorCall[], network: SponsorNetwork): Call[] {
   if (network !== "mainnet" && network !== "sepolia") throw new RelayRefuse("network is not allowed");
   if (!Array.isArray(calls) || !calls.length) throw new RelayRefuse("calls are not allowed");
   const hybrid = hybridClass(network);
   const self = normalizeFelt(address);
   const parsed = calls.map((call) => {
     const to = callTarget(call);
     if (!sameFelt(to, self)) throw new RelayRefuse("calls are not allowed");
     return {
       contractAddress: self,
       selector: callSelector(call),
       calldata: normalizeCalldata(call.calldata),
     };
   });
 
   const asCall = (row: { contractAddress: string; selector: string; calldata: string[] }, entrypoint: string): Call => ({
     contractAddress: row.contractAddress,
     entrypoint,
     calldata: row.calldata,
   });
 
   if (parsed.length === 2) {
     const [upgrade, migrate] = parsed;
     if (!sameFelt(upgrade!.selector, UPGRADE_SELECTOR)) throw new RelayRefuse("calls are not allowed");
     if (!sameFelt(migrate!.selector, MIGRATE_SELECTOR)) throw new RelayRefuse("calls are not allowed");
     if (upgrade!.calldata.length !== 1 || !sameFelt(upgrade!.calldata[0]!, hybrid)) throw new RelayRefuse("calls are not allowed");
     assertMigrateArgs(migrate!.calldata, network);
     return [asCall(upgrade!, "upgrade"), asCall(migrate!, "migrate")];
   }
 
   if (parsed.length === 1) {
     const [upgrade] = parsed;
     if (!sameFelt(upgrade!.selector, UPGRADE_SELECTOR)) throw new RelayRefuse("calls are not allowed");
     if (upgrade!.calldata.length < 2) throw new RelayRefuse("calls are not allowed");
     if (!sameFelt(upgrade!.calldata[0]!, hybrid)) throw new RelayRefuse("calls are not allowed");
     const len = Number(BigInt(upgrade!.calldata[1]!));
     if (!Number.isInteger(len) || len < 1 || upgrade!.calldata.length !== 2 + len) throw new RelayRefuse("calls are not allowed");
     assertMigrateArgs(upgrade!.calldata.slice(2), network);
     return [asCall(upgrade!, "upgrade")];
   }
 
   throw new RelayRefuse("calls are not allowed");
 }
 
 function isAllowedToken(value: string): boolean {
  return sameFelt(value, STRK) || sameFelt(value, ETH);
}

function isApproveSelector(selector: string): boolean {
  return sameFelt(selector, APPROVE_SELECTOR)
    || sameFelt(selector, INCREASE_ALLOWANCE_SELECTOR)
    || sameFelt(selector, INCREASE_ALLOWANCE_CAMEL_SELECTOR);
}

function isRotationSelector(selector: string): boolean {
  return sameFelt(selector, ROTATE_FALCON_SELECTOR) || sameFelt(selector, ROTATE_ECDSA_SELECTOR);
}

function approveEntrypoint(selector: string): string {
  if (sameFelt(selector, APPROVE_SELECTOR)) return "approve";
  if (sameFelt(selector, INCREASE_ALLOWANCE_SELECTOR)) return "increase_allowance";
  return "increaseAllowance";
}

function rotationEntrypoint(selector: string): string {
  return sameFelt(selector, ROTATE_FALCON_SELECTOR) ? "rotate_falcon_public_key" : "rotate_ecdsa_public_key";
}

function avnuExchange(network: SponsorNetwork): string {
  return AVNU_EXCHANGE[network];
}

/**
 * `multi_route_swap` layout:
 *   0 sell token, 1-2 sell amount, 3 buy token, 4-5 buy amount, 6-7 min amount,
 *   8 beneficiary, 9 integrator_fee_amount_bps, 10 integrator_fee_recipient, 11 routes length.
 */
function assertMultiRouteSwap(calldata: string[], account: string): void {
  if (calldata.length < 12) throw new RelayRefuse("calls are not allowed");
  if (!isAllowedToken(calldata[0]!) || !isAllowedToken(calldata[3]!)) throw new RelayRefuse("calls are not allowed");
  if (!sameFelt(calldata[8]!, account)) throw new RelayRefuse("calls are not allowed");
  try {
    if (BigInt(calldata[9]!) !== 0n) throw new RelayRefuse("calls are not allowed");
  } catch (error) {
    if (error instanceof RelayRefuse) throw error;
    throw new RelayRefuse("calls are not allowed");
  }
}

type SponsoredTxKind = "transfer" | "swap" | "rotation";

function classifySponsoredCall(
  row: { to: string; selector: string },
  self: string,
  network: SponsorNetwork,
): SponsoredTxKind {
  if (sameFelt(row.selector, TRANSFER_SELECTOR) && isAllowedToken(row.to)) return "transfer";
  if (isApproveSelector(row.selector) && isAllowedToken(row.to)) return "swap";
  if (sameFelt(row.selector, MULTI_ROUTE_SWAP_SELECTOR) && sameFelt(row.to, avnuExchange(network))) return "swap";
  if (sameFelt(row.to, self) && isRotationSelector(row.selector)) return "rotation";
  throw new RelayRefuse("calls are not allowed");
}

/**
 * Everyday HYBRID_V2 calls this sponsor will pay for: a STRK/ETH transfer, an
 * AVNU STRK/ETH swap, or Falcon/ECDSA key rotation. Categories cannot mix.
 */
export function assertSponsoredTxCalls(address: string, calls: SponsorCall[], network: SponsorNetwork): Call[] {
  if (network !== "mainnet" && network !== "sepolia") throw new RelayRefuse("network is not allowed");
  if (!Array.isArray(calls) || !calls.length) throw new RelayRefuse("calls are not allowed");
  const self = normalizeFelt(address);
  const parsed = calls.map((call) => ({
    to: callTarget(call),
    selector: callSelector(call),
    calldata: normalizeCalldata(call.calldata),
  }));
  const kinds = parsed.map((row) => classifySponsoredCall(row, self, network));
  if (kinds.some((kind) => kind !== kinds[0])) throw new RelayRefuse("calls are not allowed");
  const kind = kinds[0]!;

  if (kind === "transfer") {
    if (parsed.length !== 1) throw new RelayRefuse("calls are not allowed");
    const row = parsed[0]!;
    if (row.calldata.length !== 3) throw new RelayRefuse("calls are not allowed");
    return [{ contractAddress: row.to, entrypoint: "transfer", calldata: row.calldata }];
  }

  if (kind === "swap") {
    if (parsed.length < 1 || parsed.length > 2) throw new RelayRefuse("calls are not allowed");
    const swap = parsed[parsed.length - 1]!;
    if (!sameFelt(swap.selector, MULTI_ROUTE_SWAP_SELECTOR) || !sameFelt(swap.to, avnuExchange(network))) {
      throw new RelayRefuse("calls are not allowed");
    }
    assertMultiRouteSwap(swap.calldata, self);
    const out: Call[] = [];
    if (parsed.length === 2) {
      const approve = parsed[0]!;
      if (!isApproveSelector(approve.selector) || !isAllowedToken(approve.to)) {
        throw new RelayRefuse("calls are not allowed");
      }
      if (approve.calldata.length !== 3) throw new RelayRefuse("calls are not allowed");
      if (!sameFelt(approve.calldata[0]!, avnuExchange(network))) throw new RelayRefuse("calls are not allowed");
      if (!sameFelt(approve.to, swap.calldata[0]!)) throw new RelayRefuse("calls are not allowed");
      out.push({ contractAddress: approve.to, entrypoint: approveEntrypoint(approve.selector), calldata: approve.calldata });
    }
    out.push({ contractAddress: swap.to, entrypoint: "multi_route_swap", calldata: swap.calldata });
    return out;
  }

  if (kind === "rotation") {
    if (parsed.length < 1 || parsed.length > 2) throw new RelayRefuse("calls are not allowed");
    return parsed.map((row) => {
      if (!sameFelt(row.to, self) || !isRotationSelector(row.selector)) throw new RelayRefuse("calls are not allowed");
      return { contractAddress: self, entrypoint: rotationEntrypoint(row.selector), calldata: row.calldata };
    });
  }

  throw new RelayRefuse("calls are not allowed");
}

function assertMigrateArgs(args: string[], network: SponsorNetwork): void {
   // [ecdsa, falconLen, falcon..., verifier, proofLen, proof...]
   if (args.length < 2 + FALCON_FELT_COUNT + 1 + 1 + PROOF_FELT_COUNT) throw new RelayRefuse("calls are not allowed");
   try {
     assertFelt(args[0]!);
     const falconLen = Number(BigInt(args[1]!));
     if (falconLen !== FALCON_FELT_COUNT) throw new RelayRefuse("calls are not allowed");
     const verifierAt = 2 + falconLen;
     const verifier = args[verifierAt];
     if (!verifier || !isAllowedVerifier(network, verifier)) throw new RelayRefuse("calls are not allowed");
     const proofLen = Number(BigInt(args[verifierAt + 1]!));
     if (proofLen !== PROOF_FELT_COUNT) throw new RelayRefuse("calls are not allowed");
     if (args.length !== verifierAt + 2 + proofLen) throw new RelayRefuse("calls are not allowed");
     for (const item of args) assertFelt(item);
   } catch (error) {
     if (error instanceof RelayRefuse) throw error;
     throw new RelayRefuse("calls are not allowed");
   }
 }
 
 export function maxFeeFri(bounds: {
   l1_gas?: { max_amount?: string | number; max_price_per_unit?: string | number };
   l2_gas?: { max_amount?: string | number; max_price_per_unit?: string | number };
   l1_data_gas?: { max_amount?: string | number; max_price_per_unit?: string | number };
 }, tip = 0n): bigint {
   const part = (row?: { max_amount?: string | number; max_price_per_unit?: string | number }) =>
     BigInt(row?.max_amount ?? 0) * BigInt(row?.max_price_per_unit ?? 0);
   return part(bounds.l1_gas) + part(bounds.l2_gas) + part(bounds.l1_data_gas) + BigInt(bounds.l2_gas?.max_amount ?? 0) * tip;
 }
 
 function bumpPrice(bounds: any): any {
   const bump = (row: any) => {
     if (!row) return row;
     const price = BigInt(row.max_price_per_unit ?? 0);
     const next = (price * BigInt(Math.round(FEE_PRICE_MARGIN * 100))) / 100n;
     return { ...row, max_price_per_unit: asHex(next) };
   };
   return {
     ...bounds,
     l1_gas: bump(bounds?.l1_gas),
     l2_gas: bump(bounds?.l2_gas),
     l1_data_gas: bump(bounds?.l1_data_gas),
   };
 }
 
 function randomFeltHex(): string {
   return asHex(BigInt(`0x${randomBytes(31).toString("hex")}`));
 }
 
 function buildId(): string {
   return createHash("sha256").update(randomBytes(32)).digest("hex").slice(0, 32);
 }
 
 export class StarknetSponsor {
   readonly address: string;
   private readonly privateKey: string;
   private readonly rpcUrl: string;
   private readonly maxFeeFri: bigint;
   private readonly minBalanceFri: bigint;
   private readonly now: () => number;
   private readonly provider: RpcProvider;
   private readonly account: Account;
   private readonly randomNonce: () => string;
   private readonly secrets: string[];
   private queue: Promise<unknown> = Promise.resolve();
   private localNonce: bigint | null = null;
   private builds = new Map<string, StoredBuild>();
   private balanceCache: { at: number; fri: bigint } | null = null;
   private availableCache = true;
   private classDeclCache: { at: number; ok: boolean } | null = null;
 
   constructor(opts: StarknetSponsorOptions) {
     this.privateKey = opts.privateKey;
     this.address = asHex(opts.address);
     this.rpcUrl = opts.rpcUrl;
     this.maxFeeFri = opts.maxFeeFri;
     this.minBalanceFri = opts.minBalanceFri;
     this.now = opts.now ?? Date.now;
     this.randomNonce = opts.randomNonce ?? randomFeltHex;
     this.secrets = [opts.privateKey, opts.rpcUrl].filter(Boolean);
     this.provider = opts.provider ?? new RpcProvider({ nodeUrl: opts.rpcUrl });
     this.account = opts.account ?? new Account({
       provider: this.provider,
       address: this.address,
       signer: opts.privateKey,
       cairoVersion: "1",
     });
   }
 
   /** Boot check: account deployed, public key matches, balance above minimum. */
   async warm(): Promise<{ ok: boolean; address: string }> {
     try {
       const classHash = await this.provider.getClassHashAt(this.address);
       if (!classHash) {
         this.availableCache = false;
         console.warn("starknetSponsor=false reason=not-deployed");
         return { ok: false, address: this.address };
       }
       const pub = await this.account.signer.getPubKey();
       const onChain = await this.provider.callContract({
         contractAddress: this.address,
         entrypoint: "get_public_key",
         calldata: [],
       }).catch(() => null);
       if (onChain?.[0] && !sameFelt(onChain[0], pub)) {
         this.availableCache = false;
         console.warn("starknetSponsor=false reason=key-mismatch");
         return { ok: false, address: this.address };
       }
       const balance = await this.strkBalance(true);
       const ok = balance >= this.minBalanceFri;
       this.availableCache = ok;
       if (!ok) console.warn("starknetSponsor=false reason=low-balance");
       else console.log(`starknetSponsor=true address=${this.address}`);
       return { ok, address: this.address };
     } catch (error) {
       this.availableCache = false;
       console.warn(`starknetSponsor=false reason=boot-failed detail=${this.scrub(error)}`);
       return { ok: false, address: this.address };
     }
   }
 
   async isAvailable(): Promise<boolean> {
     if (!this.availableCache && this.balanceCache && this.now() - this.balanceCache.at < BALANCE_CACHE_MS) {
       return false;
     }
     try {
       const balance = await this.strkBalance(false);
       const ok = balance >= this.minBalanceFri;
       if (this.availableCache !== ok) {
         this.availableCache = ok;
         if (!ok) console.warn("starknetSponsor=false reason=low-balance");
       }
       return ok;
     } catch {
       this.availableCache = false;
       return false;
     }
   }

   /** Everyday txs need a funded sponsor and a declared HYBRID_V2 class. */
   async txAvailable(): Promise<boolean> {
     if (!(await this.isAvailable())) return false;
     return this.hybridV2Declared();
   }
 
   async deploy(req: DeployRequest): Promise<{ status: "already-deployed" } | { transaction_hash: string; feeFri: bigint }> {
     const shape = assertDeployShape(req);
     const existing = await this.classHashAt(shape.address);
     if (existing) return { status: "already-deployed" };
     const call: Call = {
       contractAddress: constants.UDC.ADDRESS,
       entrypoint: constants.UDC.ENTRYPOINT,
       calldata: CallData.compile({
         classHash: shape.classHash,
         salt: shape.salt,
         unique: 0,
         calldata: shape.calldata,
       }),
     };
     return this.submitInvoke([call]);
   }
 
   async buildUpgrade(req: UpgradeBuildRequest): Promise<{ buildId: string; typed_data: TypedData; parameters: Record<string, unknown> }> {
     const calls = assertMigrationCalls(req.address, req.calls, req.network);
     const address = normalizeFelt(req.address);
     const classHash = await this.classHashAt(address);
     if (!classHash || !sameFelt(classHash, OZ_ACCOUNT_CLASS)) throw new RelayRefuse("account is not a classical OpenZeppelin account");
     const nowSec = Math.floor(this.now() / 1000);
     const options: OutsideExecutionOptions = {
       caller: this.address,
       execute_after: nowSec - 60,
       execute_before: nowSec + 15 * 60,
     };
     const snipNonce = this.randomNonce();
     const typed = outsideExecution.getTypedData(chainId(req.network), options, snipNonce, calls, OutsideExecutionVersion.V2);
     const outside: OutsideTransaction = {
       outsideExecution: {
         caller: options.caller!,
         nonce: snipNonce,
         execute_after: options.execute_after!,
         execute_before: options.execute_before!,
         calls: calls.map((call) => outsideExecution.getOutsideCall(call)),
       },
       signature: [],
       signerAddress: address,
       version: OutsideExecutionVersion.V2,
     };
     const id = buildId();
     this.builds.set(id, {
       id,
       address,
       network: req.network,
       typedData: typed,
       outside,
       expires: this.now() + BUILD_TTL_MS,
       used: false,
       kind: "upgrade",
     });
     this.pruneBuilds();
     return {
       buildId: id,
       typed_data: typed,
       parameters: { version: "0x1", fee_mode: { mode: "sponsored" }, build_id: id, starknet_sponsor: true },
     };
   }
 
   async executeUpgrade(args: { buildId: string; signature: unknown }): Promise<{ transaction_hash: string; feeFri: bigint }> {
     return this.executeStored(args, "upgrade");
   }

   async buildTx(req: TxBuildRequest): Promise<{ buildId: string; typed_data: TypedData; parameters: Record<string, unknown> }> {
     const calls = assertSponsoredTxCalls(req.address, req.calls, req.network);
     const address = normalizeFelt(req.address);
     const classHash = await this.classHashAt(address);
     if (!classHash || !sameFelt(classHash, HYBRID_V2_CLASS)) throw new RelayRefuse("account is not a hybrid v2 account");
     if (!(await this.hybridV2Declared())) throw new RelayRefuse("starknet sponsor is not available");
     const nowSec = Math.floor(this.now() / 1000);
     const options: OutsideExecutionOptions = {
       caller: this.address,
       execute_after: nowSec - 60,
       execute_before: nowSec + 15 * 60,
     };
     const snipNonce = this.randomNonce();
     const typed = outsideExecution.getTypedData(chainId(req.network), options, snipNonce, calls, OutsideExecutionVersion.V2);
     const outside: OutsideTransaction = {
       outsideExecution: {
         caller: options.caller!,
         nonce: snipNonce,
         execute_after: options.execute_after!,
         execute_before: options.execute_before!,
         calls: calls.map((call) => outsideExecution.getOutsideCall(call)),
       },
       signature: [],
       signerAddress: address,
       version: OutsideExecutionVersion.V2,
     };
     const id = buildId();
     this.builds.set(id, {
       id,
       address,
       network: req.network,
       typedData: typed,
       outside,
       expires: this.now() + BUILD_TTL_MS,
       used: false,
       kind: "tx",
     });
     this.pruneBuilds();
     return {
       buildId: id,
       typed_data: typed,
       parameters: {
         version: "0x1",
         fee_mode: { mode: "sponsored" },
         build_id: id,
         starknet_sponsor: true,
         starknet_tx_sponsor: true,
       },
     };
   }

   async executeTx(args: { buildId: string; signature: unknown }): Promise<{ transaction_hash: string; feeFri: bigint }> {
     if (!(await this.hybridV2Declared())) throw new RelayRefuse("starknet sponsor is not available");
     return this.executeStored(args, "tx");
   }

   private async executeStored(
     args: { buildId: string; signature: unknown },
     kind: "tx" | "upgrade",
   ): Promise<{ transaction_hash: string; feeFri: bigint }> {
     const build = this.builds.get(args.buildId);
     if (!build || build.kind !== kind) throw new RelayRefuse("build is not valid");
     if (build.used) throw new RelayRefuse("build was already used");
     if (build.expires <= this.now()) {
       this.builds.delete(build.id);
       throw new RelayRefuse("build expired");
     }
     const signature = normalizeSignature(args.signature);
     const messageHash = typedData.getMessageHash(build.typedData, build.address);
     await this.assertValidSignature(build.address, messageHash, signature);
     build.outside = { ...build.outside, signature };
     const calls = outsideExecution.buildExecuteFromOutsideCall(build.outside);
     const result = await this.submitInvoke(calls, { priceMargin: true });
     build.used = true;
     this.builds.delete(build.id);
     return result;
   }
 
   /** Paymaster compatibility: map AVNU-style bodies onto deploy / upgrade. */
   async handlePaymaster(method: string, params: unknown, network: SponsorNetwork): Promise<unknown> {
     if (method === "paymaster_isAvailable") return true;
     if (method === "paymaster_getSupportedTokens") return [];
     if (method === "paymaster_buildTransaction") {
       const body = params as { transaction?: { type?: string; deployment?: any; invoke?: any } };
       const type = body?.transaction?.type;
       if (type === "deploy_and_invoke") throw new RelayRefuse("method is not allowed");
       if (type === "deploy") {
         const deployment = body.transaction?.deployment;
         const shape = assertDeployShape({
           address: String(deployment?.address ?? ""),
           classHash: String(deployment?.class_hash ?? deployment?.classHash ?? ""),
           salt: String(deployment?.salt ?? ""),
           calldata: Array.isArray(deployment?.calldata) ? deployment.calldata.map(String) : [],
           network,
         });
         return {
           type: "deploy",
           deployment: {
             address: shape.address,
             class_hash: shape.classHash,
             salt: shape.salt,
             calldata: shape.calldata,
             version: 1,
             unique: "0x0",
           },
           parameters: { version: "0x1", fee_mode: { mode: "sponsored" }, starknet_sponsor: true },
         };
       }
       if (type === "invoke") {
         const invoke = body.transaction?.invoke;
         const built = await this.buildUpgrade({
           address: String(invoke?.user_address ?? ""),
           calls: Array.isArray(invoke?.calls) ? invoke.calls : [],
           network,
         });
         return {
           type: "invoke",
           typed_data: built.typed_data,
           parameters: built.parameters,
         };
       }
       throw new RelayRefuse("method is not allowed");
     }
     if (method === "paymaster_executeTransaction") {
       const body = params as { transaction?: { type?: string; deployment?: any; invoke?: any }; parameters?: { build_id?: string } };
       const type = body?.transaction?.type;
       if (type === "deploy_and_invoke") throw new RelayRefuse("method is not allowed");
       if (type === "deploy") {
         const deployment = body.transaction?.deployment;
         const result = await this.deploy({
           address: String(deployment?.address ?? ""),
           classHash: String(deployment?.class_hash ?? deployment?.classHash ?? ""),
           salt: String(deployment?.salt ?? ""),
           calldata: Array.isArray(deployment?.calldata) ? deployment.calldata.map(String) : [],
           network,
         });
         if ("status" in result) return { transaction_hash: "0x0", status: result.status };
         return { transaction_hash: result.transaction_hash, feeFri: result.feeFri };
       }
       if (type === "invoke") {
         const invoke = body.transaction?.invoke;
         const buildId = String(body.parameters?.build_id ?? "");
         if (!buildId) throw new RelayRefuse("build is not valid");
         // Ensure the typed data the client signed matches the stored build.
         const build = this.builds.get(buildId);
         if (!build) throw new RelayRefuse("build is not valid");
         if (invoke?.typed_data && JSON.stringify(invoke.typed_data) !== JSON.stringify(build.typedData)) {
           throw new RelayRefuse("typed data does not match build");
         }
         if (invoke?.user_address && !sameFelt(String(invoke.user_address), build.address)) {
           throw new RelayRefuse("build is not valid");
         }
         const result = await this.executeUpgrade({ buildId, signature: invoke?.signature });
         return { transaction_hash: result.transaction_hash, feeFri: result.feeFri };
       }
       throw new RelayRefuse("method is not allowed");
     }
     throw new RelayRefuse("method is not allowed");
   }
 
   scrub(error: unknown): string {
     const message = error instanceof Error ? error.message : String(error ?? "sponsor failed");
     return scrubSponsorText(message, this.secrets);
   }
 
   /** Read a stored build (used by execute routes and tests). */
   peekBuild(id: string): StoredBuild | undefined {
     return this.builds.get(id);
   }
 
   private pruneBuilds() {
     const t = this.now();
     for (const [id, row] of this.builds) {
       if (row.used || row.expires <= t) this.builds.delete(id);
     }
   }
 
   private async classHashAt(address: string): Promise<string | null> {
     try {
       const value = await this.provider.getClassHashAt(address);
       return value ? asHex(value) : null;
     } catch {
       return null;
     }
   }

   private async hybridV2Declared(): Promise<boolean> {
     if (this.classDeclCache && this.now() - this.classDeclCache.at < BALANCE_CACHE_MS) {
       return this.classDeclCache.ok;
     }
     try {
       const declared = await this.provider.getClassByHash(HYBRID_V2_CLASS);
       const ok = !!declared;
       this.classDeclCache = { at: this.now(), ok };
       return ok;
     } catch {
       this.classDeclCache = { at: this.now(), ok: false };
       return false;
     }
   }
 
   private async strkBalance(force: boolean): Promise<bigint> {
     if (!force && this.balanceCache && this.now() - this.balanceCache.at < BALANCE_CACHE_MS) {
       return this.balanceCache.fri;
     }
     const raw = await this.provider.callContract({
       contractAddress: STRK,
       entrypoint: "balance_of",
       calldata: CallData.compile({ account: this.address }),
     });
     const low = BigInt(raw[0] ?? 0);
     const high = BigInt(raw[1] ?? 0);
     const fri = low + (high << 128n);
     this.balanceCache = { at: this.now(), fri };
     return fri;
   }
 
   private async assertValidSignature(address: string, messageHash: string, signature: string[]) {
     let result: string[];
     try {
       result = await this.provider.callContract({
         contractAddress: address,
         entrypoint: "is_valid_signature",
         calldata: CallData.compile({ hash: messageHash, signature }),
       });
     } catch (error) {
       throw new RelayRefuse(`signature is not valid: ${this.scrub(error)}`);
     }
     const code = BigInt(result[0] ?? 0);
     // OZ returns 'VALID' shortstring; some classes return 1 or 'VALIDATED'.
     if (code !== 1n && code !== VALID_SIGNATURE && code !== VALIDATED_SIGNATURE) {
       throw new RelayRefuse("signature is not valid");
     }
   }
 
   private submitInvoke(calls: Call[], opts?: { priceMargin?: boolean }): Promise<{ transaction_hash: string; feeFri: bigint }> {
     return this.withNonce(async (nonce) => {
       const estimated = await this.account.estimateInvokeFee(calls, { nonce } as any);
       const bounds = opts?.priceMargin ? bumpPrice(estimated.resourceBounds) : estimated.resourceBounds;
       const fee = maxFeeFri(bounds as any, BigInt((estimated as any).tip ?? 0));
       if (fee > this.maxFeeFri) throw new RelayRefuse("fee is above the sponsor limit");
       const balance = await this.strkBalance(true);
       if (balance < this.minBalanceFri || balance < fee) {
         this.availableCache = false;
         throw new RelayRefuse("sponsor balance is too low");
       }
       const sent = await this.account.execute(calls, {
         nonce,
         resourceBounds: bounds,
       } as any);
       return { transaction_hash: String(sent.transaction_hash), feeFri: fee };
     });
   }
 
   private withNonce<T>(fn: (nonce: bigint) => Promise<T>): Promise<T> {
     const run = this.queue.then(() => this.runWithNonce(fn));
     this.queue = run.then(() => undefined, () => undefined);
     return run;
   }
 
   private async runWithNonce<T>(fn: (nonce: bigint) => Promise<T>): Promise<T> {
     if (this.localNonce == null) {
       this.localNonce = BigInt(await this.account.getNonce("pending"));
     }
     try {
       const result = await fn(this.localNonce);
       this.localNonce += 1n;
       return result;
     } catch (error) {
       const message = this.scrub(error).toLowerCase();
       if (message.includes("invalid nonce") || message.includes("nonce")) {
         this.localNonce = BigInt(await this.account.getNonce("pending"));
         const result = await fn(this.localNonce);
         this.localNonce += 1n;
         return result;
       }
       throw new RelayRefuse(this.scrub(error));
     }
   }
 }
 
 function normalizeSignature(raw: unknown): string[] {
   if (Array.isArray(raw)) return raw.map((item) => normalizeFelt(item));
   if (raw && typeof raw === "object") {
     const row = raw as { r?: unknown; s?: unknown };
     if (row.r != null && row.s != null) return [normalizeFelt(row.r), normalizeFelt(row.s)];
   }
   throw new RelayRefuse("signature is not valid");
 }
 
 export function readSponsorEnv(env: NodeJS.ProcessEnv = process.env): {
   enabled: boolean;
   privateKey: string;
   address: string;
   friPerHour: bigint;
   deploysPerIpPerDay: number;
   minBalanceFri: bigint;
   maxFeeFri: bigint;
 } | null {
   const enabled = env.STARKNET_SPONSOR_ENABLED?.trim() === "1";
   if (!enabled) return null;
   const privateKey = env.STARKNET_SPONSOR_PRIVATE_KEY?.trim() || "";
   const address = env.STARKNET_SPONSOR_ADDRESS?.trim() || "";
   if (!privateKey || !address) {
     console.warn("starknetSponsor=false reason=missing-config");
     return null;
   }
   const parseBig = (raw: string | undefined, fallback: bigint) => {
     if (!raw?.trim()) return fallback;
     try { return BigInt(raw.trim()); }
     catch { return fallback; }
   };
   return {
     enabled: true,
     privateKey,
     address,
     friPerHour: parseBig(env.STARKNET_SPONSOR_FRI_PER_HOUR, 50n * 10n ** 18n),
     deploysPerIpPerDay: Number(env.STARKNET_SPONSOR_DEPLOYS_PER_IP_PER_DAY || 5) || 5,
     minBalanceFri: parseBig(env.STARKNET_SPONSOR_MIN_BALANCE_FRI, 1n * 10n ** 18n),
     maxFeeFri: parseBig(env.STARKNET_SPONSOR_MAX_FEE_FRI, 5n * 10n ** 18n),
   };
 }
