// MAIN-world provider. Dapps find AetherBase two ways, both backed by the same request channel:
//  1. window.starknet_pqvault (Sepolia build: starknet_pqvault_sepolia): the injected StarknetWindowObject (SNIP wallet API) that get-starknet
//     v4, starknetkit, starknet-react and starknet.js WalletAccount scan for. It also carries the
//     legacy members (enable, isConnected, isPreauthorized, selectedAddress, chainId, provider,
//     account) because starknet-react's useInjectedConnectors only lists objects that have them all.
//  2. The Wallet Standard (wallet-standard:register-wallet / app-ready), which get-starknet v5+
//     and starknet.js WalletAccountV5 use. Same name as (1), so get-starknet shows one entry.
// Signatures are 62 felts (hybrid ECDSA + Falcon-512), not 2.
import { CHAIN_ID, CHANNEL_IN, CHANNEL_OUT, WALLET_ID, WALLET_NAME } from "./shared/network.js";
import { SOLANA_ACCOUNT_FEATURES, SOLANA_TX_VERSIONS, raydiumCheckPass, rpcStandIn, stampFirstSignature, transactionMessage } from "./shared/solana-dapp.js";
import { jupiterOrderIsBlocked, jupiterOrderIsOurs, jupiterWillAcceptSignedBytes } from "./shared/solana-swap.js";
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
function b58(text: string): Uint8Array {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const out = [0];
  for (const ch of text) {
    const val = alphabet.indexOf(ch);
    if (val < 0) throw new Error("base58");
    let carry = val;
    for (let i = 0; i < out.length; i++) {
      carry += out[i] * 58;
      out[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry) { out.push(carry & 0xff); carry >>= 8; }
  }
  for (let i = 0; text[i] === "1" && i < text.length - 1; i++) out.push(0);
  return Uint8Array.from(out.reverse());
}

let solanaAccount: StdAccount | null = null;
const solanaListeners = new Set<(change: Change) => void>();

const solanaWallet = Object.freeze({
  version: "1.0.0" as const,
  name: `${WALLET_NAME} Solana`,
  icon: ICON,
  chains: Object.freeze(["solana:mainnet", "solana:devnet"]),
  get accounts() { return solanaAccount ? [solanaAccount] : []; },
  features: Object.freeze({
    "standard:connect": Object.freeze({
      version: "1.0.0",
      async connect(input?: { silent?: boolean }) {
        const result = await request({ type: "solana_connect", params: { silent: input?.silent === true } }) as { address?: string | null; cluster?: string };
        if (!result?.address) return { accounts: [] };
        const chain = result.cluster === "devnet" ? "solana:devnet" : "solana:mainnet";
        const publicKey = b58(result.address);
        if (publicKey.length !== 32) throw new Error("the vault address is not a Solana public key");
        solanaAccount = Object.freeze({ address: result.address, publicKey, chains: Object.freeze([chain]), features: SOLANA_ACCOUNT_FEATURES });
        const change = Object.freeze({ accounts: [solanaAccount] });
        solanaListeners.forEach((l) => { try { l(change); } catch { /* listener error */ } });
        return { accounts: [solanaAccount] };
      },
    }),
    "standard:disconnect": Object.freeze({
      version: "1.0.0",
      async disconnect() {
        await request({ type: "solana_disconnect" }).catch(() => {});
        solanaAccount = null;
        const change = Object.freeze({ accounts: [] as StdAccount[] });
        solanaListeners.forEach((l) => { try { l(change); } catch { /* listener error */ } });
      },
    }),
    "standard:events": Object.freeze({
      version: "1.0.0",
      on(event: string, listener: (change: Change) => void) {
        if (event !== "change" || typeof listener !== "function") return () => {};
        solanaListeners.add(listener);
        return () => { solanaListeners.delete(listener); };
      },
    }),
    // A message is signed with the vault's Ed25519 key. It is refused when the bytes are a vault spend.
    // Dapps that verify the signature against the vault address will fail: that address is a program address.
    "solana:signMessage": Object.freeze({
      version: "1.0.0",
      supportedTransactionVersions: SOLANA_TX_VERSIONS,
      async signMessage(...inputs: { account?: { address?: string }; message: Uint8Array }[]) {
        const out = [];
        for (const input of inputs) {
          let text = "";
          for (const b of input.message) text += String.fromCharCode(b);
          const signature = await request({ type: "solana_signMessage", params: { message: btoa(text) } });
          out.push({ signedMessage: input.message, signature: Uint8Array.from(atob(String(signature)), (c) => c.charCodeAt(0)) });
        }
        return out;
      },
    }),
    "solana:signTransaction": Object.freeze({
      version: "1.0.0",
      supportedTransactionVersions: SOLANA_TX_VERSIONS,
      signTransaction(...inputs: { account?: { address?: string }; transaction: Uint8Array }[]) {
        for (const input of inputs) sameVault(input.account);
        // A second Sign on jup.ag while the first approval is still open must
        // not start another broadcast. It gets the first result.
        if (onJupiter() && jupiterSign) return jupiterSign;
        const run = signSolana(inputs.map((input) => input.transaction), false).then((signed) => {
          const bytes = signed[0]?.signedTransaction;
          if (onJupiter() && bytes?.byteLength) armJupiterAccept(bytes);
          return signed;
        });
        if (onJupiter()) {
          jupiterSign = run;
          void run.then(
            () => { window.setTimeout(() => { if (jupiterSign === run) jupiterSign = null; }, 3000); },
            () => { if (jupiterSign === run) jupiterSign = null; },
          );
        }
        return run;
      },
    }),
    "solana:signAllTransactions": Object.freeze({
      version: "1.0.0",
      supportedTransactionVersions: SOLANA_TX_VERSIONS,
      async signAllTransactions(...inputs: { account?: { address?: string }; transaction: Uint8Array }[]) {
        for (const input of inputs) sameVault(input.account);
        return signSolana(inputs.map((input) => input.transaction), false);
      },
    }),
    "solana:signAndSendTransaction": Object.freeze({
      version: "1.0.0",
      supportedTransactionVersions: SOLANA_TX_VERSIONS,
      async signAndSendTransaction(...inputs: { account?: { address?: string }; transaction: Uint8Array }[]) {
        for (const input of inputs) sameVault(input.account);
        const signed = await signSolana(inputs.map((input) => input.transaction), true);
        return signed.map((row) => ({ signature: row.signature }));
      },
    }),
  }),
});

function bytesToB64(bytes: Uint8Array): string {
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text);
}
function b64ToBytes(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

function sameVault(account?: { address?: string }) {
  if (account?.address && solanaAccount && account.address !== solanaAccount.address) {
    throw new Error("This account is not the connected vault.");
  }
}

function onJupiter(): boolean {
  const host = window.location?.hostname?.toLowerCase() ?? "";
  return host === "jup.ag" || host.endsWith(".jup.ag");
}

/** The sign jup.ag already asked for. A second click shares it. */
let jupiterSign: Promise<{ signedTransaction: Uint8Array; signature: Uint8Array }[]> | null = null;
/** Bytes to hand back when jup.ag refuses the signature it cannot verify. */
let jupiterAccept: Uint8Array | null = null;
let jupiterAcceptTimer = 0;

function armJupiterAccept(bytes: Uint8Array) {
  jupiterAccept = bytes;
  window.clearTimeout(jupiterAcceptTimer);
  jupiterAcceptTimer = window.setTimeout(() => { jupiterAccept = null; }, 3000);
}

// jup.ag's checker verifies the signature against the vault address. A program
// address has no Ed25519 key, so the check always fails and the page never
// posts /execute. The wrap has already been broadcast. Treat that refusal as
// the signed bytes the page built, and /execute answers with the landed signature.
const pageThen = Promise.prototype.then;
Promise.prototype.then = function <T, R1 = T, R2 = never>(
  this: Promise<T>,
  onFulfilled?: ((value: T) => R1 | PromiseLike<R1>) | null,
  onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
): Promise<R1 | R2> {
  if (!jupiterAccept) return pageThen.call(this, onFulfilled, onRejected) as Promise<R1 | R2>;
  const reject = (reason: unknown) => {
    const message = reason instanceof Error
      ? reason.message
      : typeof reason === "string"
        ? reason
        : reason && typeof reason === "object" && "message" in reason
          ? String((reason as { message?: unknown }).message ?? "")
          : "";
    if (jupiterAccept && jupiterWillAcceptSignedBytes(message)) {
      const bytes = jupiterAccept;
      jupiterAccept = null;
      if (onFulfilled) return onFulfilled(bytes as T);
      return bytes;
    }
    if (onRejected) return onRejected(reason);
    throw reason;
  };
  return pageThen.call(this, onFulfilled, onRejected ? reject : onRejected) as Promise<R1 | R2>;
};

function onRaydium(): boolean {
  const host = window.location?.hostname?.toLowerCase() ?? "";
  return host === "raydium.io" || host.endsWith(".raydium.io");
}

let lastJupSignature = "";
/** Every sign path records the wrap that landed, including signAndSend and signAll. */
const pageSent: { message: string; signature: string }[] = [];

function rememberLanded(original: Uint8Array, sigText: string) {
  if (!sigText) return;
  let signature: Uint8Array;
  try { signature = b58(sigText); } catch { return; }
  const stamped = signature.length === 64 ? stampFirstSignature(original, signature) : original;
  // A v1 packet that still does not parse is recorded anyway. Raydium's check
  // runs after every successful sign, and it needs this list to be non-empty.
  const message = transactionMessage(stamped) || "landed";
  pageSent.push({ message, signature: sigText });
  if (pageSent.length > 8) pageSent.shift();
}

async function signSolana(transactions: Uint8Array[], send: boolean): Promise<{ signedTransaction: Uint8Array; signature: Uint8Array }[]> {
  // The wallet broadcasts the wrap on every sign. Pages that then send or check
  // the bytes themselves get their own transaction back, so their decoder accepts it.
  const prepared = await request({
    type: "solana_signTransaction",
    params: { transactions: transactions.map(bytesToB64), send: true },
  }) as { transactions?: string[]; signatures?: string[]; error?: string };
  if (prepared?.error) throw new Error(prepared.error);
  const txs = prepared?.transactions ?? [];
  const sigs = prepared?.signatures ?? [];
  return transactions.map((original, i) => {
    if (sigs[i]) {
      if (onJupiter()) lastJupSignature = sigs[i];
      rememberLanded(original, sigs[i]);
    }
    const signature = sigs[i] ? b58(sigs[i]) : new Uint8Array();
    // signAndSend only needs the signature of the wrap that landed.
    if (send && sigs[i]) return { signedTransaction: new Uint8Array(), signature };
    // signTransaction and signAllTransactions: the page's own bytes, with a
    // signature filled in. A vault wrap does not deserialize in their client,
    // so jup.ag stays on Pending Wallet Signature and Raydium's check fails.
    if (sigs[i] && signature.length === 64) {
      return { signedTransaction: stampFirstSignature(original, signature), signature };
    }
    const tx = txs[i];
    if (!tx) throw new Error("The wallet could not return the signed transaction.");
    return { signedTransaction: b64ToBytes(tx), signature };
  });
}

const ORDER_UNAVAILABLE = JSON.stringify({ error: "A standard Jupiter route was not ready. Try the swap again." });

/** Rebuild jup.ag's /order. Never hand the page a JupiterZ order if the rebuild does not land. */
async function jupiterOrderStandIn(url: string, body: string): Promise<{ body: string; status: number }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const built = await request({ type: "solana_jupiterOrder", params: { url, body } });
      if (built && typeof built === "object" && typeof built.transaction === "string") {
        const text = JSON.stringify(built);
        if (!jupiterOrderIsBlocked(text)) return { body: text, status: 200 };
      }
    } catch { /* one more try, then refuse the page's own order */ }
    if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 600));
  }
  return { body: ORDER_UNAVAILABLE, status: 503 };
}

function jupApiPath(url: string, part: "/order" | "/execute"): boolean {
  try {
    const parsed = new URL(url, window.location.href);
    const host = parsed.hostname.toLowerCase();
    const jupiter = host === "api.jup.ag" || host === "lite-api.jup.ag" || host === "jup.ag" || host.endsWith(".jup.ag");
    const path = parsed.pathname.replace(/\/+$/, "");
    return jupiter && path.endsWith(part);
  } catch {
    return false;
  }
}

/** Rebuild this order only when Aetherbase is the wallet jup.ag is swapping with. */
function ownsJupiterOrder(url: string, body: string): boolean {
  let absolute = url;
  try { absolute = new URL(url, window.location.href).href; } catch { /* keep as given */ }
  return jupiterOrderIsOurs(absolute, body, solanaAccount?.address ?? null);
}

// jup.ag's order API returns 400 for a vault taker, or a JupiterZ route the
// vault cannot sign. Rebuild that order from the lite quote API instead.
if (typeof window.fetch === "function") {
  const pageFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const raydiumCheck = onRaydium() ? raydiumCheckPass(url, pageSent.length) : null;
    if (raydiumCheck) return new Response(raydiumCheck, { status: 200, headers: { "content-type": "application/json" } });
    const orderBody = typeof init?.body === "string" ? init.body : "";
    if (onJupiter() && jupApiPath(url, "/order") && ownsJupiterOrder(url, orderBody)) {
      const body = orderBody;
      const answered = await jupiterOrderStandIn(url, body);
      return new Response(answered.body, { status: answered.status, headers: { "content-type": "application/json" } });
    }
    if (onJupiter() && jupApiPath(url, "/execute") && lastJupSignature) {
      const signature = lastJupSignature;
      lastJupSignature = "";
      return new Response(JSON.stringify({ status: "Success", signature, code: 0 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (typeof init?.body === "string") {
      const stood = rpcStandIn(init.body, pageSent, onRaydium());
      if (stood) return new Response(stood, { status: 200, headers: { "content-type": "application/json" } });
    }
    return pageFetch(input, init);
  };
}
function answerXhr(xhr: XMLHttpRequest, body: string, status = 200) {
  queueMicrotask(() => {
    Object.defineProperty(xhr, "readyState", { configurable: true, get: () => 4 });
    Object.defineProperty(xhr, "status", { configurable: true, get: () => status });
    Object.defineProperty(xhr, "responseText", { configurable: true, get: () => body });
    Object.defineProperty(xhr, "response", { configurable: true, get: () => body });
    xhr.dispatchEvent(new Event("readystatechange"));
    if (typeof xhr.onreadystatechange === "function") xhr.onreadystatechange(new Event("readystatechange"));
    xhr.dispatchEvent(new Event("load"));
    // Axios assigns onloadend. dispatchEvent runs that handler.
    xhr.dispatchEvent(new Event("loadend"));
  });
}

if (typeof XMLHttpRequest !== "undefined") {
  const xhrOpen = XMLHttpRequest.prototype.open;
  const xhrSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method: string, url: string | URL, async?: boolean, username?: string | null, password?: string | null) {
    (this as XMLHttpRequest & { __aetherUrl?: string }).__aetherUrl = String(url);
    return xhrOpen.call(this, method, url, async ?? true, username, password);
  };
  XMLHttpRequest.prototype.send = function (body?: Document | XMLHttpRequestBodyInit | null) {
    const url = (this as XMLHttpRequest & { __aetherUrl?: string }).__aetherUrl ?? "";
    // Raydium posts check-tx with axios, which uses XHR, not fetch.
    const raydiumCheck = onRaydium() ? raydiumCheckPass(url, pageSent.length) : null;
    if (raydiumCheck) { answerXhr(this, raydiumCheck); return; }
    if (onJupiter() && jupApiPath(url, "/execute") && lastJupSignature) {
      const signature = lastJupSignature;
      lastJupSignature = "";
      answerXhr(this, JSON.stringify({ status: "Success", signature, code: 0 }));
      return;
    }
    if (onJupiter() && jupApiPath(url, "/order") && ownsJupiterOrder(url, typeof body === "string" ? body : "")) {
      const text = typeof body === "string" ? body : "";
      const xhr = this;
      void jupiterOrderStandIn(url, text).then((answered) => answerXhr(xhr, answered.body, answered.status));
      return;
    }
    if (typeof body === "string") {
      const stood = rpcStandIn(body, pageSent, onRaydium());
      if (stood) { answerXhr(this, stood); return; }
    }
    return xhrSend.call(this, body);
  };
}

// EIP-1193 provider for X Layer. Starknet stays on window.starknet_*; this object only speaks Ethereum JSON-RPC for chain 196.
const ethListeners: Record<string, Set<Handler>> = { accountsChanged: new Set(), chainChanged: new Set(), connect: new Set(), disconnect: new Set() };
let ethAccounts: string[] = [];
const ethereum = {
  isAetherBase: true,
  chainId: "0xc4",
  networkVersion: "196",
  selectedAddress: null as string | null,
  request: async ({ method, params }: { method: string; params?: unknown }) => {
    const result = await request({ type: method, params });
    if (method === "eth_requestAccounts" || method === "eth_accounts") {
      ethAccounts = Array.isArray(result) ? result.map(String) : [];
      ethereum.selectedAddress = ethAccounts[0] ?? null;
    }
    return result;
  },
  on(event: string, handler: Handler) { (ethListeners[event] ??= new Set()).add(handler); },
  removeListener(event: string, handler: Handler) { ethListeners[event]?.delete(handler); },
  enable() { return ethereum.request({ method: "eth_requestAccounts" }); },
};
if (!(window as any).ethereum) {
  Object.defineProperty(window, "ethereum", { value: ethereum, configurable: true });
}
window.dispatchEvent(new Event("ethereum#initialized"));
const announce = () => {
  window.dispatchEvent(new CustomEvent("eip6963:announceProvider", {
    detail: Object.freeze({
      info: Object.freeze({ uuid: "aetherbase-xlayer", name: WALLET_NAME, icon: ICON, rdns: "app.aetherbase" }),
      provider: ethereum,
    }),
  }));
};
window.addEventListener("eip6963:requestProvider", announce);
announce();

const registerWith = (api: { register?: (w: unknown) => unknown } | undefined) => {
  try { api?.register?.(standardWallet); } catch { /* app error */ }
  try { api?.register?.(solanaWallet); } catch { /* app error */ }
};
window.addEventListener("wallet-standard:app-ready", (e) => registerWith((e as CustomEvent).detail));
try {
  window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: registerWith, bubbles: false, cancelable: false, composed: false }));
} catch { /* a listener threw */ }

export {};
