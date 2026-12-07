// Isolated-world content script: relays wallet API requests between the page (inpage.ts, MAIN
// world) and the service worker. It holds no secrets and adds nothing to the request; the
// service worker takes the origin from chrome's port sender.
const IN = "pqvault-inpage";
const OUT = "pqvault-content";

let port: chrome.runtime.Port | null = null;
function getPort() {
  if (port) return port;
  port = chrome.runtime.connect({ name: "dapp" });
  port.onMessage.addListener((msg) => window.postMessage({ source: OUT, ...msg }, window.location.origin));
  port.onDisconnect.addListener(() => { port = null; });
  return port;
}

window.addEventListener("message", (e) => {
  if (e.source !== window || e.data?.source !== IN) return;
  const { id, type, params } = e.data;
  try {
    getPort().postMessage({ id, type, params });
  } catch {
    port = null;
    getPort().postMessage({ id, type, params });
  }
});

export {};
