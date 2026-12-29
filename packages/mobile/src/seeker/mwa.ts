/**
 * Mobile Wallet Adapter 2.0. Parses `solana-wallet://` association links and
 * keeps an in-process approval bridge. Native Seed Vault / MWA binders are not
 * required: emulators and stock Android degrade to a ready JS handler.
 */
import { currentSeekerHardware, isSolanaMobileHardware, seekerHardwareLabel } from "./device";

export type MwaStatus = "unavailable" | "ready" | "emulator";

export interface MwaAssociation {
  uri: string;
  version: string;
  association: string | null;
  endpoint: "local" | "remote" | "unknown";
}

export interface MwaPendingRequest {
  id: string;
  kind: "associate" | "authorize" | "sign";
  uri: string;
  association: MwaAssociation | null;
  at: number;
}

export interface MwaSession {
  status: MwaStatus;
  authorize(): Promise<{ accounts: string[] }>;
  signTransactions(transactions: string[]): Promise<string[]>;
  disconnect(): Promise<void>;
}

let pending: MwaPendingRequest | null = null;
let authorizedAccounts: string[] = [];
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function subscribeMwa(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function seekerMwaStatus(): MwaStatus {
  return isSolanaMobileHardware(currentSeekerHardware()) ? "ready" : "emulator";
}

export function seekerMwaStatusLabel(): string {
  return seekerHardwareLabel(currentSeekerHardware());
}

export function parseMwaUri(raw: string): MwaAssociation | null {
  const text = raw.trim();
  if (!/^solana-wallet:/i.test(text) && !/^aetherbase:\/\/mwa/i.test(text)) return null;
  try {
    const normalized = text.replace(/^solana-wallet:\/*/i, "https://mwa.local/").replace(/^aetherbase:\/\/mwa\/?/i, "https://mwa.local/");
    const url = new URL(normalized);
    const path = url.pathname.replace(/^\//, "");
    const endpoint = path.includes("remote") ? "remote" : path.includes("local") || path.includes("associate") ? "local" : "unknown";
    return {
      uri: text,
      version: url.searchParams.get("v") || "2",
      association: url.searchParams.get("association") || url.searchParams.get("assoc"),
      endpoint,
    };
  } catch {
    return { uri: text, version: "2", association: null, endpoint: "unknown" };
  }
}

export function peekMwaRequest(): MwaPendingRequest | null {
  return pending;
}

export function handleMwaDeepLink(uri: string): MwaPendingRequest | null {
  const association = parseMwaUri(uri);
  if (!association) return null;
  pending = {
    id: `mwa-${Date.now()}`,
    kind: "associate",
    uri,
    association,
    at: Date.now(),
  };
  emit();
  return pending;
}

export function approveMwaRequest(accounts: string[]): MwaPendingRequest | null {
  if (!pending) return null;
  authorizedAccounts = accounts.filter(Boolean);
  const done = pending;
  pending = null;
  emit();
  return done;
}

export function rejectMwaRequest(): void {
  pending = null;
  emit();
}

export function createMwaSession(): MwaSession {
  return {
    status: seekerMwaStatus(),
    async authorize() {
      if (!authorizedAccounts.length) {
        throw new Error("Approve the Mobile Wallet Adapter request in Aetherbase first.");
      }
      return { accounts: authorizedAccounts.slice() };
    },
    async signTransactions() {
      throw new Error("Review the Mobile Wallet Adapter request in Aetherbase to sign.");
    },
    async disconnect() {
      authorizedAccounts = [];
      pending = null;
      emit();
    },
  };
}
