import { useEffect, useMemo, useRef, useState } from "react";
import { Animated, Image, Modal, Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View } from "react-native";
import { WebView, type WebViewMessageEvent, type WebViewNavigation } from "react-native-webview";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { COPY } from "../copy";
import { shortAddress } from "../amount";
import { bytesToBase64 } from "../chain/rpc";
import { prepareImportedDapp, prepareVaultDapp, signDappMessage, submitDappHold } from "../chain/dapp";
import {
  DAPP_CATEGORIES,
  dappForUrl,
  domainOf,
  filterDapps,
  isHttps,
  normalizeDappUrl,
  normalizeOrigin,
  originOf,
  shortPlaceTitle,
  type CuratedDapp,
  type DappFilter,
} from "../dapp/catalog";
import { grantSite, hasSiteGrant, revokeSite } from "../storage/prefs";
import { listBookmarks, listHistory, rememberVisit, toggleBookmark, type BrowserPlace } from "../storage/browser";
import { secureStore } from "../storage/secure";
import { injectedProvider } from "../dapp/inject";
import { useSession } from "../state/session";
import { colors, dockPad, radius } from "../theme";
import { ErrorText, PrimaryButton } from "../ui/primitives";
import { SignPreviewCard } from "../ui/SignPreview";
import {
  BackIcon,
  ForwardIcon,
  LockIcon,
  ReloadIcon,
  ShareIcon,
  ShieldIcon,
  StarIcon,
  StopIcon,
} from "../ui/icons";

import { AnimatedBottomSheet, FadeSlideIn, LatticeHeroBackdrop, SpringPressable } from "../ui/motion";
import type { SignPreviewJson } from "../../../extension/src/shared/solana-preview";

type Approval =
  | { kind: "connect"; origin: string; id: string; tabId: string }
  | { kind: "message"; origin: string; id: string; message: Uint8Array; tabId: string }
  | { kind: "tx"; origin: string; id: string; transactions: string[]; send: boolean; preview: SignPreviewJson | null; holdId: string; blocked?: string; tabId: string };

interface BrowserTab {
  id: string;
  url: string;
  draft: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  progress: number;
}

function DappMark({ dapp }: { dapp: CuratedDapp }) {
  const [failed, setFailed] = useState(false);
  if (!failed && dapp.icon) {
    return (
      <Image
        source={{ uri: dapp.icon }}
        style={[styles.dappMark, { backgroundColor: `${dapp.tint}22`, borderColor: `${dapp.tint}66` }]}
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <View style={[styles.dappMark, { backgroundColor: `${dapp.tint}22`, borderColor: `${dapp.tint}66` }]}>
      <Text style={[styles.dappMarkText, { color: dapp.tint }]}>{dapp.mark}</Text>
    </View>
  );
}

function newTabId(): string {
  return `tab-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

function toB64(bytes: Uint8Array): string {
  return bytesToBase64(bytes);
}

function fromUnknown(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Uint8Array) return toB64(value);
  if (Array.isArray(value)) return toB64(Uint8Array.from(value as number[]));
  if (value && typeof value === "object" && "serialize" in (value as object)) {
    const serialized = (value as { serialize: () => Uint8Array }).serialize();
    return toB64(serialized);
  }
  throw new Error("transaction is missing");
}

export function Explore({ onBrowserChange }: { onBrowserChange?: (open: boolean) => void }) {
  const session = useSession();
  const insets = useSafeAreaInsets();
  const webs = useRef<Record<string, WebView<object> | null>>({});
  const [tabs, setTabs] = useState<BrowserTab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hubOpen, setHubOpen] = useState(true);
  const [freshTab, setFreshTab] = useState(false);
  const [hubQuery, setHubQuery] = useState("");
  const [category, setCategory] = useState<DappFilter>("All");
  const [bookmarks, setBookmarks] = useState<BrowserPlace[]>([]);
  const [history, setHistory] = useState<BrowserPlace[]>([]);
  const [tabSheet, setTabSheet] = useState(false);
  const [siteSheet, setSiteSheet] = useState(false);
  const [approval, setApproval] = useState<Approval | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [urlFocused, setUrlFocused] = useState(false);
  const progressAnim = useRef(new Animated.Value(0)).current;
  const tabsRef = useRef<BrowserTab[]>([]);
  tabsRef.current = tabs;
  const address = session.wallet?.address ?? null;
  const injected = useMemo(() => injectedProvider(null), []);
  const active = tabs.find((tab) => tab.id === activeId) ?? null;
  const browsing = !!active && !hubOpen;
  const openTabs = tabs;
  const shownDapps = filterDapps(hubQuery, category);

  useEffect(() => {
    onBrowserChange?.(browsing);
    return () => onBrowserChange?.(false);
  }, [browsing, onBrowserChange]);

  useEffect(() => {
    void listBookmarks(secureStore).then(setBookmarks);
    void listHistory(secureStore).then(setHistory);
  }, []);

  useEffect(() => {
    let live = true;
    const origin = active && !hubOpen ? normalizeOrigin(active.url) : "";
    if (!origin || !session.wallet) {
      setConnected(false);
      return;
    }
    void hasSiteGrant(secureStore, origin, session.wallet.id).then((ok) => {
      if (!live) return;
      setConnected(ok);
      if (ok && active) {
        webs.current[active.id]?.injectJavaScript(
          `try{window.__aetherSetAddress&&window.__aetherSetAddress(${JSON.stringify(session.wallet!.address)})}catch(e){} true;`,
        );
      }
    });
    return () => {
      live = false;
    };
  }, [active?.url, hubOpen, session.wallet, session.sites]);

  useEffect(() => {
    Animated.timing(progressAnim, { toValue: active?.progress ?? 0, duration: 160, useNativeDriver: false }).start();
  }, [active?.progress, progressAnim]);

  const patchTab = (id: string, patch: Partial<BrowserTab>) => {
    setTabs((cur) => cur.map((tab) => (tab.id === id ? { ...tab, ...patch } : tab)));
  };

  const reply = (tabId: string, id: string, ok: boolean, value: unknown) => {
    const payload = JSON.stringify(value);
    webs.current[tabId]?.injectJavaScript(
      `window.__aetherReply(${JSON.stringify(id)}, ${ok ? "true" : "false"}, ${ok ? payload : JSON.stringify(String(value))}); true;`,
    );
  };

  const openUrl = (raw: string, title?: string) => {
    const next = normalizeDappUrl(raw) ?? (raw.startsWith("http") ? raw : null);
    if (!next) return;
    const label = shortPlaceTitle(title || dappForUrl(next)?.name || domainOf(next), next);
    setHubQuery("");
    setHubOpen(false);
    setTabs((cur) => {
      const current = cur.find((tab) => tab.id === activeId);
      if (!freshTab && current) {
        return cur.map((tab) => (tab.id === current.id ? { ...tab, url: next, draft: next, title: label, loading: true, progress: 0.08 } : tab));
      }
      const created: BrowserTab = { id: newTabId(), url: next, draft: next, title: label, canGoBack: false, canGoForward: false, loading: true, progress: 0.08 };
      setActiveId(created.id);
      return [...cur, created];
    });
    setFreshTab(false);
    void rememberVisit(secureStore, { url: next, title: label }).then(setHistory);
  };

  const openHubTab = () => {
    setFreshTab(true);
    setHubOpen(true);
    setTabSheet(false);
  };

  const closeTab = (id: string) => {
    setTabs((cur) => {
      const next = cur.filter((tab) => tab.id !== id);
      if (activeId === id) {
        const fallback = next[next.length - 1]?.id ?? null;
        setActiveId(fallback);
        if (!fallback) setHubOpen(true);
      }
      return next;
    });
  };

  const persistConnect = async (origin: string, tabId: string) => {
    if (!session.wallet) throw new Error("Unlock the wallet first.");
    const key = normalizeOrigin(origin);
    if (!key) throw new Error("This site cannot connect.");
    await grantSite(secureStore, key, session.wallet.id);
    await session.reloadPrefs();
    setConnected(true);
    webs.current[tabId]?.injectJavaScript(
      `try{window.__aetherSetAddress&&window.__aetherSetAddress(${JSON.stringify(session.wallet.address)})}catch(e){} true;`,
    );
    return key;
  };

  const onMessage = async (tabId: string, event: WebViewMessageEvent) => {
    const tab = tabsRef.current.find((row) => row.id === tabId);
    const pageUrl = tab?.url || event.nativeEvent.url || "";
    try {
      const msg = JSON.parse(event.nativeEvent.data) as { id: string; method: string; params: Record<string, unknown> };
      const origin = normalizeOrigin(pageUrl) || originOf(pageUrl);
      if (msg.method === "connect" || msg.method === "standard:connect") {
        if (session.wallet && origin && (await hasSiteGrant(secureStore, origin, session.wallet.id))) {
          await persistConnect(origin, tabId);
          reply(tabId, msg.id, true, { address: session.wallet.address });
          return;
        }
        if (!origin) {
          reply(tabId, msg.id, false, "This site cannot connect.");
          return;
        }
        setApproval({ kind: "connect", origin, id: msg.id, tabId });
        return;
      }
      if (msg.method === "disconnect" || msg.method === "standard:disconnect") {
        await revokeSite(secureStore, origin);
        await session.reloadPrefs();
        setConnected(false);
        webs.current[tabId]?.injectJavaScript("try{window.__aetherSetAddress&&window.__aetherSetAddress(null)}catch(e){} true;");
        reply(tabId, msg.id, true, true);
        return;
      }
      if (!session.wallet || !(await hasSiteGrant(secureStore, origin, session.wallet.id))) {
        reply(tabId, msg.id, false, "Connect this site first.");
        return;
      }
      if (msg.method === "signMessage") {
        const raw = msg.params.message;
        const message = Array.isArray(raw) ? Uint8Array.from(raw as number[]) : Uint8Array.from(atob(String(raw ?? "")), (ch) => ch.charCodeAt(0));
        setApproval({ kind: "message", origin, id: msg.id, message, tabId });
        return;
      }
      const send = msg.method === "signAndSendTransaction" || origin.includes("jup.ag");
      const transactions =
        msg.method === "signAllTransactions"
          ? ((msg.params.transactions as unknown[]) ?? []).map(fromUnknown)
          : [fromUnknown(msg.params.transaction)];
      let prepared;
      if (session.wallet.kind === "vault") {
        const keys = session.vaultKeys();
        if (!keys) throw new Error("Unlock the wallet first.");
        prepared = await prepareVaultDapp(keys, transactions);
      } else {
        const secret = session.importedSecret();
        if (!secret) throw new Error("Unlock the wallet first.");
        prepared = await prepareImportedDapp(secret, session.wallet.address, transactions);
      }
      setApproval({
        kind: "tx",
        origin,
        id: msg.id,
        transactions,
        send,
        preview: prepared.signPreview,
        holdId: prepared.holdId,
        blocked: prepared.blocked,
        tabId,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const approve = async () => {
    if (!approval) return;
    setBusy(true);
    setError("");
    try {
      if (approval.kind === "connect") {
        if (!session.wallet) throw new Error("Unlock the wallet first.");
        await persistConnect(approval.origin, approval.tabId);
        reply(approval.tabId, approval.id, true, { address: session.wallet.address });
      } else if (approval.kind === "message") {
        const signature = signDappMessage(session.vaultKeys(), session.importedSecret(), approval.message);
        reply(approval.tabId, approval.id, true, Array.from(signature));
      } else {
        if (approval.blocked || !approval.holdId) throw new Error(approval.blocked || "This transaction cannot be signed.");
        if (approval.send) {
          const signature = await submitDappHold(approval.holdId, session.vaultKeys(), session.wallet?.kind === "imported");
          reply(approval.tabId, approval.id, true, { signature });
        } else {
          reply(approval.tabId, approval.id, true, approval.transactions[0]);
        }
        await session.refresh();
      }
      setApproval(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const reject = () => {
    if (approval) reply(approval.tabId, approval.id, false, "Rejected");
    setApproval(null);
  };

  const submitDraft = () => {
    if (!active) return;
    const next = normalizeDappUrl(active.draft);
    if (next) openUrl(next);
  };

  const bookmarked = !!active && bookmarks.some((row) => row.url === active.url);

  const PlaceStrip = ({ label, rows }: { label: string; rows: BrowserPlace[] }) => {
    if (!rows.length) return null;
    return (
      <View style={{ marginBottom: 14 }}>
        <Text style={styles.section}>{label.toUpperCase()}</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
          {rows.map((row) => (
            <SpringPressable key={`${label}-${row.url}`} onPress={() => openUrl(row.url, row.title)} style={styles.place}>
              <Text style={styles.placeTitle} numberOfLines={1}>{shortPlaceTitle(row.title, row.url)}</Text>
              <Text style={styles.placeHost} numberOfLines={1}>{domainOf(row.url)}</Text>
            </SpringPressable>
          ))}
        </ScrollView>
      </View>
    );
  };

  return (
    <View style={[styles.wrap, { paddingBottom: browsing ? Math.max(insets.bottom, 8) : dockPad }]}>
      {browsing && active ? (
        <>
          <View style={styles.chrome}>
            <SpringPressable
              onPress={() => {
                if (active.canGoBack) webs.current[active.id]?.goBack();
                else setHubOpen(true);
              }}
              style={styles.iconBtn}
            >
              <BackIcon />
            </SpringPressable>
            <View style={styles.urlWrap}>
              {isHttps(active.url) ? <LockIcon size={14} color={colors.success} /> : null}
              <TextInput
                value={urlFocused ? active.draft : domainOf(active.url)}
                onChangeText={(text) => patchTab(active.id, { draft: text })}
                onFocus={() => {
                  setUrlFocused(true);
                  patchTab(active.id, { draft: active.url });
                }}
                onBlur={() => setUrlFocused(false)}
                onSubmitEditing={() => {
                  submitDraft();
                  setUrlFocused(false);
                }}
                autoCapitalize="none"
                autoCorrect={false}
                style={styles.url}
                placeholder={COPY.exploreSearch}
                placeholderTextColor={colors.subtle}
              />
            </View>
            <SpringPressable onPress={() => setTabSheet(true)} style={styles.tabCount}>
              <Text style={styles.tabText}>{Math.max(openTabs.length, 1)}</Text>
            </SpringPressable>
          </View>
          {connected ? (
            <SpringPressable onPress={() => setSiteSheet(true)} style={styles.connectedBar}>
              <View style={styles.connectedPill}>
                <View style={styles.dot} />
                <Text style={styles.connectedText}>
                  {COPY.connected}
                  {session.wallet ? ` · ${shortAddress(session.wallet.address)}` : ""}
                </Text>
              </View>
            </SpringPressable>
          ) : null}
          <View style={styles.progressTrack}>
            <Animated.View
              style={[
                styles.progressBar,
                {
                  width: progressAnim.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] }),
                  opacity: active.loading ? 1 : 0,
                },
              ]}
            />
          </View>
        </>
      ) : (
        <View style={styles.hubHead}>
          <LatticeHeroBackdrop height={120} />
          <View style={styles.hubTop}>
            <Text style={styles.hubTitle}>{COPY.explore}</Text>
            <SpringPressable onPress={() => setTabSheet(true)} style={styles.tabCount}>
              <Text style={styles.tabText}>{openTabs.length}</Text>
            </SpringPressable>
          </View>
          <View style={styles.search}>
            <TextInput
              value={hubQuery}
              onChangeText={setHubQuery}
              onSubmitEditing={() => {
                const next = normalizeDappUrl(hubQuery);
                if (next) openUrl(next);
              }}
              autoCapitalize="none"
              placeholder={COPY.exploreSearch}
              placeholderTextColor={colors.subtle}
              style={styles.searchInput}
            />
          </View>
        </View>
      )}

      {!browsing ? (
        <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 16 }}>
          <PlaceStrip label={COPY.favorites} rows={bookmarks} />
          <PlaceStrip label={COPY.recent} rows={history} />
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.pills}>
            {DAPP_CATEGORIES.map((item) => (
              <SpringPressable key={item} onPress={() => setCategory(item)} style={[styles.pill, category === item && styles.pillOn]}>
                <Text style={[styles.pillText, category === item && styles.pillTextOn]}>{item === "All" ? COPY.allCategory : item === "DeFi" ? COPY.defiCategory : item === "NFTs" ? COPY.nftsCategory : COPY.toolsCategory}</Text>
              </SpringPressable>
            ))}
          </ScrollView>
          <Text style={styles.section}>{COPY.curatedDapps.toUpperCase()}</Text>
          {shownDapps.map((dapp, index) => (
            <FadeSlideIn key={dapp.url} index={index}>
              <SpringPressable onPress={() => openUrl(dapp.url, dapp.name)} style={styles.dapp}>
                <DappMark dapp={dapp} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.dappName}>{dapp.name}</Text>
                  <Text style={styles.dappBlurb}>{dapp.blurb}</Text>
                </View>
                <View style={styles.tag}>
                  <Text style={styles.tagText}>{dapp.category}</Text>
                </View>
              </SpringPressable>
            </FadeSlideIn>
          ))}
        </ScrollView>
      ) : null}

      {tabs.map((tab) => (
        <View key={tab.id} style={browsing && tab.id === activeId ? styles.web : styles.webHidden}>
          <WebView<object>
            ref={(node) => {
              webs.current[tab.id] = node;
            }}
            source={{ uri: tab.url }}
            style={{ flex: 1, backgroundColor: colors.ground }}
            injectedJavaScriptBeforeContentLoaded={injected}
            injectedJavaScript={injected}
            javaScriptEnabled
            domStorageEnabled
            onMessage={(event) => void onMessage(tab.id, event)}
            onLoadProgress={(event) => patchTab(tab.id, { progress: event.nativeEvent.progress, loading: event.nativeEvent.progress < 1 })}
            onLoadStart={() => patchTab(tab.id, { loading: true, progress: 0.08 })}
            onLoadEnd={() => {
              patchTab(tab.id, { loading: false, progress: 1 });
              if (connected && address && tab.id === activeId) {
                webs.current[tab.id]?.injectJavaScript(
                  `try{window.__aetherSetAddress&&window.__aetherSetAddress(${JSON.stringify(address)})}catch(e){} true;`,
                );
              }
            }}
            onNavigationStateChange={(nav: WebViewNavigation) => {
              if (!nav.url) return;
              const title = shortPlaceTitle(nav.title || dappForUrl(nav.url)?.name || domainOf(nav.url), nav.url);
              patchTab(tab.id, {
                url: nav.url,
                draft: nav.url,
                title,
                canGoBack: !!nav.canGoBack,
                canGoForward: !!nav.canGoForward,
              });
              void rememberVisit(secureStore, { url: nav.url, title }).then(setHistory);
            }}
            setSupportMultipleWindows={false}
          />
        </View>
      ))}

      {browsing && active ? (
        <View style={styles.toolbar}>
          <SpringPressable
            onPress={() => {
              if (active.canGoBack) webs.current[active.id]?.goBack();
              else setHubOpen(true);
            }}
            style={styles.tool}
          >
            <BackIcon />
          </SpringPressable>
          <SpringPressable onPress={() => active.canGoForward && webs.current[active.id]?.goForward()} style={[styles.tool, !active.canGoForward && styles.toolOff]}>
            <ForwardIcon color={active.canGoForward ? colors.text : colors.subtle} />
          </SpringPressable>
          <SpringPressable
            onPress={() => {
              if (active.loading) webs.current[active.id]?.stopLoading();
              else webs.current[active.id]?.reload();
            }}
            style={styles.tool}
          >
            {active.loading ? <StopIcon /> : <ReloadIcon />}
          </SpringPressable>
          <SpringPressable
            onPress={async () => {
              const next = await toggleBookmark(secureStore, { url: active.url, title: active.title });
              setBookmarks(next);
            }}
            style={styles.tool}
          >
            <StarIcon filled={bookmarked} color={bookmarked ? colors.amethystSoft : colors.text} />
          </SpringPressable>
          <SpringPressable onPress={() => setTabSheet(true)} style={styles.tabCount}>
            <Text style={styles.tabText}>{Math.max(openTabs.length, 1)}</Text>
          </SpringPressable>
          <SpringPressable onPress={() => Share.share({ message: active.url, title: active.title })} style={styles.tool}>
            <ShareIcon />
          </SpringPressable>
        </View>
      ) : null}

      <ErrorText>{error}</ErrorText>

      <AnimatedBottomSheet visible={tabSheet} onClose={() => setTabSheet(false)}>
        <Text style={styles.sheetTitle}>Tabs</Text>
        <ScrollView style={{ maxHeight: 360 }}>
          {openTabs.length === 0 ? <Text style={styles.emptyTabs}>No open dApps yet.</Text> : null}
          {openTabs.map((tab) => (
            <SpringPressable
              key={tab.id}
              onPress={() => {
                setActiveId(tab.id);
                setHubOpen(false);
                setFreshTab(false);
                setTabSheet(false);
              }}
              style={[styles.tabCard, tab.id === activeId && !hubOpen && styles.tabCardOn]}
            >
              <View style={{ flex: 1 }}>
                <Text style={styles.dappName}>{tab.title}</Text>
                <Text style={styles.placeHost}>{domainOf(tab.url)}</Text>
              </View>
              <Pressable onPress={() => closeTab(tab.id)} style={styles.closeTab}>
                <Text style={styles.closeTabText}>×</Text>
              </Pressable>
            </SpringPressable>
          ))}
        </ScrollView>
        <View style={styles.tabActions}>
          <SpringPressable onPress={openHubTab} style={styles.footerBtn}>
            <Text style={styles.footerText}>+ {COPY.newTab}</Text>
          </SpringPressable>
          <SpringPressable
            onPress={() => {
              setTabs([]);
              setActiveId(null);
              setHubOpen(true);
              setFreshTab(false);
              setTabSheet(false);
            }}
            style={[styles.footerBtn, styles.footerGhost]}
          >
            <Text style={styles.footerGhostText}>{COPY.closeAll}</Text>
          </SpringPressable>
        </View>
      </AnimatedBottomSheet>

      <AnimatedBottomSheet visible={siteSheet} onClose={() => setSiteSheet(false)}>
        <Text style={styles.sheetTitle}>{COPY.connected}</Text>
        <Text style={styles.placeHost}>{active ? normalizeOrigin(active.url) : ""}</Text>
        <View style={styles.siteCard}>
          <Text style={styles.dappName}>{session.wallet?.name}</Text>
          <Text style={styles.walletAddr}>{session.wallet ? shortAddress(session.wallet.address) : ""}</Text>
          <View style={styles.badge}>
            <ShieldIcon size={14} color={colors.amethystSoft} />
            <Text style={styles.badgeText}>{session.wallet?.kind === "vault" ? COPY.hybridPqVault : COPY.schemeImported}</Text>
          </View>
        </View>
        <PrimaryButton
          label={COPY.disconnect}
          onPress={async () => {
            if (!active) return;
            const origin = normalizeOrigin(active.url);
            await revokeSite(secureStore, origin);
            await session.reloadPrefs();
            setConnected(false);
            webs.current[active.id]?.injectJavaScript("try{window.__aetherSetAddress&&window.__aetherSetAddress(null);window.solana&&window.solana.disconnect&&window.solana.disconnect()}catch(e){} true;");
            setSiteSheet(false);
          }}
        />
      </AnimatedBottomSheet>

      <Modal visible={!!approval} animationType="slide" transparent onRequestClose={reject}>
        <View style={styles.scrim}>
          <View style={styles.sheet}>
            {approval?.kind === "connect" ? (
              <>
                <Text style={styles.title}>{COPY.connectSite}</Text>
                <Text style={styles.lede}>{session.wallet?.kind === "vault" ? COPY.connectVault : COPY.connectImported}</Text>
                <Text style={styles.origin}>{approval.origin}</Text>
              </>
            ) : null}
            {approval?.kind === "message" ? (
              <>
                <Text style={styles.title}>Sign message</Text>
                <Text style={styles.lede}>{COPY.signMessage}</Text>
              </>
            ) : null}
            {approval?.kind === "tx" ? (
              <>
                <Text style={styles.title}>Approve transaction</Text>
                {approval.blocked ? <Text style={styles.lede}>{approval.blocked}</Text> : <SignPreviewCard preview={approval.preview} loading={!approval.preview} />}
              </>
            ) : null}
            <ErrorText>{error}</ErrorText>
            <PrimaryButton label={busy ? "Working…" : COPY.confirm} disabled={busy || (approval?.kind === "tx" && !!approval.blocked)} onPress={approve} />
            <Pressable onPress={reject}><Text style={styles.reject}>{COPY.reject}</Text></Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.ground },
  hubHead: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8, overflow: "hidden" },
  hubTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 12 },
  hubTitle: { color: colors.text, fontSize: 22, fontWeight: "700" },
  search: { backgroundColor: colors.glass, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, paddingHorizontal: 12, height: 46, justifyContent: "center" },
  searchInput: { color: colors.text, fontSize: 15 },
  chrome: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: colors.surface,
  },
  iconBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.raised, alignItems: "center", justifyContent: "center" },
  urlWrap: { flex: 1, height: 36, borderRadius: radius.md, backgroundColor: colors.raised, paddingHorizontal: 10, flexDirection: "row", alignItems: "center", gap: 6 },
  url: { flex: 1, color: colors.text, paddingVertical: 0 },
  tabCount: { minWidth: 28, height: 28, borderRadius: 8, borderWidth: 1, borderColor: colors.violetLine, backgroundColor: colors.violetSoft, alignItems: "center", justifyContent: "center", paddingHorizontal: 6 },
  tabText: { color: colors.text, fontWeight: "700", fontSize: 12 },
  progressTrack: { height: 2, backgroundColor: "rgba(139,124,255,0.12)" },
  progressBar: { height: 2, backgroundColor: colors.amethyst },
  web: { flex: 1 },
  webHidden: { height: 0, overflow: "hidden" },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    backgroundColor: colors.surface,
  },
  tool: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  toolOff: { opacity: 0.4 },
  connectedBar: { paddingHorizontal: 12, paddingBottom: 8, backgroundColor: colors.surface },
  connectedPill: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: 6, backgroundColor: colors.successSoft, borderRadius: radius.pill, paddingHorizontal: 10, height: 30, borderWidth: 1, borderColor: "rgba(134,232,189,0.45)" },
  connectedText: { color: colors.success, fontSize: 11, fontWeight: "700" },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.success },
  section: { color: colors.subtle, fontSize: 11, letterSpacing: 1.1, fontWeight: "700", marginBottom: 8, marginTop: 4 },
  pills: { gap: 8, paddingBottom: 12 },
  pill: { height: 34, paddingHorizontal: 14, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.lineStrong, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  pillOn: { backgroundColor: colors.violetSoft, borderColor: colors.violetLine },
  pillText: { color: colors.muted, fontWeight: "700", fontSize: 12 },
  pillTextOn: { color: colors.focus },
  dapp: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 12,
    marginBottom: 8,
    backgroundColor: colors.glass,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
  },
  dappMark: { width: 42, height: 42, borderRadius: 14, alignItems: "center", justifyContent: "center", borderWidth: 1 },
  dappMarkText: { fontWeight: "800", fontSize: 13 },
  dappName: { color: colors.text, fontWeight: "700" },
  dappBlurb: { color: colors.muted, fontSize: 12, marginTop: 2 },
  tag: { borderRadius: radius.pill, backgroundColor: colors.violetSoft, paddingHorizontal: 8, paddingVertical: 4, borderWidth: 1, borderColor: colors.violetLine },
  tagText: { color: colors.focus, fontSize: 11, fontWeight: "700" },
  place: { width: 132, backgroundColor: colors.glass, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, padding: 10 },
  placeTitle: { color: colors.text, fontWeight: "700", fontSize: 13 },
  placeHost: { color: colors.muted, fontSize: 11, marginTop: 3 },
  sheetTitle: { color: colors.text, fontSize: 18, fontWeight: "700", marginBottom: 10 },
  emptyTabs: { color: colors.muted, marginBottom: 12 },
  tabCard: { flexDirection: "row", alignItems: "center", gap: 10, padding: 12, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.glass, marginBottom: 8 },
  tabCardOn: { borderColor: colors.violetLine, backgroundColor: colors.violetSoft },
  closeTab: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: colors.raised },
  closeTabText: { color: colors.text, fontSize: 18, lineHeight: 20 },
  tabActions: { gap: 8, marginTop: 8 },
  footerBtn: { height: 46, borderRadius: radius.md, backgroundColor: colors.primaryBg, alignItems: "center", justifyContent: "center" },
  footerText: { color: colors.primaryText, fontWeight: "700" },
  footerGhost: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.lineStrong },
  footerGhostText: { color: colors.text, fontWeight: "700" },
  siteCard: { backgroundColor: colors.glass, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, padding: 12, marginVertical: 12 },
  walletAddr: { color: colors.muted, fontFamily: "monospace", marginTop: 4 },
  badge: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 8 },
  badgeText: { color: colors.focus, fontWeight: "700", fontSize: 12 },
  scrim: { flex: 1, backgroundColor: colors.trayScrim, justifyContent: "flex-end" },
  sheet: { backgroundColor: colors.surface, padding: 18, borderTopLeftRadius: 16, borderTopRightRadius: 16 },
  title: { color: colors.text, fontSize: 18, fontWeight: "700", marginBottom: 8 },
  lede: { color: colors.muted, fontSize: 13, lineHeight: 18, marginBottom: 8 },
  origin: { color: colors.focus, marginBottom: 12 },
  reject: { color: colors.focus, textAlign: "center", marginTop: 12, fontWeight: "700" },
});
