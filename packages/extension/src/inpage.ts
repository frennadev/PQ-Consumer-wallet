// MAIN-world provider. Dapps find AetherBase two ways, both backed by the same request channel:
//  1. window.starknet_pqvault (Sepolia build: starknet_pqvault_sepolia): the injected StarknetWindowObject (SNIP wallet API) that get-starknet
//     v4, starknetkit, starknet-react and starknet.js WalletAccount scan for. It also carries the
//     legacy members (enable, isConnected, isPreauthorized, selectedAddress, chainId, provider,
//     account) because starknet-react's useInjectedConnectors only lists objects that have them all.
//  2. The Wallet Standard (wallet-standard:register-wallet / app-ready), which get-starknet v5+
//     and starknet.js WalletAccountV5 use. Same name as (1), so get-starknet shows one entry.
// Signatures are 62 felts (hybrid ECDSA + Falcon-512), not 2.
import { CHAIN_ID, CHANNEL_IN, CHANNEL_OUT, WALLET_ID, WALLET_NAME } from "./shared/network.js";
// The AetherBase mark, inlined at build time (dapps show it in their wallet list).
import ICON from "../static/icons/128.png";

declare const __PQ_VERSION__: string | undefined;
const VERSION = typeof __PQ_VERSION__ !== "undefined" ? __PQ_VERSION__ : "0.0.0";
// Per build: a mainnet and a Sepolia build installed together each answer only their own dapps.
const IN = CHANNEL_IN;
const OUT = CHANNEL_OUT;
const ID = WALLET_ID;
const CHAIN = `starknet:${CHAIN_ID}` as const;

type Handler = (...args: any[]) => void;
const listeners: Record<string, Set<Handler>> = { accountsChanged: new Set(), networkChanged: new Set() };
const waiting = new Map<string, { resolve: (v: any) => void; reject: (e: any) => void }>();

// ---------------------------------------------------------------- account state on this page

interface StdAccount { address: string; publicKey: Uint8Array; chains: readonly string[]; features: readonly string[] }
type Change = { accounts: readonly StdAccount[] };

/** The address this page was given (by wallet_requestAccounts or accountsChanged), or null. */
let current: string | null = null;
let stdAccounts: readonly StdAccount[] = [];
const stdListeners = new Set<(change: Change) => void>();

function setAccounts(accounts: unknown) {
  const next = Array.isArray(accounts) && typeof accounts[0] === "string" ? accounts[0] : null;
  if (next === current) return;
  current = next;
  stdAccounts = next ? [Object.freeze({ address: next, publicKey: new Uint8Array(), chains: Object.freeze([CHAIN]), features: Object.freeze([]) })] : [];
  const change: Change = Object.freeze({ accounts: stdAccounts });
  stdListeners.forEach((l) => { try { l(change); } catch { /* listener error */ } });
}

window.addEventListener("message", (e) => {
  if (e.source !== window || e.data?.source !== OUT) return;
  const { id, result, error, event, data } = e.data;
  if (event) {
    // A page that never connected does not become connected by an event; losing the accounts
    // (lock, disconnect) or switching them does reach a connected page.
    if (event === "accountsChanged" && (current !== null || !Array.isArray(data) || data.length === 0)) setAccounts(data);
    listeners[event]?.forEach((h) => { try { h(data); } catch { /* listener error */ } });
    return;
  }
  const w = waiting.get(id);
  if (!w) return;
  waiting.delete(id);
  if (error) w.reject(Object.assign(new Error(error.message), { code: error.code }));
  else w.resolve(result);
});

function request(call: { type: string; params?: unknown }): Promise<any> {
  return new Promise((resolve, reject) => {
    if (!call || typeof call.type !== "string") return reject(Object.assign(new Error("invalid request"), { code: 114 }));
    const id = crypto.randomUUID();
    waiting.set(id, {
      resolve: (v) => {
        // However the page asked for its accounts, the Wallet Standard view follows. A silent
        // request that returns [] does not end a connection.
        if (call.type === "wallet_requestAccounts" && Array.isArray(v) && v.length) setAccounts(v);
        resolve(v);
      },
      reject,
    });
    window.postMessage({ source: IN, id, type: call.type, params: call.params }, window.location.origin);
  });
}

// ---------------------------------------------------------------- 1. injected window object

const wallet = {
  id: ID,
  name: WALLET_NAME,
  version: VERSION,
  icon: ICON,
  /** Non-standard flag so dapps can show that this account signs with ECDSA + Falcon-512. */
  isHybridPostQuantum: true,
  request,
  on(event: string, handler: Handler) { if (typeof handler === "function") listeners[event]?.add(handler); },
  off(event: string, handler: Handler) { listeners[event]?.delete(handler); },

  // Legacy (pre-SNIP) members. starknet-react's useInjectedConnectors lists only objects that
  // have all of them. They wrap the request API above; no starknet.js Account or provider is
  // exposed (provider and account stay undefined), so code that signs through `wallet.account`
  // must use the request API or starknet.js WalletAccount instead.
  /** Asks to connect (the same approval as wallet_requestAccounts); resolves with the addresses. */
  enable(_opts?: unknown): Promise<string[]> { return request({ type: "wallet_requestAccounts" }); },
  /** Whether this site already has permission (never prompts). */
  async isPreauthorized(): Promise<boolean> {
    const p = await request({ type: "wallet_getPermissions" });
    return Array.isArray(p) && p.includes("accounts");
  },
  get isConnected() { return current !== null; },
  get selectedAddress() { return current ?? undefined; },
  get chainId() { return CHAIN_ID; },
  provider: undefined,
  account: undefined,
};

Object.defineProperty(window, `starknet_${ID}`, { value: Object.freeze(wallet), configurable: false, writable: false });

// ---------------------------------------------------------------- 2. Wallet Standard

const standardWallet = Object.freeze({
  version: "1.0.0" as const,
  name: WALLET_NAME,
  icon: ICON,
  chains: Object.freeze([CHAIN]),
  get accounts() { return stdAccounts; },
  features: Object.freeze({
    "standard:connect": Object.freeze({
      version: "1.0.0",
      async connect({ silent = false }: { silent?: boolean } = {}) {
        if (!current) await request({ type: "wallet_requestAccounts", params: { silent_mode: silent } });
        return { accounts: stdAccounts };
      },
    }),
    "standard:disconnect": Object.freeze({
      version: "1.0.0",
      // Forgets the account on this page, as other Starknet wallets do; the site keeps its
      // permission until the user removes it in the wallet.
      async disconnect() { setAccounts([]); },
    }),
    "standard:events": Object.freeze({
      version: "1.0.0",
      on(event: string, listener: (change: Change) => void) {
        if (event !== "change" || typeof listener !== "function") return () => {};
        stdListeners.add(listener);
        return () => { stdListeners.delete(listener); };
      },
    }),
    "starknet:walletApi": Object.freeze({ version: "1.0.0", id: ID, walletVersion: VERSION, request }),
  }),
});

// The Wallet Standard handshake (as @wallet-standard/wallet's registerWallet does it): announce
// now, and to every app that starts listening later.
const registerWith = (api: { register?: (w: unknown) => unknown } | undefined) => { try { api?.register?.(standardWallet); } catch { /* app error */ } };
window.addEventListener("wallet-standard:app-ready", (e) => registerWith((e as CustomEvent).detail));
try {
  window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: registerWith, bubbles: false, cancelable: false, composed: false }));
} catch { /* a listener threw */ }

export {};
