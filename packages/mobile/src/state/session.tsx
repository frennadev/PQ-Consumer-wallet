import { createContext, createElement, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { keyFromMnemonic, keyFromPrivate, publicFromSecret } from "../../../extension/src/shared/solana-import";
import { b58encode } from "../../../extension/src/shared/solana-vault";
import { importedOverview, overviewUsd, pricesFor, vaultOverview, type Overview } from "../chain/overview";
import { fetchHolderStatus, buildHolderProof, type HolderView } from "../chain/holder";
import { loadActivity } from "../chain/activity";
import { setCluster, setRelayerUrl, type Cluster } from "../chain/config";
import { seedFromMnemonic, vaultKeysFromSeed, wipeKeys, type VaultKeys } from "../crypto/keys";
import { newMnemonic, normalizeMnemonic } from "../crypto/keys";
import { secureStore } from "../storage/secure";
import {
  loadWalletSecret,
  newWalletId,
  readMeta,
  removeWalletSecret,
  saveWalletSecret,
  writeMeta,
  type WalletMeta,
  type WalletRecord,
} from "../storage/vault";
import type { ChainActivity } from "../../../extension/src/shared/solana-history";

interface SessionValue {
  ready: boolean;
  locked: boolean;
  meta: WalletMeta;
  wallet: WalletRecord | null;
  overview: Overview | null;
  holder: HolderView | null;
  activity: ChainActivity[];
  prices: Record<string, number>;
  usd: number | null;
  error: string;
  pendingBackup: string | null;
  confirmBackup: () => void;
  unlock: (password: string) => Promise<void>;
  lock: () => void;
  createWallet: (password: string, name?: string) => Promise<string>;
  importWallet: (password: string, input: string, name?: string, derivation?: "phantom" | "solflare") => Promise<void>;
  addWallet: (password: string) => Promise<string>;
  selectWallet: (id: string) => Promise<void>;
  refresh: () => Promise<void>;
  setHideBalance: (hide: boolean) => Promise<void>;
  changeCluster: (cluster: Cluster) => Promise<void>;
  changeRelayer: (url: string) => Promise<void>;
  revealWords: (password: string) => Promise<string>;
  vaultKeys: () => VaultKeys | null;
  importedSecret: () => Uint8Array | null;
}

const SessionContext = createContext<SessionValue | null>(null);

function secretToB64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function b64ToSecret(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0));
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [locked, setLocked] = useState(true);
  const [password, setPassword] = useState("");
  const [meta, setMeta] = useState<WalletMeta>({
    selectedId: null,
    wallets: [],
    hideBalance: false,
    cluster: "mainnet-beta",
    relayerUrl: "https://aether-relayer.onrender.com",
  });
  const [overview, setOverview] = useState<Overview | null>(null);
  const [holder, setHolder] = useState<HolderView | null>(null);
  const [activity, setActivity] = useState<ChainActivity[]>([]);
  const [prices, setPrices] = useState<Record<string, number>>({});
  const [error, setError] = useState("");
  const [pendingBackup, setPendingBackup] = useState<string | null>(null);
  const [keys, setKeys] = useState<VaultKeys | null>(null);
  const [imported, setImported] = useState<Uint8Array | null>(null);
  const liveSession = useRef(false);

  const wallet = meta.wallets.find((row) => row.id === meta.selectedId) ?? meta.wallets[0] ?? null;

  useEffect(() => {
    let alive = true;
    readMeta(secureStore)
      .then((next) => {
        if (!alive || liveSession.current) return;
        setMeta(next);
        setCluster(next.cluster);
        setRelayerUrl(next.relayerUrl);
        setLocked(next.wallets.length > 0);
        setReady(true);
      })
      .catch(() => {
        if (alive) setReady(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const persist = async (next: WalletMeta) => {
    setMeta(next);
    await writeMeta(secureStore, next);
  };

  const adoptVault = (next: VaultKeys) => {
    if (keys && keys !== next) wipeKeys(keys);
    imported?.fill(0);
    setKeys(next);
    setImported(null);
  };

  const adoptImported = (raw: Uint8Array) => {
    if (keys) wipeKeys(keys);
    if (imported && imported !== raw) imported.fill(0);
    setImported(raw);
    setKeys(null);
  };

  const materialize = async (record: WalletRecord, pass: string) => {
    const secret = await loadWalletSecret(secureStore, record.id, pass);
    if (record.kind === "vault") {
      if (!secret.mnemonic) throw new Error("This wallet has no recovery words.");
      const next = vaultKeysFromSeed(seedFromMnemonic(secret.mnemonic), record.identityIndex);
      adoptVault(next);
      return next.address;
    }
    if (!secret.importedSecret) throw new Error("This imported wallet is missing its key.");
    adoptImported(b64ToSecret(secret.importedSecret));
    return record.address;
  };

  const refresh = async () => {
    if (!wallet || locked) return;
    setError("");
    try {
      const next = wallet.kind === "vault" ? await vaultOverview(wallet.address) : await importedOverview(wallet.address);
      setOverview(next);
      const mints = next.tokens.map((token) => (token.mint === "SOL" ? "So11111111111111111111111111111111111111112" : token.mint));
      const px = await pricesFor(mints);
      setPrices(px);
      if (wallet.kind === "vault" && keys) {
        try {
          setHolder(await fetchHolderStatus(buildHolderProof(keys)));
        } catch {
          setHolder(null);
        }
      } else {
        setHolder(null);
      }
      setActivity(await loadActivity(wallet.address).catch(() => []));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    if (!locked && wallet) void refresh();
  }, [locked, wallet?.id, meta.cluster]);

  const createVaultWallet = async (pass: string, name?: string) => {
    await yieldToUi();
    const words = newMnemonic();
    const derived = vaultKeysFromSeed(seedFromMnemonic(words), 0);
    const id = newWalletId();
    const record: WalletRecord = {
      id,
      name: name || `Wallet ${meta.wallets.length + 1}`,
      kind: "vault",
      address: derived.address,
      identityIndex: 0,
      signingIndex: 0,
      derivation: "aether",
    };
    await saveWalletSecret(secureStore, id, pass, { mnemonic: words });
    const next = { ...meta, wallets: [...meta.wallets, record], selectedId: id };
    await persist(next);
    liveSession.current = true;
    adoptVault(derived);
    setPassword(pass);
    setPendingBackup(words);
    setLocked(false);
    setError("");
    return words;
  };

  const value = useMemo<SessionValue>(
    () => ({
      ready,
      locked,
      meta,
      wallet,
      overview,
      holder,
      activity,
      prices,
      usd: overview ? overviewUsd(overview, prices) : null,
      error,
      pendingBackup,
      confirmBackup: () => setPendingBackup(null),
      unlock: async (pass) => {
        if (!wallet) throw new Error("Create or import a wallet first.");
        setError("");
        try {
          await yieldToUi();
          await materialize(wallet, pass);
          liveSession.current = true;
          setPassword(pass);
          setLocked(false);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          setError(message);
          throw err instanceof Error ? err : new Error(message);
        }
      },
      lock: () => {
        if (keys) wipeKeys(keys);
        imported?.fill(0);
        setKeys(null);
        setImported(null);
        setPassword("");
        setLocked(true);
        liveSession.current = false;
      },
      createWallet: async (pass, name) => createVaultWallet(pass, name),
      importWallet: async (pass, input, name, derivation = "phantom") => {
        if (meta.wallets.length && password && pass !== password) {
          throw new Error("That password does not unlock this wallet.");
        }
        await yieldToUi();
        const text = input.trim();
        const id = newWalletId();
        let record: WalletRecord;
        let secret: { mnemonic?: string; importedSecret?: string };
        let raw: Uint8Array;
        if (text.split(/\s+/).length >= 12) {
          const words = normalizeMnemonic(text);
          const pair = keyFromMnemonic(words, 0, derivation);
          record = {
            id,
            name: name || `Imported ${meta.wallets.length + 1}`,
            kind: "imported",
            address: b58encode(pair.publicKey),
            identityIndex: 0,
            signingIndex: 0,
            derivation,
          };
          raw = pair.secretKey.slice();
          secret = { mnemonic: words, importedSecret: secretToB64(raw) };
          pair.secretKey.fill(0);
        } else {
          const pair = keyFromPrivate(text);
          record = {
            id,
            name: name || `Imported ${meta.wallets.length + 1}`,
            kind: "imported",
            address: b58encode(pair.publicKey),
            identityIndex: 0,
            signingIndex: 0,
          };
          raw = pair.secretKey.slice();
          secret = { importedSecret: secretToB64(raw) };
          pair.secretKey.fill(0);
        }
        await saveWalletSecret(secureStore, id, pass, secret);
        await persist({ ...meta, wallets: [...meta.wallets, record], selectedId: id });
        liveSession.current = true;
        adoptImported(raw);
        setPassword(pass);
        setLocked(false);
        setError("");
      },
      addWallet: async (pass) => {
        if (pass !== password) throw new Error("That password does not unlock this wallet.");
        return createVaultWallet(pass);
      },
      selectWallet: async (id) => {
        const record = meta.wallets.find((row) => row.id === id);
        if (!record) return;
        await persist({ ...meta, selectedId: id });
        if (!locked && password) await materialize(record, password);
      },
      refresh,
      setHideBalance: async (hide) => persist({ ...meta, hideBalance: hide }),
      changeCluster: async (cluster) => {
        setCluster(cluster);
        await persist({ ...meta, cluster });
      },
      changeRelayer: async (url) => {
        setRelayerUrl(url);
        await persist({ ...meta, relayerUrl: url });
      },
      revealWords: async (pass) => {
        if (!wallet) throw new Error("No wallet selected.");
        const secret = await loadWalletSecret(secureStore, wallet.id, pass);
        if (!secret.mnemonic) throw new Error("This wallet has no recovery words.");
        return secret.mnemonic;
      },
      vaultKeys: () => keys,
      importedSecret: () => imported,
    }),
    [ready, locked, meta, wallet, overview, holder, activity, prices, error, keys, imported, password, pendingBackup],
  );

  return createElement(SessionContext.Provider, { value }, children);
}

export function useSession() {
  const value = useContext(SessionContext);
  if (!value) throw new Error("Session missing");
  return value;
}

export { publicFromSecret, removeWalletSecret };
