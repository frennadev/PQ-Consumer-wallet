// Starknet wallet API (wallet_* JSON-RPC, as used by get-starknet and starknet.js WalletAccount).
// The origin always comes from chrome's port sender, never from the page's message.
import { num, typedData as td, type Call, type TypedData } from "starknet";
import * as store from "./store.js";
import * as wallet from "./wallet.js";
import { CallRefusedError, assertDappCallsAllowed } from "./policy.js";
import type { ApprovalRequest } from "../shared/types.js";
import { CHAIN_ID, NETWORK_LABEL } from "../shared/types.js";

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
}
const pending = new Map<string, Pending>();

export function getApproval(id: string) {
  return pending.get(id)?.req ?? null;
}

async function askUser<T>(req: ApprovalRequest): Promise<T> {
  return new Promise<T>(async (resolve, reject) => {
    const entry: Pending = { req, resolve: resolve as any, reject };
    pending.set(req.id, entry);
    try {
      const w = await chrome.windows.create({ url: chrome.runtime.getURL(`approve.html#${req.id}`), type: "popup", ...(await approvalBounds()), focused: true });
      entry.windowId = w.id;
    } catch (e) {
      pending.delete(req.id);
      reject(e);
    }
  });
}

/** Called by the approval page. `result` is whatever that request kind resolves with. */
export function settleApproval(id: string, approved: boolean, result?: unknown) {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  if (approved) p.resolve(result);
  else p.reject(new WalletApiError(ERR.USER_REFUSED_OP, "User refused the operation"));
  if (p.windowId !== undefined) chrome.windows.remove(p.windowId).catch(() => {});
}

chrome.windows.onRemoved.addListener((windowId) => {
  for (const [id, p] of pending) if (p.windowId === windowId) settleApproval(id, false);
});

// ---------------------------------------------------------------- connections and events

type Emit = (origin: string, event: "accountsChanged" | "networkChanged", data: unknown) => void;
let emit: Emit = () => {};
export function setEmitter(e: Emit) { emit = e; }

async function isConnected(origin: string) {
  return !!(await store.getConnections())[origin];
}

async function selectedHybridAccount() {
  const accounts = await store.getAccounts();
  const id = (await store.getLocal("selectedId")) ?? accounts[0]?.id;
  const acc = accounts.find((a) => a.id === id);
  if (!acc || acc.status !== "hybrid") return null;
  return acc;
}

export async function connectedAccounts(origin: string) {
  if (!(await isConnected(origin)) || !(await wallet.isUnlocked())) return [];
  const acc = await selectedHybridAccount();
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
  if (!(await isConnected(origin))) throw new WalletApiError(ERR.USER_REFUSED_OP, "not connected: call wallet_requestAccounts first");
  const acc = await selectedHybridAccount();
  if (!acc) throw new WalletApiError(ERR.UNKNOWN_ERROR, "no hybrid account selected in the wallet");
  return acc;
}

export async function handleRequest(origin: string, type: string, params: any): Promise<unknown> {
  await wallet.touchAutoLock();
  switch (type) {
    case "wallet_supportedWalletApi":
      return ["0.8"];
    case "wallet_supportedSpecs":
      return ["0.8", "0.9", "0.10"];
    case "wallet_getPermissions":
      return (await isConnected(origin)) ? ["accounts"] : [];
    case "wallet_requestChainId":
      return CHAIN_ID;
    case "wallet_switchStarknetChain":
      if (BigInt(params?.chainId ?? 0) !== BigInt(CHAIN_ID)) throw new WalletApiError(ERR.UNLISTED_NETWORK, `this wallet runs on Starknet ${NETWORK_LABEL} only`);
      return true;
    case "wallet_addStarknetChain":
    case "wallet_watchAsset":
      return false;
    case "wallet_deploymentData":
      throw new WalletApiError(ERR.ACCOUNT_ALREADY_DEPLOYED, "account is already deployed");

    case "wallet_requestAccounts": {
      const accounts = await connectedAccounts(origin);
      if (accounts.length) return accounts;
      if (params?.silent_mode) return [];
      try {
        await askUser<void>({ id: newId(), origin, kind: "connect" });
      } catch (e) {
        // Rejecting a connect request (or closing its window) also withdraws any earlier permission:
        // the wallet must not keep showing the site as connected after the user said no.
        if (await isConnected(origin)) await disconnect(origin);
        throw e;
      }
      const c = await store.getConnections();
      c[origin] = true;
      await store.setLocal("connections", c);
      return connectedAccounts(origin);
    }

    case "wallet_addInvokeTransaction": {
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
      try {
        td.getMessageHash(params as TypedData, acc.address); // validates shape before showing it
      } catch (e: any) {
        throw new WalletApiError(ERR.INVALID_REQUEST_PAYLOAD, `invalid typed data: ${e?.message ?? e}`);
      }
      return askUser<string[]>({ id: newId(), origin, kind: "signTypedData", typedData: params, accountId: acc.id });
    }

    default:
      throw new WalletApiError(ERR.UNKNOWN_ERROR, `method ${type} is not supported`);
  }
}

const APPROVAL_W = 400;
const APPROVAL_H = 660;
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
