// DEV PREVIEW ONLY. Stands in for the chrome.* extension APIs so the real popup and the real
// background code run together in one ordinary browser tab. This is NOT the extension's security
// model: here the words, keys and UI share one page, and "session" storage is just page memory.
// Use Sepolia test words only.
type Listener = (...args: any[]) => any;
const ID = "web-preview";

function area(backing: { get(): Record<string, unknown>; set(v: Record<string, unknown>): void }) {
  return {
    get: async (key?: string | string[] | null) => {
      const all = backing.get();
      if (key == null) return { ...all };
      const keys = Array.isArray(key) ? key : [key];
      return Object.fromEntries(keys.filter((k) => k in all).map((k) => [k, all[k]]));
    },
    set: async (items: Record<string, unknown>) => backing.set({ ...backing.get(), ...structuredClone(items) }),
    remove: async (key: string | string[]) => {
      const all = backing.get();
      for (const k of Array.isArray(key) ? key : [key]) delete all[k];
      backing.set(all);
    },
    clear: async () => backing.set({}),
  };
}

// Separate storage per network, so a mainnet and a Sepolia preview never share data.
declare const __PQ_NETWORK__: string | undefined;
const LOCAL_KEY = typeof __PQ_NETWORK__ !== "undefined" && __PQ_NETWORK__ === "SN_MAIN" ? "pqvault-preview-local-mainnet" : "pqvault-preview-local";
const local = area({
  get: () => JSON.parse(localStorage.getItem(LOCAL_KEY) ?? "{}"),
  set: (v) => localStorage.setItem(LOCAL_KEY, JSON.stringify(v)),
});
let sessionData: Record<string, unknown> = {}; // page memory: reloading the tab locks the wallet
const session = area({ get: () => sessionData, set: (v) => { sessionData = v; } });

const messageListeners: Listener[] = [];
const alarmListeners: Listener[] = [];
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const event = (list: Listener[] = []) => ({ addListener: (f: Listener) => list.push(f), removeListener: () => {} });

function fireAlarm(name: string) {
  for (const f of alarmListeners) f({ name });
}

const baseTitle = document.title;

(globalThis as any).chrome = {
  storage: { local, session },
  runtime: {
    id: ID,
    getURL: (p: string) => new URL(p, location.href).href,
    onMessage: event(messageListeners),
    onStartup: event(),
    onInstalled: event(),
    onConnect: event(), // no dapps in the preview
    // The background accepts UI calls only from its own pages; present them as such.
    sendMessage: (msg: unknown) =>
      new Promise((resolve) => {
        const sender = { id: ID, url: `chrome-extension://${ID}/popup.html` };
        for (const f of messageListeners) if (f(msg, sender, resolve) === true) return;
        resolve(undefined);
      }),
  },
  alarms: {
    create: async (name: string, info: { delayInMinutes?: number; periodInMinutes?: number }) => {
      clearTimeout(timers.get(name));
      clearInterval(timers.get(name));
      const ms = (info.periodInMinutes ?? info.delayInMinutes ?? 1) * 60_000;
      timers.set(name, info.periodInMinutes ? setInterval(() => fireAlarm(name), ms) : setTimeout(() => fireAlarm(name), ms));
    },
    clear: async (name: string) => { clearTimeout(timers.get(name)); clearInterval(timers.get(name)); timers.delete(name); return true; },
    get: async (name: string) => (timers.has(name) ? { name } : undefined),
    onAlarm: event(alarmListeners),
  },
  // The toolbar badge becomes a tab-title prefix.
  action: {
    setBadgeText: async ({ text }: { text: string }) => { document.title = text ? `(${text}) ${baseTitle}` : baseTitle; },
    setBadgeBackgroundColor: async () => {},
    setTitle: async () => {},
    getBadgeText: async () => (document.title.match(/^\((.*?)\) /)?.[1] ?? ""),
  },
  // System notifications become browser notifications when the page is allowed to show them.
  notifications: {
    create: async (_id: string, o: { title: string; message: string }) => {
      if (typeof Notification !== "undefined" && Notification.permission === "granted") new Notification(o.title, { body: o.message });
    },
    onClicked: event(),
  },
  tabs: { create: async ({ url }: { url: string }) => { window.open(url, "_blank"); } },
  windows: {
    create: async (opts?: { url?: string }) => {
      // Upgrade-first from a dapp approval opens the wallet on the upgrade screen.
      if (opts?.url?.includes("popup.html")) { window.open(opts.url, "_blank", "noopener"); return { id: 1 }; }
      throw new Error("approval windows are not available in the web preview");
    },
    remove: async () => {},
    onRemoved: event(),
  },
};

export {};
