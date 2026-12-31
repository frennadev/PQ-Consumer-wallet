import { createHost, phoneDisk } from "./host";

/** Hermes and Metro need the same browser primitives the extension already uses. */
const g = globalThis as typeof globalThis & {
  atob?: (data: string) => string;
  btoa?: (data: string) => string;
  crypto?: Crypto;
};

if (typeof g.atob !== "function") {
  g.atob = (data: string) => {
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const clean = data.replace(/[^A-Za-z0-9+/=]/g, "");
    let out = "";
    for (let i = 0; i < clean.length; i += 4) {
      const a = chars.indexOf(clean[i]!);
      const b = chars.indexOf(clean[i + 1]!);
      const c = chars.indexOf(clean[i + 2]!);
      const d = chars.indexOf(clean[i + 3]!);
      const n = (a << 18) | (b << 12) | ((c & 63) << 6) | (d & 63);
      out += String.fromCharCode((n >> 16) & 255);
      if (clean[i + 2] !== "=") out += String.fromCharCode((n >> 8) & 255);
      if (clean[i + 3] !== "=") out += String.fromCharCode(n & 255);
    }
    return out;
  };
}

if (typeof g.btoa !== "function") {
  g.btoa = (data: string) => {
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let out = "";
    for (let i = 0; i < data.length; i += 3) {
      const a = data.charCodeAt(i);
      const b = i + 1 < data.length ? data.charCodeAt(i + 1) : 0;
      const c = i + 2 < data.length ? data.charCodeAt(i + 2) : 0;
      const n = (a << 16) | (b << 8) | c;
      out += chars[(n >> 18) & 63] + chars[(n >> 12) & 63];
      out += i + 1 < data.length ? chars[(n >> 6) & 63] : "=";
      out += i + 2 < data.length ? chars[n & 63] : "=";
    }
    return out;
  };
}

if (!g.crypto || typeof g.crypto.getRandomValues !== "function") {
  const getRandomValues = <T extends ArrayBufferView>(array: T): T => {
    try {
      // Hermes on Android does not always expose Web Crypto. Expo Crypto uses the OS CSPRNG.
      const Crypto = require("expo-crypto") as { getRandomValues: <U extends ArrayBufferView>(typed: U) => U };
      return Crypto.getRandomValues(array);
    } catch {
      throw new Error("This phone cannot generate secure random bytes.");
    }
  };
  g.crypto = { getRandomValues } as Crypto;
}

const web = globalThis as unknown as {
  __PQ_NETWORK__?: string;
  chrome?: { storage?: unknown };
  crypto: { randomUUID?: () => string; getRandomValues: (bytes: Uint8Array) => Uint8Array };
  AbortSignal?: { timeout?: (ms: number) => AbortSignal };
};

// Read once, when the network modules load: this app runs on Starknet mainnet.
web.__PQ_NETWORK__ = "SN_MAIN";

if (typeof web.crypto.randomUUID !== "function") {
  web.crypto.randomUUID = () => {
    const b = web.crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6]! & 15) | 64;
    b[8] = (b[8]! & 63) | 128;
    const h = Array.from(b, (n) => n.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  };
}

if (web.AbortSignal && typeof web.AbortSignal.timeout !== "function") {
  web.AbortSignal.timeout = (ms) => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), ms);
    return stop.signal;
  };
}

if (!web.chrome?.storage) web.chrome = createHost(phoneDisk()) as never;
