// Isolated-world content script: relays wallet API requests between the page (inpage.ts, MAIN
// world) and the service worker. It holds no secrets and adds nothing to the request; the
// service worker takes the origin from chrome's port sender.
import { CHANNEL_IN, CHANNEL_OUT } from "./shared/network.js";

// Per build, so a mainnet and a Sepolia build installed together never relay each other's requests.
const IN = CHANNEL_IN;
const OUT = CHANNEL_OUT;

// Whether this page is linked to the wallet right now: it received accounts (wallet_requestAccounts
// answered with one) and has not been told since that there are none. Per page load, so a reload
// or a site that never reconnected reads as not connected. The popup asks for it (below).
let linked = false;
const accountRequests = new Set<unknown>();
/** Requests sent to the wallet and not answered yet. */
const outstanding = new Set<unknown>();

let port: chrome.runtime.Port | null = null;
function getPort() {
  if (port) return port;
  port = chrome.runtime.connect({ name: "dapp" });
  port.onMessage.addListener((msg) => {
    if (msg && !msg.event) outstanding.delete(msg.id);
    if (msg?.event === "accountsChanged") linked = Array.isArray(msg.data) && msg.data.length > 0;
    else if (msg && accountRequests.delete(msg.id) && Array.isArray(msg.result)) linked = msg.result.length > 0;
    window.postMessage({ source: OUT, ...msg }, window.location.origin);
  });
  port.onDisconnect.addListener(() => {
    port = null;
    // The wallet's worker stopped while requests were open: answer them so the site never hangs.
    for (const id of outstanding) window.postMessage({ source: OUT, id, error: { code: 163, message: "the wallet restarted while this request was open: try again" } }, window.location.origin);
    outstanding.clear();
    accountRequests.clear();
  });
  return port;
}

window.addEventListener("message", (e) => {
  if (e.source !== window || e.data?.source !== IN) return;
  const { id, type, params } = e.data;
  if (type === "wallet_requestAccounts") accountRequests.add(id);
  outstanding.add(id);
  try {
    getPort().postMessage({ id, type, params });
  } catch {
    port = null;
    getPort().postMessage({ id, type, params });
  }
});

// Only this extension's own popup can ask (messages from other extensions arrive on onMessageExternal).
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id || msg?.kind !== "linked?") return false;
  reply({ linked });
  return false;
});

export {};
