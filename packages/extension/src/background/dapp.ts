// Starknet wallet API (wallet_* JSON-RPC, as used by get-starknet and starknet.js WalletAccount).
// The origin always comes from chrome's port sender, never from the page's message.
import { num, shortString, typedData as td, type Call, type TypedData } from "starknet";
import * as store from "./store.js";
import * as wallet from "./wallet.js";
import { CallRefusedError, assertDappCallsAllowed } from "./policy.js";
import type { ApprovalRequest } from "../shared/types.js";
import { CHAIN_ID, NETWORK_LABEL } from "../shared/types.js";
import * as solana from "./solana.js";
import * as imported from "./imported.js";
import { isImportedAccount } from "../shared/types.js";
import { isVaultDomain, b58decode } from "../shared/solana-vault.js";
import { isJupiterHost } from "../shared/solana-swap.js";
import { PROTECT_HASH, isOwnSite } from "../shared/site.js";
import * as xlayer from "./xlayer.js";
import { XLAYER_CHAIN_ID_HEX } from "../shared/xlayer-net.js";
import { addChainResult, switchChainResult } from "../shared/xlayer-provider.js";

// Wallet API error codes (starknet-io/types-js).
export const ERR = {
  NOT_ERC20: 111,
  UNLISTED_NETWORK: 112,
  USER_REFUSED_OP: 113,
  INVALID_REQUEST_PAYLOAD: 114,
  ACCOUNT_ALREADY_DEPLOYED: 115,
  API_VERSION_NOT_SUPPORTED: 162,
  UNKNOWN_ERROR: 163,
} as const;

export class WalletApiError extends Error {
  constructor(public code: number, message: string, public data?: unknown) { super(message); }
}

// ---------------------------------------------------------------- approvals

interface Pending {
  req: ApprovalRequest;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  windowId?: number;
  /** Repeated connect requests from the same site while one is open share its answer. */
  also?: { resolve: (v: unknown) => void; reject: (e: unknown) => void }[];
}
const pending = new Map<string, Pending>();

export function getApproval(id: string) {
  return pending.get(id)?.req ?? null;
}

async function askUser<T>(req: ApprovalRequest): Promise<T> {
  // One open approval per site: a site cannot stack windows to wear the user down.
  const open = [...pending.values()].find((p) => p.req.origin === req.origin);
  if (open) {
    if (open.windowId !== undefined) chrome.windows.update(open.windowId, { focused: true }).catch(() => {});
    if (open.req.kind === "connect" && req.kind === "connect") {
      return new Promise<T>((resolve, reject) => { (open.also ??= []).push({ resolve: resolve as any, reject }); });
    }
    throw new WalletApiError(ERR.USER_REFUSED_OP, "another request from this site is waiting for approval in the wallet");
  }
  return new Promise<T>(async (resolve, reject) => {
    const entry: Pending = { req, resolve: resolve as any, reject };
    pending.set(req.id, entry);
    try {
      const w = await openWalletWindow(`approve.html#${req.id}`);
      entry.windowId = w.id;
    } catch (e) {
      pending.delete(req.id);
      reject(e);
    }
  });
}

/**
 * Called by the approval page. `result` is whatever that request kind resolves with. `closed`: the
 * window was closed without an answer (not an explicit Reject).
 */
export function settleApproval(id: string, approved: boolean, result?: unknown, closed = false, message?: string) {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  const fail = () => message ? new WalletApiError(ERR.UNKNOWN_ERROR, message) : refused(closed);
  for (const w of p.also ?? []) approved ? w.resolve(result) : w.reject(fail());
  if (approved) p.resolve(result);
  else p.reject(fail());
  if (p.windowId !== undefined) chrome.windows.remove(p.windowId).catch(() => {});
}

chrome.windows.onRemoved.addListener((windowId) => {
  for (const [id, p] of pending) if (p.windowId === windowId) settleApproval(id, false, undefined, true);
});

/**
 * The user approved a connect for the account the approval window showed (`accountId`). Refused
 * when that is no longer the selected account: the site must get exactly what the user saw.
 */
export async function confirmConnect(id: string, accountId: unknown) {
  const req = pending.get(id)?.req;
  if (!req || (req.kind !== "connect" && req.kind !== "solanaConnect" && req.kind !== "xlayerConnect")) throw new Error("no such request");
  if (req.kind === "solanaConnect" || req.kind === "xlayerConnect") {
    const accounts = await store.getAccounts();
    const selectedId = (await store.getLocal("selectedId")) ?? accounts[0]?.id;
    const sel = accounts.find((a) => a.id === selectedId);
    if (!sel || typeof accountId !== "string" || sel.id !== accountId) {
      throw new Error("The selected account changed while this window was open. Close it and connect again.");
    }
    settleApproval(id, true, accountId);
    return;
  }
  const acc = await selectedSigningAccount();
  if (!acc || typeof accountId !== "string" || acc.id !== accountId) {
    throw new Error("The selected account changed while this window was open. Close it and connect again.");
  }
  settleApproval(id, true, accountId);
}

const refused = (closed: boolean) => Object.assign(new WalletApiError(ERR.USER_REFUSED_OP, closed ? "the request window was closed" : "User refused the operation"), { closed });

// ---------------------------------------------------------------- connections and events

type Emit = (origin: string, event: "accountsChanged" | "networkChanged", data: unknown) => void;
let emit: Emit = () => {};
export function setEmitter(e: Emit) { emit = e; }

const sameAddr = (a: string, b: string) => { try { return BigInt(a) === BigInt(b); } catch { return false; } };

/** Granted addresses per site. A legacy grant (`true`, from before per-account grants) becomes the selected account. */
async function grants(): Promise<Record<string, string[] | true>> {
  const raw = { ...(await store.getConnections()) } as Record<string, string[] | true>;
  const sel = await selectedSigningAccount();
  let changed = false;
  if (sel) for (const [o, v] of Object.entries(raw)) if (v === true) { raw[o] = [num.toHex(sel.address)]; changed = true; }
  if (changed) await store.setLocal("connections", raw);
  return raw;
}

/** The site has any grant at all (shown as allowed in the wallet). */
async function hasGrant(origin: string) {
  const g = (await grants())[origin];
  return g === true || (Array.isArray(g) && g.length > 0);
}

/** The site was granted the account selected now (and it is deployed). */
async function isConnected(origin: string) {
  const g = (await grants())[origin];
  const selected = await selectedAccount();
  if (isImportedAccount(selected)) {
    const addr = selected?.solanaAddress || selected?.id || "";
    return !!addr && Array.isArray(g) && g.some((a) => a === addr);
  }
  const sel = await selectedSigningAccount();
  return !!sel && Array.isArray(g) && g.some((a) => sameAddr(a, sel.address));
}

async function grant(origin: string, address: string) {
  const all = await grants();
  const cur = all[origin];
  const list = Array.isArray(cur) ? cur.filter((a) => a !== address && !sameAddr(a, address)) : [];
  let stored = address;
  try { stored = num.toHex(address); } catch { stored = address; }
  all[origin] = [...list, stored];
  await store.setLocal("connections", all as Record<string, string[]>);
}

/**
 * The selected account, when it can sign: hybrid, or classic (ECDSA only; the upgrade is optional).
 * Not an undeployed one. Every signature is still checked against the chain first (wallet.ts).
 */
async function selectedAccount() {
  const accounts = await store.getAccounts();
  const id = (await store.getLocal("selectedId")) ?? accounts[0]?.id;
  return accounts.find((a) => a.id === id) ?? null;
}

async function selectedSigningAccount() {
  const accounts = await store.getAccounts();
  const id = (await store.getLocal("selectedId")) ?? accounts[0]?.id;
  const acc = accounts.find((a) => a.id === id);
  if (!acc || isImportedAccount(acc) || (acc.status !== "hybrid" && acc.status !== "classical")) return null;
  return acc;
}

export async function connectedAccounts(origin: string) {
  if (!(await isConnected(origin)) || !(await wallet.isUnlocked())) return [];
  const acc = await selectedSigningAccount();
  return acc ? [acc.address] : [];
}

export async function disconnect(origin: string) {
  const c = await store.getConnections();
  delete c[origin];
  await store.setLocal("connections", c);
  emit(origin, "accountsChanged", []);
}

export async function broadcastAccounts() {
  for (const origin of Object.keys(await store.getConnections())) emit(origin, "accountsChanged", await connectedAccounts(origin));
}

// ---------------------------------------------------------------- request handling

const newId = () => crypto.randomUUID();

function parseCalls(params: any): Call[] {
  const raw = params?.calls;
  if (!Array.isArray(raw) || raw.length === 0) throw new WalletApiError(ERR.INVALID_REQUEST_PAYLOAD, "calls must be a non-empty array");
  return raw.map((c: any) => {
    const contractAddress = c.contract_address ?? c.contractAddress;
    const entrypoint = c.entry_point ?? c.entrypoint;
    const calldata = c.calldata ?? [];
    if (typeof contractAddress !== "string" || typeof entrypoint !== "string" || !Array.isArray(calldata)) {
      throw new WalletApiError(ERR.INVALID_REQUEST_PAYLOAD, "bad call");
    }
    return { contractAddress: num.toHex(contractAddress), entrypoint, calldata: calldata.map((x: any) => num.toHex(x)) };
  });
}

async function requireAccount(origin: string) {
  if (!(await hasGrant(origin))) throw new WalletApiError(ERR.USER_REFUSED_OP, "not connected: call wallet_requestAccounts first");
  const acc = await selectedSigningAccount();
  if (!acc) throw new WalletApiError(ERR.UNKNOWN_ERROR, "no deployed account selected in the wallet");
  if (!(await isConnected(origin))) throw new WalletApiError(ERR.USER_REFUSED_OP, "the account selected in the wallet is not connected to this site: call wallet_requestAccounts");
  return acc;
}

/** A chain id as dapps send it: hex, decimal, number or short string ("SN_MAIN"). Throws if unreadable. */
function chainIdValue(c: unknown): bigint {
  return typeof c === "number" || /^(0x[0-9a-f]+|\d+)$/i.test(String(c)) ? BigInt(c as any) : BigInt(shortString.encodeShortString(String(c)));
}

/**
 * Typed data must name this network, in the domain's values and in the domain type that is hashed:
 * a signature without the chain id would be valid on every network the same address exists on.
 */
function assertTypedDataChain(data: any) {
  const c = data?.domain?.chainId;
  if (c === undefined || c === null || c === "") throw new WalletApiError(ERR.INVALID_REQUEST_PAYLOAD, "typed data does not name a network (domain.chainId): it could be replayed on another network, so this wallet does not sign it");
  const domainType = data?.types?.StarknetDomain ?? data?.types?.StarkNetDomain;
  if (!Array.isArray(domainType) || !domainType.some((f: any) => f?.name === "chainId")) {
    throw new WalletApiError(ERR.INVALID_REQUEST_PAYLOAD, "typed data does not include chainId in its domain type, so the signature would not be bound to a network: this wallet does not sign it");
  }
  let v: bigint;
  try {
    v = chainIdValue(c);
  } catch {
    throw new WalletApiError(ERR.INVALID_REQUEST_PAYLOAD, "typed data has an unreadable domain.chainId");
  }
  if (v !== BigInt(CHAIN_ID)) throw new WalletApiError(ERR.INVALID_REQUEST_PAYLOAD, `typed data is for another network (domain.chainId ${String(c)}); this wallet signs for Starknet ${NETWORK_LABEL} only`);
}

/**
 * Typed data that authorises the account to act: SNIP-9 outside execution (anyone holding the
 * signature can run its calls from the account: transfers, upgrades, owner changes) and session
 * keys. Signing it is a blank cheque that skips the transaction review, so it is refused.
 */
export function typedDataAuthorisesActions(data: any): string | null {
  const name = String(data?.domain?.name ?? "");
  const typeNames = [String(data?.primaryType ?? ""), ...Object.keys(data?.types ?? {})];
  if (/execute_from_outside/i.test(name) || typeNames.some((t) => /OutsideExecution|OutsideCall/i.test(t))) {
    return "this site asks you to sign an outside execution: a signature that lets anyone run transactions from your account without your review. This wallet does not sign those; the site should send a normal transaction instead";
  }
  if (/session/i.test(name) || typeNames.some((t) => /^Session/i.test(t))) {
    return "this site asks you to sign a session key: permission for it to send transactions from your account later without asking you. This wallet does not grant sessions";
  }
  return null;
}

/** The window the website last opened on the Protect screen, so pressing again returns to it. */
let protectWindow: number | null = null;

async function openProtect(): Promise<true> {
  if (protectWindow !== null && (await chrome.windows.update(protectWindow, { focused: true }).catch(() => undefined))) return true;
  const win = await openWalletWindow(`popup.html${PROTECT_HASH}`);
  protectWindow = win?.id ?? null;
  return true;
}

export async function handleRequest(origin: string, type: string, params: any): Promise<unknown> {
  // Our own website only. Nothing the page sends is read. Other sites fall through to the refusal below.
  if (isOwnSite(origin)) {
    if (type === "aether_canProtect") return true;
    if (type === "aether_openProtect") return openProtect();
  }
  // No touchAutoLock here: a site's requests must never keep the wallet unlocked. Only the user's
  // own actions in the wallet's pages do (index.ts).
  switch (type) {
    case "wallet_supportedWalletApi":
      return ["0.8"];
    case "wallet_supportedSpecs":
      return ["0.8", "0.9", "0.10"];
    case "wallet_getPermissions":
      return (await isConnected(origin)) ? ["accounts"] : [];
    case "wallet_requestChainId":
      return CHAIN_ID;
    case "wallet_switchStarknetChain": {
      let v: bigint | null = null;
      try { v = chainIdValue(params?.chainId); } catch { /* unreadable: not ours */ }
      if (v !== BigInt(CHAIN_ID)) throw new WalletApiError(ERR.UNLISTED_NETWORK, `this wallet runs on Starknet ${NETWORK_LABEL} only`);
      return true;
    }
    case "wallet_addStarknetChain":
    case "wallet_watchAsset":
      return false;
    case "wallet_disconnect":
      // Not in the SNIP wallet API, but starknetkit sends it when the user disconnects in the
      // dapp: withdraw this site's permission so the wallet stops showing it as connected.
      if (await hasGrant(origin)) await disconnect(origin);
      return true;
    case "wallet_deploymentData":
      throw new WalletApiError(ERR.ACCOUNT_ALREADY_DEPLOYED, "account is already deployed");

    case "wallet_requestAccounts": {
      await solana.rememberChain(origin, "starknet");
      const selected = await selectedAccount();
      if (isImportedAccount(selected)) throw new WalletApiError(ERR.USER_REFUSED_OP, "this imported account is Solana only");
      const accounts = await connectedAccounts(origin);
      if (accounts.length) return accounts;
      if (params?.silent_mode) return [];
      let shown: unknown;
      try {
        // Resolves with the id of the account the approval window showed (confirmConnect).
        shown = await askUser<string>({ id: newId(), origin, kind: "connect" });
      } catch (e: any) {
        // An explicit Reject also withdraws any earlier permission: the wallet must not keep showing
        // the site as connected after the user said no. Closing the window keeps it.
        if (!e?.closed && (await hasGrant(origin))) await disconnect(origin);
        throw e;
      }
      // Granted: the account the approval window showed, and only while it is still the selected one.
      const acc = await selectedSigningAccount();
      if (!acc) throw new WalletApiError(ERR.UNKNOWN_ERROR, "no deployed account selected in the wallet");
      if (typeof shown !== "string" || shown !== acc.id) throw new WalletApiError(ERR.USER_REFUSED_OP, "the account selected in the wallet changed while the request was open: connect again");
      await grant(origin, acc.address);
      return connectedAccounts(origin);
    }

    case "wallet_addInvokeTransaction": {
      await solana.rememberChain(origin, "starknet");
      const acc = await requireAccount(origin);
      const calls = parseCalls(params);
      try {
        assertDappCallsAllowed(calls, acc.address);
      } catch (e) {
        if (e instanceof CallRefusedError) throw new WalletApiError(ERR.INVALID_REQUEST_PAYLOAD, e.message);
        throw e;
      }
      const txHash = await askUser<string>({ id: newId(), origin, kind: "invoke", calls: calls as any, accountId: acc.id });
      return { transaction_hash: txHash };
    }

    case "wallet_signTypedData": {
      const acc = await requireAccount(origin);
      const refusal = typedDataAuthorisesActions(params);
      if (refusal) throw new WalletApiError(ERR.USER_REFUSED_OP, refusal);
      assertTypedDataChain(params);
      try {
        td.getMessageHash(params as TypedData, acc.address); // validates shape before showing it
      } catch (e: any) {
        throw new WalletApiError(ERR.INVALID_REQUEST_PAYLOAD, `invalid typed data: ${e?.message ?? e}`);
      }
      return askUser<string[]>({ id: newId(), origin, kind: "signTypedData", typedData: params, accountId: acc.id });
    }

    case "solana_connect": {
      await solana.rememberChain(origin, "solana");
      const acc = await selectedAccount();
      if (!acc) throw new WalletApiError(ERR.UNKNOWN_ERROR, "create an account in the wallet first");
      const overview = isImportedAccount(acc)
        ? await imported.importedOverview(acc.id).catch(() => null)
        : await solana.solanaOverview(acc.keyIndex, acc.id).catch(() => null);
      if (!(await hasGrant(origin))) {
        if (params?.silent) return { address: null };
        const shown = await askUser<string>({ id: newId(), origin, kind: "solanaConnect", accountId: acc.id, vault: overview?.address || "" });
        if (shown !== acc.id) throw new WalletApiError(ERR.USER_REFUSED_OP, "the account selected in the wallet changed while the request was open: connect again");
        await grant(origin, isImportedAccount(acc) ? (acc.solanaAddress || acc.id) : acc.address);
      }
      const ready = isImportedAccount(acc) ? await imported.importedOverview(acc.id) : await solana.solanaOverview(acc.keyIndex, acc.id);
      if (!ready.address) throw new WalletApiError(ERR.UNKNOWN_ERROR, ready.error || "the vault address is not available");
      return { address: ready.address, publicKey: [...b58decode(ready.address)], cluster: ready.cluster };
    }

    case "solana_signMessage": {
      await solana.rememberChain(origin, "solana");
      if (!(await hasGrant(origin))) throw new WalletApiError(ERR.USER_REFUSED_OP, "not connected");
      if (!(await wallet.isUnlocked())) throw new WalletApiError(ERR.UNKNOWN_ERROR, "locked");
      const acc = await selectedAccount();
      if (!acc) throw new WalletApiError(ERR.UNKNOWN_ERROR, "no account selected");
      const message = String(params?.message ?? "");
      let bytes: Uint8Array;
      try { bytes = Uint8Array.from(atob(message), (c) => c.charCodeAt(0)); }
      catch { throw new WalletApiError(ERR.INVALID_REQUEST_PAYLOAD, "message must be base64"); }
      if (isVaultDomain(bytes)) throw new WalletApiError(ERR.USER_REFUSED_OP, "this message is a vault authorization, so it is not signed here");
      const overview = isImportedAccount(acc)
        ? await imported.importedOverview(acc.id).catch(() => null)
        : await solana.solanaOverview(acc.keyIndex, acc.id).catch(() => null);
      return askUser<string>({ id: newId(), origin, kind: "solanaMessage", accountId: acc.id, keyIndex: acc.keyIndex, message, vault: overview?.address || "" });
    }

    case "solana_disconnect": {
      await disconnect(origin);
      return true;
    }

    case "solana_jupiterOrder": {
      await solana.rememberChain(origin, "solana");
      if (!isJupiterHost(origin)) return null;
      if (!(await hasGrant(origin)) || !(await wallet.isUnlocked())) return null;
      const acc = await selectedAccount();
      if (!acc || isImportedAccount(acc)) return null;
      try {
        return await solana.jupiterLiteOrder(String(params?.url ?? ""), acc.id, acc.keyIndex, String(params?.body ?? ""));
      } catch {
        return null;
      }
    }

    case "solana_signTransaction": {
      await solana.rememberChain(origin, "solana");
      if (!(await hasGrant(origin))) throw new WalletApiError(ERR.USER_REFUSED_OP, "not connected");
      if (!(await wallet.isUnlocked())) throw new WalletApiError(ERR.UNKNOWN_ERROR, "locked");
      const acc = await selectedAccount();
      if (!acc) throw new WalletApiError(ERR.UNKNOWN_ERROR, "no account selected");
      const transactions = Array.isArray(params?.transactions) ? params.transactions.map(String) : [];
      if (!transactions.length) throw new WalletApiError(ERR.INVALID_REQUEST_PAYLOAD, "transaction is missing");
      const preview = isImportedAccount(acc)
        ? await imported.prepareImportedDapp(acc.id, transactions)
        : await solana.prepareDappTransactions(acc.id, acc.keyIndex, transactions);
      if (preview.blocked || !preview.holdId) {
        await askUser({
          id: newId(), origin, kind: "solanaTx", accountId: acc.id,
          vault: preview.address,
          lines: preview.lines,
          transactions,
          note: preview.blocked || preview.simulation || (isImportedAccount(acc) ? "This transaction cannot be signed by this account." : "This transaction cannot be wrapped through the vault."),
        });
        throw new WalletApiError(ERR.USER_REFUSED_OP, preview.blocked || (isImportedAccount(acc) ? "This transaction cannot be signed by this account." : "This transaction cannot be wrapped through the vault."));
      }
      // jup.ag submits the signed bytes to its own order engine, which rejects a
      // vault-wrapped transaction. The relayer broadcasts it here instead.
      const send = isJupiterHost(origin) ? true : params?.send !== false;
      return askUser({
        id: newId(), origin, kind: "solanaTx", accountId: acc.id,
        vault: preview.address,
        lines: preview.lines,
        transactions,
        note: preview.lines.map((line) => `${line.label}: ${line.value}`).join("\n"),
        holdId: preview.holdId,
        send,
      });
    }

    case "eth_chainId":
      return XLAYER_CHAIN_ID_HEX;
    case "net_version":
      return "196";
    case "wallet_switchEthereumChain": {
      const result = switchChainResult(params?.chainId ?? params?.[0]?.chainId);
      if (!result.ok) throw new WalletApiError(result.code, result.message);
      await solana.rememberChain(origin, "xlayer");
      return null;
    }
    case "wallet_addEthereumChain": {
      const row = Array.isArray(params) ? params[0] : params;
      const result = addChainResult(row);
      if (!result.ok) throw new WalletApiError(result.code, result.message);
      return null;
    }
    case "eth_accounts": {
      if (!(await hasGrant(origin)) || !(await wallet.isUnlocked())) return [];
      const acc = await selectedAccount();
      if (!acc || isImportedAccount(acc)) return [];
      return [await xlayer.xlayerAddress(acc.keyIndex)];
    }
    case "eth_requestAccounts": {
      await solana.rememberChain(origin, "xlayer");
      const acc = await selectedAccount();
      if (!acc) throw new WalletApiError(ERR.UNKNOWN_ERROR, "create an account in the wallet first");
      if (isImportedAccount(acc)) throw new WalletApiError(ERR.USER_REFUSED_OP, "this imported account is Solana only");
      const address = await xlayer.xlayerAddress(acc.keyIndex);
      if (!(await hasGrant(origin))) {
        const shown = await askUser<string>({ id: newId(), origin, kind: "xlayerConnect", accountId: acc.id, address });
        if (shown !== acc.id) throw new WalletApiError(ERR.USER_REFUSED_OP, "the account selected in the wallet changed while the request was open: connect again");
        await grant(origin, address);
      }
      return [address];
    }
    case "personal_sign":
    case "eth_sign": {
      if (!(await hasGrant(origin))) throw new WalletApiError(ERR.USER_REFUSED_OP, "not connected");
      const acc = await selectedAccount();
      if (!acc || isImportedAccount(acc)) throw new WalletApiError(ERR.UNKNOWN_ERROR, "no X Layer account");
      const message = String(type === "personal_sign" ? (params?.[0] ?? params?.message ?? "") : (params?.[1] ?? ""));
      const address = await xlayer.xlayerAddress(acc.keyIndex);
      return askUser<string>({ id: newId(), origin, kind: "xlayerMessage", accountId: acc.id, message, address });
    }
    case "eth_sendTransaction": {
      if (!(await hasGrant(origin))) throw new WalletApiError(ERR.USER_REFUSED_OP, "not connected");
      if (!(await wallet.isUnlocked())) throw new WalletApiError(ERR.UNKNOWN_ERROR, "locked");
      const acc = await selectedAccount();
      if (!acc || isImportedAccount(acc)) throw new WalletApiError(ERR.UNKNOWN_ERROR, "no X Layer account");
      const tx = (Array.isArray(params) ? params[0] : params) ?? {};
      const preview = await xlayer.prepareDappTx(acc.keyIndex, acc.id, tx);
      return askUser<string>({ id: newId(), origin, kind: "xlayerTx", accountId: acc.id, address: preview.address, holdId: preview.holdId, lines: preview.lines });
    }
    case "eth_call":
    case "eth_getBalance":
    case "eth_blockNumber":
    case "eth_gasPrice":
    case "eth_estimateGas":
    case "eth_getTransactionReceipt":
    case "eth_getTransactionByHash":
      return xlayer.xlayerRpc(type, Array.isArray(params) ? params : []);

    default:
      throw new WalletApiError(ERR.UNKNOWN_ERROR, `method ${type} is not supported`);
  }
}

const APPROVAL_W = 400;
const APPROVAL_H = 660;
/** Opens one of the wallet's pages in its own small window. Chrome refuses a position that is mostly off
 *  screen (a browser window hanging over an edge, a monitor that was unplugged): then it picks the place. */
async function openWalletWindow(page: string) {
  const base = { url: chrome.runtime.getURL(page), type: "popup" as const, focused: true };
  return chrome.windows.create({ ...base, ...(await approvalBounds()) })
    .catch(() => chrome.windows.create({ ...base, width: APPROVAL_W, height: APPROVAL_H }));
}

/** Where the approval window opens: the top-right of the browser window the request came from,
 *  just under its toolbar, like the toolbar popup (Chrome otherwise picks the screen's top-left). */
async function approvalBounds(): Promise<chrome.windows.CreateData> {
  const size = { width: APPROVAL_W, height: APPROVAL_H };
  try {
    const win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
    if (win.left === undefined || win.top === undefined || !win.width || !win.height) return size;
    return {
      ...size,
      left: Math.max(win.left, win.left + win.width - APPROVAL_W - 16),
      top: win.top + Math.min(80, Math.max(0, win.height - APPROVAL_H)),
    };
  } catch {
    return size;
  }
}
