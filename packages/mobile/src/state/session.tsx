import { createContext, createElement, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { COPY } from "../copy";
import { AppState } from "react-native";
import { keyFromMnemonic, keyFromPrivate, publicFromSecret } from "../../../extension/src/shared/solana-import";
import { b58encode } from "../../../extension/src/shared/solana-vault";
import { importedOverview, marketQuotes, vaultOverview, type Overview } from "../chain/overview";
import { closeEngine, openEngine } from "../chain/engine";
import { coinsUsd, networkOf, type Network, type NetworkState, type SideNetwork } from "../chain/networks";
import { SIDE, forgetSide, readSide, sideActivity, sideAddress } from "../chain/side";
import type { TokenRow } from "../chain/tokens";
import { USDT_MINT, USDC_MINT } from "../../../extension/src/shared/solana-swap";
import { AETHER_MINT } from "../../../relayer/src/tiers";
import { fetchHolderStatus, buildHolderProof, type HolderView } from "../chain/holder";
import { loadActivity, mergeActivity, type ActivityItem } from "../chain/activity";
import { logosFor } from "../chain/token-meta";
import { setCluster, setRelayerUrl, type Cluster } from "../chain/config";
import { seedFromMnemonic, vaultKeysFromSeed, wipeKeys, type VaultKeys } from "../crypto/keys";
import { starknetAddressFromMnemonic } from "../chain/starknet-account";
import { newMnemonic, normalizeMnemonic } from "../crypto/keys";
import { clampAutoLock } from "../lock";
import { dropAllHolds } from "../chain/hold";
import { clearBiometricPassword, readBiometricPassword, saveBiometricPassword, secureStore } from "../storage/secure";
import {
  listAddressBook,
  listCustomTokens,
  listRecents,
  listSites,
  rememberRecent,
  type AddressBookEntry,
  type ConnectedSite,
  type CustomToken,
  type RecentRecipient,
} from "../storage/prefs";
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
import { eraseEverything } from "../storage/erase";

interface SessionValue {
  ready: boolean;
  locked: boolean;
  idleLocked: boolean;
  meta: WalletMeta;
  wallet: WalletRecord | null;
  /** Same Starknet address the extension derives from these words. Null when this wallet has no words. */
  starknetAddress: string | null;
  overview: Overview | null;
  holder: HolderView | null;
  /** The networks this wallet lives on. One made from a single imported Solana key has only Solana. */
  networks: Network[];
  sides: Record<SideNetwork, NetworkState>;
  /** Every coin on every network that has answered. */
  coins: TokenRow[];
  /** What one network's coins are worth. Null while it is not known. */
  usdOf: (network: Network) => number | null;
  /** All networks together. null until the first read finishes. */
  activity: ActivityItem[] | null;
  prices: Record<string, number>;
  /** Prices have been asked for at least once. Until then an unknown value is still loading, not missing. */
  quoted: boolean;
  changes: Record<string, number>;
  logos: Record<string, string>;
  usd: number | null;
  error: string;
  pendingBackup: string | null;
  recents: RecentRecipient[];
  book: AddressBookEntry[];
  customTokens: CustomToken[];
  sites: ConnectedSite[];
  confirmBackup: () => void;
  unlock: (password: string) => Promise<void>;
  unlockBiometric: () => Promise<void>;
  lock: (idle?: boolean) => void;
  createWallet: (password: string, name?: string) => Promise<string>;
  importWallet: (password: string, input: string, name?: string, derivation?: "phantom" | "solflare", index?: number) => Promise<void>;
  addWallet: (password: string) => Promise<string>;
  selectWallet: (id: string) => Promise<void>;
  renameWallet: (id: string, name: string) => Promise<void>;
  removeWallet: (id: string, password: string) => Promise<void>;
  /** Forgot the password: remove every wallet and all app data from this phone. */
  eraseAll: () => Promise<void>;
  refresh: () => Promise<void>;
  setHideBalance: (hide: boolean) => Promise<void>;
  setHideSpamTokens: (hide: boolean) => Promise<void>;
  setMldsaHybridVaults: (on: boolean) => Promise<void>;
  setAutoLockMinutes: (minutes: number) => Promise<void>;
  setBiometric: (on: boolean, password: string) => Promise<void>;
  changeCluster: (cluster: Cluster) => Promise<void>;
  changeRelayer: (url: string) => Promise<void>;
  revealWords: (password: string) => Promise<string>;
  revealPrivateKey: (password: string) => Promise<string>;
  rememberSend: (address: string) => Promise<void>;
  reloadPrefs: () => Promise<void>;
  vaultKeys: () => VaultKeys | null;
  importedSecret: () => Uint8Array | null;
  touch: () => void;
  walletMnemonic: () => Promise<string>;
  mnemonicFor: (id: string) => Promise<string>;
  updateVaultRecord: (patch: Partial<WalletRecord>) => Promise<void>;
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

function secretToBase58(bytes: Uint8Array): string {
  return b58encode(bytes);
}

const NO_SIDES = Object.fromEntries(SIDE.map((id) => [id, { address: "", coins: null, error: false }])) as unknown as Record<SideNetwork, NetworkState>;

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [locked, setLocked] = useState(true);
  const [idleLocked, setIdleLocked] = useState(false);
  const [password, setPassword] = useState("");
  const [meta, setMeta] = useState<WalletMeta>({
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
  const [overview, setOverview] = useState<Overview | null>(null);
  const [holder, setHolder] = useState<HolderView | null>(null);
  const [solActivity, setActivity] = useState<ActivityItem[] | null>(null);
  const [sideRows, setSideRows] = useState<Partial<Record<SideNetwork, ActivityItem[]>>>({});
  const [sides, setSides] = useState(NO_SIDES);
  const [prices, setPrices] = useState<Record<string, number>>({});
  const [quoted, setQuoted] = useState(false);
  const [changes, setChanges] = useState<Record<string, number>>({});
  const [logos, setLogos] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [pendingBackup, setPendingBackup] = useState<string | null>(null);
  const [keys, setKeys] = useState<VaultKeys | null>(null);
  const [imported, setImported] = useState<Uint8Array | null>(null);
  const [starknetAddress, setStarknetAddress] = useState<string | null>(null);
  const [recents, setRecents] = useState<RecentRecipient[]>([]);
  const [book, setBook] = useState<AddressBookEntry[]>([]);
  const [customTokens, setCustomTokens] = useState<CustomToken[]>([]);
  const [sites, setSites] = useState<ConnectedSite[]>([]);
  const liveSession = useRef(false);
  const lastTouch = useRef(Date.now());
  const metaRef = useRef(meta);
  metaRef.current = meta;

  const wallet = meta.wallets.find((row) => row.id === meta.selectedId) ?? meta.wallets[0] ?? null;
  /** Which wallet on which network the screen shows. A slow read for another one must never land here. */
  const scope = `${wallet?.id ?? ""}:${meta.cluster}`;
  const shown = useRef(scope);
  shown.current = scope;
  const reads = useRef(0);
  // The other networks come from the wallet's words, and only their real networks are offered.
  const wide = wallet?.kind === "vault" && meta.cluster === "mainnet-beta";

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
      const seed = seedFromMnemonic(secret.mnemonic);
      const scheme = record.scheme === "mldsa" ? "mldsa" : "falcon";
      const next = vaultKeysFromSeed(seed, record.identityIndex, record.signingIndex, scheme);
      void openEngine({ walletId: record.id, name: record.name, index: record.identityIndex, seed }).catch(() => undefined);
      seed.fill(0);
      adoptVault(next);
      setStarknetAddress(starknetAddressFromMnemonic(secret.mnemonic, 0));
      return next.address;
    }
    closeEngine();
    if (!secret.importedSecret) throw new Error("This imported wallet is missing its key.");
    adoptImported(b64ToSecret(secret.importedSecret));
    setStarknetAddress(secret.mnemonic ? starknetAddressFromMnemonic(secret.mnemonic, 0) : null);
    return record.address;
  };

  const reloadPrefs = async () => {
    if (!wallet) return;
    const id = wallet.id;
    const [nextRecents, nextBook, nextTokens, nextSites] = await Promise.all([
      listRecents(secureStore, id),
      listAddressBook(secureStore, id),
      listCustomTokens(secureStore, id),
      listSites(secureStore),
    ]);
    if (shown.current !== scope) return;
    setRecents(nextRecents);
    setBook(nextBook);
    setCustomTokens(nextTokens);
    setSites(nextSites);
  };

  /** Resolves once balances and prices are on screen. History and the holder tier follow on their own. */
  const refresh = async () => {
    if (!wallet || locked) return;
    const read = ++reads.current;
    const current = () => shown.current === scope && reads.current === read;
    setError("");
    void loadActivity(wallet.address)
      .then((rows) => { if (current()) setActivity(rows); })
      .catch(() => { if (current()) setActivity((rows) => rows ?? []); });
    void reloadPrefs().catch(() => undefined);
    if (keys && keys.address === wallet.address) void readHolder(keys, current);
    const beside = wide ? Promise.all(SIDE.map((network) => readBeside(network, wallet.id, current))) : Promise.resolve();
    try {
      const [next, extras] = await Promise.all([
        wallet.kind === "vault" ? vaultOverview(wallet.address) : importedOverview(wallet.address),
        listCustomTokens(secureStore, wallet.id).then((rows) => rows.filter((row) => networkOf(row.mint) === "solana")),
      ]);
      if (!current()) return;
      // A failed read comes back as zero with an error on it. Treat it as unknown: zero would say the money is gone,
      // and a vault that merely could not be read would look like one that was never set up.
      if (next.error) throw new Error(next.error);
      for (const token of extras) {
        if (!next.tokens.some((row) => row.mint === token.mint)) {
          next.tokens.push({ mint: token.mint, amount: "0", decimals: token.decimals, symbol: token.symbol, name: token.name });
        }
      }
      setOverview(next);
      const mints = [
        "So11111111111111111111111111111111111111112",
        USDC_MINT,
        USDT_MINT,
        AETHER_MINT,
        ...next.tokens.map((token) => (token.mint === "SOL" ? "So11111111111111111111111111111111111111112" : token.mint)),
      ];
      void logosFor(next.tokens.map((token) => token.mint)).then((rows) => { if (current()) setLogos((cur) => ({ ...cur, ...rows })); }).catch(() => undefined);
      const quotes = await marketQuotes(mints);
      if (!current()) return;
      // A failed quote comes back empty. Keep the last prices rather than showing the wallet as worth nothing.
      if (Object.keys(quotes.prices).length) {
        setPrices((cur) => ({ ...cur, ...quotes.prices }));
        setChanges((cur) => ({ ...cur, ...quotes.changes }));
      }
    } catch {
      if (current()) setError(COPY.offline);
    } finally {
      if (current()) setQuoted(true);
    }
    await beside;
  };

  /** One other network. It never holds up Solana, and a failed read keeps the last coins on screen. */
  const readBeside = async (network: SideNetwork, id: string, current: () => boolean) => {
    const put = (patch: Partial<NetworkState>) => { if (current()) setSides((cur) => ({ ...cur, [network]: { ...cur[network], ...patch } })); };
    void sideActivity(network, id)
      .then((rows) => { if (current()) setSideRows((cur) => ({ ...cur, [network]: rows })); })
      .catch(() => undefined);
    try {
      // The address comes from the keys alone, so Receive works before the network has answered.
      put({ address: await sideAddress(network, id) });
      const added = (await listCustomTokens(secureStore, id)).filter((row) => networkOf(row.mint) === network);
      const next = await readSide(network, id, added);
      if (!current()) return;
      setPrices((cur) => ({ ...cur, ...next.prices }));
      setChanges((cur) => ({ ...cur, ...next.changes }));
      setLogos((cur) => ({ ...cur, ...next.logos }));
      put({ address: next.address, coins: next.coins, stage: next.stage, error: false });
    } catch {
      put({ error: true });
    }
  };

  const readHolder = async (owner: VaultKeys, current: () => boolean) => {
    try {
      const next = await fetchHolderStatus(buildHolderProof(owner));
      if (current()) setHolder(next);
    } catch {
      if (current()) setHolder(null);
    }
  };

  useEffect(() => {
    setOverview(null);
    setActivity(null);
    setSideRows({});
    setSides(NO_SIDES);
    setHolder(null);
    setError("");
    if (!locked && wallet) void refresh();
  }, [locked, scope]);

  const lock = (idle = false) => {
    if (keys) wipeKeys(keys);
    imported?.fill(0);
    dropAllHolds();
    closeEngine();
    setKeys(null);
    setImported(null);
    setStarknetAddress(null);
    setPassword("");
    setLocked(true);
    setIdleLocked(idle);
    liveSession.current = false;
  };

  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") lastTouch.current = Date.now();
    });
    const timer = setInterval(() => {
      if (locked || !liveSession.current) return;
      const minutes = clampAutoLock(metaRef.current.autoLockMinutes);
      if (Date.now() - lastTouch.current >= minutes * 60_000) lock(true);
    }, 15_000);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, [locked, keys, imported]);

  const createVaultWallet = async (pass: string, name?: string) => {
    await yieldToUi();
    const words = newMnemonic();
    const seed = seedFromMnemonic(words);
    const derived = vaultKeysFromSeed(seed, 0);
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
    void openEngine({ walletId: id, name: record.name, index: 0, seed }).catch(() => undefined);
    seed.fill(0);
    liveSession.current = true;
    lastTouch.current = Date.now();
    adoptVault(derived);
    setStarknetAddress(starknetAddressFromMnemonic(words, 0));
    setPassword(pass);
    setPendingBackup(words);
    setLocked(false);
    setIdleLocked(false);
    setError("");
    return words;
  };

  const networks = useMemo<Network[]>(() => (wide ? ["solana", ...SIDE] : ["solana"]), [wide]);
  const coins = useMemo(() => [...(overview?.tokens ?? []), ...(wide ? SIDE.flatMap((id) => sides[id].coins ?? []) : [])], [overview, sides, wide]);
  // Every history that has answered. Nothing yet is not the same as nothing ever: null until one has.
  const activity = useMemo(() => {
    const beside = wide ? SIDE.map((id) => sideRows[id] ?? null) : [];
    return solActivity || beside.some((rows) => rows?.length) ? mergeActivity(solActivity, ...beside) : null;
  }, [solActivity, sideRows, wide]);
  const usdOf = (network: Network): number | null => {
    if (network !== "solana") return sides[network].coins ? coinsUsd(sides[network].coins!, prices) : null;
    // A test network's coins are worth nothing, whatever the real ones cost.
    return overview && meta.cluster === "mainnet-beta" ? coinsUsd(overview.tokens, prices) : null;
  };
  const known = networks.map(usdOf).filter((value) => value != null);
  const usd = known.length ? known.reduce((sum, value) => sum + value, 0) : null;

  const value = useMemo<SessionValue>(
    () => ({
      ready,
      locked,
      idleLocked,
      meta,
      wallet,
      starknetAddress,
      overview,
      holder,
      activity,
      prices,
      quoted,
      changes,
      logos,
      networks,
      sides,
      coins,
      usdOf,
      usd,
      error,
      pendingBackup,
      recents,
      book,
      customTokens,
      sites,
      confirmBackup: () => setPendingBackup(null),
      unlock: async (pass) => {
        if (!wallet) throw new Error("Create or import a wallet first.");
        setError("");
        try {
          await yieldToUi();
          await materialize(wallet, pass);
          liveSession.current = true;
          lastTouch.current = Date.now();
          setPassword(pass);
          setLocked(false);
          setIdleLocked(false);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          setError(message);
          throw err instanceof Error ? err : new Error(message);
        }
      },
      unlockBiometric: async () => {
        const pass = await readBiometricPassword();
        if (!pass) throw new Error("Biometric unlock is not available. Use the password.");
        if (!wallet) throw new Error("Create or import a wallet first.");
        await materialize(wallet, pass);
        liveSession.current = true;
        lastTouch.current = Date.now();
        setPassword(pass);
        setLocked(false);
        setIdleLocked(false);
      },
      lock,
      createWallet: async (pass, name) => createVaultWallet(pass, name),
      importWallet: async (pass, input, name, derivation = "phantom", index = 0) => {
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
          const pair = keyFromMnemonic(words, index, derivation);
          record = {
            id,
            name: name || `Imported ${meta.wallets.length + 1}`,
            kind: "imported",
            address: b58encode(pair.publicKey),
            identityIndex: index,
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
        lastTouch.current = Date.now();
        closeEngine();
        adoptImported(raw);
        setStarknetAddress(secret.mnemonic ? starknetAddressFromMnemonic(secret.mnemonic, 0) : null);
        setPassword(pass);
        setLocked(false);
        setIdleLocked(false);
        setError("");
      },
      addWallet: async (pass) => {
        if (pass !== password) throw new Error("That password does not unlock this wallet.");
        return createVaultWallet(pass);
      },
      selectWallet: async (id) => {
        const record = meta.wallets.find((row) => row.id === id);
        if (!record) return;
        // Keys first: the wallet on screen and the keys that sign for it change together.
        if (!locked && password) {
          await yieldToUi();
          await materialize(record, password);
        }
        await persist({ ...meta, selectedId: id });
      },
      renameWallet: async (id, name) => {
        const label = name.trim().slice(0, 40);
        if (!label) throw new Error("Enter a name.");
        await persist({
          ...meta,
          wallets: meta.wallets.map((row) => (row.id === id ? { ...row, name: label } : row)),
        });
      },
      removeWallet: async (id, pass) => {
        await loadWalletSecret(secureStore, id, pass);
        await removeWalletSecret(secureStore, id);
        await forgetSide(id).catch(() => undefined);
        const wallets = meta.wallets.filter((row) => row.id !== id);
        await persist({ ...meta, wallets, selectedId: wallets[0]?.id ?? null });
        if (!wallets.length) {
          lock();
          await clearBiometricPassword();
        } else if (wallet?.id === id && password) {
          await materialize(wallets[0]!, password);
        }
      },
      eraseAll: async () => {
        const ids = meta.wallets.map((row) => row.id);
        await Promise.all(ids.map((id) => forgetSide(id).catch(() => undefined)));
        await eraseEverything(secureStore, ids);
        lock();
        setPendingBackup(null);
        setRecents([]);
        setBook([]);
        setCustomTokens([]);
        setSites([]);
        setMeta(await readMeta(secureStore));
      },
      refresh,
      setHideBalance: async (hide) => persist({ ...meta, hideBalance: hide }),
      setHideSpamTokens: async (hide) => persist({ ...meta, hideSpamTokens: hide }),
      setMldsaHybridVaults: async (on) => persist({ ...meta, mldsaHybridVaults: on === true }),
      setAutoLockMinutes: async (minutes) => persist({ ...meta, autoLockMinutes: clampAutoLock(minutes) }),
      setBiometric: async (on, pass) => {
        if (pass !== password) throw new Error("That password does not unlock this wallet.");
        if (on) await saveBiometricPassword(pass);
        else await clearBiometricPassword();
        await persist({ ...meta, biometric: on });
      },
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
      revealPrivateKey: async (pass) => {
        if (!wallet) throw new Error("No wallet selected.");
        const secret = await loadWalletSecret(secureStore, wallet.id, pass);
        if (secret.importedSecret) return secretToBase58(b64ToSecret(secret.importedSecret));
        if (!secret.mnemonic) throw new Error("This wallet has no private key to show.");
        const keysNow = vaultKeysFromSeed(seedFromMnemonic(secret.mnemonic), wallet.identityIndex, wallet.signingIndex);
        const full = new Uint8Array(64);
        full.set(keysNow.edSecret);
        full.set(keysNow.edPublic, 32);
        const out = secretToBase58(full);
        full.fill(0);
        wipeKeys(keysNow);
        return out;
      },
      rememberSend: async (address) => {
        if (!wallet) return;
        await rememberRecent(secureStore, wallet.id, address);
        await reloadPrefs();
      },
      reloadPrefs,
      vaultKeys: () => keys,
      importedSecret: () => imported,
      touch: () => {
        lastTouch.current = Date.now();
      },
      walletMnemonic: async () => {
        if (!wallet) throw new Error("No wallet selected.");
        if (!password) throw new Error("Unlock the wallet first.");
        const secret = await loadWalletSecret(secureStore, wallet.id, password);
        if (!secret.mnemonic) throw new Error("This wallet has no recovery words.");
        return secret.mnemonic;
      },
      mnemonicFor: async (id) => {
        if (!password) throw new Error("Unlock the wallet first.");
        const secret = await loadWalletSecret(secureStore, id, password);
        if (!secret.mnemonic) throw new Error("This wallet has no recovery words.");
        return secret.mnemonic;
      },
      updateVaultRecord: async (patch) => {
        if (!wallet) return;
        let next = { ...wallet, ...patch };
        if (password && wallet.kind === "vault") {
          const address = await materialize(next, password);
          next = { ...next, address };
        }
        await persist({
          ...meta,
          wallets: meta.wallets.map((row) => (row.id === wallet.id ? next : row)),
        });
      },
    }),
    [ready, locked, idleLocked, meta, wallet, starknetAddress, overview, holder, activity, networks, sides, coins, usd, prices, quoted, changes, logos, error, keys, imported, password, pendingBackup, recents, book, customTokens, sites],
  );

  return createElement(SessionContext.Provider, { value }, children);
}

export function useSession() {
  const value = useContext(SessionContext);
  if (!value) throw new Error("Session missing");
  return value;
}

export { publicFromSecret, removeWalletSecret };
