// Port of upstream signer/pq_account_kit.mjs (0xjuno/starknet-pq-account b92ee9c, MIT).
// What a wallet needs to move an existing account to the hybrid ECDSA + Falcon-512 account in
// place. EXPERIMENTAL, UNAUDITED, TESTNET ONLY.
//
// Differences from upstream (intentional):
//  - TypeScript, browser-safe (no Buffer/fs).
//  - There is NO exported way to build an `upgrade` call without `migrate` (test gate 4).
//  - `inspectAccount` additionally reads the account's current ECDSA key where the class exposes
//    it, so the UI can refuse a mnemonic/profile that does not control the account.
//  - `readHybridState` + `verifyStoredKeys` implement "verify after" (spec section 5 step 5).
import {
  Signer,
  ec,
  hash,
  num,
  outsideExecution,
  typedData as starknetTypedData,
  shortString,
  type Call,
  type ProviderInterface,
  type Account,
  type OutsideExecutionOptions,
  type TypedData,
} from "starknet";
import { signatureFelts, signTxHash } from "./falcon.js";
import type { PreparedKeys } from "./keys.js";
import {
  CLASSES,
  VERIFIERS,
  GUARD_INSTANCE,
  ROLLBACK_CLASS,
  ROLLBACK_TARGET_CLASS,
  HYBRID_V2_CLASS,
  MIGRATE_TO_V2,
  migratableClassTarget,
  isHybridV2Class,
  isPinnedAccountClass,
  same,
} from "./release.js";

export const REGISTER_DOMAIN = "starknet-pq-register-v1";
export const ROTATE_DOMAIN = "starknet-pq-rotate-v1";

/** Pinned verifier classes this kit will install (same set as release/testnet-v1.json, SHAKE only). */
export const KNOWN_VERIFIERS: Record<string, string> = {
  [VERIFIERS["shake-baseline"]]: "HybridShakeAccount (SHAKE-256 hash-to-point; shake-baseline)",
  [VERIFIERS["shake-pf-small-v1"]]: "HybridShakeVerifierPfSmall (SHAKE-256, Provably Fast small patch; shake-pf-small-v1)",
};

function assertAllowedVerifier(verifierClass: string, allowedVerifiers: Record<string, string>) {
  if (!Object.keys(allowedVerifiers).some((h) => same(h, verifierClass))) {
    throw new Error(`verifier class ${num.toHex(verifierClass)} is not in allowedVerifiers`);
  }
}

const hex = (x: bigint | string | number) => num.toHex(x);

/** Message of the key-possession proof, same as `registration_hash` in migratable.cairo. */
export function registrationHash(ecdsaPublicKey: string, falconFelts: string[]): string {
  return hash.computePoseidonHashOnElements([shortString.encodeShortString(REGISTER_DOMAIN), ecdsaPublicKey, ...falconFelts]);
}

/** Message of the rotation proof, same as `rotation_hash` in migratable.cairo. */
export function rotationHash(ecdsaPublicKey: string, falconFelts: string[]): string {
  return hash.computePoseidonHashOnElements([shortString.encodeShortString(ROTATE_DOMAIN), ecdsaPublicKey, ...falconFelts]);
}

type SigningPair = Pick<PreparedKeys, "ecdsaPrivateKey" | "falconSecretKey" | "falconPublicKey">;

/** [r, s, falcon x60]: STARK-curve ECDSA and Falcon-512 (SHAKE-256) over the same hash. 62 felts. */
export function hybridSignature(msgHash: string | bigint, keys: SigningPair): string[] {
  const e = ec.starkCurve.sign(hex(msgHash), keys.ecdsaPrivateKey);
  const falcon = signatureFelts(signTxHash(BigInt(msgHash), keys.falconSecretKey, keys.falconPublicKey), keys.falconPublicKey);
  return [hex(e.r), hex(e.s), ...falcon.map(hex)];
}

/** starknet.js signer that produces the 62-felt hybrid signature for txs and SNIP-12 messages. */
export class HybridSigner extends Signer {
  constructor(private readonly keys: PreparedKeys) {
    super(keys.ecdsaPrivateKey);
  }
  protected async signRaw(msgHash: string): Promise<any> {
    return hybridSignature(msgHash, this.keys);
  }
}

/** Serialized MigrationData / migrate() arguments, with the proof. */
export function migrationArgs(keys: PreparedKeys, verifierClass: string): string[] {
  const proof = hybridSignature(registrationHash(keys.ecdsaPublicKey, keys.falconFelts), keys);
  return [keys.ecdsaPublicKey, hex(keys.falconFelts.length), ...keys.falconFelts, hex(verifierClass), hex(proof.length), ...proof];
}

export type AccountKind = "pq-hybrid" | "argent" | "argent-other" | "braavos" | "openzeppelin" | "fixed-key" | "cairo0" | "other" | "not-deployed";

export interface AccountInfo {
  address: string;
  classHash: string;
  kind: AccountKind;
  version?: string;
  migratable: boolean;
  /** Extra signatures the migration needs besides the owner key. */
  needs: string[];
  /** Protections the user set up that the hybrid account does not keep. */
  drops: string[];
  reason: string;
  /** The account's current STARK public key, when the class exposes it (null = unknown). */
  currentEcdsaKey: string | null;
}

export interface MigrationOptions {
  migratableClass?: string;
  verifierClass: string;
  acceptDroppedProtections?: boolean;
  allowedVerifiers?: Record<string, string>;
  /**
   * Hand-over: `keys` are NEW keys from this wallet, not the account's current key. The account's
   * current wallet (e.g. Ready/Argent X, Braavos) signs the upgrade itself, so this wallet never
   * needs that wallet's recovery words; afterwards only the new keys control the account.
   */
  handover?: boolean;
}

/**
 * The calls to sign with the account's CURRENT ECDSA key. Throws if inspectAccount said no, or if
 * the migration would remove protections (info.drops) and the caller has not passed
 * acceptDroppedProtections: true after showing them to the user. Always upgrade+migrate together.
 *
 * Targets V2 only when `MIGRATE_TO_V2` is on (class declared). Until then, installs v1.
 */
export function migrationCalls(info: AccountInfo, keys: PreparedKeys, opts: MigrationOptions): Call[] {
  const target = migratableClassTarget();
  const { migratableClass = target, verifierClass, acceptDroppedProtections = false, allowedVerifiers = KNOWN_VERIFIERS, handover = false } = opts;
  if (!info.migratable) throw new Error(`not migratable: ${info.reason}`);
  if (info.needs.length) throw new Error(`migration needs: ${info.needs.join("; ")}. This wallet cannot provide it.`);
  if (info.drops.length && !acceptDroppedProtections) {
    throw new Error(`migration removes: ${info.drops.join("; ")}. Show this to the user and pass acceptDroppedProtections: true to continue.`);
  }
  if (!same(migratableClass, target)) throw new Error("migratable class is not the pinned one");
  if (MIGRATE_TO_V2 && !same(migratableClass, HYBRID_V2_CLASS)) throw new Error("MIGRATE_TO_V2 requires HYBRID_V2_CLASS");
  assertAllowedVerifier(verifierClass, allowedVerifiers);
  if (!handover && info.currentEcdsaKey && !same(info.currentEcdsaKey, keys.ecdsaPublicKey)) {
    throw new Error("these words do not control this account (derived ECDSA key differs from the on-chain key)");
  }
  const args = migrationArgs(keys, verifierClass);
  if (info.kind === "argent") {
    return [{ contractAddress: info.address, entrypoint: "upgrade", calldata: [hex(migratableClass), hex(args.length), ...args] }];
  }
  return [
    { contractAddress: info.address, entrypoint: "upgrade", calldata: [hex(migratableClass)] },
    { contractAddress: info.address, entrypoint: "migrate", calldata: args },
  ];
}

/**
 * One-time user-paid upgrade of an existing hybrid (v1) account to V2 (SNIP-9). Sign with the
 * current hybrid keys. Refuses unless stored keys match `keys`. No-op shape if already on V2.
 */
export function upgradeToV2Calls(address: string, state: HybridState, keys: PreparedKeys): Call[] {
  if (isHybridV2Class(state.classHash)) throw new Error("account already runs HybridMigratableAccount V2");
  if (!isPinnedAccountClass(state.classHash)) throw new Error(`account runs an unpinned class ${state.classHash}`);
  const problems = verifyStoredKeys(state, keys);
  if (problems.length) throw new Error(`cannot upgrade to V2: ${problems.join("; ")}`);
  return [{ contractAddress: address, entrypoint: "upgrade", calldata: [hex(HYBRID_V2_CLASS)] }];
}

export type OutsideExecutionBuild = {
  typedData: TypedData;
  outsideExecution: {
    caller: string;
    nonce: string;
    execute_after: string;
    execute_before: string;
    calls: { to: string; selector: string; calldata: string[] }[];
  };
};

/**
 * SNIP-9 V2 OutsideExecution typed data for a hybrid account (revision 1, Poseidon). Sign with
 * `hybridSignature` / HybridSigner (62 felts). Caller may be an address or the ANY_CALLER shortstring.
 */
export function outsideExecutionTypedData(
  chainId: string,
  options: OutsideExecutionOptions & { nonce: string | bigint },
  calls: Call[],
): OutsideExecutionBuild {
  const { nonce, ...opts } = options;
  const typed = outsideExecution.getTypedData(chainId, opts, nonce, calls, "2") as TypedData;
  const compiled = calls.map((c) => outsideExecution.getOutsideCall(c));
  return {
    typedData: typed,
    outsideExecution: {
      caller: String(opts.caller),
      nonce: hex(nonce),
      execute_after: hex(opts.execute_after),
      execute_before: hex(opts.execute_before),
      calls: compiled.map((c) => ({
        to: hex(c.to),
        selector: hex(c.selector),
        calldata: (c.calldata as (string | bigint | number)[]).map((x) => hex(x)),
      })),
    },
  };
}

/** 62-felt hybrid signature over a SNIP-9 V2 OutsideExecution typed-data hash. */
export function signOutsideExecution(
  accountAddress: string,
  build: OutsideExecutionBuild,
  keys: SigningPair,
): string[] {
  return hybridSignature(starknetTypedData.getMessageHash(build.typedData, accountAddress), keys);
}

/**
 * Calls that move a migrated account from `current` keys to `next` keys. Sign with the CURRENT keys
 * (HybridSigner). Each proof is signed by the pair the account holds after that call.
 */
export function rotationCalls(address: string, current: PreparedKeys, next: PreparedKeys): Call[] {
  const calls: Call[] = [];
  const sameFalcon = current.falconFelts.length === next.falconFelts.length && current.falconFelts.every((f, i) => same(f, next.falconFelts[i]));
  if (!sameFalcon) {
    const pair = { ecdsaPrivateKey: current.ecdsaPrivateKey, falconSecretKey: next.falconSecretKey, falconPublicKey: next.falconPublicKey };
    const proof = hybridSignature(rotationHash(current.ecdsaPublicKey, next.falconFelts), pair);
    calls.push({ contractAddress: address, entrypoint: "rotate_falcon_public_key", calldata: [hex(next.falconFelts.length), ...next.falconFelts, hex(proof.length), ...proof] });
  }
  if (!same(current.ecdsaPublicKey, next.ecdsaPublicKey)) {
    const proof = hybridSignature(rotationHash(next.ecdsaPublicKey, next.falconFelts), next);
    calls.push({ contractAddress: address, entrypoint: "rotate_ecdsa_public_key", calldata: [next.ecdsaPublicKey, hex(proof.length), ...proof] });
  }
  return calls;
}

// ---------------------------------------------------------------- account inspection

type Fns = Map<string, string[]>;
const classCache = new Map<string, any>();
const ARGENT_NAMES = ["ArgentAccount", "ArgentAccountXverse", "OkxAccount"];

export function abiFunctions(abi: unknown): Fns {
  const list: any[] = typeof abi === "string" ? JSON.parse(abi) : (abi as any[]) || [];
  const fns: Fns = new Map();
  for (const e of list) {
    const items = e.type === "interface" ? e.items : [e];
    for (const it of items || []) if (it.type === "function") fns.set(it.name, (it.inputs || []).map((i: any) => i.name));
  }
  return fns;
}

const view = async (provider: ProviderInterface, address: string, entrypoint: string, calldata: string[] = []) =>
  (await provider.callContract({ contractAddress: address, entrypoint, calldata }, "latest")).map((x) => BigInt(x));

const MIGRATION_SLOTS = ["ecdsa_public_key", "falcon_public_key", "Migratable_verifier_class_hash"].map((n) => [n, hash.starknetKeccak(n)] as const);
async function usedMigrationSlots(provider: ProviderInterface, address: string) {
  const used: string[] = [];
  for (const [name, slot] of MIGRATION_SLOTS) {
    const r: any = await provider.getStorageAt(address, hex(slot), "latest");
    if (BigInt(typeof r === "object" ? r.value : r) !== 0n) used.push(name);
  }
  return used;
}
const shortStr = (x: bigint) => {
  try { return shortString.decodeShortString(hex(x)); } catch { return hex(x); }
};

/** Wallet family of a class, from its ABI (one RPC call per class, cached). */
export async function classifyClass(provider: ProviderInterface, classHash: string, sampleAddress: string) {
  const key = hex(classHash);
  if (classCache.has(key)) return classCache.get(key);
  const cls: any = await provider.getClassByHash(key);
  let out: any;
  if (!cls.sierra_program) {
    out = { kind: "cairo0" };
  } else {
    const f = abiFunctions(cls.abi);
    const up = f.get("upgrade");
    if (f.has("is_falcon_registered")) out = { kind: "pq-hybrid" };
    else if (f.has("get_name") && (f.has("perform_upgrade") || f.has("execute_after_upgrade")) &&
      ["new_implementation,data", "new_implementation,calldata"].includes(up?.join() ?? "")) {
      const name = shortStr((await view(provider, sampleAddress, "get_name"))[0]);
      const v = await view(provider, sampleAddress, "get_version");
      out = { kind: ARGENT_NAMES.includes(name) ? "argent" : "argent-other", name, version: v.slice(0, 3).map(Number).join(".") };
    } else if (f.has("get_signers") && f.has("get_multisig_threshold") && up?.join() === "upgrade_to") {
      out = { kind: "braavos", version: shortStr((await view(provider, sampleAddress, "get_version"))[0]) };
    } else if (up?.join() === "new_class_hash" && (f.has("get_public_key") || f.has("getPublicKey"))) {
      out = { kind: "openzeppelin" };
    } else if (f.has("get_public_key") || f.has("getPublicKey")) {
      out = { kind: "fixed-key", note: "no self upgrade entry point" };
    } else {
      out = { kind: "other" };
    }
    out.functions = f;
  }
  classCache.set(key, out);
  return out;
}

const atLeast = (v: string, min: string) => {
  const a = v.split(".").map(Number), b = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== b[i]) return (a[i] || 0) > b[i];
  return true;
};

async function readCurrentEcdsaKey(provider: ProviderInterface, address: string, kind: string, fns?: Fns): Promise<string | null> {
  const tryView = async (ep: string) => (fns && !fns.has(ep) ? null : view(provider, address, ep).catch(() => null));
  if (kind === "openzeppelin") {
    const r = (await tryView("get_public_key")) ?? (await tryView("getPublicKey"));
    return r ? hex(r[0]) : null;
  }
  if (kind === "argent") {
    const r = await tryView("get_owner"); // 0.3.x / 0.4.x; 0.5 exposes guids only
    return r ? hex(r[0]) : null;
  }
  if (kind === "braavos") {
    const s = await tryView("get_signers"); // [n, stark..., ...]
    return s && Number(s[0]) === 1 ? hex(s[1]) : null;
  }
  return null;
}

/** Which wallet the account is and whether it can migrate today. */
export async function inspectAccount(provider: ProviderInterface, address: string): Promise<AccountInfo> {
  let classHash: string;
  try {
    classHash = hex(await provider.getClassHashAt(address, "latest"));
  } catch {
    return { address, classHash: "0x0", kind: "not-deployed", migratable: false, needs: [], drops: [], reason: "no contract at this address (not deployed yet)", currentEcdsaKey: null };
  }
  const c = await classifyClass(provider, classHash, address);
  const info: AccountInfo = { address, classHash, kind: c.kind, version: c.version, migratable: false, needs: [], drops: [], reason: "", currentEcdsaKey: null };
  switch (c.kind) {
    case "pq-hybrid":
      info.reason = "already a hybrid account";
      break;
    case "argent": {
      if (!atLeast(c.version, "0.3.0")) { info.reason = `Argent ${c.version}: no upgrade callback`; break; }
      const owners = (await view(provider, address, "get_owners_guids").catch(() => [1n]))[0];
      if (owners > 1n) { info.reason = "Argent account with several owners"; break; }
      const ownerType = await view(provider, address, "get_owner_type").catch(() => [0n]);
      if (ownerType[0] !== 0n) { info.reason = "Argent owner is not a STARK key"; break; }
      const guardians = await view(provider, address, "get_guardians_guids")
        .then((r) => r[0])
        .catch(() => view(provider, address, "get_guardian").then((r) => (r[0] === 0n ? 0n : 1n)));
      if (guardians !== 0n) {
        info.needs.push("guardian co-signature");
        info.drops.push("Argent guardian (account recovery and escape)");
      }
      info.migratable = true;
      break;
    }
    case "braavos": {
      const s = await view(provider, address, "get_signers");
      const nStark = Number(s[0]), nSecp = Number(s[1 + nStark]), nWebauthn = Number(s[2 + nStark + nSecp]);
      const threshold = (await view(provider, address, "get_multisig_threshold"))[0];
      if (nStark !== 1) info.reason = `Braavos with ${nStark} STARK signers`;
      else if (nSecp + nWebauthn > 0) info.reason = "Braavos with a hardware or passkey signer (would be dropped)";
      else if (threshold !== 0n) info.reason = "Braavos multisig";
      else {
        info.migratable = true;
        const limit = await view(provider, address, "get_withdrawal_limit_low").catch(() => [0n]);
        if (limit[0] !== 0n) info.drops.push("Braavos daily withdrawal limit");
      }
      break;
    }
    case "openzeppelin":
      info.migratable = true;
      break;
    case "cairo0":
      info.reason = "Cairo 0 account: the wallet must upgrade it to Cairo 1 first";
      break;
    default:
      info.reason = `${c.kind} account`;
  }
  if (info.migratable) {
    const used = await usedMigrationSlots(provider, address);
    if (used.length) {
      info.migratable = false;
      info.reason = `storage the migration writes is already in use: ${used.join(", ")}`;
    }
    info.currentEcdsaKey = await readCurrentEcdsaKey(provider, address, c.kind, c.functions);
  }
  return info;
}

export interface HybridState {
  classHash: string;
  registered: boolean;
  ecdsaPublicKey: string;
  falconFelts: string[];
  verifierClassHash: string;
}

/** Reads the keys and verifier a migrated account stores. */
export async function readHybridState(provider: ProviderInterface, address: string): Promise<HybridState> {
  const classHash = hex(await provider.getClassHashAt(address, "latest"));
  const registered = (await view(provider, address, "is_falcon_registered"))[0] !== 0n;
  const ecdsa = (await view(provider, address, "get_ecdsa_public_key"))[0];
  const falcon = await view(provider, address, "get_falcon_public_key"); // [len, ...]
  const verifier = (await view(provider, address, "get_verifier_class_hash"))[0];
  return { classHash, registered, ecdsaPublicKey: hex(ecdsa), falconFelts: falcon.slice(1).map(hex), verifierClassHash: hex(verifier) };
}

/** Spec s5 step 5: stored keys must equal the keys derived from the user's words. */
export function verifyStoredKeys(state: HybridState, keys: PreparedKeys): string[] {
  const problems: string[] = [];
  if (!state.registered) problems.push("Falcon key is not registered");
  if (!same(state.ecdsaPublicKey, keys.ecdsaPublicKey)) problems.push("stored ECDSA key differs from the key derived from the words");
  if (state.falconFelts.length !== keys.falconFelts.length || !state.falconFelts.every((f, i) => same(f, keys.falconFelts[i]))) {
    problems.push("stored Falcon key differs from the key derived from the words");
  }
  if (!Object.keys(KNOWN_VERIFIERS).some((h) => same(h, state.verifierClassHash))) problems.push(`verifier ${state.verifierClassHash} is not a pinned class`);
  return problems;
}

// ---------------------------------------------------------------- bootstrap-exposed accounts

/**
 * True when the account runs a pinned migratable class but no Falcon key is registered: its class
 * was replaced without `migrate` in the same transaction (never by this kit, see gate 4). Until
 * keys are registered, the bootstrap fallback accepts an ECDSA-only `migrate`, so anyone who can
 * forge the ECDSA key (a quantum attacker) can register their own keys and take the account.
 * Treat it as an emergency: register the owner's keys at once with `rescueMigrationCalls`.
 */
export function isBootstrapExposed(state: Pick<HybridState, "classHash" | "registered">): boolean {
  return isPinnedAccountClass(state.classHash) && !state.registered;
}

/**
 * The fix for a bootstrap-exposed account: `migrate` ALONE (the class is already replaced),
 * registering the owner's keys. Sign it with the account's stored ECDSA key only (the bootstrap
 * fallback accepts exactly this one self-call). Never contains `upgrade`.
 */
export function rescueMigrationCalls(
  address: string,
  state: HybridState,
  keys: PreparedKeys,
  opts: { verifierClass: string; allowedVerifiers?: Record<string, string> },
): Call[] {
  if (!isBootstrapExposed(state)) throw new Error("account is not waiting for key registration");
  assertAllowedVerifier(opts.verifierClass, opts.allowedVerifiers ?? KNOWN_VERIFIERS);
  if (BigInt(state.ecdsaPublicKey) === 0n) {
    throw new Error("the account stores no ECDSA key, so nobody can sign its registration; this wallet cannot rescue it");
  }
  if (!same(state.ecdsaPublicKey, keys.ecdsaPublicKey)) {
    throw new Error("these words do not control this account (derived ECDSA key differs from the stored key)");
  }
  return [{ contractAddress: address, entrypoint: "migrate", calldata: migrationArgs(keys, opts.verifierClass) }];
}

// ---------------------------------------------------------------- return to classical (gate 7)

/**
 * Return a hybrid account to a plain OpenZeppelin account in ONE hybrid-signed transaction:
 * [upgrade(ROLLBACK_CLASS), finish_rollback(ROLLBACK_TARGET_CLASS)]. The helper clears the Falcon
 * key, the ECDSA mirror and the verifier, then installs the OZ class, which keeps the address,
 * funds and ECDSA key. Only for an account the words control right now (stored keys = `keys`).
 * Afterwards the account is ECDSA-only: NOT quantum-safe. Check it with `verifyRolledBack`.
 */
export function rollbackCalls(address: string, state: HybridState, keys: PreparedKeys): Call[] {
  if (!isPinnedAccountClass(state.classHash)) throw new Error(`account runs an unpinned class ${state.classHash}`);
  const problems = verifyStoredKeys(state, keys);
  if (problems.length) throw new Error(`cannot return to classical: ${problems.join("; ")}`);
  return [
    { contractAddress: address, entrypoint: "upgrade", calldata: [hex(ROLLBACK_CLASS)] },
    { contractAddress: address, entrypoint: "finish_rollback", calldata: [hex(ROLLBACK_TARGET_CLASS)] },
  ];
}

const slot = (name: string) => hash.getSelectorFromName(name);

/** After a rollback: the OZ class, the same ECDSA key, and the hybrid storage cleared. */
export async function verifyRolledBack(provider: ProviderInterface, address: string, keys: PreparedKeys): Promise<string[]> {
  const problems: string[] = [];
  const cls = hex(await provider.getClassHashAt(address, "latest"));
  if (!same(cls, ROLLBACK_TARGET_CLASS)) problems.push(`account runs ${cls}, not the OpenZeppelin class`);
  const read = async (name: string) => {
    const r: any = await provider.getStorageAt(address, slot(name), "latest");
    return BigInt(typeof r === "object" && r !== null ? r.value : r); // RPC 0.10: { value, last_update_block }
  };
  if (!same(await read("Account_public_key"), keys.ecdsaPublicKey)) problems.push("ECDSA key changed");
  if ((await read("falcon_public_key")) !== 0n) problems.push("Falcon key not cleared");
  if ((await read("ecdsa_public_key")) !== 0n) problems.push("ECDSA mirror not cleared");
  if ((await read("Migratable_verifier_class_hash")) !== 0n) problems.push("verifier not cleared");
  return problems;
}

// ---------------------------------------------------------------- verifier switch (guarded)

/** Read-only checks, then the guarded [set_verifier_class_hash, assert_compatible] multicall. */
export async function verifierSwitchCalls(provider: ProviderInterface, address: string, verifierClass: string, guard = GUARD_INSTANCE): Promise<Call[]> {
  const candidate = hex(verifierClass);
  assertAllowedVerifier(candidate, KNOWN_VERIFIERS);
  const state = await readHybridState(provider, address);
  if (!state.registered) throw new Error("account has not migrated yet");
  if (same(state.verifierClassHash, candidate)) throw new Error(`verifier ${candidate} is already installed`);
  const cls: any = await provider.getClassByHash(candidate).catch(() => null);
  if (!cls) throw new Error(`verifier class ${candidate} is not declared`);
  if (abiFunctions(cls.abi).get("is_valid_signature")?.join() !== "hash,signature") throw new Error(`verifier class ${candidate} has no is_valid_signature(hash, signature)`);
  return [
    { contractAddress: address, entrypoint: "set_verifier_class_hash", calldata: [candidate] },
    { contractAddress: hex(guard), entrypoint: "assert_compatible", calldata: [hex(address), candidate] },
  ];
}

/** Simulates with validation ON and a real signature, then sends with the simulated bounds. */
export async function simulateThenExecute(account: Account, calls: Call[], { dryRun = false } = {}) {
  // skipValidate: false, or the Falcon check is skipped and the guard sees an empty signature.
  const { simulated_transactions: [sim] } = await account.simulateTransaction([{ type: "INVOKE", payload: calls } as any], { skipValidate: false } as any);
  const trace: any = sim.transaction_trace;
  const reason = trace.execute_invocation?.revert_reason ?? trace.validate_invocation?.revert_reason;
  if (reason) throw new Error(`transaction would revert: ${reason}`);
  if (dryRun) return { simulation: sim, transaction_hash: undefined as string | undefined };
  const { transaction_hash } = await account.execute(calls, { resourceBounds: (sim as any).resourceBounds } as any);
  return { simulation: sim, transaction_hash };
}
