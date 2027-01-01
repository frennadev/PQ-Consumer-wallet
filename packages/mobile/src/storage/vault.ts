import { decryptSecret, encryptSecret, secretNeedsUpgrade } from "../crypto/secret";
import type { Cluster } from "../chain/config";
import type { SharedMembership } from "../../../extension/src/shared/shared-vault";

export type WalletKind = "vault" | "imported";

export interface WalletRecord {
  id: string;
  name: string;
  kind: WalletKind;
  address: string;
  identityIndex: number;
  signingIndex: number;
  recoveryIndex?: number;
  pending?: { role: "rotate" | "recover"; index: number; hash: string };
  derivation?: "phantom" | "solflare" | "aether";
  /** Pure ML-DSA vaults use `"mldsa"`. Absent / `"falcon"` is the LEGACY hybrid. */
  scheme?: "falcon" | "mldsa";
  /** Vaults other people own that this wallet joined. */
  sharedVaults?: SharedMembership[];
}

export interface WalletSecret {
  mnemonic?: string;
  importedSecret?: string;
}

export interface WalletMeta {
  selectedId: string | null;
  wallets: WalletRecord[];
  hideBalance: boolean;
  hideSpamTokens: boolean;
  cluster: Cluster;
  relayerUrl: string;
  autoLockMinutes: number;
  biometric: boolean;
  /** Extra-strong (pure ML-DSA-44) vaults on the test network. Off by default. Setting key kept for compatibility. */
  mldsaHybridVaults: boolean;
}

export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

const META = "aether.meta";
const secretKey = (id: string) => `aether.secret.${id}`;

const emptyMeta = (): WalletMeta => ({
  selectedId: null,
  wallets: [],
  hideBalance: false,
  hideSpamTokens: true,
  cluster: "mainnet-beta",
  relayerUrl: "https://aether-relayer.onrender.com",
  autoLockMinutes: 15,
  biometric: false,
  mldsaHybridVaults: false,
});

export async function readMeta(store: KeyValueStore): Promise<WalletMeta> {
  const raw = await store.get(META);
  if (!raw) return emptyMeta();
  try {
    return { ...emptyMeta(), ...(JSON.parse(raw) as WalletMeta) };
  } catch {
    return emptyMeta();
  }
}

export async function writeMeta(store: KeyValueStore, meta: WalletMeta): Promise<void> {
  await store.set(META, JSON.stringify(meta));
}

export async function saveWalletSecret(store: KeyValueStore, id: string, password: string, secret: WalletSecret): Promise<void> {
  await store.set(secretKey(id), await encryptSecret(password, JSON.stringify(secret)));
}

export async function loadWalletSecret(store: KeyValueStore, id: string, password: string): Promise<WalletSecret> {
  const packed = await store.get(secretKey(id));
  if (!packed) throw new Error("This wallet is missing its encrypted keys.");
  const secret = JSON.parse(await decryptSecret(password, packed)) as WalletSecret;
  if (secretNeedsUpgrade(packed)) {
    await saveWalletSecret(store, id, password, secret);
  }
  return secret;
}

export async function removeWalletSecret(store: KeyValueStore, id: string): Promise<void> {
  await store.remove(secretKey(id));
}

export function newWalletId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
