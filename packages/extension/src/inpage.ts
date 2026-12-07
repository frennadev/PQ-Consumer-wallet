// MAIN-world provider: a get-starknet compatible StarknetWindowObject at window.starknet_pqvault.
// Dapps using get-starknet (v4/v5 wallet discovery) or starknet.js WalletAccount see it like any
// other Starknet wallet; signatures are 62 felts (hybrid ECDSA + Falcon-512), not 2.
import { WALLET_NAME } from "./shared/network.js";
const IN = "pqvault-inpage";
const OUT = "pqvault-content";
const ID = "pqvault";

type Handler = (data: any) => void;
const listeners: Record<string, Set<Handler>> = { accountsChanged: new Set(), networkChanged: new Set() };
const waiting = new Map<string, { resolve: (v: any) => void; reject: (e: any) => void }>();

window.addEventListener("message", (e) => {
  if (e.source !== window || e.data?.source !== OUT) return;
  const { id, result, error, event, data } = e.data;
  if (event) {
    listeners[event]?.forEach((h) => { try { h(data); } catch { /* listener error */ } });
    return;
  }
  const w = waiting.get(id);
  if (!w) return;
  waiting.delete(id);
  if (error) w.reject(Object.assign(new Error(error.message), { code: error.code }));
  else w.resolve(result);
});

const ICON =
  "data:image/svg+xml;base64," +
  btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0f1729"/><path d="M32 12l16 6v12c0 11-7 19-16 22-9-3-16-11-16-22V18z" fill="none" stroke="#7dd3fc" stroke-width="4"/><path d="M25 32l5 5 9-10" fill="none" stroke="#a7f3d0" stroke-width="4" stroke-linecap="round"/></svg>');

const wallet = {
  id: ID,
  name: WALLET_NAME,
  version: "0.1.0",
  icon: ICON,
  /** Non-standard flag so dapps can show that this account signs with ECDSA + Falcon-512. */
  isHybridPostQuantum: true,
  request(call: { type: string; params?: unknown }) {
    return new Promise((resolve, reject) => {
      if (!call || typeof call.type !== "string") return reject(new Error("invalid request"));
      const id = crypto.randomUUID();
      waiting.set(id, { resolve, reject });
      window.postMessage({ source: IN, id, type: call.type, params: call.params }, window.location.origin);
    });
  },
  on(event: string, handler: Handler) { listeners[event]?.add(handler); },
  off(event: string, handler: Handler) { listeners[event]?.delete(handler); },
};

Object.defineProperty(window, `starknet_${ID}`, { value: Object.freeze(wallet), configurable: false, writable: false });

export {};
