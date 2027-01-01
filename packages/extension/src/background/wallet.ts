// Wallet operations. Signing happens only here, in the extension's own context (spec s5).
import { Account, RpcProvider, Signer, hash, num, stark, typedData, uint256, type Call, type TypedData } from "starknet";
import { allowancesInCalls, netChanges, tokensReceived, transfersInTrace } from "./changes.js";
import {
  CLASSES, DEFAULT_VERIFIER, GUARD_INSTANCE, HYBRID_V2_CLASS, MIGRATE_TO_V2, OZ_ACCOUNT_CLASS, ROLLBACK_CLASS, TOKENS, VERIFIERS, HybridSigner, hybridSignature, revokedVerifier, rollbackCalls, verifyRolledBack, deriveFromSeed, inspectAccount, isBootstrapExposed, isHybridV2Class, isPinnedAccountClass,
  migrationCalls, mnemonicToSeed, normalizeMnemonic, newMnemonic, isValidMnemonic, prepareKeys, readHybridState, rescueMigrationCalls, rotationCalls, upgradeToV2Calls,
  same, verifyStoredKeys, readClassicSigner, classicRefusal, classicMessageRefusal, type AccountInfo, type EcdsaProfile, type PreparedKeys,
} from "@pq-vault/kit";
import { cleanTokenText, decodeCairoString, parseDecimals, visibleHeld } from "./tokens.js";
import {
  fetchBalanceOfBatch, fetchVoyagerHoldings, holdingsToRefresh, rankHoldings, type IndexedToken, type RankedHolding,
} from "./holdings.js";
import {
  assertStrkLeftForFee, assertSwapFills, fetchAvnuBuild, fetchAvnuQuotes, minReceived, type AvnuQuote,
} from "./swap.js";
import { WrongPasswordError, decryptVault, encryptVault } from "./vault.js";
import * as store from "./store.js";
import type { AccountView, FeeQuote, TokenAllowance, TokenBalance, TokenChange, TokenInfo, HistoryItem, HistoryPage, MigrationProgress, PublicState, RecentRecipient, RecipientCheck, StoredAccount, TxNote } from "../shared/types.js";
import { isImportedAccount } from "../shared/types.js";
import { secretFromBase64, secretToBase64 } from "../shared/solana-import.js";
import type { VaultSecret } from "./vault.js";
import { formatUnits, isAddress } from "../shared/format.js";
import { addrKey } from "../shared/calls.js";
import { NOTE_FAILED_MS, NOTE_PENDING_MS, TRANSFER_KEY, labelFromTx, movesFromReceipt, normHash, parseTransfer, pendingFromNotes, summarize, type RawEvent, type ReceiptInfo } from "./history.js";
import { CHAIN_ID, IS_MAINNET, MIGRATION_STEPS, NETWORK_LABEL, WALLET_NAME } from "../shared/types.js";
import { configuredRelayerUrl } from "../shared/solana-net.js";
import { executeSponsored, sponsoredDeploy, sponsoredInvoke } from "../shared/paymaster.js";
import { ECDSA_ACK_REQUIRED, JUST_UPGRADED, UPGRADE_HOLD, signingGate, upgradeInFlight } from "../shared/signing-policy.js";
import { keepForFee } from "../shared/fee-reserve.js";

// ---------------------------------------------------------------- lock state and keys

const keyCache = new Map<string, PreparedKeys>();
let seedCache: Uint8Array | null = null;
/**
 * Bumped by every lock. seed() and keysFor() note it before they await and give up if it changed:
 * a derivation that was running when the wallet locked must not put keys back into the caches.
 */
let lockEpoch = 0;
const lockedError = () => new Error("locked");

export async function isUnlocked() {
  return store.getSessionUnlocked();
}

export async function hasRecoveryWords(): Promise<boolean> {
  return (await store.getSessionMnemonic()) !== null;
}

/** The unlocked BIP39 seed. Callers that derive from it must not keep a copy. */
export async function sessionSeed(): Promise<Uint8Array> {
  return seed();
}

async function seed(): Promise<Uint8Array> {
  if (seedCache) return seedCache;
  const epoch = lockEpoch;
  const m = await store.getSessionMnemonic();
  if (!m || epoch !== lockEpoch) throw lockedError();
  seedCache = mnemonicToSeed(m);
  return seedCache;
}

/** Both keys for (profile, index). Falcon keygen takes ~1 s, so results are cached while unlocked. */
export async function keysFor(profile: EcdsaProfile, index: number): Promise<PreparedKeys> {
  const k = `${profile}:${index}`;
  let keys = keyCache.get(k);
  if (!keys) {
    const epoch = lockEpoch;
    const s = await seed();
    if (epoch !== lockEpoch) throw lockedError();
    keys = prepareKeys(deriveFromSeed(s, index, profile));
    keyCache.set(k, keys);
  }
  return keys;
}

/** Forgets every derived secret held in this worker, zeroing the byte arrays. */
function wipeKeys() {
  for (const keys of keyCache.values()) keys.falconSecretKey?.fill(0);
  keyCache.clear();
  seedCache?.fill(0);
  seedCache = null;
}

export async function lock() {
  // The words go first; the epoch moves on both sides of that await, so a seed()/keysFor() that
  // read the words before they were cleared cannot cache anything afterwards.
  lockEpoch++;
  wipeKeys();
  await store.clearSession();
  lockEpoch++;
  wipeKeys();
  await chrome.alarms.clear("autolock");
}

export async function touchAutoLock() {
  if (!(await isUnlocked())) return;
  const { autoLockMinutes } = await store.getSettings();
  await chrome.alarms.create("autolock", { delayInMinutes: Math.max(1, autoLockMinutes) });
}

/**
 * Wrong-password throttle for unlock and revealWords: after a few wrong passwords each attempt
 * waits longer (doubling, at most `capMs`). Kept in chrome.storage.local so closing and reopening
 * the popup does not reset it. Attempts run one at a time so parallel guesses cannot skip it.
 */
export const PW_THROTTLE = { free: 3, baseMs: 1_000, capMs: 30_000 };
export function passwordDelayMs(failures: number): number {
  if (failures < PW_THROTTLE.free) return 0;
  return Math.min(PW_THROTTLE.capMs, PW_THROTTLE.baseMs * 2 ** (failures - PW_THROTTLE.free));
}
let pwQueue: Promise<unknown> = Promise.resolve();
function withPassword<T>(password: string, fn: (secret: VaultSecret) => Promise<T>): Promise<T> {
  const run = pwQueue.then(async () => {
    const blob = await store.getVault();
    if (!blob) throw new Error("no vault");
    const f = (await store.getLocal("pwFailures")) ?? { count: 0, at: 0 };
    const wait = f.at + passwordDelayMs(f.count) - Date.now();
    if (wait > 0) throw new Error(`Too many wrong passwords. Try again in ${Math.ceil(wait / 1000)} s.`);
    let secret: VaultSecret;
    try {
      secret = await decryptVault(password, blob);
    } catch (e) {
      if (e instanceof WrongPasswordError) await store.setLocal("pwFailures", { count: f.count + 1, at: Date.now() });
      throw e;
    }
    if (f.count) await store.setLocal("pwFailures", null);
    return fn(secret);
  });
  pwQueue = run.catch(() => {});
  return run;
}

async function openSession(secret: VaultSecret) {
  if (secret.mnemonic) await store.setSessionMnemonic(secret.mnemonic);
  else await store.setSessionUnlocked();
  const imported: Record<string, string> = {};
  for (const [id, row] of Object.entries(secret.imported ?? {})) {
    if (row?.scheme === "ed25519" && typeof row.secret === "string") imported[id] = row.secret;
  }
  await store.setSessionImported(imported);
}

export async function unlock(password: string) {
  await withPassword(password, async (secret) => {
    await openSession(secret);
  });
  await touchAutoLock();
  resumeKeyChanges().catch(() => {});
}

/**
 * For a host that keeps the encrypted words itself (the phone app): opens a session from the BIP39
 * seed alone, so the words never enter this module. Whatever was open before is wiped first.
 */
export async function unlockWithSeed(bytes: Uint8Array) {
  await lock();
  const epoch = lockEpoch;
  seedCache = bytes.slice();
  await store.setSessionUnlocked();
  if (epoch !== lockEpoch) { await lock(); throw lockedError(); }
}

function checkPassword(password: string) {
  return withPassword(password, async (s) => s);
}

export async function revealWords(password: string) {
  const secret = await checkPassword(password);
  if (!secret.mnemonic) throw new Error("This wallet has no recovery words.");
  return secret.mnemonic;
}

/** Re-encrypt the vault with the same password after imported secrets change. */
export async function rewriteVault(password: string, patch: (secret: VaultSecret) => VaultSecret): Promise<void> {
  await withPassword(password, async (secret) => {
    const next = patch(secret);
    await store.setVault(await encryptVault(password, next));
    await openSession(next);
  });
}

export async function importedSecretFor(accountId: string): Promise<Uint8Array> {
  if (!(await isUnlocked())) throw new Error("locked");
  const all = await store.getSessionImported();
  const packed = all[accountId];
  if (!packed) throw new Error("This imported account is not available.");
  return secretFromBase64(packed);
}

export async function listImportedSecrets(): Promise<{ id: string; secret: Uint8Array }[]> {
  if (!(await isUnlocked())) return [];
  const all = await store.getSessionImported();
  return Object.entries(all).map(([id, packed]) => ({ id, secret: secretFromBase64(packed) }));
}

// ---------------------------------------------------------------- RPC with failover

/** Transport problems worth another try: rate limits, timeouts, gateway errors. Never contract errors. */
const TRANSIENT = /fetch|network|timeout|ECONN|50[234]|429|too many requests|too fast|cu limit|rate limit/i;
export const isTransient = (e: any) => TRANSIENT.test(String(e?.message ?? e));
/**
 * The JSON-RPC error code a node answered with (starknet.js RpcError keeps it on baseError), or
 * undefined for transport errors. Codes are matched as numbers, never by searching the message:
 * "429" or an address ending in ...20 must not read as error 29 or 20.
 */
export function rpcCode(e: any): number | undefined {
  const c = e?.baseError?.code ?? e?.code;
  return typeof c === "number" ? c : undefined;
}
/** Pause between retries; tests shorten it. */
export const retryDelay = { ms: 400 };
/** One RPC call. A silent endpoint used to hang the review; tests shorten this. */
export const rpcTimeout = { ms: 15_000 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Rejects if the call takes longer than `ms`. A late answer or error is ignored, so it cannot
 * surface after the caller has already moved on. */
const timed = <T>(p: Promise<T>, ms: number) => new Promise<T>((ok, fail) => {
  let settled = false;
  const t = setTimeout(() => { settled = true; fail(new Error(`RPC timeout after ${ms / 1000} s`)); }, ms);
  p.then((v) => { if (settled) return; settled = true; clearTimeout(t); ok(v); }, (e) => { if (settled) return; settled = true; clearTimeout(t); fail(e); });
});
const isRpcTimeout = (e: unknown) => /RPC timeout after/i.test(String((e as { message?: string })?.message ?? e));

const RATE_LIMITED = /429|too many requests|too fast|cu limit|rate limit/i;
/**
 * One provider, up to 3 tries on transport problems (0.4 s, then 1.2 s apart). A rate limit gets
 * 5 tries with longer pauses (up to about 13 s in all): a rate-limited provider answers
 * 429 to short bursts, and the check before signing may need a second provider's answer.
 * A timeout is not retried here: the caller fails over to the next endpoint instead.
 */
async function retrying<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      const limited = RATE_LIMITED.test(String((e as any)?.message ?? e));
      if (isRpcTimeout(e) || !isTransient(e) || attempt >= (limited ? 4 : 2)) throw e;
      await sleep((limited ? retryDelay.ms * 2 : retryDelay.ms) * (limited ? 2 : 3) ** attempt);
    }
  }
}

/** A provider on another network: never used, never retried (fails closed). */
export class WrongNetworkError extends Error {}
const onOurChain = new Set<string>();
/** Tests only: forget which providers already proved they are on this network. */
export const resetRpcPins = () => onOurChain.clear();
/**
 * starknet.js signs for the chain id the node reports, so every provider must be on this build's
 * network before anything is read or signed through it. The chain id is also pinned on the provider.
 */
async function rpcFor(nodeUrl: string): Promise<RpcProvider> {
  if (!onOurChain.has(nodeUrl)) {
    // Ask the node itself (a provider with a pinned chain id would just return the pin).
    const reported = await new RpcProvider({ nodeUrl }).getChainId();
    if (BigInt(reported) !== BigInt(CHAIN_ID)) {
      throw new WrongNetworkError(`RPC ${new URL(nodeUrl).host} is not on Starknet ${NETWORK_LABEL}. Fix the RPC URLs in Settings.`);
    }
    onOurChain.add(nodeUrl);
  }
  return new RpcProvider({ nodeUrl, chainId: CHAIN_ID as any });
}

/** Providers that just failed on transport are tried last for a while, then go back to their place. */
const resting = new Map<string, number>();
export const PROVIDER_REST_MS = 30_000;
/** Settings order, with providers that failed in the last 30 s moved to the end. */
export function providerOrder(rpcUrls: string[], now = Date.now()): string[] {
  const ok = (u: string) => (resting.get(u) ?? 0) <= now;
  return [...rpcUrls.filter(ok), ...rpcUrls.filter((u) => !ok(u))];
}
export const resetProviderRest = () => resting.clear();
function rpcNodeUrl(p: unknown): string | undefined {
  const o = p as { nodeUrl?: string; channel?: { nodeUrl?: string }; provider?: { nodeUrl?: string; channel?: { nodeUrl?: string } } } | null;
  if (!o) return undefined;
  const url = o.nodeUrl ?? o.channel?.nodeUrl ?? o.provider?.nodeUrl ?? o.provider?.channel?.nodeUrl;
  return typeof url === "string" ? url : undefined;
}

/**
 * Reads go to providers in settings order (the first is the fastest), failing over on transport
 * problems only. A provider that fails rests for 30 s instead of the wallet sticking to whichever
 * answered last, so one hiccup does not leave every later read on a slower provider.
 */
async function withProvider<T>(fn: (p: RpcProvider) => Promise<T>): Promise<T> {
  const { rpcUrls } = await store.getSettings();
  let lastErr: unknown;
  // Two passes over the providers: a rate limit often clears within a second.
  for (let pass = 0; pass < 2; pass++) {
    if (pass) await sleep(retryDelay.ms * 2);
    for (const url of providerOrder(rpcUrls)) {
      try {
        const r = await timed((async () => fn(await rpcFor(url)))(), rpcTimeout.ms);
        resting.delete(url);
        return r;
      } catch (e: any) {
        lastErr = e;
        // Only fail over on transport problems, not on contract/validation errors.
        if (e instanceof WrongNetworkError) {
          resting.set(url, Date.now() + PROVIDER_REST_MS);
          continue;
        }
        if (!isTransient(e)) throw e;
        resting.set(url, Date.now() + PROVIDER_REST_MS);
      }
    }
  }
  throw lastErr;
}

const provider = () => withProvider(async (p) => (await p.getChainId(), p));

/**
 * Tip per L2 gas unit. starknet.js otherwise analyses recent blocks on EVERY simulate/execute,
 * which trips public RPC rate limits. One estimate per minute, never zero (Sepolia evicts
 * zero-tip transactions).
 */
const MIN_TIP = 1_000_000n;
let tipCache: { tip: bigint; at: number } | null = null;
let tipRun: Promise<bigint> | null = null;
/** Tests only. */
export const resetTipCache = () => { tipCache = null; tipRun = null; };
/** Tip ceiling: a tenth of the L2 gas price. A few mainnet transactions pay huge tips, which drag
 * the recent-block estimate far above the gas price; the max fee (incl. tip) must fit the balance. */
export const TIP_CAP_DIVISOR = 10n;
/** A tip up to this old is used at once while a fresh one is read in the background. */
const TIP_STALE_MS = 10 * 60_000;
/**
 * The estimate reads several full recent blocks (often around half a second to a couple of seconds), so a
 * review never waits for it twice: fresh for a minute, then served while a new one is read.
 */
async function tip(): Promise<bigint> {
  const age = tipCache ? Date.now() - tipCache.at : Infinity;
  if (tipCache && age < 60_000) return tipCache.tip;
  const run = (tipRun ??= estimateTip().finally(() => { tipRun = null; }));
  if (tipCache && age < TIP_STALE_MS) { run.catch(() => {}); return tipCache.tip; }
  return run;
}
async function estimateTip(): Promise<bigint> {
  const [t, l2Price] = await Promise.all([
    withProvider((p) => p.getEstimateTip("latest", { maxBlocks: 3, minTxsNecessary: 5 }))
      .then((e) => BigInt(e.recommendedTip))
      .catch(() => tipCache?.tip ?? MIN_TIP),
    withProvider((p) => p.getBlockWithTxHashes("latest"))
      .then((b: any) => BigInt(b.l2_gas_price?.price_in_fri ?? 0))
      .catch(() => 0n),
  ]);
  const cap = l2Price / TIP_CAP_DIVISOR;
  let chosen = cap > 0n && t > cap ? cap : t;
  if (chosen < MIN_TIP) chosen = MIN_TIP;
  tipCache = { tip: chosen, at: Date.now() };
  return chosen;
}

/** Most the network may charge: every resource at its bound, plus the tip on each L2 gas unit. */
export function maxFee(bounds: any, t: bigint): bigint {
  const b = (r: any) => BigInt(r?.max_amount ?? 0) * BigInt(r?.max_price_per_unit ?? 0);
  return b(bounds?.l1_gas) + b(bounds?.l2_gas) + b(bounds?.l1_data_gas) + BigInt(bounds?.l2_gas?.max_amount ?? 0) * t;
}
/**
 * What the transaction will most likely cost. starknet.js pads every resource bound by 50% in amount
 * and 50% in price (its default resourceBoundsOverhead), and its overall_fee carries the same padding,
 * so it reads about 2.25x the real fee. Undo the padding and add the tip on the L2 gas actually used.
 * Checked against a mainnet upgrade: 2.954 STRK estimated, 2.956 STRK charged.
 */
export function likelyFee(bounds: any, t: bigint): bigint {
  const unpad = (v: unknown) => (BigInt((v as any) ?? 0) * 2n) / 3n;
  const b = (r: any) => unpad(r?.max_amount) * unpad(r?.max_price_per_unit);
  return b(bounds?.l1_gas) + b(bounds?.l2_gas) + b(bounds?.l1_data_gas) + unpad(bounds?.l2_gas?.max_amount) * t;
}
const strk = (fri: bigint) => (Number(fri) / 1e18).toFixed(4);

// ---------------------------------------------------------------- setup

const newId = () => crypto.randomUUID();

export function generateWords() {
  return newMnemonic();
}

/** Setups run one after another: two at once (two onboarding tabs) cannot both pass the "no vault yet" check. */
let initQueue: Promise<unknown> = Promise.resolve();

/** First run: store the encrypted words. `createAccount` adds a fresh account for new words. */
export function initVault(words: string, password: string, createAccount: boolean): Promise<void> {
  const run = initQueue.then(() => setUpVault(words, password, createAccount));
  initQueue = run.catch(() => {});
  return run;
}

async function setUpVault(words: string, password: string, createAccount: boolean) {
  if (await store.getVault()) throw new Error("vault already exists");
  const mnemonic = normalizeMnemonic(words);
  if (!isValidMnemonic(mnemonic)) throw new Error("invalid recovery words");
  await store.setVault(await encryptVault(password, { mnemonic }));
  await store.setSessionMnemonic(mnemonic);
  await store.setSessionImported({});
  await store.setAccounts([]);
  await touchAutoLock();
  if (createAccount) await createNewAccount();
}

/** First run from a Solana private key or recovery words that stay as an imported account. Words are kept only when the user typed them. */
export function initImportedVault(password: string, account: StoredAccount, secretKey: Uint8Array, mnemonic?: string): Promise<void> {
  const run = initQueue.then(() => setUpImportedVault(password, account, secretKey, mnemonic));
  initQueue = run.catch(() => {});
  return run;
}

async function setUpImportedVault(password: string, account: StoredAccount, secretKey: Uint8Array, mnemonic?: string) {
  if (await store.getVault()) throw new Error("vault already exists");
  if (secretKey.length !== 64) throw new Error("missing key");
  const packed = secretToBase64(secretKey);
  const words = mnemonic?.trim() ? normalizeMnemonic(mnemonic) : "";
  if (words && !isValidMnemonic(words)) throw new Error("invalid recovery words");
  await store.setVault(await encryptVault(password, {
    ...(words ? { mnemonic: words } : {}),
    imported: { [account.id]: { scheme: "ed25519", secret: packed } },
  }));
  if (words) await store.setSessionMnemonic(words);
  else await store.setSessionUnlocked();
  await store.setSessionImported({ [account.id]: packed });
  await store.setAccounts([account]);
  await store.setLocal("selectedId", account.id);
  await touchAutoLock();
}

export async function resetWallet() {
  await lock();
  await store.clearVault();
  await chrome.storage.local.clear();
}

export async function removeImportedSecret(accountId: string, password: string): Promise<void> {
  await rewriteVault(password, (secret) => {
    const imported = { ...(secret.imported ?? {}) };
    delete imported[accountId];
    return { ...secret, imported };
  });
}

/** Add recovery words to a wallet that started from a private key. The imported secrets stay. */
export async function attachRecoveryWords(words: string, password: string): Promise<void> {
  const mnemonic = normalizeMnemonic(words);
  if (!isValidMnemonic(mnemonic)) throw new Error("invalid recovery words");
  await rewriteVault(password, (secret) => {
    if (secret.mnemonic) throw new Error("This wallet already has recovery words.");
    return { ...secret, mnemonic };
  });
}

/** Create and the restore scan both write the account list. One runs at a time so neither overwrites the other. */
let accountWrites: Promise<unknown> = Promise.resolve();
function withAccountWrites<T>(fn: () => Promise<T>): Promise<T> {
  const run = accountWrites.then(fn, fn);
  accountWrites = run.then(() => {}, () => {});
  return run;
}

/**
 * A brand-new account: plain OpenZeppelin account address for the "pq" ECDSA key (counterfactual,
 * salt = public key), deployed and migrated in place by `activate` once it holds STRK for gas.
 * This reuses the upstream-tested path instead of deploying a hybrid class directly.
 * The next index is the lowest one these words have not already handed out, for both the ECDSA
 * key and the Falcon key (`keysFor`). No new recovery words. The account stays classic until the
 * user deploys it and, later, chooses the hybrid upgrade.
 */
export function createNewAccount() {
  return once("create-account", () => withAccountWrites(async () => {
    if (!(await hasRecoveryWords())) throw new Error("This wallet has no recovery words. Create them before adding a vault account.");
    const used = await usedKeyIndices("pq");
    for (let index = 0; index < KEY_INDEX_LIMIT; index++) {
      if (used.has(index)) continue;
      const keys = await keysFor("pq", index);
      const address = vaultAddress(keys.ecdsaPublicKey);
      const accounts = await store.getAccounts();
      // Its address is already listed (an account created here and since rotated to other keys):
      // never list one account twice.
      if (accounts.some((a) => same(a.address, address))) { await markKeyIndicesUsed("pq", [index]); continue; }
      await markKeyIndicesUsed("pq", [index]);
      const acc: StoredAccount = { id: newId(), label: `Vault ${accounts.length + 1}`, address, profile: "pq", keyIndex: index, status: "undeployed", verified: false, createdHere: true };
      await store.setAccounts([...accounts, acc]);
      await store.setLocal("selectedId", acc.id);
      return acc;
    }
    throw new Error(`this wallet already used all ${KEY_INDEX_LIMIT} key indices that restoring from the words finds`);
  }));
}

/** The OpenZeppelin counterfactual address a vault account gets for its first ECDSA key. */
export const vaultAddress = (ecdsaPublicKey: string) => num.toHex(hash.calculateContractAddressFromHash(ecdsaPublicKey, OZ_ACCOUNT_CLASS, [ecdsaPublicKey], 0));

/**
 * Key indices below this are the ones restoring from the words looks at (scanCreatedAccounts,
 * findKeyIndex, findEcdsaIndex). New accounts, hand-overs and rotations stay below it, so every
 * key this wallet hands out is found again after a restore.
 */
export const KEY_INDEX_LIMIT = 10;

/** Indices of `profile` ever handed out here (persisted), plus those listed accounts and a pending hand-over hold now. */
async function usedKeyIndices(profile: EcdsaProfile): Promise<Set<number>> {
  const used = new Set<number>(((await store.getLocal("usedKeyIndices")) ?? {})[profile] ?? []);
  for (const a of await store.getAccounts()) if (a.profile === profile) used.add(a.keyIndex);
  const handover = await store.getLocal("handover");
  if (handover && profile === "pq") used.add(handover.keyIndex);
  return used;
}

let usedQueue: Promise<unknown> = Promise.resolve();
/** Records indices as used for good (read-modify-write, queued). */
function markKeyIndicesUsed(profile: EcdsaProfile, indices: number[]) {
  const run = usedQueue.then(async () => {
    const all = (await store.getLocal("usedKeyIndices")) ?? {};
    const set = new Set(all[profile] ?? []);
    for (const i of indices) if (Number.isInteger(i) && i >= 0) set.add(i);
    await store.setLocal("usedKeyIndices", { ...all, [profile]: [...set].sort((a, b) => a - b) });
  });
  usedQueue = run.catch(() => {});
  return run;
}

/** Lowest index of `profile` never handed out, below KEY_INDEX_LIMIT. */
async function freeKeyIndex(profile: EcdsaProfile): Promise<number> {
  const used = await usedKeyIndices(profile);
  for (let i = 0; i < KEY_INDEX_LIMIT; i++) if (!used.has(i)) return i;
  throw new Error(`all ${KEY_INDEX_LIMIT} key indices of these words that a restore finds are already used (accounts and earlier rotations)`);
}

/**
 * Adds an existing account (Ready/Argent, Braavos, Xverse, OKX, OpenZeppelin, or one already
 * migrated). Refuses unless the words control it: for a classical account the derived ECDSA key
 * must equal the on-chain key when the class exposes it; for a hybrid account we scan key indices
 * 0..9 for the pair the account stores.
 */
export async function importAccount(address: string, profile: EcdsaProfile, label?: string) {
  const addr = num.toHex(address);
  const accounts = await store.getAccounts();
  if (accounts.some((a) => BigInt(a.address) === BigInt(addr))) throw new Error("account already added");
  const info = await withProvider((p) => inspectAccount(p, addr));
  let keyIndex = 0;
  let status: StoredAccount["status"] = "classical";
  if (info.kind === "pq-hybrid") {
    status = "hybrid";
    if (!isPinnedAccountClass(info.classHash)) throw new Error(`account class ${info.classHash} is not a pinned hybrid class`);
    const state = await withProvider((p) => readHybridState(p, addr));
    if (isBootstrapExposed(state)) {
      // Class replaced, keys never registered (threat model C3). Accept it as classical so the
      // user can register their keys at once; the words must control the stored ECDSA key.
      keyIndex = await findEcdsaIndex(profile, state.ecdsaPublicKey);
      if (keyIndex < 0) throw new Error("these words do not control the ECDSA key stored on this account (checked indices 0 to 9)");
      status = "classical";
    } else {
      const found = await findKeyIndex(profile, state);
      if (found < 0) throw new Error("these words do not match the keys stored on this hybrid account (checked indices 0 to 9)");
      keyIndex = found;
    }
  } else if (info.kind === "not-deployed") {
    throw new Error(info.reason);
  } else {
    // The words must be proven to control the account before it is added: its key read from chain
    // must be one derived from them (indices 0 to 9, e.g. Argent account #2).
    if (!info.currentEcdsaKey) throw new Error("could not read this account's signing key from chain, so the wallet cannot check that these words control it");
    keyIndex = await findEcdsaIndex(profile, info.currentEcdsaKey);
    if (keyIndex < 0) throw new Error("these words (with this wallet type) do not control this account: no key derived from them (indices 0 to 9) matches the on-chain key");
  }
  const acc: StoredAccount = { id: newId(), label: label || `Account ${accounts.length + 1}`, address: addr, profile, keyIndex, status, kind: info.kind, verified: false };
  await markKeyIndicesUsed(profile, [keyIndex]);
  await store.setAccounts([...accounts, acc]);
  await store.setLocal("selectedId", acc.id);
  // A classic account works here as it is, unless it needs more than its ECDSA key (say so now).
  let cannotSign: string | null = null;
  if (status === "classical" && info.kind !== "pq-hybrid") {
    const keys = await keysFor(profile, keyIndex);
    cannotSign = await withProvider((p) => readClassicSigner(p, addr)).then((st) => classicRefusal(st, keys.ecdsaPublicKey), () => null);
  }
  return { account: acc, info, cannotSign };
}

/**
 * Restore helper (test gate 5): finds accounts this wallet created from the words alone. For
 * "pq" index i the original address is the OZ counterfactual address of key i; it stays the same
 * after migration and rotation.
 *
 * Walks every index below KEY_INDEX_LIMIT. It does not stop at the first undeployed empty
 * address: a key rotation leaves that index's counterfactual address empty while a later index
 * is a real second account, and stopping there would hide it. Adds what the chain can prove:
 *  - every deployed account not yet listed;
 *  - an undeployed address that already holds STRK or ETH (funded, waiting to deploy).
 * An undeployed address with an empty balance is not an account yet. Nothing on chain records
 * that it was created. Create new account derives the lowest free index, which is that same
 * address, so pressing it after a restore brings the unfunded account back.
 */
let discovering: Promise<StoredAccount[]> | null = null;
/** One scan at a time: the popup runs it unasked whenever the list is empty, so two windows can overlap. */
export function discoverCreatedAccounts() {
  discovering ??= scanCreatedAccounts().finally(() => { discovering = null; });
  return discovering;
}

/** True when STRK or ETH already sits at this address. A failed read counts as empty so one index cannot hide the rest of the scan. */
async function counterfactualFunded(address: string): Promise<boolean> {
  try {
    const { STRK, ETH } = await balancesOf(address);
    return BigInt(STRK) > 0n || BigInt(ETH) > 0n;
  } catch {
    return false;
  }
}

async function scanCreatedAccounts() {
  return withAccountWrites(async () => {
    const accounts = await store.getAccounts();
    // Retired indexes (rotated away, handed over) must not come back as a fresh account just because
    // their counterfactual address was never deployed. Captured once; `seen` covers indexes this pass learns.
    const reserved = await usedKeyIndices("pq");
    const added: StoredAccount[] = [];
    const seen: number[] = [];
    for (let i = 0; i < KEY_INDEX_LIMIT; i++) {
      const keys = await keysFor("pq", i);
      const address = vaultAddress(keys.ecdsaPublicKey);
      if (accounts.some((a) => BigInt(a.address) === BigInt(address))) { seen.push(i); continue; }
      const info = await withProvider((p) => inspectAccount(p, address));
      if (info.kind === "not-deployed") {
        if (reserved.has(i) || seen.includes(i)) continue;
        if (!(await counterfactualFunded(address))) continue;
        seen.push(i);
        added.push({ id: newId(), label: `Vault ${accounts.length + added.length + 1}`, address, profile: "pq", keyIndex: i, status: "undeployed", verified: false, createdHere: true });
        continue;
      }
      // Deployed at this index's address: the index is taken whether or not the account is added.
      seen.push(i);
      let keyIndex = i;
      let status: StoredAccount["status"] = "classical";
      if (info.kind === "pq-hybrid") {
        const state = await withProvider((p) => readHybridState(p, address));
        if (isBootstrapExposed(state)) {
          if (!same(state.ecdsaPublicKey, keys.ecdsaPublicKey)) continue;
          // keyIndex = i, status classical: the account view raises the emergency.
        } else {
          status = "hybrid";
          keyIndex = await findKeyIndex("pq", state);
          if (keyIndex < 0) continue;
        }
      }
      if (keyIndex !== i) seen.push(keyIndex);
      added.push({ id: newId(), label: `Vault ${accounts.length + added.length + 1}`, address, profile: "pq", keyIndex, status, kind: info.kind, verified: false, createdHere: true });
    }
    if (seen.length) await markKeyIndicesUsed("pq", seen);
    if (!added.length) return added;
    // The scan makes network calls; re-read so an account added meanwhile is kept, not overwritten.
    const now = await store.getAccounts();
    const fresh = added.filter((a) => !now.some((b) => BigInt(b.address) === BigInt(a.address)));
    if (fresh.length) await store.setAccounts([...now, ...fresh]);
    return fresh;
  });
}

/**
 * Hand-over: upgrades an account another wallet controls (Ready/Argent X, Braavos, ...) to NEW keys
 * from these words. That wallet signs and sends the returned calls itself, so its recovery words
 * and keys never come here. After it lands, only the new keys control the account.
 */
export async function prepareHandover(address: string) {
  const addr = num.toHex(address);
  const accounts = await store.getAccounts();
  if (accounts.some((a) => BigInt(a.address) === BigInt(addr))) throw new Error("account already added");
  const info = await withProvider((p) => inspectAccount(p, addr));
  if (info.kind === "not-deployed") throw new Error(info.reason);
  if (info.kind === "pq-hybrid") throw new Error("this account is already hybrid");
  const keyIndex = await freeKeyIndex("pq");
  const keys = await keysFor("pq", keyIndex);
  const calls = migrationCalls(info, keys, { verifierClass: VERIFIERS[DEFAULT_VERIFIER], handover: true });
  // A fee estimate without the other wallet's signature; that wallet shows the real fee.
  let estimatedFee: string | null = null;
  try {
    const p = await provider();
    const est: any = await new Account({ provider: p, address: addr, signer: "0x1", cairoVersion: "1" }).estimateInvokeFee(calls, { skipValidate: true } as any);
    estimatedFee = BigInt(est.overall_fee).toString();
  } catch {
    /* unknown until the other wallet quotes it */
  }
  await markKeyIndicesUsed("pq", [keyIndex]);
  await store.setLocal("handover", { address: addr, keyIndex });
  return { address: addr, keyIndex, info, estimatedFee, calls: toPlainCalls(calls) };
}

/**
 * After the other wallet sent the hand-over: waits for it, checks the account now stores exactly
 * our new keys on a pinned class, adds it, then runs the usual hybrid test transfer.
 */
export async function finishHandover(address: string, keyIndex: number, txHash: string, label?: string) {
  const addr = num.toHex(address);
  const progress: MigrationProgress = { accountId: `handover:${addr}`, step: 1, txHash };
  await setProgress(progress);
  try {
    await waitTx(txHash);
    const keys = await keysFor("pq", keyIndex);
    const state = await withProvider((p) => readHybridState(p, addr));
    const problems = verifyStoredKeys(state, keys);
    if (!isPinnedAccountClass(state.classHash)) problems.push(`class ${state.classHash} is not pinned`);
    if (problems.length) throw new Error(`hand-over landed but verification failed: ${problems.join("; ")}`);
    const accounts = await store.getAccounts();
    let acc = accounts.find((a) => BigInt(a.address) === BigInt(addr));
    if (!acc) {
      acc = { id: newId(), label: label || `Account ${accounts.length + 1}`, address: addr, profile: "pq", keyIndex, status: "hybrid", kind: "pq-hybrid", verified: false };
      await store.setAccounts([...accounts, acc]);
    }
    await store.setLocal("selectedId", acc.id);
    await store.setLocal("handover", null);
    progress.accountId = acc.id;
    await finishMigration(acc.id, progress);
    return { ...progress, accountId: acc.id };
  } catch (e: any) {
    progress.error = e?.message ?? String(e);
    await setProgress(progress);
    throw e;
  }
}

async function findKeyIndex(profile: EcdsaProfile, state: Awaited<ReturnType<typeof readHybridState>>) {
  for (let i = 0; i < KEY_INDEX_LIMIT; i++) {
    if (verifyStoredKeys(state, await keysFor(profile, i)).length === 0) return i;
  }
  return -1;
}

async function findEcdsaIndex(profile: EcdsaProfile, ecdsaPublicKey: string) {
  for (let i = 0; i < KEY_INDEX_LIMIT; i++) {
    if (same((await keysFor(profile, i)).ecdsaPublicKey, ecdsaPublicKey)) return i;
  }
  return -1;
}

/** Red "!" on the toolbar icon while any account is bootstrap-exposed (threat model C3). */
async function setEmergencyBadge(on: boolean) {
  if (!chrome.action) return;
  await chrome.action.setBadgeBackgroundColor({ color: "#c62828" });
  await chrome.action.setBadgeText({ text: on ? "!" : "" });
  await chrome.action.setTitle({ title: on ? `${WALLET_NAME}: an account needs your keys registered NOW` : WALLET_NAME });
}

/**
 * Background check, run on browser start and every minute (index.ts), locked or not: no keys are
 * needed to see that an account's class was replaced without registered keys.
 */
export async function checkEmergencies(): Promise<string[]> {
  const exposed: string[] = [];
  for (const acc of await store.getAccounts()) {
    if (acc.status === "undeployed") continue;
    const hit = await withProvider(async (p) => {
      const cls = num.toHex(await p.getClassHashAt(acc.address, "latest"));
      return isPinnedAccountClass(cls) && isBootstrapExposed(await readHybridState(p, acc.address));
    }).catch(() => false);
    if (hit) exposed.push(acc.id);
  }
  await setEmergencyBadge(exposed.length > 0);
  await notifyEmergencies(exposed);
  return exposed;
}

/**
 * A system notification the first time an account is seen exposed, so the user hears about it
 * even with the popup closed. Once per account while it stays exposed; again if it recovers and
 * is exposed later.
 */
async function notifyEmergencies(exposed: string[]) {
  const before = (await store.getLocal("notifiedEmergencies")) ?? [];
  const accounts = await store.getAccounts();
  for (const id of exposed.filter((x) => !before.includes(x))) {
    const label = accounts.find((a) => a.id === id)?.label ?? "An account";
    await chrome.notifications?.create(`emergency:${id}`, {
      type: "basic",
      iconUrl: "icons/128.png",
      title: `${WALLET_NAME}: register your keys NOW`,
      message: `${label} was upgraded but its Falcon key is not registered. Until it is, an ECDSA signature alone can take it. Open ${WALLET_NAME} and press "Register my keys now".`,
      priority: 2,
      requireInteraction: true,
    });
  }
  await store.setLocal("notifiedEmergencies", exposed);
}

export const EXPOSED_WARNING =
  "Emergency: this account's class was upgraded but your Falcon key was never registered. Until it is, " +
  "an ECDSA signature alone can register someone else's keys and take the account. Register your keys now.";

export const VERIFIER_REVOKED_WARNING =
  "The Falcon verifier this account uses has a known flaw. Your ECDSA signature still protects the account, " +
  "but the post-quantum protection may not. Switch verifier when a fixed one is released, or return to a classical account.";

// ---------------------------------------------------------------- state for the UI

async function balanceOf(p: RpcProvider, token: string, owner: string) {
  const r = await p.callContract({ contractAddress: token, entrypoint: "balance_of", calldata: [owner] }, "latest");
  return uint256.uint256ToBN({ low: r[0], high: r[1] }).toString();
}

/** Pragma oracle on Starknet mainnet (median spot prices). Testnet tokens have no price. */
const PRAGMA_MAINNET = "0x2a85bd616f912537c50a49a4076db02c00b29b2cdc8a197ce92ed1837fa875b";
const PRICE_PAIRS = { STRK: "0x5354524b2f555344", ETH: "0x4554482f555344" } as const; // "STRK/USD", "ETH/USD"
export interface UsdPrice { price: string; decimals: number; updatedAt: number }

/** USD prices for STRK and ETH, read on-chain from Pragma. Null on testnets. */
export async function usdPrices(): Promise<Record<keyof typeof PRICE_PAIRS, UsdPrice> | null> {
  if (!IS_MAINNET) return null;
  return withProvider(async (p) => {
    const read = async (pair: string): Promise<UsdPrice> => {
      // get_data_median(DataType::SpotEntry(pair)) -> (price, decimals, last_updated_timestamp, ...)
      const r = await p.callContract({ contractAddress: PRAGMA_MAINNET, entrypoint: "get_data_median", calldata: ["0", pair] }, "latest");
      return { price: BigInt(r[0]).toString(), decimals: Number(r[1]), updatedAt: Number(r[2]) };
    };
    const [STRK, ETH] = await Promise.all([read(PRICE_PAIRS.STRK), read(PRICE_PAIRS.ETH)]);
    return { STRK, ETH };
  });
}

/** STRK and ETH balances of any address (read-only; e.g. an account another wallet controls). */
export async function balancesOf(address: string): Promise<{ STRK: string; ETH: string }> {
  const owner = num.toHex(address);
  return withProvider(async (p) => {
    const [strk, eth] = await Promise.all([balanceOf(p, TOKENS.STRK.address, owner), balanceOf(p, TOKENS.ETH.address, owner)]);
    return { STRK: strk, ETH: eth };
  });
}

/**
 * What an address holds of the given tokens, deployed or not (a new account can be paid before it is
 * switched on). A contract that does not answer as a token is left out.
 */
export async function tokenBalancesAt(address: string, tokens: string[]): Promise<TokenBalance[]> {
  const owner = num.toHex(address);
  const rows = await Promise.allSettled(tokens.map(async (token) => {
    const info = await readErc20(token);
    return { ...info, balance: await withProvider((p) => balanceOf(p, info.token, owner)) };
  }));
  return rows.flatMap((row) => (row.status === "fulfilled" ? [row.value] : []));
}

async function upgradeFlag(accountId: string) {
  return upgradeInFlight(accountId, await store.getLocal("migration"));
}

export async function refreshAccount(acc: StoredAccount): Promise<AccountView> {
  const upgrade = await upgradeFlag(acc.id);
  const view: AccountView = { ...acc, problems: [], ...(upgrade ? { upgrade } : {}) };
  if (isImportedAccount(acc)) return view;
  const startedAt = Date.now();
  try {
    await withProvider(async (p) => {
      const [strk, eth] = await Promise.all([balanceOf(p, TOKENS.STRK.address, acc.address), balanceOf(p, TOKENS.ETH.address, acc.address)]);
      view.balances = { STRK: strk, ETH: eth };
      await store.putBalances(acc.id, { address: acc.address, STRK: strk, ETH: eth, at: Date.now() }, startedAt).catch(() => {});
      if (acc.status === "hybrid") {
        // Spec s6: read account class and keys from chain on every start.
        const state = await readHybridState(p, acc.address);
        if (isBootstrapExposed(state)) view.emergency = EXPOSED_WARNING;
        if (!isPinnedAccountClass(state.classHash)) view.problems!.push(`account runs an unpinned class ${state.classHash}`);
        const flaw = revokedVerifier(state.verifierClassHash);
        if (flaw) view.verifierRevoked = `${VERIFIER_REVOKED_WARNING} ${flaw}`;
        if (await isUnlocked()) view.problems!.push(...verifyStoredKeys(state, await keysFor(acc.profile, acc.keyIndex)));
      } else if (acc.status === "classical") {
        // Threat model C3: the class may have been replaced outside this wallet without `migrate`.
        const cls = num.toHex(await p.getClassHashAt(acc.address, "latest"));
        if (isPinnedAccountClass(cls)) {
          const state = await readHybridState(p, acc.address);
          if (isBootstrapExposed(state)) view.emergency = EXPOSED_WARNING;
          else view.problems!.push("account was upgraded outside this wallet: remove it and add it again");
        } else if (await isUnlocked()) {
          // Said up front, not only when a send is refused. Display only: signing reads it again
          // from every provider (checkBeforeSigning).
          const st = await readClassicSigner(p, acc.address).catch(() => null);
          const why = st && classicRefusal(st, (await keysFor(acc.profile, acc.keyIndex)).ecdsaPublicKey);
          if (why) view.cannotSign = `This wallet cannot sign for this account: ${why}.`;
        }
      } else if (acc.status === "undeployed") {
        const cls = await p.getClassHashAt(acc.address, "latest").catch(() => null);
        if (cls) view.problems!.push("account is deployed but not migrated: run Activate again");
      }
    });
  } catch (e: any) {
    // Said once, in plain words, by the home screen; the last balances read stay on screen.
    view.balancesError = String(e?.message ?? e).slice(0, 2000);
    if (!view.balances) {
      const c = await store.cachedBalances(acc.id, acc.address).catch(() => null);
      if (c) { view.balances = { STRK: c.STRK, ETH: c.ETH }; view.balancesCachedAt = c.at; }
    }
  }
  return view;
}

async function refreshAll(accounts: StoredAccount[]) {
  const views = await Promise.all(accounts.map(refreshAccount));
  await setEmergencyBadge(views.some((v) => v.emergency));
  return views;
}

/** Accounts with their last balances from the cache (marked so), for an instant first paint. */
async function withCachedBalances(accounts: StoredAccount[]): Promise<AccountView[]> {
  const migration = await store.getLocal("migration");
  const withUpgrade = <T extends { id: string }>(a: T): T & { upgrade?: "in-flight" } => {
    const upgrade = upgradeInFlight(a.id, migration);
    return upgrade ? { ...a, upgrade } : a;
  };
  if (!(await isUnlocked())) return accounts.map(withUpgrade);
  return Promise.all(accounts.map(async (a) => {
    if (isImportedAccount(a) || !a.address) return withUpgrade(a);
    const c = await store.cachedBalances(a.id, a.address).catch(() => null);
    const base = c ? { ...a, balances: { STRK: c.STRK, ETH: c.ETH }, balancesCachedAt: c.at } : a;
    return withUpgrade(base);
  }));
}

export async function publicState(withBalances: boolean): Promise<PublicState> {
  const accounts = await store.getAccounts();
  const unlocked = await isUnlocked();
  // A key change sent before the worker stopped: finish it from the chain (popup reopened).
  if (unlocked && Object.keys((await store.getLocal("pendingKeyChanges")) ?? {}).length) resumeKeyChanges().catch(() => {});
  return {
    initialized: !!(await store.getVault()),
    unlocked,
    accounts: withBalances ? await refreshAll(accounts) : await withCachedBalances(accounts),
    selectedId: (await store.getLocal("selectedId")) ?? accounts[0]?.id ?? null,
    settings: await store.getSettings(),
    connections: Object.keys(await store.getConnections()),
    connectionChains: (await store.getLocal("dappChains")) ?? {},
    hasWords: unlocked ? !!(await store.getSessionMnemonic()) : undefined,
  };
}

export async function getAccount(id: string) {
  const a = (await store.getAccounts()).find((x) => x.id === id);
  if (!a) throw new Error("unknown account");
  return a;
}

// ---------------------------------------------------------------- transactions

// cairoVersion "1": every account this wallet signs for is Cairo 1 (Cairo 0 cannot migrate), and
// without it starknet.js fetches the whole class on every signature to find out.
/** Called with the hash of each transaction signed, right after signing and before it is submitted. */
type OnSigned = (txHash: string) => Promise<void>;

/**
 * starknet.js signs the transaction hash it computed from the exact details it then submits, so
 * the hash handed to signRaw is the transaction's hash: known before the network answers.
 */
class RecordingHybridSigner extends HybridSigner {
  constructor(keys: PreparedKeys, private readonly onSigned: OnSigned) { super(keys); }
  protected async signRaw(msgHash: string): Promise<any> {
    const sig = await super.signRaw(msgHash);
    await this.onSigned(num.toHex(msgHash));
    return sig;
  }
}
class RecordingSigner extends Signer {
  constructor(pk: string, private readonly onSigned: OnSigned) { super(pk); }
  protected async signRaw(msgHash: string): Promise<any> {
    const sig = await super.signRaw(msgHash);
    await this.onSigned(num.toHex(msgHash));
    return sig;
  }
}

async function hybridAccount(acc: StoredAccount, onSigned?: OnSigned, bound?: RpcProvider) {
  if (acc.status !== "hybrid") throw new Error("this account is not hybrid yet: upgrade it first");
  const keys = await keysFor(acc.profile, acc.keyIndex);
  const p = bound ?? await provider();
  return new Account({ provider: p, address: acc.address, signer: onSigned ? new RecordingHybridSigner(keys, onSigned) : new HybridSigner(keys), cairoVersion: "1" });
}

async function classicalAccount(acc: StoredAccount, onSigned?: OnSigned, bound?: RpcProvider) {
  const keys = await keysFor(acc.profile, acc.keyIndex);
  const p = bound ?? await provider();
  return new Account({ provider: p, address: acc.address, signer: onSigned ? new RecordingSigner(keys.ecdsaPrivateKey, onSigned) : keys.ecdsaPrivateKey, cairoVersion: "1" });
}

/**
 * Asks EVERY configured RPC provider. With two or more configured, at least two must answer and
 * every answer must agree, so one lying or compromised provider cannot pass the checks below
 * (threat model E4). Fails closed: if only one of several answers, nothing is signed.
 * Mainnet defaults to a single relayer URL; then one honest answer is enough. Adding a second
 * URL in Settings restores the two-provider agreement check without weakening it.
 */
/** After two providers agreed, the others get this long to answer too (and are compared) before the wallet goes on. */
export const AGREE_GRACE_MS = { ms: 600 };

async function readAgreed<T>(what: string, fn: (p: RpcProvider) => Promise<T>): Promise<T> {
  // One URL per origin: two URLs of the same provider are one opinion, not two.
  const rpcUrls = store.normalizeRpcUrls((await store.getSettings()).rpcUrls);
  if (!rpcUrls.length) throw new Error("No usable RPC provider is set. Add one starting with https:// in Settings.");
  // Single configured provider (the mainnet relayer default): one answer is enough.
  const need = rpcUrls.length >= 2 ? 2 : 1;
  // Each provider gets its own retries on rate limits before it counts as down. A timeout fails over.
  // Settles as soon as `need` answers agree and no answer so far disagrees; a provider still busy
  // retrying (a rate-limited public node) then gets a short grace instead of holding up the send.
  return new Promise<T>((resolve, reject) => {
    const answers: { v: T; s: string }[] = [];
    const failed = new Set<number>();
    let firstErr: unknown = null;
    let done = false;
    let grace: ReturnType<typeof setTimeout> | null = null;
    const end = (fn: () => void) => { if (done) return; done = true; if (grace) clearTimeout(grace); fn(); };
    const settle = () => {
      if (done) return;
      if (answers.length >= need) {
        if (answers.length + failed.size === rpcUrls.length) return end(() => resolve(answers[0]!.v));
        grace ??= setTimeout(() => end(() => resolve(answers[0]!.v)), AGREE_GRACE_MS.ms);
        return;
      }
      if (answers.length + failed.size < rpcUrls.length) return;
      if (!answers.length) return end(() => reject(firstErr));
      const silent = rpcUrls.filter((_, i) => failed.has(i)).map((u) => new URL(u).host);
      end(() => reject(new Error(
        `refusing to sign: could not confirm the ${what} with a second RPC provider (${silent.join(", ")} did not answer). ` +
          "Try again in a moment, or add your own RPC URL in Settings.",
      )));
    };
    rpcUrls.forEach((nodeUrl, i) => {
      retrying(async () => timed((async () => fn(await rpcFor(nodeUrl)))(), rpcTimeout.ms))
        .then((v) => {
          if (done) return;
          const s = JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x));
          if (answers.length && answers[0]!.s !== s) return end(() => reject(new Error(`refusing to sign: RPC providers disagree about the ${what}`)));
          answers.push({ v, s });
          settle();
        }, (e) => {
          if (done) return;
          if (e instanceof WrongNetworkError) return end(() => reject(e));
          firstErr ??= e;
          failed.add(i);
          settle();
        });
    });
  });
}

/**
 * Gets a send ready while the user is still typing: derives the keys (Falcon keygen takes about a
 * second after unlock), checks every provider's chain id once (opens its connection) and reads the
 * tip. Nothing is signed. Failures are ignored; the review reads everything again anyway.
 */
export async function warmSend(accountId: string) {
  const acc = await getAccount(accountId);
  const { rpcUrls } = await store.getSettings();
  await Promise.allSettled([
    acc.status !== "undeployed" ? keysFor(acc.profile, acc.keyIndex) : Promise.resolve(),
    tip(),
    ...rpcUrls.map((u) => timed(rpcFor(u), rpcTimeout.ms)),
  ]);
}

export type SignerKind = "hybrid" | "classical";

/**
 * Which signature an account gets. Hybrid once upgraded. A classical account may still sign with
 * ECDSA, but only after the user chooses it (sendPrepared / signTypedData). An upgrade in flight,
 * a missing key registration and an account this wallet cannot sign for are refused here.
 */
export function signerFor(acc: Pick<AccountView, "status" | "emergency" | "cannotSign" | "upgrade">): SignerKind {
  const gate = signingGate(acc);
  switch (gate.kind) {
    case "hybrid": return "hybrid";
    case "ecdsa-warn": return "classical";
    case "undeployed": throw new Error("Deploy this account first.");
    case "hold-upgrading": throw new Error(UPGRADE_HOLD);
    case "register-keys": throw new Error(acc.emergency || "Register your keys first. Open the wallet and press Register keys now.");
    case "cannot-sign": throw new Error(gate.why);
  }
}

/** The C3 rescue: `migrate` alone on the account itself. The only ECDSA-signed call a pinned hybrid class gets. */
const isRescue = (acc: StoredAccount, calls: Call[]) =>
  calls.length === 1 && same(calls[0]!.contractAddress, acc.address) && calls[0]!.entrypoint === "migrate";

/**
 * Threat model E4: reads the account from chain right before every signature, not only when the
 * account view refreshes, from every configured provider (readAgreed). A hybrid signature needs a
 * pinned class, registered keys equal to the keys derived from the words, and a pinned verifier.
 * A classic (ECDSA-only) signature needs an allowlisted wallet class whose only signer is the key
 * derived from the words: no guardian, co-signer, multisig, hardware or passkey signer
 * (classicRefusal). An account already on a pinned hybrid class gets an ECDSA signature only for
 * the C3 rescue, and only while it is exposed. Returns the class hash; the send refuses if it
 * changed since the quote.
 */
async function checkBeforeSigning(acc: StoredAccount, signer: SignerKind, calls: Call[]): Promise<string> {
  const keys = await keysFor(acc.profile, acc.keyIndex);
  if (signer === "classical") {
    const st = await readAgreed("account class and signer", (p) => readClassicSigner(p, acc.address));
    if (st.family === "hybrid") {
      if (!isRescue(acc, calls)) throw new Error("refusing to sign: this account is upgraded to hybrid, so it needs ECDSA and Falcon signatures. Remove it and add it again.");
      const state = await readAgreed("account class and keys", (p) => readHybridState(p, acc.address));
      if (!isBootstrapExposed(state)) throw new Error("refusing to sign: this account's keys are already registered");
      if (!same(state.ecdsaPublicKey, keys.ecdsaPublicKey)) throw new Error("refusing to sign: the ECDSA key stored on this account is not the key from your recovery words");
      return st.classHash;
    }
    const why = classicRefusal(st, keys.ecdsaPublicKey);
    if (why) throw new Error(`refusing to sign: ${why}`);
    return st.classHash;
  }
  const state = await readAgreed("account class and keys", (p) => readHybridState(p, acc.address));
  const problems = verifyStoredKeys(state, keys);
  if (!isPinnedAccountClass(state.classHash)) problems.unshift(`account runs an unpinned class ${state.classHash}`);
  if (problems.length) throw new Error(`refusing to sign: ${problems.join("; ")}`);
  return state.classHash;
}

/** Transaction version of simulations: v3 with the query bit (starknet.js ETransactionVersion3.F3). */
export const SIMULATION_VERSION = "0x100000000000000000000000000000003";

interface Prepared { accountId: string; calls: Call[]; receives?: string[]; resourceBounds: any; tip: bigint; signer: SignerKind; classHash: string; expires: number; purpose?: "upgrade"; sponsored?: true; buildId?: string; typedData?: TypedData }
const prepared = new Map<string, Prepared>();

/**
 * Simulates WITH signature validation (spec s5: starknet.js skips it by default, which under-counts
 * the Falcon check) and keeps the resource bounds for the confirmed send.
 */
async function simulate(account: Account, calls: Call[], t: bigint, opts?: { skipFeeCharge?: boolean }) {
  // Query version (2^128 + 3): the signature made for the simulation covers a hash the network
  // never accepts as a real transaction, so the RPC providers that see it cannot submit it.
  const { simulated_transactions: [sim] } = await account.simulateTransaction([{ type: "INVOKE", payload: calls } as any], { skipValidate: false, skipFeeCharge: opts?.skipFeeCharge === true, tip: t, version: SIMULATION_VERSION } as any);
  const trace: any = sim.transaction_trace;
  const reason = trace.execute_invocation?.revert_reason ?? trace.validate_invocation?.revert_reason;
  if (reason) throw new Error(`transaction would fail: ${String(reason).slice(0, 400)}`);
  return sim;
}

const toPlainCalls = (calls: Call[]): FeeQuote["calls"] =>
  calls.map((c) => ({ contractAddress: num.toHex(c.contractAddress), entrypoint: c.entrypoint, calldata: ((c.calldata as string[]) ?? []).map((x) => num.toHex(x)) }));

/**
 * Checks, simulates (with signature validation) and holds a transaction for the confirmed send.
 * `signer` defaults to the account's own (signerFor); the wallet's upgrade flows name it and pass
 * purpose "upgrade" so the migration can be signed with ECDSA without the pre-upgrade ack.
 */
export async function prepareInvoke(accountId: string, calls: Call[], signer?: SignerKind, purpose?: "upgrade", opts?: { estimate?: boolean }): Promise<FeeQuote> {
  const stored = await getAccount(accountId);
  const upgrade = await upgradeFlag(stored.id);
  const acc = upgrade ? { ...stored, upgrade } : stored;
  signer ??= signerFor(acc);
  // Reads that do not depend on the check run alongside it; nothing is signed before it passes
  // (the simulation below carries a signature, so it waits for the check).
  const tipRead = tip();
  const balanceRead = withProvider((p) => balanceOf(p, TOKENS.STRK.address, acc.address));
  tipRead.catch(() => {});
  balanceRead.catch(() => {});
  const [account, classHash] = await Promise.all([
    signer === "hybrid" ? hybridAccount(acc) : classicalAccount(acc),
    checkBeforeSigning(acc, signer, calls),
  ]);
  const t = await tipRead;
  // The simulation waits for the check above. If that provider never answers, the next one is used.
  const sim = await (async () => {
    try {
      return await timed(simulate(account, calls, t), rpcTimeout.ms);
    } catch (e) {
      if (!isRpcTimeout(e)) throw e;
      const url = rpcNodeUrl(account);
      if (url) resting.set(url, Date.now() + PROVIDER_REST_MS);
      return withProvider(async (p) => simulate(
        signer === "hybrid" ? await hybridAccount(acc, undefined, p) : await classicalAccount(acc, undefined, p),
        calls, t,
      ));
    }
  })();
  // The network refuses a transaction whose maximum fee exceeds the STRK balance, even though it
  // charges far less. Say so in plain words instead of a raw RPC error.
  const most = maxFee(sim.resourceBounds, t);
  const have = BigInt(await balanceRead);
  // Max asks for the fee of an amount that may not fit yet. Return the limit and hold nothing
  // that could be signed. A real review still refuses a fee the balance cannot cover.
  if (opts?.estimate) {
    return {
      prepId: "",
      overallFee: likelyFee(sim.resourceBounds, t).toString(),
      maxFee: most.toString(),
      tipFee: (BigInt(sim.resourceBounds?.l2_gas?.max_amount ?? 0) * t).toString(),
      balance: have.toString(),
      unit: String(sim.unit ?? "FRI"),
      calls: toPlainCalls(calls),
    };
  }
  if (most > have) {
    throw new Error(
      `Not enough STRK for this transaction's fee limit: the network requires a balance of at least ${strk(most)} STRK ` +
        `(you have ${strk(have)}). It will likely cost about ${strk(likelyFee(sim.resourceBounds, t))} STRK. Add STRK and try again.`,
    );
  }
  const prepId = newId();
  prepared.set(prepId, { accountId, calls, resourceBounds: sim.resourceBounds, tip: t, signer, classHash, expires: Date.now() + 5 * 60_000, ...(purpose ? { purpose } : {}) });
  const [effects, tokens] = await Promise.all([
    tokenEffects(acc.address, calls, sim).catch(() => null),
    callTokens(calls).catch(() => ({})),
  ]);
  const prep = prepared.get(prepId);
  if (prep && effects) prep.receives = effects.changes.filter((c) => BigInt(c.amount) > 0n).map((c) => c.token);
  return {
    changes: effects?.changes,
    allowances: effects?.allowances,
    // The approval window says so and asks for an extra confirmation.
    effectsUnknown: effects ? undefined : true,
    tokens,
    prepId,
    overallFee: likelyFee(sim.resourceBounds, t).toString(),
    maxFee: most.toString(),
    tipFee: (BigInt(sim.resourceBounds?.l2_gas?.max_amount ?? 0) * t).toString(),
    balance: have.toString(),
    unit: String(sim.unit),
    calls: toPlainCalls(calls),
  };
}

const BUILTIN_NAMES: Record<string, string> = { STRK: "Starknet Token", ETH: "Ether" };

function builtinInfo(token: string): TokenInfo | null {
  const key = num.toHex(token);
  for (const [symbol, t] of Object.entries(TOKENS)) {
    if (same(t.address, key)) return { token: key, symbol, name: BUILTIN_NAMES[symbol], decimals: t.decimals };
  }
  return null;
}

/** Symbol and decimals of a token: known ones, then the cache, then the token contract itself. */
async function tokenInfo(token: string): Promise<TokenInfo> {
  const key = num.toHex(token);
  const known = builtinInfo(key);
  if (known) return known;
  const cache = (await store.getLocal("tokenMeta")) ?? {};
  if (cache[key]) return { token: key, ...cache[key] };
  const short = `${key.slice(0, 6)}…${key.slice(-4)}`;
  try {
    return await readErc20(key);
  } catch {
    return { token: key, symbol: short, decimals: 18 };
  }
}

/**
 * Name, symbol and decimals from the token contract. Throws when the address does not answer
 * as an ERC-20, so adding or swapping a token never guesses decimals.
 */
async function readErc20(token: string): Promise<TokenInfo> {
  const key = num.toHex(token);
  const known = builtinInfo(key);
  if (known) return known;
  const call = (entrypoint: string) => withProvider((p) => p.callContract({ contractAddress: key, entrypoint, calldata: [] }, "latest"));
  let sym: string[];
  let dec: string[];
  try {
    [sym, dec] = await timed(Promise.all([call("symbol"), call("decimals")]), 8_000);
  } catch {
    throw new Error("This address did not answer as a token (symbol and decimals). Check the contract address.");
  }
  let nameFelts: string[] | null = null;
  try { nameFelts = await timed(call("name"), 6_000); } catch { nameFelts = null; }
  let symbol: string;
  let name: string;
  let decimals: number;
  try {
    symbol = cleanTokenText(decodeCairoString(sym), 16);
    decimals = parseDecimals(dec);
    name = nameFelts ? cleanTokenText(decodeCairoString(nameFelts), 40) || symbol : symbol;
  } catch {
    throw new Error("This address did not return a readable token name, symbol and decimals.");
  }
  if (!symbol) throw new Error("This address did not return a token symbol.");
  const info: TokenInfo = { token: key, symbol, name, decimals };
  const cache = (await store.getLocal("tokenMeta")) ?? {};
  await store.setLocal("tokenMeta", { ...cache, [key]: { symbol, name, decimals } });
  return info;
}

function tokenAddress(address: string): string {
  const a = address.trim();
  if (a === "STRK" || a === "ETH") return num.toHex(TOKENS[a].address);
  if (!isAddress(a)) throw new Error("Enter a Starknet token contract address.");
  return num.toHex(a);
}

async function customTokensOf(acc: StoredAccount): Promise<TokenInfo[]> {
  const all = (await store.getLocal("customTokens")) ?? {};
  const e = all[acc.id];
  if (!e || !same(e.address, acc.address)) return [];
  return e.tokens;
}

async function saveCustomTokens(acc: StoredAccount, tokens: TokenInfo[]) {
  const all = (await store.getLocal("customTokens")) ?? {};
  all[acc.id] = { address: num.toHex(acc.address), tokens };
  await store.setLocal("customTokens", all);
}

/** Read a token by address without saving it. STRK and ETH come back as the built-in rows. */
export async function lookupToken(accountId: string, address: string): Promise<TokenBalance> {
  const acc = await getAccount(accountId);
  if (acc.status === "undeployed") throw new Error("Deploy the account before adding a token.");
  const key = tokenAddress(address);
  const info = await readErc20(key);
  const balance = await withProvider((p) => balanceOf(p, key, acc.address));
  const market: { logo?: string; usd?: number } = builtinInfo(key) ? {} : await tokenMarket(key);
  const row: TokenBalance = { ...info, balance, watched: !builtinInfo(key), builtin: !!builtinInfo(key) };
  if (market.logo) row.logo = market.logo;
  if (market.usd) row.usd = market.usd;
  return row;
}

const MAX_CUSTOM_TOKENS = 40;

/** Remember a token contract on this account. Later balance reads include it even at zero. */
export async function addCustomToken(accountId: string, address: string): Promise<TokenBalance> {
  const acc = await getAccount(accountId);
  const row = await lookupToken(accountId, address);
  if (builtinInfo(row.token)) throw new Error(`${row.symbol} is already in the wallet.`);
  const list = await customTokensOf(acc);
  const next = list.filter((t) => !same(t.token, row.token));
  if (!list.some((t) => same(t.token, row.token)) && next.length >= MAX_CUSTOM_TOKENS) {
    throw new Error(`This account already has ${MAX_CUSTOM_TOKENS} added tokens. Remove one first.`);
  }
  next.push({ token: row.token, symbol: row.symbol, name: row.name, decimals: row.decimals });
  await saveCustomTokens(acc, next);
  await rememberTokens(acc, [row.token], 0);
  return { ...row, watched: true };
}

/** Stop showing a token the user added. A later incoming transfer can still surface it. */
export async function removeCustomToken(accountId: string, token: string) {
  const acc = await getAccount(accountId);
  const key = tokenAddress(token);
  await saveCustomTokens(acc, (await customTokensOf(acc)).filter((t) => !same(t.token, key)));
}

export async function listCustomTokens(accountId: string): Promise<TokenInfo[]> {
  return customTokensOf(await getAccount(accountId));
}

/** What the transaction does to this account's tokens (from its simulation) and which allowances it grants. */
async function tokenEffects(address: string, calls: Call[], sim: any): Promise<{ changes: TokenChange[]; allowances: TokenAllowance[] }> {
  const net = netChanges(transfersInTrace(sim.transaction_trace?.execute_invocation), address);
  const changes = await Promise.all([...net].map(async ([token, amount]) => {
    const [info, market] = await Promise.all([tokenInfo(token), isBuiltin(token) ? Promise.resolve({} as { logo?: string; usd?: number }) : tokenMarket(token)]);
    const c: TokenChange = { ...info, amount: amount.toString() };
    if (market.logo) c.logo = market.logo;
    if (market.usd) c.usd = market.usd;
    return c;
  }));
  changes.sort((a, b) => (BigInt(a.amount) < 0n ? -1 : 1) - (BigInt(b.amount) < 0n ? -1 : 1)); // out first, then in
  // Only ERC-20 tokens grant allowances: approve(to, u256) on anything else (an NFT collection's
  // approve(to, token_id)) is not an amount and is shown per call instead (CallsList).
  const allowances: TokenAllowance[] = [];
  for (const a of allowancesInCalls(toPlainCalls(calls))) {
    const info = await erc20Info(a.token);
    if (info) allowances.push({ ...info, spender: a.spender, amount: a.amount.toString(), unlimited: a.unlimited });
  }
  return { changes, allowances };
}

/** Symbol and decimals when `token` answers as an ERC-20 (built in, remembered, or read now), else null. */
async function erc20Info(token: string): Promise<TokenInfo | null> {
  const key = num.toHex(token);
  const known = builtinInfo(key);
  if (known) return known;
  const cache = (await store.getLocal("tokenMeta")) ?? {};
  if (cache[key]) return { token: key, ...cache[key] };
  return readErc20(key).catch(() => null);
}

/** Token details of the contracts the calls move or approve tokens on, for reading the calls (shared/calls.ts). */
async function callTokens(calls: Call[]): Promise<Record<string, { symbol: string; decimals: number } | null>> {
  const TOKEN_CALLS = /^(transfer|transfer_?from|safe_?transfer_?from|approve|increase_?allowance)$/i;
  const out: Record<string, { symbol: string; decimals: number } | null> = {};
  const targets = [...new Set(calls.filter((c) => TOKEN_CALLS.test(c.entrypoint)).map((c) => addrKey(num.toHex(c.contractAddress))))];
  await Promise.all(targets.map(async (t) => {
    const info = await erc20Info(t);
    out[t] = info ? { symbol: info.symbol, decimals: info.decimals } : null;
  }));
  return out;
}

/** Prepared transactions already handed to sendPrepared: a second send of the same one gets the first's result. */
const sending = new Map<string, { at: number; run: Promise<string> }>();
const SENT_KEEP_MS = 15 * 60_000;

/** The node answered the submission with an error: it refused the transaction, nothing is on its way. */
const refusedByNode = (e: unknown) => { const c = rpcCode(e); return c !== undefined && c > 0 && c !== 59; /* 59: already known */ };

/**
 * Signs and sends a prepared transaction, once. The prepared entry is taken out before anything
 * else, and a repeated call with the same prepId (a double click, a message delivered twice, a
 * second window) returns the same transaction hash instead of signing again.
 *
 * `onSigned` runs with the transaction hash after signing and before submitting (the caller saves
 * its history note there). If the submission then fails on transport, the node may have the
 * transaction: the hash is returned (never "try again", which could pay twice) and the caller
 * follows it; it turns "dropped" if no node knows it after a few minutes. A failure before
 * submitting, or a refusal by the node, forgets the prepId: the caller reviews again.
 */
export function sendPrepared(prepId: string, onSigned?: OnSigned, opts?: { ecdsaOnly?: boolean }): Promise<string> {
  const now = Date.now();
  for (const [k, v] of sending) if (now - v.at > SENT_KEEP_MS) sending.delete(k);
  const known = sending.get(prepId);
  if (known) return known.run;
  const p = prepared.get(prepId);
  prepared.delete(prepId);
  if (!p || p.expires < now) return Promise.reject(new Error("this quote expired: review the transaction again"));
  const run = signAndSend(p, onSigned, opts);
  sending.set(prepId, { at: now, run });
  // Nothing was submitted (or the node refused it): a retry must not get this old error back.
  run.catch(() => { if (sending.get(prepId)?.run === run) sending.delete(prepId); });
  return run;
}

/** Hashes submitted without an answer from the node (the send screen says "checking"). */
const unconfirmed = new Set<string>();
export const wasUnconfirmed = (txHash: string) => unconfirmed.has(normHash(txHash));

async function signAndSend(p: Prepared, onSigned?: OnSigned, opts?: { ecdsaOnly?: boolean }): Promise<string> {
  if (p.sponsored) return sendSponsoredPrepared(p, onSigned);
  const acc = await getAccount(p.accountId);
  // A quote made before the upgrade must never be signed with ECDSA after the account is hybrid.
  // purpose "upgrade" stays allowed: that is the upgrade itself, or the key-registration rescue
  // (checkBeforeSigning still limits a hybrid class to `migrate` alone).
  if (acc.status === "hybrid" && p.signer === "classical" && p.purpose !== "upgrade") throw new Error(JUST_UPGRADED);
  if (p.signer === "classical" && p.purpose !== "upgrade") {
    if (await upgradeFlag(acc.id)) throw new Error(UPGRADE_HOLD);
    if (opts?.ecdsaOnly !== true) throw new Error(ECDSA_ACK_REQUIRED);
  }
  let signed: string | null = null;
  const record: OnSigned = async (h) => { signed = h; await onSigned?.(h).catch(() => {}); };
  const account = p.signer === "hybrid" ? await hybridAccount(acc, record) : await classicalAccount(acc, record);
  // The nonce is read alongside the check. At the block being built (pre_confirmed), so a send
  // right after another one gets the next nonce; nodes without that block id answer for latest.
  const nonceRead = timed(
    account.getNonce("pre_confirmed" as any).catch((e) => (isTransient(e) ? Promise.reject(e) : account.getNonce("latest"))),
    rpcTimeout.ms,
  );
  nonceRead.catch(() => {});
  const classHash = await checkBeforeSigning(acc, p.signer, p.calls);
  if (!same(classHash, p.classHash)) throw new Error(`refusing to sign: the account class changed since the quote (${p.classHash} -> ${classHash})`);
  const nonce = await nonceRead;
  await store.dropBalances(acc.id).catch(() => {});
  let transaction_hash: string;
  try {
    ({ transaction_hash } = await timed(account.execute(p.calls, { resourceBounds: p.resourceBounds, tip: p.tip, nonce } as any), rpcTimeout.ms));
  } catch (e) {
    if (isRpcTimeout(e)) {
      const url = rpcNodeUrl(account);
      if (url) resting.set(url, Date.now() + PROVIDER_REST_MS);
    }
    // Only a transport failure (no answer, timeout, gateway error) can hide a submitted
    // transaction. Anything else (a node refusal, a local error before sending) is a plain failure.
    // A timeout after the signature was produced follows the hash and does not submit again.
    if (!signed || refusedByNode(e) || (rpcCode(e) === undefined && !isTransient(e))) throw e;
    // Signed and possibly submitted, but no answer: follow the hash instead of failing.
    unconfirmed.add(normHash(signed));
    return signed;
  }
  if (p.receives?.length) await rememberTokens(acc, p.receives, 0).catch(() => {});
  return transaction_hash;
}

// ---------------------------------------------------------------- other tokens

const TOKEN_SCAN_FIRST = 300_000; // blocks searched back on the first look at an account
const TOKEN_SCAN_PAGES = 20;
const TOKEN_SCAN_V = 2; // bump to search the whole first window again (search method changed)
const isBuiltin = (t: string) => Object.values(TOKENS).some((k) => same(k.address, t));

/** Adds tokens to an account's list (kept on this device only); `scanned` > 0 also moves the search mark. */
async function rememberTokens(acc: StoredAccount, tokens: string[], scanned: number) {
  const all = (await store.getLocal("tokens")) ?? {};
  let e = all[acc.id];
  if (!e || !same(e.address, acc.address)) e = { address: num.toHex(acc.address), list: [], scanned: 0, v: TOKEN_SCAN_V };
  if (e.v !== TOKEN_SCAN_V) e = { ...e, scanned: 0, v: TOKEN_SCAN_V };
  const list = [...e.list];
  for (const t of tokens) { const k = num.toHex(t); if (!isBuiltin(k) && !list.some((x) => same(x, k))) list.push(k); }
  all[acc.id] = { address: e.address, list: list.slice(-100), scanned: Math.max(e.scanned, scanned), v: TOKEN_SCAN_V };
  await store.setLocal("tokens", all);
  return all[acc.id];
}

const TOKEN_API = "https://starknet.impulse.avnu.fi/v1/tokens/";
const marketCache = new Map<string, { at: number; logo?: string; usd?: number }>();

/**
 * Logo and USD price of a token from AVNU's public token API (mainnet only, cached 1 minute).
 * Only the token's contract address is sent: never the account address or anything about the user.
 */
async function tokenMarket(token: string): Promise<{ logo?: string; usd?: number }> {
  if (!IS_MAINNET) return {};
  const k = num.toHex(token);
  const c = marketCache.get(k);
  if (c && Date.now() - c.at < 60_000) return c;
  try {
    const r = await timed(fetch(TOKEN_API + k, { credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store" }), 6_000);
    if (!r.ok) throw new Error(String(r.status));
    const j: any = await r.json();
    const logo = typeof j?.logoUri === "string" && /^https:\/\/[^\s"'<>]+$/.test(j.logoUri) && j.logoUri.length < 500 ? j.logoUri : undefined;
    const price = Number(j?.market?.currentPrice);
    const v = { at: Date.now(), logo, usd: Number.isFinite(price) && price > 0 ? price : undefined };
    marketCache.set(k, v);
    return v;
  } catch {
    return c ? { logo: c.logo } : {}; // never show an old price as current
  }
}

/**
 * A send of a token other than STRK/ETH: one this account holds (from the index, or from
 * transfer search when the index is unavailable) or one the user added by contract address.
 */
export async function otherTokenForSend(accountId: string, token: string): Promise<TokenInfo> {
  const acc = await getAccount(accountId);
  const e = ((await store.getLocal("tokens")) ?? {})[acc.id];
  const discovered = !!e && same(e.address, acc.address) && e.list.some((t) => same(t, token));
  const added = (await customTokensOf(acc)).some((t) => same(t.token, token));
  if (!discovered && !added) throw new Error("unknown token: add it by contract address first");
  const custom = (await customTokensOf(acc)).find((t) => same(t.token, token));
  if (custom) return custom;
  // Decimals from what the wallet read before, else from the contract itself; never a guess (an
  // index row with unknown decimals would otherwise send raw units).
  const meta = ((await store.getLocal("tokenMeta")) ?? {})[num.toHex(token)];
  return meta ? { token: num.toHex(token), ...meta } : readErc20(token);
}

/** Contracts that sent Transfer events to `who` in [from, to] (Cairo 1 tokens: `to` is the second key). */
async function tokensSentTo(who: string, from: number, to: number): Promise<string[]> {
  return withProvider(async (p) => {
    const found = new Set<string>();
    let continuation_token: string | undefined;
    for (let page = 0; page < TOKEN_SCAN_PAGES; page++) {
      const r: any = await timed(p.getEvents({ from_block: { block_number: from }, to_block: { block_number: to }, keys: [[TRANSFER_KEY], [], [who]], chunk_size: 100, continuation_token } as any), 12_000);
      for (const e of r.events ?? []) if (e.from_address) found.add(num.toHex(e.from_address));
      continuation_token = r.continuation_token;
      if (!continuation_token) break;
    }
    return [...found];
  });
}

/**
 * Tokens received in the account's own transactions in [from, to]: every transaction it sends pays
 * its fee in STRK, so STRK transfers from it list them; their receipts show what came in. Catches
 * tokens whose Transfer event keeps the recipient in data (not searchable by key).
 */
async function tokensFromOwnTxs(who: string, from: number, to: number): Promise<string[]> {
  const hashes = await withProvider(async (p) => {
    const found = new Set<string>();
    let continuation_token: string | undefined;
    for (let page = 0; page < TOKEN_SCAN_PAGES; page++) {
      const r: any = await timed(p.getEvents({ from_block: { block_number: from }, to_block: { block_number: to }, address: TOKENS.STRK.address, keys: [[TRANSFER_KEY], [who]], chunk_size: 100, continuation_token } as any), 12_000);
      for (const e of r.events ?? []) if (e.transaction_hash) found.add(e.transaction_hash);
      continuation_token = r.continuation_token;
      if (!continuation_token) break;
    }
    return [...found].slice(-60);
  });
  const lists = await Promise.all(hashes.map((h) =>
    timed(withProvider((p) => p.getTransactionReceipt(h)), HISTORY_CALL_MS).then((r: any) => tokensReceived(r?.events ?? r?.value?.events ?? [], who)).catch(() => [] as string[])));
  return lists.flat();
}

/**
 * Tokens the account holds besides STRK and ETH. With a Voyager key, one holdings request
 * lists them and one JSON-RPC batch refreshes the balances. Otherwise: tokens it received
 * in transactions from this wallet, and tokens found by searching the chain for transfers
 * to it (only new blocks after the first look). A zero balance is shown only for a token
 * the user added.
 */
export function otherTokens(accountId: string): Promise<TokenBalance[]> {
  // One run per account at a time: overlapping popup ticks share it (and never race on the saved list).
  let run = tokenRuns.get(accountId);
  if (!run) {
    run = readOtherTokens(accountId).finally(() => tokenRuns.delete(accountId));
    tokenRuns.set(accountId, run);
  }
  return run;
}
const tokenRuns = new Map<string, Promise<TokenBalance[]>>();

/** Last other-token balances if still fresh (shown while new ones load; never used for decisions). */
export async function cachedOtherTokens(accountId: string): Promise<{ rows: TokenBalance[]; at: number } | null> {
  const acc = await getAccount(accountId);
  const c = await store.cachedTokens<TokenBalance>(acc.id, acc.address).catch(() => null);
  return c ? { rows: c.rows, at: c.at } : null;
}

async function readBalancesBatch(tokens: string[], owner: string): Promise<Map<string, string | null> | null> {
  const { rpcUrls } = await store.getSettings();
  for (const url of rpcUrls) {
    try {
      await timed(rpcFor(url), rpcTimeout.ms);
      const values = await fetchBalanceOfBatch(url, tokens, owner);
      const map = new Map<string, string | null>();
      tokens.forEach((t, i) => map.set(num.toHex(t), values[i] ?? null));
      return map;
    } catch { /* the next node */ }
  }
  return null;
}

function holdingRow(r: RankedHolding): TokenBalance {
  const row: TokenBalance = { token: r.token, symbol: r.symbol, decimals: r.decimals, name: r.name, balance: r.balance };
  if (r.watched) row.watched = true;
  if (r.logo) row.logo = r.logo;
  if (r.usd) row.usd = r.usd;
  if (typeof r.verified === "boolean") row.verified = r.verified;
  if (r.raw) row.raw = true;
  return row;
}

async function rememberMeta(rows: RankedHolding[]) {
  const meta = { ...((await store.getLocal("tokenMeta")) ?? {}) };
  let changed = false;
  for (const r of rows) {
    if (r.raw || r.symbol === "Unknown") continue;
    meta[r.token] = { symbol: r.symbol, decimals: r.decimals, name: r.name };
    changed = true;
  }
  if (changed) await store.setLocal("tokenMeta", meta);
}

/** Indexer list, then one balance batch. Transfer search is not used on this path. */
async function rowsFromIndex(acc: StoredAccount, tokens: IndexedToken[], startedAt: number): Promise<TokenBalance[]> {
  const custom = await customTokensOf(acc);
  const indexed = holdingsToRefresh(tokens, isBuiltin);
  const keys = indexed.map((t) => t.token);
  for (const c of custom) {
    const k = num.toHex(c.token);
    if (!isBuiltin(k) && !keys.some((x) => same(x, k))) keys.push(k);
  }
  let balances = new Map<string, string | null>();
  if (keys.length) {
    const live = await readBalancesBatch(keys, num.toHex(acc.address));
    if (live) balances = live;
    else for (const t of indexed) if (t.balance !== null) balances.set(t.token, t.balance);
  }
  const ranked = rankHoldings(indexed, balances, custom, isBuiltin);
  // Largest last, so the remembered cap keeps the ones with the most balance.
  await rememberTokens(acc, [...ranked].reverse().map((r) => r.token), 0);
  await rememberMeta(ranked).catch(() => {});
  const rows = ranked.map(holdingRow);
  await store.putTokens(acc.id, { address: acc.address, rows, at: Date.now() }, startedAt).catch(() => {});
  return rows;
}

async function readOtherTokens(accountId: string): Promise<TokenBalance[]> {
  const startedAt = Date.now();
  const acc = await getAccount(accountId);
  if (acc.status === "undeployed") return [];
  const indexed = await fetchVoyagerHoldings(num.toHex(acc.address), IS_MAINNET ? "SN_MAIN" : "SN_SEPOLIA");
  if (indexed.ok) return rowsFromIndex(acc, indexed.tokens, startedAt);
  return rowsFromScan(acc, startedAt);
}

/** Recent transfers plus tokens the user added. Used when Voyager has no key or does not answer. */
async function rowsFromScan(acc: StoredAccount, startedAt: number): Promise<TokenBalance[]> {
  const who = num.toHex(acc.address);
  let entry = await rememberTokens(acc, [], 0);
  try {
    const head = await timed(withProvider((p) => p.getBlockNumber()), HISTORY_CALL_MS);
    const from = entry.scanned ? entry.scanned + 1 : Math.max(0, head - TOKEN_SCAN_FIRST);
    if (from <= head) {
      const scan = (a: number) => Promise.all([tokensSentTo(who, a, head), tokensFromOwnTxs(who, a, head)]).then(([x, y]) => [...x, ...y]);
      const found = await scan(from)
        .catch(() => (entry.scanned ? Promise.reject(new Error("scan failed")) : scan(Math.max(0, head - 20_000))));
      entry = await rememberTokens(acc, found, head);
    }
  } catch { /* keep the known list; the next look searches again */ }
  const custom = await customTokensOf(acc);
  const keys = [...entry.list];
  for (const t of custom) if (!keys.some((k) => same(k, t.token))) keys.push(t.token);
  const watched = (t: string) => custom.some((c) => same(c.token, t));
  const batched = keys.length ? await readBalancesBatch(keys, who) : new Map<string, string | null>();
  const read = batched
    ? keys.map((t) => ({ token: t, balance: batched.get(num.toHex(t)) ?? null, watched: watched(t) }))
    : await Promise.all(keys.map(async (t) => {
      const added = watched(t);
      try {
        const balance = await timed(withProvider((p) => balanceOf(p, t, who)), HISTORY_CALL_MS);
        return { token: t, balance, watched: added };
      } catch {
        return { token: t, balance: null, watched: added };
      }
    }));
  const rows = await Promise.all(visibleHeld(read).map(async (item) => {
    const added = custom.find((c) => same(c.token, item.token));
    const [info, market] = await Promise.all([
      added ? Promise.resolve(added) : tokenInfo(item.token),
      tokenMarket(item.token),
    ]);
    const row: TokenBalance = { ...info, token: num.toHex(item.token), balance: item.balance ?? "0", watched: item.watched };
    if (market.logo) row.logo = market.logo;
    if (market.usd) row.usd = market.usd;
    return row;
  }));
  const out = rows;
  await store.putTokens(acc.id, { address: acc.address, rows: out, at: Date.now() }, startedAt).catch(() => {});
  return out;
}

export function dropPrepared(prepId: string) {
  prepared.delete(prepId);
}

// ---------------------------------------------------------------- swaps (AVNU quotes; signed here with the account's own signer)

interface HeldSwap {
  accountId: string;
  slippage: number;
  quote: AvnuQuote;
  sellInfo: TokenInfo;
  buyInfo: TokenInfo;
  at: number;
}
const heldSwaps = new Map<string, HeldSwap>();
const SWAP_QUOTE_MS = 45_000;
/** Keeps a quote for the review step, dropping expired ones (a screen left open quotes every 15 s). */
function holdSwap(quoteId: string, h: HeldSwap) {
  const now = Date.now();
  for (const [k, v] of heldSwaps) if (v.at + SWAP_QUOTE_MS < now) heldSwaps.delete(k);
  heldSwaps.set(quoteId, h);
}
/** Fee limit of this account's last prepared swap. Raises the "too little STRK for gas" floor after a review. */
const lastSwapFee = new Map<string, bigint>();
type SwapFeeReserve = { reserve: string; min: string; likely: string; lastLimit: string; short: boolean };
const feeReserveCache = new Map<string, { at: number; v: SwapFeeReserve }>();

function reserveFrom(min: bigint, likely: bigint, last: bigint, short: boolean): SwapFeeReserve {
  const limit = short ? 0n : (last > min ? last : min);
  return { reserve: keepForFee(limit).toString(), min: min.toString(), likely: likely.toString(), lastLimit: last.toString(), short };
}

/**
 * Whether this account has enough STRK to pay a swap's network fee at all. `min` is the fee
 * limit of a plain transfer (a floor: a swap costs at least that). `short` when the balance
 * does not cover even that. This is not the Max amount. Max simulates the swap calls
 * (`maxSwap`) and holds back that fee limit plus 10%.
 */
export async function swapFeeReserve(accountId: string): Promise<SwapFeeReserve> {
  const last = lastSwapFee.get(accountId) ?? 0n;
  if (await everydayTxSponsorReady(accountId).catch(() => false)) {
    const v = { reserve: "0", min: "0", likely: "0", lastLimit: last.toString(), short: false };
    feeReserveCache.set(accountId, { at: Date.now(), v });
    return v;
  }
  const hit = feeReserveCache.get(accountId);
  if (hit && Date.now() - hit.at < 120_000) return reserveFrom(BigInt(hit.v.min), BigInt(hit.v.likely), last, hit.v.short);
  const acc = await getAccount(accountId);
  let v: SwapFeeReserve;
  try {
    const q = await prepareInvoke(accountId, [transferCall("STRK", acc.address, 1n)]);
    dropPrepared(q.prepId);
    v = reserveFrom(BigInt(q.maxFee), BigInt(q.overallFee), last, false);
  } catch (e) {
    if (!/Not enough STRK for this transaction's fee limit/.test(String((e as Error)?.message))) throw e;
    v = reserveFrom(0n, 0n, 0n, true);
  }
  if (feeReserveCache.size > 20) feeReserveCache.clear();
  feeReserveCache.set(accountId, { at: Date.now(), v });
  return v;
}

/** Contract metadata never changes: live quotes re-read it every few seconds, so keep it. */
const swapTokenCache = new Map<string, TokenInfo>();
async function tokenForSwap(address: string): Promise<TokenInfo> {
  const key = tokenAddress(address);
  const hit = swapTokenCache.get(key);
  if (hit) return hit;
  const info = await readErc20(key);
  if (swapTokenCache.size > 200) swapTokenCache.clear();
  swapTokenCache.set(key, info);
  return info;
}

export interface SwapQuoteView {
  quoteId: string;
  sellToken: string;
  buyToken: string;
  sellSymbol: string;
  buySymbol: string;
  sellName?: string;
  buyName?: string;
  sellDecimals: number;
  buyDecimals: number;
  sellAmount: string;
  buyAmount: string;
  minReceived: string;
  slippage: number;
  /** Basis points; null when the quote omitted it. Negative means a loss of value. */
  priceImpactBps: number | null;
  avnuFeeBps: number;
  routes: { name: string; percent: number }[];
  /** AVNU's gas estimate, in fri. The review step replaces this with the simulated fee. */
  gasFees: string;
  sellUsd?: number;
  buyUsd?: number;
}

/**
 * Ask AVNU for a route. Nothing is signed. The quote is kept for a short time so the review
 * step can build the same trade.
 */
export async function quoteSwap(accountId: string, sellToken: string, buyToken: string, sellAmountWei: string, slippage: number): Promise<SwapQuoteView> {
  const acc = await getAccount(accountId);
  signerFor(acc); // deployed: classic (ECDSA) or hybrid
  const sell = await tokenForSwap(sellToken);
  const buy = await tokenForSwap(buyToken);
  if (same(sell.token, buy.token)) throw new Error("Choose two different tokens.");
  for (const t of [sell.token, buy.token]) {
    if (same(t, acc.address) || same(t, GUARD_INSTANCE)) throw new Error("That address is not a token this wallet will swap.");
  }
  let amount: bigint;
  try { amount = BigInt(sellAmountWei); } catch { throw new Error("Enter an amount."); }
  if (amount <= 0n) throw new Error("Enter an amount.");
  const bal = BigInt(await withProvider((p) => balanceOf(p, sell.token, acc.address)));
  if (amount > bal) throw new Error("Amount is more than the balance.");
  const quote = await fetchAvnuQuotes({
    network: IS_MAINNET ? "SN_MAIN" : "SN_SEPOLIA",
    chainId: CHAIN_ID,
    sellToken: sell.token,
    buyToken: buy.token,
    sellAmount: amount,
    taker: num.toHex(acc.address),
  });
  const minOut = minReceived(quote.buyAmount, slippage);
  holdSwap(quote.quoteId, { accountId, slippage, quote, sellInfo: sell, buyInfo: buy, at: Date.now() });
  return {
    quoteId: quote.quoteId,
    sellToken: sell.token,
    buyToken: buy.token,
    sellSymbol: sell.symbol,
    buySymbol: buy.symbol,
    sellName: sell.name,
    buyName: buy.name,
    sellDecimals: sell.decimals,
    buyDecimals: buy.decimals,
    sellAmount: quote.sellAmount.toString(),
    buyAmount: quote.buyAmount.toString(),
    minReceived: minOut.toString(),
    slippage,
    priceImpactBps: quote.priceImpactBps,
    avnuFeeBps: quote.avnuFeeBps,
    routes: quote.routes,
    gasFees: quote.gasFees.toString(),
    sellUsd: quote.sellUsd,
    buyUsd: quote.buyUsd,
  };
}

/**
 * Build AVNU's calls (approve, when needed, and the swap) and simulate them with the account's
 * signer (hybrid, or ECDSA for a classic account). Refuses the quote unless the simulation matches it. The returned prep is sent with
 * the ordinary send path.
 */
export async function prepareSwap(accountId: string, quoteId: string, slippage: number): Promise<FeeQuote & { minReceived: string; historyLabel: string; sellAmount: string; sellToken: string; buyToken: string }> {
  const held = heldSwaps.get(quoteId);
  if (!held || held.accountId !== accountId || held.at + SWAP_QUOTE_MS < Date.now()) {
    heldSwaps.delete(quoteId);
    throw new Error("This quote expired. Get a new one.");
  }
  if (held.slippage !== slippage) throw new Error("Slippage changed. Get a new quote.");
  const acc = await getAccount(accountId);
  const minOut = minReceived(held.quote.buyAmount, slippage);
  const built = await fetchAvnuBuild({
    network: IS_MAINNET ? "SN_MAIN" : "SN_SEPOLIA",
    chainId: CHAIN_ID,
    quoteId,
    taker: num.toHex(acc.address),
    slippage,
    sellToken: held.quote.sellToken,
    buyToken: held.quote.buyToken,
    sellAmount: held.quote.sellAmount,
    minOut,
    account: acc.address,
  });
  const swapCalls = built.map((c) => ({ contractAddress: c.contractAddress, entrypoint: c.entrypoint, calldata: c.calldata }));
  const sponsored = await prepareSponsoredTx(accountId, swapCalls).catch(() => null);
  const fee = sponsored ?? await prepareInvoke(accountId, swapCalls);
  try {
    assertSwapFills(fee.changes, { sellToken: held.quote.sellToken, buyToken: held.quote.buyToken, sellAmount: held.quote.sellAmount, minOut });
    lastSwapFee.set(accountId, BigInt(fee.maxFee));
    // prepareInvoke compares the fee limit with the STRK balance before the swap. Selling STRK
    // spends from that same balance, so both must fit, or the swap reverts and still costs the fee.
    // A sponsored swap charges no STRK, so the sell can use the full balance.
    if (!fee.sponsored && same(held.quote.sellToken, TOKENS.STRK.address)) assertStrkLeftForFee(held.quote.sellAmount, BigInt(fee.maxFee), BigInt(fee.balance));
  } catch (e) {
    dropPrepared(fee.prepId);
    throw e;
  }
  heldSwaps.delete(quoteId);
  return {
    ...fee,
    minReceived: minOut.toString(),
    sellAmount: held.quote.sellAmount.toString(),
    sellToken: held.quote.sellToken,
    buyToken: held.quote.buyToken,
    historyLabel: `Swapped ${formatUnits(held.quote.sellAmount, held.sellInfo.decimals, 4)} ${held.sellInfo.symbol} for ${held.buyInfo.symbol}`,
  };
}

/** Fee limit of the swap calls for this STRK amount. The quote is dropped; nothing is left to sign. */
async function feeForSwapAmount(accountId: string, buyToken: string, sellAmount: bigint, slippage: number): Promise<bigint> {
  const view = await quoteSwap(accountId, "STRK", buyToken, sellAmount.toString(), slippage);
  try {
    const held = heldSwaps.get(view.quoteId);
    if (!held) throw new Error("This quote expired. Get a new one.");
    const acc = await getAccount(accountId);
    const minOut = minReceived(held.quote.buyAmount, slippage);
    const built = await fetchAvnuBuild({
      network: IS_MAINNET ? "SN_MAIN" : "SN_SEPOLIA",
      chainId: CHAIN_ID,
      quoteId: view.quoteId,
      taker: num.toHex(acc.address),
      slippage,
      sellToken: held.quote.sellToken,
      buyToken: held.quote.buyToken,
      sellAmount: held.quote.sellAmount,
      minOut,
      account: acc.address,
    });
    const fee = await prepareInvoke(
      accountId,
      built.map((c) => ({ contractAddress: c.contractAddress, entrypoint: c.entrypoint, calldata: c.calldata })),
      undefined,
      undefined,
      { estimate: true },
    );
    return BigInt(fee.maxFee);
  } finally {
    heldSwaps.delete(view.quoteId);
  }
}

/**
 * Largest STRK this account can sell for `buyToken`. The reserve is the fee limit of those swap
 * calls plus 10%, the same limit the swap review enforces. An upgraded account is simulated with
 * its hybrid signature. `max` and `reserve` add up to the STRK balance.
 */
export async function maxSwap(accountId: string, buyToken: string, slippage: number): Promise<{ max: string; reserve: string; feeLimit: string }> {
  const acc = await getAccount(accountId);
  signerFor(acc);
  if (same(tokenAddress(buyToken), TOKENS.STRK.address)) throw new Error("Choose two different tokens.");
  const balance = BigInt(await withProvider((p) => balanceOf(p, TOKENS.STRK.address, acc.address)));
  const none = { max: "0", reserve: "0", feeLimit: "0" };
  if (balance <= 0n) return none;
  if (await everydayTxSponsorReady(accountId).catch(() => false)) {
    return { max: balance.toString(), reserve: "0", feeLimit: "0" };
  }

  let sell = balance > 1n ? balance - 1n : balance;
  let fee = 0n;
  let measured = 0n;
  for (let pass = 0; pass < 4 && sell > 0n; pass++) {
    try {
      fee = await feeForSwapAmount(accountId, buyToken, sell, slippage);
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      if (!/transaction would fail/i.test(msg) || sell <= 1n) throw e;
      // A larger try reverted. Keep the last amount whose fee already fits.
      if (measured > 0n && measured + fee <= balance) {
        return { max: measured.toString(), reserve: (balance - measured).toString(), feeLimit: fee.toString() };
      }
      sell = sell / 2n;
      continue;
    }
    measured = sell;
    const reserve = keepForFee(fee);
    const room = balance > reserve ? balance - reserve : 0n;
    if (room === 0n) return { max: "0", reserve: reserve.toString(), feeLimit: fee.toString() };
    if (measured + fee <= balance && measured <= room) {
      if (measured === room) return { max: room.toString(), reserve: reserve.toString(), feeLimit: fee.toString() };
      sell = room;
      continue;
    }
    sell = room > 0n ? room : 0n;
  }
  if (measured > 0n && measured + fee <= balance) {
    return { max: measured.toString(), reserve: (balance - measured).toString(), feeLimit: fee.toString() };
  }
  return none;
}

export function transferCall(token: "STRK" | "ETH" | string, to: string, amountWei: bigint): Call {
  if (amountWei <= 0n) throw new Error("amount must be positive");
  const u = uint256.bnToUint256(amountWei);
  const contractAddress = token === "STRK" || token === "ETH" ? TOKENS[token].address : num.toHex(token);
  return { contractAddress, entrypoint: "transfer", calldata: [num.toHex(to), num.toHex(u.low), num.toHex(u.high)] };
}

export async function waitTx(txHash: string) {
  const p = await provider();
  const r: any = await p.waitForTransaction(txHash, { retryInterval: 3000 });
  const status = r.execution_status ?? r.value?.execution_status;
  if (status && status !== "SUCCEEDED") throw new Error(`transaction ${txHash} ${status}: ${r.revert_reason ?? ""}`);
  return r;
}

/**
 * SNIP-12 signature for a dapp: 62 felts (ECDSA + Falcon) for a hybrid account, the plain [r, s]
 * that the account's own wallet would give for a classic one. Checked on chain first, like a send.
 */
export async function signTypedData(accountId: string, typedData: TypedData, opts?: { ecdsaOnly?: boolean }) {
  const stored = await getAccount(accountId);
  const upgrade = await upgradeFlag(stored.id);
  const acc = upgrade ? { ...stored, upgrade } : stored;
  const signer = signerFor(acc);
  // Hybrid ignores the flag: there is no ECDSA fallback after the upgrade.
  if (signer === "classical" && opts?.ecdsaOnly !== true) throw new Error(ECDSA_ACK_REQUIRED);
  const account = signer === "hybrid" ? await hybridAccount(acc) : await classicalAccount(acc);
  const classHash = await checkBeforeSigning(acc, signer, []);
  const why = signer === "classical" ? classicMessageRefusal(classHash) : null;
  if (why) throw new Error(`refusing to sign: ${why}`);
  // starknet.js returns a plain key's signature as an { r, s } object: dapps get felts.
  return stark.formatSignature(await account.signMessage(typedData));
}

// ---------------------------------------------------------------- migration (spec s5 flow)

export async function inspect(accountId: string): Promise<AccountInfo> {
  const acc = await getAccount(accountId);
  return withProvider((p) => inspectAccount(p, acc.address));
}

/**
 * Steps 1-3: inspect, build [upgrade, migrate] (never upgrade alone), simulate with validation.
 * A bootstrap-exposed account (class already replaced, keys not registered) gets `migrate` alone,
 * signed with its ECDSA key, to register the owner's keys before anyone else can.
 */
export async function prepareMigration(accountId: string, acceptDroppedProtections: boolean): Promise<FeeQuote & { info: AccountInfo }> {
  const acc = await getAccount(accountId);
  if (acc.status === "undeployed") throw new Error("activate the account first");
  const info = await inspect(accountId);
  const keys = await keysFor(acc.profile, acc.keyIndex);
  let calls: Call[];
  if (info.kind === "pq-hybrid") {
    const state = await withProvider((p) => readHybridState(p, acc.address));
    if (!isBootstrapExposed(state)) throw new Error("this account is already hybrid");
    calls = rescueMigrationCalls(acc.address, state, keys, { verifierClass: VERIFIERS[DEFAULT_VERIFIER] });
  } else {
    if (acc.status !== "classical") throw new Error("only classical accounts can be upgraded");
    calls = migrationCalls(info, keys, { verifierClass: VERIFIERS[DEFAULT_VERIFIER], acceptDroppedProtections });
  }
  const quote = await prepareInvoke(accountId, calls, "classical", "upgrade");
  return { ...quote, info };
}

async function setProgress(p: MigrationProgress | null) {
  await store.setLocal("migration", p);
}

/** One run at a time per key (an account's upgrade, its test transfer, its deploy): a second caller shares the first run. */
const running = new Map<string, Promise<unknown>>();
function once<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const cur = running.get(key) as Promise<T> | undefined;
  if (cur) return cur;
  const run = fn().finally(() => running.delete(key));
  running.set(key, run);
  return run;
}

/**
 * Sends the prepared migration, then verifies (spec s5 step 5) before marking the account hybrid.
 * Stops at the test transfer (step 3): that is its own transaction, reviewed and confirmed by the
 * user (prepareTestTransfer / runTestTransfer).
 */
export function runMigration(accountId: string, prepId: string) {
  return once(`migrate:${accountId}`, async () => {
    const progress: MigrationProgress = { accountId, step: 1 };
    await setProgress(progress);
    try {
      progress.txHash = await sendPrepared(prepId);
      await setProgress(progress);
      await waitTx(progress.txHash);
      await finishMigration(accountId, progress);
    } catch (e: any) {
      progress.error = e?.message ?? String(e);
      await setProgress(progress);
      throw e;
    }
    return progress;
  });
}

/** Step 2: reads the keys back from chain and marks the account hybrid. Never sends anything. */
async function finishMigration(accountId: string, progress: MigrationProgress) {
  const acc = await getAccount(accountId);
  progress.step = 2;
  await setProgress(progress);
  const keys = await keysFor(acc.profile, acc.keyIndex);
  const state = await withProvider((p) => readHybridState(p, acc.address));
  const problems = verifyStoredKeys(state, keys);
  if (!isPinnedAccountClass(state.classHash)) problems.push(`class ${state.classHash} is not pinned`);
  if (problems.length) throw new Error(`migration landed but verification failed: ${problems.join("; ")}`);
  await store.updateAccount(accountId, { status: "hybrid", kind: "pq-hybrid", verified: false, upgradedAt: Date.now() });
  progress.step = 3;
  await setProgress(progress);
}

/** Retry step 2 for an account whose migration landed but the key read-back did not finish. Sends nothing. */
export async function resumeVerification(accountId: string) {
  const progress: MigrationProgress = { accountId, step: 2 };
  try {
    await finishMigration(accountId, progress);
  } catch (e: any) {
    progress.error = e?.message ?? String(e);
    await setProgress(progress);
    throw e;
  }
  return progress;
}

// ---------------------------------------------------------------- the post-upgrade test transfer

/** What the test transfer sends: 1 fri (0.000000000000000001 STRK) from the account to itself. */
export const TEST_TRANSFER_WEI = 1n;
/** A test transfer the node has never heard of this long after sending counts as dropped. */
const TEST_DROPPED_MS = 3 * 60_000;
/** prepId of the reviewed test transfer per account: only that one can be sent as the test. */
const testPreps = new Map<string, string>();

export type TxState = "pending" | "succeeded" | "reverted" | "rejected" | "unknown";
/** Where a transaction is: "unknown" = no provider knows it (not yet propagated, or dropped). */
export async function txStatus(txHash: string): Promise<{ state: TxState; reason?: string }> {
  try {
    const s: any = await timed(withProvider((p) => p.getTransactionStatus(txHash)), HISTORY_CALL_MS);
    const fin = String(s?.finality_status ?? "");
    const exec = String(s?.execution_status ?? "");
    if (fin === "REJECTED") return { state: "rejected", reason: s?.failure_reason };
    if (exec === "REVERTED") return { state: "reverted", reason: s?.failure_reason };
    if (fin === "ACCEPTED_ON_L2" || fin === "ACCEPTED_ON_L1") return { state: exec === "SUCCEEDED" || !exec ? "succeeded" : "reverted" };
    return { state: "pending" };
  } catch (e: any) {
    if (rpcCode(e) === 29 || /transaction hash not found/i.test(String(e?.message ?? e))) return { state: "unknown" };
    return { state: "pending" }; // could not ask now: treat as still on its way
  }
}

async function markVerified(accountId: string) {
  await store.updateAccount(accountId, { verified: true });
  const p = await store.getLocal("migration");
  if (p && p.accountId === accountId) await setProgress({ ...p, step: MIGRATION_STEPS.length, error: undefined });
}

export interface TestTransferStatus {
  state: "none" | "pending" | "succeeded" | "failed";
  hash?: string;
  reason?: string;
}

/**
 * The account's test transfer, if one was sent: still on its way, landed (then the account is
 * marked verified) or failed. Used before offering a new one, so a retry never sends a second
 * transfer while the first can still land.
 */
export async function testTransferStatus(accountId: string): Promise<TestTransferStatus> {
  const acc = await getAccount(accountId);
  const rec = ((await store.getLocal("testTransfers")) ?? {})[accountId];
  const mine = rec && same(rec.address, acc.address) ? rec : null;
  if (acc.verified) return { state: "succeeded", hash: mine?.hash };
  if (running.has(`test:${accountId}`)) return { state: "pending", hash: mine?.hash };
  if (!mine) return { state: "none" };
  const s = await txStatus(mine.hash);
  if (s.state === "succeeded") { await markVerified(accountId); return { state: "succeeded", hash: mine.hash }; }
  if (s.state === "reverted" || s.state === "rejected") return { state: "failed", hash: mine.hash, reason: s.reason ?? s.state };
  if (s.state === "unknown" && Date.now() - mine.at > TEST_DROPPED_MS) return { state: "failed", hash: mine.hash, reason: "the network did not pick it up" };
  return { state: "pending", hash: mine.hash };
}

/** Review step of the test transfer: simulated and quoted like any send, nothing signed for the network. */
export async function prepareTestTransfer(accountId: string): Promise<FeeQuote & { amount: string; to: string }> {
  const acc = await getAccount(accountId);
  if (acc.status !== "hybrid") throw new Error("Upgrade this account to hybrid first.");
  const st = await testTransferStatus(accountId);
  if (st.state === "succeeded") throw new Error("This account is already verified.");
  if (st.state === "pending") throw new Error("A test transfer is already on its way. Wait for it to land.");
  const q = await prepareInvoke(accountId, [transferCall("STRK", acc.address, TEST_TRANSFER_WEI)], "hybrid");
  const old = testPreps.get(accountId);
  if (old && old !== q.prepId) dropPrepared(old);
  testPreps.set(accountId, q.prepId);
  return { ...q, amount: TEST_TRANSFER_WEI.toString(), to: num.toHex(acc.address) };
}

/**
 * Sends the reviewed test transfer once, then waits for it and marks the account verified. The
 * hash is saved before waiting: if waiting fails, the next status check follows that transaction
 * instead of sending another.
 */
export function runTestTransfer(accountId: string, prepId: string): Promise<string> {
  return once(`test:${accountId}`, async () => {
    if (testPreps.get(accountId) !== prepId) throw new Error("This test transfer was not reviewed here: review it again.");
    testPreps.delete(accountId);
    const acc = await getAccount(accountId);
    const hash = await sendPrepared(prepId);
    const all = (await store.getLocal("testTransfers")) ?? {};
    await store.setLocal("testTransfers", { ...all, [accountId]: { hash, at: Date.now(), address: num.toHex(acc.address) } });
    const p = await store.getLocal("migration");
    if (p && p.accountId === accountId) await setProgress({ ...p, step: 3, testTxHash: hash, error: undefined });
    await waitTx(hash);
    await markVerified(accountId);
    return hash;
  });
}

/** New accounts: deploy the plain OZ account with the ECDSA key, then the account is classical. */
/** Fee of deploying a new account, before anything is sent (the Activate screen shows it first). */
export async function estimateDeploy(accountId: string): Promise<{ likely: string; max: string; balance: string }> {
  const acc = await getAccount(accountId);
  if (acc.status !== "undeployed") throw new Error("account is already deployed");
  const keys = await keysFor(acc.profile, acc.keyIndex);
  const p = await provider();
  const t = await tip();
  const account = new Account({ provider: p, address: acc.address, signer: keys.ecdsaPrivateKey, cairoVersion: "1" });
  const est: any = await account.estimateAccountDeployFee(
    { classHash: OZ_ACCOUNT_CLASS, constructorCalldata: [keys.ecdsaPublicKey], addressSalt: keys.ecdsaPublicKey, contractAddress: acc.address },
    { tip: t } as any,
  );
  const balance = await withProvider((pp) => balanceOf(pp, TOKENS.STRK.address, acc.address));
  return { likely: likelyFee(est.resourceBounds, t).toString(), max: maxFee(est.resourceBounds, t).toString(), balance };
}

/** Deploys once: a second press while the first deploy is on its way waits for that one. */
export function activateNewAccount(accountId: string) {
  return once(`activate:${accountId}`, () => deployAccount(accountId));
}

async function deployAccount(accountId: string) {
  const acc = await getAccount(accountId);
  if (acc.status !== "undeployed") throw new Error("account is already deployed");
  const keys = await keysFor(acc.profile, acc.keyIndex);
  const p = await provider();
  const deployed = await p.getClassHashAt(acc.address, "latest").catch(() => null);
  if (!deployed) {
    const account = new Account({ provider: p, address: acc.address, signer: keys.ecdsaPrivateKey, cairoVersion: "1" });
    const { transaction_hash } = await account.deployAccount(
      { classHash: OZ_ACCOUNT_CLASS, constructorCalldata: [keys.ecdsaPublicKey], addressSalt: keys.ecdsaPublicKey, contractAddress: acc.address },
      { tip: await tip() } as any,
    );
    await waitTx(transaction_hash);
    await store.updateAccount(accountId, { status: "classical", kind: "openzeppelin" });
    return transaction_hash as string;
  }
  await store.updateAccount(accountId, { status: "classical", kind: "openzeppelin" });
  return null;
}

async function relayerBase(): Promise<string> {
  return ((await store.getSettings()).relayerUrl || configuredRelayerUrl() || "").replace(/\/$/, "");
}

async function paymasterEndpoint(): Promise<string> {
  const saved = await relayerBase();
  if (!saved) throw new Error("No relayer is set, so a sponsored transaction is not available.");
  const info = await fetch(`${saved}/v1/info`).then((r) => r.json()) as { paymaster?: boolean; starknetSponsor?: boolean };
  if (!info.paymaster && !info.starknetSponsor) throw new Error("Sponsored transactions are not available right now. You can still pay with STRK.");
  return saved;
}

/** Whether the relayer can sponsor a Starknet deploy. Never returns config names or keys. */
export async function paymasterAvailable(): Promise<boolean> {
  try {
    const saved = await relayerBase();
    if (!saved) return false;
    const info = await fetch(`${saved}/v1/info`).then((r) => r.json()) as { paymaster?: boolean; starknetSponsor?: boolean };
    return info.paymaster === true || info.starknetSponsor === true;
  } catch {
    return false;
  }
}

/** Whether the relayer can sponsor everyday hybrid-v2 transactions. Never logs the relayer URL. */
export async function txSponsorAvailable(): Promise<boolean> {
  try {
    const saved = await relayerBase();
    if (!saved) return false;
    const info = await fetch(`${saved}/v1/info`).then((r) => r.json()) as { starknetTxSponsor?: boolean };
    return info.starknetTxSponsor === true;
  } catch {
    return false;
  }
}

/** Hybrid v2 account and a relayer that reports everyday Starknet sponsoring. */
async function everydayTxSponsorReady(accountId: string): Promise<boolean> {
  const acc = await getAccount(accountId);
  if (acc.status !== "hybrid") return false;
  if (!(await txSponsorAvailable())) return false;
  const state = await withProvider((p) => readHybridState(p, acc.address));
  return isHybridV2Class(state.classHash);
}

/** Call[] in the shape POST /v1/starknet/sponsor/tx/build accepts. */
export function toSponsorCalls(calls: Call[]): { to: string; contractAddress: string; selector: string; entrypoint: string; calldata: string[] }[] {
  return calls.map((c) => ({
    to: num.toHex(c.contractAddress),
    contractAddress: num.toHex(c.contractAddress),
    selector: hash.getSelectorFromName(c.entrypoint),
    entrypoint: c.entrypoint,
    calldata: (Array.isArray(c.calldata) ? c.calldata : []).map((x) => num.toHex(x as string | bigint | number)),
  }));
}

async function sponsorHolder(): Promise<unknown> {
  const { cachedHolderProof } = await import("./holder.js");
  return cachedHolderProof(null).catch(() => null);
}

async function sponsorPost(path: string, body: Record<string, unknown>): Promise<any> {
  const saved = await relayerBase();
  if (!saved) throw new Error("No relayer is set, so a sponsored transaction is not available.");
  const holder = await sponsorHolder();
  const res = await fetch(`${saved}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...body, ...(holder ? { holder } : {}) }),
  });
  const parsed = await res.json() as { error?: { message?: string } | string } & Record<string, unknown>;
  if (!res.ok || parsed.error) {
    const message = typeof parsed.error === "string" ? parsed.error : parsed.error?.message;
    throw new Error(message || "The relayer did not accept this sponsored transaction.");
  }
  return parsed;
}

function isOutsideExecutionTypedData(data: unknown): data is TypedData {
  if (!data || typeof data !== "object") return false;
  const row = data as { primaryType?: unknown; types?: Record<string, unknown> };
  const names = [String(row.primaryType ?? ""), ...Object.keys(row.types ?? {})];
  return names.some((t) => /OutsideExecution/i.test(t));
}

/**
 * Builds a sponsored everyday transaction when the account is hybrid v2 and the relayer
 * reports starknetTxSponsor. Any failure returns null so the caller can pay with STRK.
 */
export async function prepareSponsoredTx(accountId: string, calls: Call[]): Promise<FeeQuote | null> {
  try {
    const stored = await getAccount(accountId);
    if (stored.status !== "hybrid") return null;
    const upgrade = await upgradeFlag(stored.id);
    const acc = upgrade ? { ...stored, upgrade } : stored;
    if (signerFor(acc) !== "hybrid") return null;
    if (!(await txSponsorAvailable())) return null;
    const classHash = await checkBeforeSigning(acc, "hybrid", calls);
    if (!isHybridV2Class(classHash)) return null;
    const built = await sponsorPost("/v1/starknet/sponsor/tx/build", {
      address: num.toHex(acc.address),
      calls: toSponsorCalls(calls),
      network: IS_MAINNET ? "mainnet" : "sepolia",
    });
    const buildId = typeof built.buildId === "string" ? built.buildId : "";
    const typed = built.typed_data;
    if (!buildId || !isOutsideExecutionTypedData(typed)) return null;
    const account = await hybridAccount(acc);
    const t = await tip();
    const sim = await timed(simulate(account, calls, t, { skipFeeCharge: true }), rpcTimeout.ms);
    const have = BigInt(await withProvider((p) => balanceOf(p, TOKENS.STRK.address, acc.address)));
    const prepId = newId();
    prepared.set(prepId, {
      accountId, calls, resourceBounds: {}, tip: 0n, signer: "hybrid", classHash,
      expires: Date.now() + 5 * 60_000, sponsored: true, buildId, typedData: typed,
    });
    const [effects, tokens] = await Promise.all([
      tokenEffects(acc.address, calls, sim).catch(() => null),
      callTokens(calls).catch(() => ({})),
    ]);
    const prep = prepared.get(prepId);
    if (prep && effects) prep.receives = effects.changes.filter((c) => BigInt(c.amount) > 0n).map((c) => c.token);
    return {
      changes: effects?.changes,
      allowances: effects?.allowances,
      effectsUnknown: effects ? undefined : true,
      tokens,
      prepId,
      overallFee: "0",
      maxFee: "0",
      tipFee: "0",
      balance: have.toString(),
      unit: "FRI",
      calls: toPlainCalls(calls),
      sponsored: true,
    };
  } catch {
    return null;
  }
}

/** Signs the relayer's OutsideExecution typed data and asks it to submit. No self-paid fallback. */
async function sendSponsoredPrepared(p: Prepared, onSigned?: OnSigned): Promise<string> {
  const acc = await getAccount(p.accountId);
  if (acc.status !== "hybrid") throw new Error("this account is not hybrid yet: upgrade it first");
  if (!p.buildId || !p.typedData) throw new Error("this quote expired: review the transaction again");
  if (!isOutsideExecutionTypedData(p.typedData)) throw new Error("refusing to sign: the sponsored message is not an outside execution");
  const classHash = await checkBeforeSigning(acc, "hybrid", p.calls);
  if (!same(classHash, p.classHash)) throw new Error(`refusing to sign: the account class changed since the quote (${p.classHash} -> ${classHash})`);
  if (!isHybridV2Class(classHash)) throw new Error("refusing to sign: sponsored sends need the updated hybrid account");
  const keys = await keysFor(acc.profile, acc.keyIndex);
  const messageHash = typedData.getMessageHash(p.typedData, acc.address);
  const signature = hybridSignature(messageHash, keys);
  if (signature.length !== 62) throw new Error("refusing to sign: hybrid signature is the wrong length");
  await store.dropBalances(acc.id).catch(() => {});
  const executed = await sponsorPost("/v1/starknet/sponsor/tx/execute", { buildId: p.buildId, signature });
  const hashOut = String(executed?.transaction_hash ?? "");
  if (!hashOut) throw new Error("The relayer did not return a transaction. Nothing was sent.");
  await onSigned?.(hashOut).catch(() => {});
  try {
    await waitTx(hashOut);
  } catch {
    unconfirmed.add(normHash(hashOut));
  }
  if (p.receives?.length) await rememberTokens(acc, p.receives, 0).catch(() => {});
  return hashOut;
}

async function paymasterRpc(url: string, method: string, params: unknown): Promise<any> {
  // Dynamic import avoids a cycle: holder.ts reads session keys from this module.
  const { cachedHolderProof } = await import("./holder.js");
  const holder = await cachedHolderProof(null).catch(() => null);
  const res = await fetch(`${url}/v1/paymaster`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      method,
      params,
      network: IS_MAINNET ? "mainnet" : "sepolia",
      ...(holder ? { holder } : {}),
    }),
  });
  const body = await res.json() as { result?: any; error?: { message?: string } | string };
  if (!res.ok || body.error) {
    const message = typeof body.error === "string" ? body.error : body.error?.message;
    throw new Error(message || "The paymaster did not accept this.");
  }
  return body.result;
}

/** Deploy with a paymaster so the new account does not need STRK. The API key stays on the relayer. */
export function activateSponsored(accountId: string) {
  return once(`activate:${accountId}`, () => sponsoredDeployAccount(accountId));
}

async function sponsoredDeployAccount(accountId: string): Promise<string> {
  const acc = await getAccount(accountId);
  if (acc.status !== "undeployed") throw new Error("account is already deployed");
  const url = await paymasterEndpoint();
  const keys = await keysFor(acc.profile, acc.keyIndex);
  const deployment = {
    address: num.toHex(acc.address),
    classHash: num.toHex(OZ_ACCOUNT_CLASS),
    salt: num.toHex(keys.ecdsaPublicKey),
    calldata: [num.toHex(keys.ecdsaPublicKey)],
  };
  const built = await paymasterRpc(url, "paymaster_buildTransaction", sponsoredDeploy(deployment).params);
  const executed = await paymasterRpc(url, "paymaster_executeTransaction", executeSponsored({
    type: "deploy",
    deployment: built?.deployment ?? {
      address: deployment.address,
      class_hash: deployment.classHash,
      salt: deployment.salt,
      calldata: deployment.calldata,
      version: 1,
      unique: "0x0",
    },
  }, built?.parameters).params);
  const hash = String(executed?.transaction_hash ?? "");
  if (!hash) throw new Error("The paymaster did not return a transaction. Nothing was sent.");
  await waitTx(hash);
  await store.updateAccount(accountId, { status: "classical", kind: "openzeppelin" });
  return hash;
}

/**
 * Upgrade while the account is still classical, so the paymaster can use its SNIP-9 support.
 * After this transaction the account is hybrid and cannot use a paymaster.
 */
export async function upgradeSponsored(accountId: string): Promise<string> {
  const acc = await getAccount(accountId);
  if (acc.status !== "classical") throw new Error("Sponsored upgrade is only for an account that is not hybrid yet.");
  const url = await paymasterEndpoint();
  const info = await inspect(accountId);
  const keys = await keysFor(acc.profile, acc.keyIndex);
  const calls = migrationCalls(info, keys, { verifierClass: VERIFIERS[DEFAULT_VERIFIER], acceptDroppedProtections: true }).map((call) => ({
    to: num.toHex(call.contractAddress),
    selector: hash.getSelectorFromName(call.entrypoint),
    calldata: (Array.isArray(call.calldata) ? call.calldata : []).map((item) => typeof item === "string" ? item : num.toHex(item as bigint)),
  }));
  const built = await paymasterRpc(url, "paymaster_buildTransaction", sponsoredInvoke(num.toHex(acc.address), calls).params);
  const typed = built?.typed_data;
  if (!typed) throw new Error("The paymaster did not return a message to sign. Nothing was sent.");
  const account = await classicalAccount(acc);
  const signature = stark.formatSignature(await account.signMessage(typed));
  const executed = await paymasterRpc(url, "paymaster_executeTransaction", executeSponsored({
    type: "invoke",
    invoke: { user_address: num.toHex(acc.address), typed_data: typed, signature },
  }, built.parameters).params);
  const txHash = String(executed?.transaction_hash ?? "");
  if (!txHash) throw new Error("The paymaster did not return a transaction. Nothing was sent.");
  await waitTx(txHash);
  const progress: MigrationProgress = { accountId, step: 1, txHash };
  await setProgress(progress);
  await finishMigration(accountId, progress);
  return txHash;
}

// ---------------------------------------------------------------- key rotation

/** Rotation reviewed here: the index it moves to is bound to its quote, not taken from the page. */
const rotationPreps = new Map<string, { accountId: string; nextIndex: number }>();

/**
 * Rotates both keys to a fresh derivation index (same words): the lowest one never handed out,
 * below KEY_INDEX_LIMIT so a restore finds it again. Checked on chain by proofs.
 */
export async function prepareRotation(accountId: string) {
  const acc = await getAccount(accountId);
  if (acc.status !== "hybrid") throw new Error("only hybrid accounts can rotate keys");
  await assertNoPendingKeyChange(accountId);
  const nextIndex = await freeKeyIndex(acc.profile);
  const current = await keysFor(acc.profile, acc.keyIndex);
  const next = await keysFor(acc.profile, nextIndex);
  const calls = rotationCalls(acc.address, current, next);
  const sponsored = await prepareSponsoredTx(accountId, calls).catch(() => null);
  const quote = sponsored ?? await prepareInvoke(accountId, calls, "hybrid");
  rotationPreps.set(quote.prepId, { accountId, nextIndex });
  return { ...quote, nextIndex };
}

export function runRotation(accountId: string, prepId: string, nextIndex: number) {
  return once(`rotate:${accountId}`, () => rotate(accountId, prepId, Number(nextIndex)));
}

/** A rotation or rollback sent but not confirmed yet blocks another key change on that account. */
async function assertNoPendingKeyChange(accountId: string) {
  if (!((await store.getLocal("pendingKeyChanges")) ?? {})[accountId]) return;
  await resumeKeyChanges().catch(() => {});
  if (((await store.getLocal("pendingKeyChanges")) ?? {})[accountId]) {
    throw new Error("An earlier key change of this account is still waiting for the network. Try again in a few minutes.");
  }
}

let pendingQueue: Promise<unknown> = Promise.resolve();
function setPendingKeyChange(accountId: string, p: store.PendingKeyChange | null) {
  const run = pendingQueue.then(async () => {
    const all = { ...((await store.getLocal("pendingKeyChanges")) ?? {}) };
    if (p) all[accountId] = p;
    else delete all[accountId];
    await store.setLocal("pendingKeyChanges", all);
  });
  pendingQueue = run.catch(() => {});
  return run;
}

/** Errors that come before anything is signed: nothing went to the network. */
const NOT_SENT = /^(refusing to sign|this quote expired|locked$|Deploy this account first)/;

/**
 * Sends a key change, recording it first: if the worker stops (popup closed, browser quit) after
 * the network has it, the next unlock reads the chain and finishes it (resumeKeyChanges).
 */
async function sendKeyChange(p: store.PendingKeyChange, prepId: string): Promise<string> {
  await setPendingKeyChange(p.accountId, p);
  let txHash: string;
  try {
    txHash = await sendPrepared(prepId);
  } catch (e: any) {
    if (NOT_SENT.test(String(e?.message ?? e))) await setPendingKeyChange(p.accountId, null);
    throw e;
  }
  p.txHash = txHash;
  await setPendingKeyChange(p.accountId, p);
  return txHash;
}

async function rotate(accountId: string, prepId: string, nextIndex: number) {
  const r = rotationPreps.get(prepId);
  if (!r || r.accountId !== accountId || r.nextIndex !== nextIndex) throw new Error("This rotation was not reviewed here: review it again.");
  rotationPreps.delete(prepId);
  const acc = await getAccount(accountId);
  await markKeyIndicesUsed(acc.profile, [acc.keyIndex, nextIndex]);
  const txHash = await sendKeyChange({ kind: "rotate", accountId, address: num.toHex(acc.address), fromIndex: acc.keyIndex, nextIndex, at: Date.now() }, prepId);
  await waitTx(txHash); // throws: the change stays pending and is resumed later
  const state = await withProvider((p) => readHybridState(p, acc.address));
  const problems = verifyStoredKeys(state, await keysFor(acc.profile, nextIndex));
  await setPendingKeyChange(accountId, null);
  if (problems.length) throw new Error(`rotation landed but keys do not match: ${problems.join("; ")}`);
  await store.updateAccount(accountId, { keyIndex: nextIndex });
  return txHash;
}

// ---------------------------------------------------------------- one-time account update (sponsored fees after)

/**
 * Whether Settings should offer the one-time account update. True when the migration flag is on
 * or the new class is already declared, and this hybrid account has not updated yet.
 */
export async function upgradeToV2Available(accountId: string): Promise<boolean> {
  const acc = await getAccount(accountId);
  if (acc.status !== "hybrid") return false;
  const state = await withProvider((p) => readHybridState(p, acc.address)).catch(() => null);
  if (!state || isHybridV2Class(state.classHash)) return false;
  if (MIGRATE_TO_V2) return true;
  return withProvider((p) => p.getClassByHash(HYBRID_V2_CLASS)).then(() => true, () => false);
}

/**
 * User-paid one-time class update so future transfers can have network fees covered. Refuses until
 * the new class is declared on-chain.
 */
export async function prepareUpgradeToV2(accountId: string): Promise<FeeQuote> {
  const acc = await getAccount(accountId);
  if (acc.status !== "hybrid") throw new Error("Only an upgraded account can enable free transactions.");
  await assertNoPendingKeyChange(accountId);
  const declared = await withProvider((p) => p.getClassByHash(HYBRID_V2_CLASS)).then(() => true, () => false);
  if (!declared) {
    throw new Error(`This update is not available on ${NETWORK_LABEL} yet. Nothing was sent.`);
  }
  const keys = await keysFor(acc.profile, acc.keyIndex);
  const state = await readAgreed("account class and keys", (p) => readHybridState(p, acc.address));
  if (isHybridV2Class(state.classHash)) throw new Error("This account is already updated.");
  return prepareInvoke(accountId, upgradeToV2Calls(acc.address, state, keys), "hybrid");
}

/** Sends the update, then checks the class hash on chain. */
export function runUpgradeToV2(accountId: string, prepId: string) {
  return once(`upgrade-v2:${accountId}`, () => upgradeToV2(accountId, prepId));
}

async function upgradeToV2(accountId: string, prepId: string) {
  const acc = await getAccount(accountId);
  const txHash = await sendPrepared(prepId);
  await waitTx(txHash);
  const cls = await withProvider((p) => p.getClassHashAt(acc.address, "latest"));
  if (!isHybridV2Class(num.toHex(cls))) {
    throw new Error("The update landed but the account did not change as expected.");
  }
  return txHash;
}

// ---------------------------------------------------------------- return to classical (gate 7, D10)

/**
 * One hybrid-signed transaction: [upgrade(rollback helper), finish_rollback(OZ class)]. Afterwards
 * the account is ECDSA-only (NOT quantum-safe). Needs the password again, like revealing the words:
 * it removes the protection this wallet exists for.
 */
export async function prepareRollback(accountId: string, password: string): Promise<FeeQuote> {
  await checkPassword(password);
  const acc = await getAccount(accountId);
  if (acc.status !== "hybrid") throw new Error("only hybrid accounts can return to classical");
  await assertNoPendingKeyChange(accountId);
  const declared = await withProvider((p) => p.getClassByHash(ROLLBACK_CLASS)).then(() => true, () => false);
  if (!declared) throw new Error(`Returning to a classical account is not available on this network yet: the rollback class is not declared on ${NETWORK_LABEL}.`);
  const keys = await keysFor(acc.profile, acc.keyIndex);
  const state = await readAgreed("account class and keys", (p) => readHybridState(p, acc.address));
  return prepareInvoke(accountId, rollbackCalls(acc.address, state, keys), "hybrid");
}

/** Sends it, then checks the chain: OpenZeppelin class, same ECDSA key, Falcon storage cleared. */
export function runRollback(accountId: string, prepId: string) {
  return once(`rollback:${accountId}`, () => rollback(accountId, prepId));
}

async function rollback(accountId: string, prepId: string) {
  const acc = await getAccount(accountId);
  const txHash = await sendKeyChange({ kind: "rollback", accountId, address: num.toHex(acc.address), fromIndex: acc.keyIndex, at: Date.now() }, prepId);
  await waitTx(txHash);
  const keys = await keysFor(acc.profile, acc.keyIndex);
  const problems = await withProvider((p) => verifyRolledBack(p, acc.address, keys));
  await setPendingKeyChange(accountId, null);
  if (problems.length) throw new Error(`rollback landed but the checks failed: ${problems.join("; ")}`);
  await store.updateAccount(accountId, { status: "classical", kind: "openzeppelin", verified: false });
  return txHash;
}

/** A pending key change older than this whose keys never showed up on chain is given up. */
export const KEY_CHANGE_GIVE_UP_MS = { ms: 30 * 60_000 };

/**
 * Finishes key changes sent before the worker stopped: reads the chain and, when it shows the new
 * state, updates the account (new key index, or classical after a rollback). A change that
 * reverted, was rejected, or never showed up within KEY_CHANGE_GIVE_UP_MS is dropped. Sends nothing.
 */
export function resumeKeyChanges(): Promise<void> {
  return once("resume-key-changes", async () => {
    const all = (await store.getLocal("pendingKeyChanges")) ?? {};
    for (const p of Object.values(all)) {
      if (running.has(`rotate:${p.accountId}`) || running.has(`rollback:${p.accountId}`)) continue; // still running here
      await resumeKeyChange(p).catch(() => {});
    }
  });
}

async function resumeKeyChange(p: store.PendingKeyChange) {
  const acc = (await store.getAccounts()).find((a) => a.id === p.accountId && same(a.address, p.address));
  if (!acc) return setPendingKeyChange(p.accountId, null);
  let done: boolean;
  if (p.kind === "rotate") {
    if (p.nextIndex === undefined) return setPendingKeyChange(p.accountId, null);
    const state = await withProvider((pp) => readHybridState(pp, acc.address));
    done = verifyStoredKeys(state, await keysFor(acc.profile, p.nextIndex)).length === 0;
    if (done) await store.updateAccount(acc.id, { keyIndex: p.nextIndex });
  } else {
    const keys = await keysFor(acc.profile, p.fromIndex);
    const problems = await withProvider((pp) => verifyRolledBack(pp, acc.address, keys));
    done = problems.length === 0;
    if (done) await store.updateAccount(acc.id, { status: "classical", kind: "openzeppelin", verified: false });
  }
  if (done) return setPendingKeyChange(p.accountId, null);
  const failed = p.txHash ? ["reverted", "rejected"].includes((await txStatus(p.txHash)).state) : false;
  if (failed || Date.now() - p.at > KEY_CHANGE_GIVE_UP_MS.ms) await setPendingKeyChange(p.accountId, null);
}

export { CLASSES };

// ---------------------------------------------------------------- transaction history

const HISTORY_PAGE = 25; // lines per page
const HISTORY_MIN_WINDOW = 2_000; // blocks; first backward step
const HISTORY_MAX_WINDOW = 2_000_000;
const HISTORY_STEPS = 10; // most backward steps per request
const HISTORY_KEEP = 600; // most transactions remembered per account
const HISTORY_BUDGET_MS = 7_000; // stop scanning further back after this ("Load older"); the next request continues
const HISTORY_FIRST_MS = 3_000; // the same, for the first look at an account: show something soon
const HISTORY_CALL_MS = 6_000; // one getEvents page; a public node can hang ~30 s on a busy range, so move to the next one
const HISTORY_STEP_MS = 9_000; // one window scan (three filters, all their pages)
const HISTORY_EXTRAS_MS = 3_000; // block times and labels for the lines shown
const HISTORY_PAGES = 10; // pages of 100 per filter before a window counts as too big

/** Scan layout: 3 = STRK and ETH out, any token in, plus receipts (with the fee) of own transactions. */
const HISTORY_V = 4; // 4: events carry their filter (src) and event index

/** "STRK", "ETH", or the normalized contract address of any other token. */
export function tokenKey(address: string): string {
  const k = num.toHex(address);
  for (const s of ["STRK", "ETH"] as const) if (same(TOKENS[s].address, k)) return s;
  return k;
}

/**
 * Transfers in [from, to]: STRK and ETH out of the address (every transaction it sends pays its
 * fee in STRK, so this also finds its swaps, upgrades and dapp calls), and ANY token into it.
 * One provider per filter, so continuation tokens stay valid.
 */
async function scanTransfers(address: string, from: number, to: number): Promise<{ events: RawEvent[]; complete: boolean }> {
  const out: RawEvent[] = [];
  let complete = true;
  const who = num.toHex(address);
  const filters: { address?: string; keys: string[][] }[] = [
    { address: TOKENS.STRK.address, keys: [[TRANSFER_KEY], [who]] },
    { address: TOKENS.ETH.address, keys: [[TRANSFER_KEY], [who]] },
    { keys: [[TRANSFER_KEY], [], [who]] },
  ];
  await Promise.all(filters.map((f, src) => withProvider(async (p) => {
    const found: RawEvent[] = [];
    let continuation_token: string | undefined;
    for (let page = 0; ; page++) {
      if (page === HISTORY_PAGES) { complete = false; break; } // too many for one window: the caller retries it smaller
      // Any failure here (a hang, a 500 on a busy range) is the node's: let withProvider try the next one.
      const r: any = await timed(p.getEvents({ from_block: { block_number: from }, to_block: { block_number: to }, ...(f.address ? { address: f.address } : {}), keys: f.keys, chunk_size: 100, continuation_token } as any), HISTORY_CALL_MS)
        .catch((e) => { throw new Error(`events: network error from the node (${String(e?.message ?? e).slice(0, 120)})`); });
      for (const e of r.events ?? []) {
        const from_address = e.from_address ?? f.address;
        if (!from_address) continue;
        const t = parseTransfer(tokenKey(from_address), e);
        if (t) { t.src = src; found.push(t); }
      }
      continuation_token = r.continuation_token;
      if (!continuation_token) break;
    }
    out.push(...found);
  })));
  return { events: out, complete };
}

/** Block time from whichever provider answers first with one (one returned no timestamp for a fresh block). */
async function blockTime(block: number): Promise<number | undefined> {
  const { rpcUrls } = await store.getSettings();
  return Promise.any(rpcUrls.map(async (nodeUrl) => {
    const b: any = await timed((async () => (await rpcFor(nodeUrl)).getBlockWithTxHashes(block))(), rpcTimeout.ms);
    if (typeof b?.timestamp !== "number") throw new Error("no timestamp");
    return b.timestamp as number;
  })).catch(() => undefined);
}

/** Entrypoint names this wallet's own transactions use, by selector, for labelling history. */
const SELECTOR_NAMES = new Map(
  ["upgrade", "migrate", "finish_rollback", "rotate_ecdsa_public_key", "rotate_falcon_public_key", "set_verifier_class_hash", "transfer", "approve", "multi_route_swap", "swap_exact_token_to", "swap"]
    .map((n) => [normHash(hash.getSelectorFromName(n)), n] as const),
);

/** "" = read it, a plain contract call; null = could not read it now (asked again next time). */
async function txLabel(txHash: string, account: string): Promise<string | null> {
  try { return labelFromTx(await withProvider((p) => p.getTransactionByHash(txHash)) as any, account, SELECTOR_NAMES) ?? ""; }
  catch { return null; }
}

/** Status and token moves of one of the account's own transactions; null = not readable now. */
async function txReceipt(txHash: string, account: string): Promise<ReceiptInfo | null> {
  try {
    const r: any = await timed(withProvider((p) => p.getTransactionReceipt(txHash)), HISTORY_CALL_MS);
    const v = r?.value ?? r;
    const fin = String(v?.finality_status ?? "");
    if (fin && fin !== "ACCEPTED_ON_L2" && fin !== "ACCEPTED_ON_L1") return null; // not final yet: ask again later
    const f = v?.actual_fee;
    const fee = f?.amount != null ? { token: String(f.unit ?? "FRI").toUpperCase() === "WEI" ? "ETH" : "STRK", amount: BigInt(f.amount).toString() } : undefined;
    if (v?.execution_status === "REVERTED") return { ok: false, reason: String(v?.revert_reason ?? "").slice(0, 2000) || undefined, fee };
    return { ok: true, moves: movesFromReceipt(v?.events ?? [], account, tokenKey), fee };
  } catch { return null; }
}

const txCount = (events: { hash: string }[]) => new Set(events.map((e) => e.hash)).size;

/** Last status seen for transactions this wallet sent that the scan has not returned (normalized hash). */
const noteStatus = new Map<string, { state: TxState; reason?: string; at: number }>();
const statusOf = () => Object.fromEntries([...noteStatus].map(([h, s]) => [h, s]));

/** USD prices of STRK and ETH for history lines (display only), kept for a minute. */
let corePrice: { at: number; v: { STRK?: number; ETH?: number } } | null = null;
async function corePrices(network: boolean): Promise<{ STRK?: number; ETH?: number }> {
  if (!IS_MAINNET) return {};
  if (corePrice && Date.now() - corePrice.at < 60_000) return corePrice.v;
  if (!network) return {};
  try {
    const r = await usdPrices();
    const v = r ? { STRK: Number(r.STRK.price) / 10 ** r.STRK.decimals, ETH: Number(r.ETH.price) / 10 ** r.ETH.decimals } : {};
    corePrice = { at: Date.now(), v };
    return v;
  } catch { return {}; }
}

/**
 * Fills in symbol, decimals, logo and USD price of the tokens on the lines shown. With `network`
 * false only what is already known on this device is used (the instant, cached answer).
 */
async function decorate(items: HistoryItem[], acc: StoredAccount, network: boolean) {
  const custom = await customTokensOf(acc);
  const meta = (await store.getLocal("tokenMeta")) ?? {};
  const prices = await corePrices(network);
  const infos = new Map<string, { symbol: string; decimals: number; logo?: string; usd?: number; unverified?: boolean }>();
  const describe = async (t: string) => {
    if (infos.has(t)) return;
    if (t === "STRK" || t === "ETH") { infos.set(t, { symbol: t, decimals: 18, usd: prices[t] }); return; }
    const added = custom.find((c) => same(c.token, t));
    let info: TokenInfo | null = added ?? (meta[t] ? { token: t, ...meta[t] } : null);
    if (!info && network) info = await readErc20(t).catch(() => null);
    const market = network ? await tokenMarket(t) : (marketCache.get(num.toHex(t)) ?? {});
    const short = `${t.slice(0, 6)}…${t.slice(-4)}`;
    infos.set(t, {
      symbol: info?.symbol ?? short,
      decimals: info?.decimals ?? 18,
      logo: market.logo,
      usd: market.usd,
      unverified: !added && !market.logo && !market.usd ? true : undefined,
    });
  };
  const tokens = new Set<string>();
  for (const it of items) { if (it.token) tokens.add(it.token); if (it.in?.token) tokens.add(it.in.token); }
  await Promise.all([...tokens].map((t) => describe(t).catch(() => {})));
  const apply = <T extends { token?: string; symbol?: string; decimals?: number; logo?: string; usd?: number; unverified?: boolean }>(x: T) => {
    const i = x.token ? infos.get(x.token) : undefined;
    if (!i) return;
    x.symbol = i.symbol;
    x.decimals = i.decimals;
    if (i.logo) x.logo = i.logo;
    if (i.usd) x.usd = i.usd;
    if (i.unverified) x.unverified = true;
  };
  for (const it of items) { apply(it); if (it.in) apply(it.in); }
}

/** Notes for one account. */
async function notesOf(accountId: string): Promise<TxNote[]> {
  return ((await store.getLocal("txNotes")) ?? []).filter((n) => n.accountId === accountId);
}

/**
 * Where each recent transaction this wallet sent stands, for the ones the scan has not returned:
 * landed, reverted, rejected, or not known to the node. A handful at most per request.
 */
async function refreshNoteStatus(notes: TxNote[], items: HistoryItem[]) {
  const known = new Set(items.map((i) => i.hash));
  const now = Date.now();
  const open = notes.filter((n) => !known.has(normHash(n.hash)) && now - n.at < NOTE_FAILED_MS)
    .sort((a, b) => b.at - a.at).slice(0, 6)
    .filter((n) => { const s = noteStatus.get(normHash(n.hash)); return !s || s.state === "pending" || s.state === "unknown"; });
  await Promise.all(open.map(async (n) => {
    const s = await txStatus(n.hash);
    noteStatus.set(normHash(n.hash), { ...s, at: now });
  }));
}

/**
 * History of an account, newest first, `count` lines. Remembers what it already scanned, so
 * reopening only reads new blocks; `older` asks it to reach further back (also when the cache already
 * has `count` lines, it then just returns them). Scans backwards in windows that grow fourfold while sparse and halve
 * when crowded, so a quiet account and a busy one both answer in a few requests. STRK and ETH out,
 * any token in, and the account's own transactions with what they moved (from their receipts).
 */
export async function accountHistory(accountId: string, count = HISTORY_PAGE, older = false, cachedOnly = false): Promise<HistoryPage> {
  const acc = await getAccount(accountId);
  const notes = await notesOf(accountId);
  const pendingLines = async (items: HistoryItem[]) => {
    const p = pendingFromNotes(notes, items, Date.now(), statusOf());
    await decorate(p, acc, false).catch(() => {});
    return p;
  };
  if (acc.status === "undeployed") return { items: await pendingLines([]), more: false };
  const all = (await store.getLocal("history")) ?? {};
  let c: store.HistoryCache | undefined = all[accountId];
  if (c && (!same(c.address, acc.address) || !c.window || c.v !== HISTORY_V)) c = undefined;
  const summarized = (cache: store.HistoryCache) => summarize(cache.events.map((e) => ({ ...e, value: BigInt(e.value) })), acc.address, notes, cache.receipts ?? {});
  if (cachedOnly) {
    // What is already here, at once; the caller asks again for the fresh version.
    if (!c) return { items: await pendingLines([]), more: true, cached: true };
    const items = summarized(c);
    const shown = items.slice(0, count);
    for (const it of shown) { it.time = c.times[it.block]; if (!it.label && c.labels?.[it.hash]) it.label = c.labels[it.hash]; }
    await decorate(shown, acc, false).catch(() => {});
    return { items: [...(await pendingLines(items)), ...shown], more: true, cached: true };
  }
  // Public nodes can stall; every network step below has a time limit, and a failed step keeps what is
  // already known instead of failing the whole history.
  let head: number;
  try { head = await timed(withProvider((p) => p.getBlockNumber()), HISTORY_CALL_MS); }
  catch (e) { if (c) return accountHistory(accountId, count, older, true); throw e; }
  const toRaw = (e: RawEvent) => ({ ...e, value: e.value.toString() });
  if (c && head > c.head) {
    // New blocks since the last look. If that gap is too big to read in one go, start over from the top.
    if (head - c.head > HISTORY_MAX_WINDOW) c = undefined;
    else {
      const fresh = await timed(scanTransfers(acc.address, c.head + 1, head), HISTORY_STEP_MS).catch(() => null);
      if (!fresh) return accountHistory(accountId, count, older, true); // try again next time
      if (fresh.complete) { c.events.push(...fresh.events.map(toRaw)); c.head = head; }
      else c = undefined;
    }
  }
  const first = !c;
  if (!c) c = { address: acc.address, head, oldest: head + 1, window: HISTORY_MIN_WINDOW, events: [], times: {}, receipts: {}, v: HISTORY_V };
  // Reach further back only on the first look or when asked; reopening just reads the new blocks.
  const deadline = Date.now() + (older ? HISTORY_BUDGET_MS : HISTORY_FIRST_MS);
  for (let step = 0; (first || older) && step < HISTORY_STEPS && c.oldest > 0 && txCount(c.events) < count && Date.now() < deadline; step++) {
    const from = Math.max(0, c.oldest - c.window);
    const found = await timed(scanTransfers(acc.address, from, c.oldest - 1), HISTORY_STEP_MS).catch(() => null);
    if (!found) break; // a node is struggling: show what is here; "Load older" carries on
    if (!found.complete) { c.window = Math.max(100, Math.floor(c.window / 4)); continue; } // nothing kept: retry this range smaller
    c.events.push(...found.events.map(toRaw));
    c.oldest = from;
    const n = txCount(found.events);
    c.window = n < 5 ? Math.min(HISTORY_MAX_WINDOW, c.window * 4) : n > HISTORY_PAGE * 2 ? Math.max(1_000, Math.floor(c.window / 2)) : c.window;
  }
  const receipts = (c.receipts ??= {});
  let items = summarized(c);
  // Forget the oldest beyond the cap; the scan can reach them again ("more").
  if (items.length > HISTORY_KEEP) {
    const keepFrom = items[HISTORY_KEEP - 1].block;
    c.events = c.events.filter((e) => e.block >= keepFrom);
    c.oldest = keepFrom;
    items = items.filter((i) => i.block >= keepFrom);
  }
  let shown = items.slice(0, count);
  const labels = (c.labels ??= {});
  const missing = [...new Set(shown.map((i) => i.block).filter((b) => c!.times[b] == null))];
  // The account's own transactions (it paid a fee): their receipt says if they reverted and what else moved.
  // Sent by the account (or a spender it approved): something left it in that transaction.
  const fromIt = new Set(c.events.filter((e) => same(e.from, acc.address)).map((e) => normHash(e.hash)));
  const ownWithoutReceipt = shown.filter((i) => (i.fee || fromIt.has(i.hash)) && !receipts[i.hash]).map((i) => i.hash);
  const unlabelled = shown.filter((i) => (i.kind === "call" || i.kind === "swap") && !i.label && labels[i.hash] == null).map((i) => i.hash);
  // Block times, receipts, labels and the status of just-sent transactions together, a few at a time.
  const jobs: (() => Promise<void>)[] = [
    ...ownWithoutReceipt.map((h) => async () => { const r = await txReceipt(h, acc.address); if (r) receipts[h] = r; }),
    ...missing.map((b) => async () => { const t = await blockTime(b); if (t != null) c!.times[b] = t; }),
    ...unlabelled.map((h) => async () => { const l = await txLabel(h, acc.address); if (l != null) labels[h] = l; }),
    async () => { await refreshNoteStatus(notes, items); },
  ];
  // Whatever arrives within the limit is shown; the rest is fetched on the next look.
  const extras = (async () => { for (let i = 0; i < jobs.length; i += 8) await Promise.all(jobs.slice(i, i + 8).map((j) => j())); })();
  await timed(extras, HISTORY_EXTRAS_MS).catch(() => {});
  if (ownWithoutReceipt.some((h) => receipts[h])) { items = summarized(c); shown = items.slice(0, count); }
  for (const it of shown) { it.time = c.times[it.block]; if (!it.label && labels[it.hash]) it.label = labels[it.hash]; }
  const keepBlocks = new Set(c.events.map((e) => e.block));
  for (const b of Object.keys(c.times)) if (!keepBlocks.has(Number(b))) delete c.times[Number(b)];
  const keepHashes = new Set(c.events.map((e) => normHash(e.hash)));
  for (const h of Object.keys(labels)) if (!keepHashes.has(h)) delete labels[h];
  for (const h of Object.keys(receipts)) if (!keepHashes.has(h)) delete receipts[h];
  all[accountId] = c;
  await store.setLocal("history", all);
  const pend = pendingFromNotes(notes, items, Date.now(), statusOf());
  await timed(decorate([...pend, ...shown], acc, true), 2_000).catch(() => decorate([...pend, ...shown], acc, false).catch(() => {}));
  return { items: [...pend, ...shown], more: c.oldest > 0 || items.length > count };
}

/** Where the recent transactions this wallet sent stand (for a pending line that should update). */
export async function pendingStatus(accountId: string, only?: string): Promise<{ hash: string; state: TxState; reason?: string; unconfirmed?: boolean }[]> {
  if (only) {
    // One transaction (the send screen follows just the one it sent).
    const s = await txStatus(only);
    const h = normHash(only);
    noteStatus.set(h, { ...s, at: Date.now() });
    if (s.state !== "unknown") unconfirmed.delete(h);
    return [{ hash: h, ...s, ...(unconfirmed.has(h) ? { unconfirmed: true } : {}) }];
  }
  const notes = (await notesOf(accountId)).filter((n) => Date.now() - n.at < NOTE_PENDING_MS).slice(-6);
  return Promise.all(notes.map(async (n) => {
    const s = await txStatus(n.hash);
    noteStatus.set(normHash(n.hash), { ...s, at: Date.now() });
    return { hash: normHash(n.hash), ...s };
  }));
}

// ---------------------------------------------------------------- send: recipients and checks

/** Addresses this account sent tokens to from this wallet, newest first (never from incoming lines). */
export async function recentRecipients(accountId: string, limit = 6): Promise<RecentRecipient[]> {
  const acc = await getAccount(accountId);
  const by = new Map<string, RecentRecipient>();
  for (const n of await notesOf(accountId)) {
    const isSend = n.kind ? n.kind === "send" : !!n.to && /^Sent\b/.test(n.label);
    if (!isSend || !n.to || !isAddress(n.to) || same(n.to, acc.address)) continue;
    const k = num.toHex(n.to);
    const cur = by.get(k);
    if (cur) { cur.count++; cur.at = Math.max(cur.at, n.at); } else by.set(k, { address: k, at: n.at, count: 1 });
  }
  return [...by.values()].sort((a, b) => b.at - a.at).slice(0, limit);
}

/** Looks like an Ethereum address: 0x and exactly 40 hex digits. */
export const looksLikeEthAddress = (s: string) => /^0x[0-9a-fA-F]{40}$/.test(s.trim());

/** SRC-5 interface id of SRC-6 accounts. */
const SRC6_ID = "0x2ceccef7f994940b3962a6c67e0ba4fcd37df7d131417c604f91e03caecc1cd";

/**
 * What is at a send's recipient: an account, nothing yet, a token contract (tokens sent there are
 * lost) or another contract. Read-only, a few seconds at most; "unknown" when the chain did not answer.
 */
export async function checkRecipient(accountId: string, to: string): Promise<RecipientCheck> {
  const acc = await getAccount(accountId);
  if (!isAddress(to)) return { kind: "unknown" };
  const addr = num.toHex(to.trim());
  const known = (await recentRecipients(accountId, Infinity)).some((r) => same(r.address, addr)) || undefined;
  const builtin = builtinInfo(addr);
  if (builtin) return { kind: "token", symbol: builtin.symbol, known };
  if (same(addr, acc.address)) return { kind: "account", known };
  try {
    const cls = await timed(withProvider((p) => p.getClassHashAt(addr, "latest")), 4_000).catch((e) => {
      if (rpcCode(e) === 20 || /contract not found/i.test(String(e?.message ?? e))) return null;
      throw e;
    });
    if (!cls) return { kind: "undeployed", known };
    const call = (entrypoint: string, calldata: string[] = []) => timed(withProvider((p) => p.callContract({ contractAddress: addr, entrypoint, calldata }, "latest")), 3_000);
    const [isAccount, dec] = await Promise.all([
      call("supports_interface", [SRC6_ID]).then((r) => BigInt(r[0] ?? 0) === 1n).catch(() => false),
      call("decimals").catch(() => null),
    ]);
    if (isAccount) return { kind: "account", known };
    if (dec) {
      const sym = await call("symbol").then((r) => cleanTokenText(decodeCairoString(r), 16)).catch(() => "");
      return { kind: "token", symbol: sym || undefined, known };
    }
    return { kind: "contract", known };
  } catch {
    return { kind: "unknown", known };
  }
}

/**
 * Review step of a token send. Refuses recipients that are obviously wrong (an Ethereum address,
 * a token contract: also one only the chain can tell, whatever the popup managed to check), an
 * amount above the balance, and, for STRK, an amount that leaves too little for the network's fee
 * limit.
 */
export async function prepareTransfer(accountId: string, token: string, to: string, amountWei: bigint, decimals = 18, symbol = token): Promise<FeeQuote> {
  const raw = String(to).trim();
  if (looksLikeEthAddress(raw)) throw new Error("This looks like an Ethereum address. Starknet addresses are longer (up to 64 hex digits). Sending here would lose the funds.");
  if (!isAddress(raw)) throw new Error("Enter a valid Starknet address.");
  if (amountWei <= 0n) throw new Error("Enter an amount.");
  // This account's own address is allowed (it only costs the fee); the send screen warns about it.
  const contract = token === "STRK" || token === "ETH" ? TOKENS[token].address : token;
  if (same(raw, contract) || builtinInfo(raw)) throw new Error("That is a token contract, not a wallet. Tokens sent there are lost.");
  const acc = await getAccount(accountId);
  // The recipient check, the balance and the quote run together; their verdicts are taken in that order.
  const calls = [transferCall(token, raw, amountWei)];
  const [recipient, balance, quote] = await Promise.allSettled([
    checkRecipient(accountId, raw),
    withProvider((p) => balanceOf(p, contract, acc.address)),
    (async () => {
      const sponsored = await prepareSponsoredTx(accountId, calls).catch(() => null);
      if (sponsored) return sponsored;
      return prepareInvoke(accountId, calls);
    })(),
  ]);
  const drop = () => { if (quote.status === "fulfilled") dropPrepared(quote.value.prepId); };
  if (recipient.status === "fulfilled" && recipient.value.kind === "token") {
    drop();
    const sym = recipient.value.symbol;
    throw new Error(`That is ${sym ? `the ${sym}` : "a"} token contract, not a wallet. Tokens sent there are lost.`);
  }
  if (balance.status === "fulfilled" && amountWei > BigInt(balance.value)) {
    drop();
    throw new Error(`Amount is more than your balance (${formatUnits(balance.value, decimals, 6)} ${symbol}).`);
  }
  if (quote.status === "rejected") throw quote.reason;
  const q = quote.value;
  // Sponsored sends charge no STRK, so the amount can use the full balance.
  if (!q.sponsored && token === "STRK" && amountWei + BigInt(q.maxFee) > BigInt(q.balance)) {
    dropPrepared(q.prepId);
    const max = BigInt(q.balance) - BigInt(q.maxFee);
    throw new Error(max > 0n
      ? `Not enough STRK left for the network fee. You can send at most ${formatUnits(max, decimals, 6)} ${symbol}.`
      : `Not enough STRK for the network fee: it needs up to ${formatUnits(BigInt(q.maxFee), 18, 6)} STRK.`);
  }
  return q;
}

/**
 * Most that can be sent of a token. For STRK the fee limit of a transfer stays behind (the network
 * only accepts a transaction when the balance covers it), plus a small margin for gas price moves.
 */
export async function maxSendable(accountId: string, token: string): Promise<{ max: string; balance: string; feeReserve: string }> {
  const acc = await getAccount(accountId);
  const contract = token === "STRK" || token === "ETH" ? TOKENS[token].address : num.toHex(token);
  const balance = BigInt(await withProvider((p) => balanceOf(p, contract, acc.address)));
  if (token !== "STRK") return { max: balance.toString(), balance: balance.toString(), feeReserve: "0" };
  if (await everydayTxSponsorReady(accountId).catch(() => false)) {
    return { max: balance.toString(), balance: balance.toString(), feeReserve: "0" };
  }
  // Quote a 1-fri transfer to itself (what any transfer costs, give or take a few calldata felts).
  const q = await prepareInvoke(accountId, [transferCall("STRK", acc.address, 1n)]);
  dropPrepared(q.prepId);
  const reserve = (BigInt(q.maxFee) * 11n) / 10n;
  const max = balance > reserve ? balance - reserve : 0n;
  return { max: max.toString(), balance: balance.toString(), feeReserve: reserve.toString() };
}
