import { useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, Share, TextInput, View } from "react-native";
import { WebView, type WebViewMessageEvent, type WebViewNavigation } from "react-native-webview";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Animated, { FadeIn, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import type { SignPreviewJson } from "../../../extension/src/shared/solana-preview";
import { shortAddress } from "../amount";
import { prepareImportedDapp, prepareVaultDapp, signDappMessage, submitDappHold } from "../chain/dapp";
import { bytesToBase64 } from "../chain/rpc";
import { COPY } from "../copy";
import { DAPP_CATEGORIES, browserMayLoad, dappForUrl, domainOf, filterDapps, isHttps, normalizeDappUrl, normalizeOrigin, originOf, shortPlaceTitle, type CuratedDapp, type DappFilter } from "../dapp/catalog";
import { injectedProvider } from "../dapp/inject";
import { useSession } from "../state/session";
import { listBookmarks, listHistory, rememberVisit, toggleBookmark, type BrowserPlace } from "../storage/browser";
import { grantSite, hasSiteGrant, revokeSite } from "../storage/prefs";
import { secureStore } from "../storage/secure";
import { colors, dockPad, gutter, radius, type } from "../theme";
import { Art, Bead } from "../ui/glass";
import { haptic } from "../ui/haptics";
import { Icon } from "../ui/icons";
import { Press, Rise, moves } from "../ui/motion";
import { Sheet, SheetScroll, useBack } from "../ui/overlay";
import { Pager } from "../ui/Pager";
import { Button, Chip, Field, Notice, Row } from "../ui/primitives";
import { CareAck, SignPreviewCard } from "../ui/SignPreview";
import { SiteMark } from "../ui/SiteMark";
import { SlideToSign } from "../ui/SlideToSign";
import { T } from "../ui/text";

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

function DappList({ rows, onOpen }: { rows: CuratedDapp[]; onOpen: (url: string, title?: string) => void }) {
  return rows.map((dapp, i) => (
    <Rise key={dapp.url} index={i + 1}>
      <Row title={dapp.name} sub={dapp.blurb} lead={<SiteMark url={dapp.url} name={dapp.name} size={50} />} last={i === rows.length - 1} onPress={() => onOpen(dapp.url, dapp.name)} />
    </Rise>
  ));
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

export function Explore({ visible, request, onBrowserChange }: { visible: boolean; request?: { url: string; title?: string; n: number }; onBrowserChange?: (open: boolean) => void }) {
  const session = useSession();
  const insets = useSafeAreaInsets();
  const webs = useRef<Record<string, WebView<object> | null>>({});
  const [tabs, setTabs] = useState<BrowserTab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hubOpen, setHubOpen] = useState(true);
  const [freshTab, setFreshTab] = useState(false);
  const [hubQuery, setHubQuery] = useState("");
  const [category, setCategory] = useState<DappFilter>("All");
  const at = useSharedValue(0);
  const [bookmarks, setBookmarks] = useState<BrowserPlace[]>([]);
  const [history, setHistory] = useState<BrowserPlace[]>([]);
  const [tabSheet, setTabSheet] = useState(false);
  const [siteSheet, setSiteSheet] = useState(false);
  const [approval, setApproval] = useState<Approval | null>(null);
  const [signAck, setSignAck] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [urlFocused, setUrlFocused] = useState(false);
  const progress = useSharedValue(0);
  const loadBar = useAnimatedStyle(() => ({ width: `${progress.value * 100}%` }));
  const tabsRef = useRef<BrowserTab[]>([]);
  tabsRef.current = tabs;
  const address = session.wallet?.address ?? null;
  const injected = useMemo(() => injectedProvider(null), []);
  const active = tabs.find((tab) => tab.id === activeId) ?? null;
  const browsing = !!active && !hubOpen;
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
    progress.value = withTiming(active?.progress ?? 0, { duration: 180 });
  }, [active?.progress, progress]);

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
    const next = normalizeDappUrl(raw);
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
    let asked = "";
    try {
      const msg = JSON.parse(event.nativeEvent.data) as { id: string; method: string; params: Record<string, unknown> };
      asked = msg.id;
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
      setSignAck(false);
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
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      // Answer the page too, or it waits on this request for ever.
      if (asked) reply(tabId, asked, false, message);
    }
  };

  const approve = async () => {
    if (!approval) return;
    if (approval.kind === "tx" && approval.preview?.needsAck && !signAck) {
      setError("Confirm you have read the warning before approving.");
      return;
    }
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
      setSignAck(false);
      setApproval(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const reject = () => {
    if (approval) reply(approval.tabId, approval.id, false, "Rejected");
    setSignAck(false);
    setApproval(null);
    setError("");
  };

  const submitDraft = () => {
    if (!active) return;
    const next = normalizeDappUrl(active.draft);
    if (next) openUrl(next);
  };

  const bookmarked = !!active && bookmarks.some((row) => row.url === active.url);
  const goBack = () => {
    if (active?.canGoBack) webs.current[active.id]?.goBack();
    else setHubOpen(true);
  };
  useBack(visible && browsing, goBack);

  const wanted = useRef(0);
  useEffect(() => {
    if (!request || request.n === wanted.current) return;
    wanted.current = request.n;
    openUrl(request.url, request.title);
  }, [request]);

  const typedUrl = normalizeDappUrl(hubQuery);
  const places = [...bookmarks, ...history.filter((row) => !bookmarks.some((mark) => domainOf(mark.url) === domainOf(row.url)))]
    .filter((row, i, all) => all.findIndex((other) => domainOf(other.url) === domainOf(row.url)) === i).slice(0, 8);

  return (
    <View style={{ flex: 1, backgroundColor: colors.ground, paddingTop: insets.top + (browsing ? 4 : 10) }}>
      {browsing && active ? (
        <View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, height: 56 }}>
            <Press label="Close the browser" onPress={() => setHubOpen(true)} style={tool}><Icon name="x" size={22} color={colors.soft} /></Press>
            <View style={{ flex: 1, height: 44, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, borderRadius: radius.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: urlFocused ? colors.focus : colors.line }}>
              {!urlFocused ? <Icon name={isHttps(active.url) ? "lock" : "alert"} size={15} color={isHttps(active.url) ? colors.muted : colors.warning} /> : null}
              <TextInput
                accessibilityLabel="Site address"
                value={urlFocused ? active.draft : domainOf(active.url)}
                onChangeText={(text) => patchTab(active.id, { draft: text })}
                onFocus={() => { setUrlFocused(true); patchTab(active.id, { draft: active.url }); }}
                onBlur={() => setUrlFocused(false)}
                onSubmitEditing={() => { submitDraft(); setUrlFocused(false); }}
                selectTextOnFocus autoCapitalize="none" autoCorrect={false} keyboardType="url" returnKeyType="go"
                cursorColor={colors.focus} style={[type.label, { flex: 1, padding: 0, textAlign: urlFocused ? "left" : "center" }]}
              />
            </View>
            <Press label={connected ? "Connected. Manage" : "Not connected"} disabled={!connected} onPress={() => setSiteSheet(true)} style={tool}>
              <Bead seed={address ?? ""} size={28} />
              <View style={{ position: "absolute", right: 8, bottom: 8, width: 12, height: 12, borderRadius: 6, borderWidth: 2, borderColor: colors.ground, backgroundColor: connected ? colors.success : colors.subtle }} />
            </Press>
          </View>
          <View style={{ height: 2, backgroundColor: colors.line }}>{active.loading ? <Animated.View style={[{ height: 2, backgroundColor: colors.focus }, loadBar]} /> : null}</View>
          {!urlFocused && !dappForUrl(active.url) ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: gutter, paddingVertical: 8, backgroundColor: colors.surface }}>
              <Icon name="alert" size={15} color={colors.warning} />
              <T v="small" style={{ flex: 1 }}>{"This site isn\u2019t on Aetherbase\u2019s list. Connect and sign only if you trust it."}</T>
            </View>
          ) : null}
        </View>
      ) : (
        <View style={{ paddingHorizontal: gutter, gap: 14, paddingBottom: 14 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <T v="display" accessibilityRole="header">{COPY.explore}</T>
            {tabs.length ? <TabCount n={tabs.length} onPress={() => setTabSheet(true)} /> : null}
          </View>
          <Field value={hubQuery} onChangeText={setHubQuery} placeholder="Search apps or type a site" autoCapitalize="none" autoCorrect={false} returnKeyType="go"
            onSubmitEditing={() => { if (typedUrl) openUrl(typedUrl); }}
            actions={<Press label={hubQuery ? "Clear" : "Search"} onPress={hubQuery ? () => setHubQuery("") : undefined} style={{ width: 46, height: 46, alignItems: "center", justifyContent: "center" }}><Icon name={hubQuery ? "x" : "search"} size={20} color={colors.muted} /></Press>} />
        </View>
      )}

      {!browsing ? (
        <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: gutter, paddingBottom: dockPad + insets.bottom }}>
          {hubQuery && typedUrl ? <Row icon="globe" title={`Open ${domainOf(typedUrl)}`} onPress={() => openUrl(typedUrl)} last={!shownDapps.length} /> : null}
          {!hubQuery && places.length ? (
            <Rise>
              <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: 18, marginBottom: 26, marginTop: 6 }}>
                {places.map((row) => {
                  const name = shortPlaceTitle(row.title, row.url);
                  return (
                    <Press key={row.url} label={name} onPress={() => openUrl(row.url, row.title)} style={{ width: "25%", alignItems: "center", gap: 8 }}>
                      <SiteMark url={row.url} name={name} size={60} />
                      <T v="small" numberOfLines={1} center style={{ width: "92%" }}>{name}</T>
                      {bookmarks.some((mark) => mark.url === row.url) ? <View style={{ position: "absolute", top: -5, right: 8, padding: 4, borderRadius: 9, backgroundColor: colors.ground }}><Icon name="star" size={13} solid color={colors.text} /></View> : null}
                    </Press>
                  );
                })}
              </View>
            </Rise>
          ) : null}
          {!hubQuery ? (
            <View style={{ flexDirection: "row", gap: 8, marginBottom: 6 }}>
              {DAPP_CATEGORIES.map((item) => <Chip key={item} label={item} on={category === item} onPress={() => setCategory(item)} />)}
            </View>
          ) : null}
          {hubQuery ? <DappList rows={shownDapps} onOpen={openUrl} /> : (
            <View style={{ marginHorizontal: -gutter }}>
              <Pager fit count={DAPP_CATEGORIES.length} index={DAPP_CATEGORIES.indexOf(category)} onIndex={(i) => setCategory(DAPP_CATEGORIES[i]!)} at={at}
                render={(i) => <View style={{ paddingHorizontal: gutter }}><DappList rows={filterDapps("", DAPP_CATEGORIES[i]!)} onOpen={openUrl} /></View>} />
            </View>
          )}
          {!shownDapps.length && !typedUrl ? <T v="body" center style={{ paddingVertical: 48 }}>No app with that name.</T> : null}
        </ScrollView>
      ) : null}

      {tabs.map((tab) => (
        <View key={tab.id} style={browsing && tab.id === activeId ? { flex: 1 } : { display: "none" }}>
          <WebView<object>
            ref={(node) => { webs.current[tab.id] = node; }}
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
                webs.current[tab.id]?.injectJavaScript(`try{window.__aetherSetAddress&&window.__aetherSetAddress(${JSON.stringify(address)})}catch(e){} true;`);
              }
            }}
            onNavigationStateChange={(nav: WebViewNavigation) => {
              if (!nav.url) return;
              const title = shortPlaceTitle(nav.title || dappForUrl(nav.url)?.name || domainOf(nav.url), nav.url);
              patchTab(tab.id, { url: nav.url, draft: nav.url, title, canGoBack: !!nav.canGoBack, canGoForward: !!nav.canGoForward });
              void rememberVisit(secureStore, { url: nav.url, title }).then(setHistory);
            }}
            setSupportMultipleWindows={false}
            originWhitelist={["https://*"]}
            onShouldStartLoadWithRequest={(request) => browserMayLoad(request.url, request.isTopFrame !== false)}
            mixedContentMode="never"
            allowFileAccess={false}
          />
        </View>
      ))}

      {browsing && active ? (
        <Animated.View entering={moves(FadeIn)} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 14, paddingTop: 6, paddingBottom: Math.max(insets.bottom, 8), borderTopWidth: 1, borderTopColor: colors.line }}>
          <Press label="Back" onPress={goBack} style={tool}><Icon name="back" size={23} color={colors.text} /></Press>
          <Press label="Forward" disabled={!active.canGoForward} onPress={() => webs.current[active.id]?.goForward()} style={tool}><Icon name="forward" size={23} color={active.canGoForward ? colors.text : colors.lineStrong} /></Press>
          <Press label={active.loading ? "Stop" : "Reload"} onPress={() => { if (active.loading) webs.current[active.id]?.stopLoading(); else webs.current[active.id]?.reload(); }} style={tool}><Icon name={active.loading ? "x" : "rotate"} size={22} color={colors.text} /></Press>
          <Press label={bookmarked ? "Remove favourite" : "Add favourite"} state={{ selected: bookmarked }} onPress={async () => { haptic.confirm(); setBookmarks(await toggleBookmark(secureStore, { url: active.url, title: active.title })); }} style={tool}><Icon name="star" size={22} solid={bookmarked} color={colors.text} /></Press>
          <Press label={COPY.share} onPress={() => void Share.share({ message: active.url, title: active.title })} style={tool}><Icon name="share" size={22} color={colors.text} /></Press>
          <TabCount n={tabs.length} onPress={() => setTabSheet(true)} />
        </Animated.View>
      ) : null}

      <Sheet visible={tabSheet} onClose={() => setTabSheet(false)} title="Open tabs">
        <SheetScroll style={{ maxHeight: 420 }}>
          {!tabs.length ? <T v="body" center style={{ paddingVertical: 30 }}>No open tabs.</T> : null}
          {tabs.map((tab, i) => (
            <Row key={tab.id} title={tab.title} sub={domainOf(tab.url)} lead={<SiteMark url={tab.url} name={tab.title} size={46} />} last={i === tabs.length - 1}
              onPress={() => { setActiveId(tab.id); setHubOpen(false); setFreshTab(false); setTabSheet(false); }}
              right={<Press label={`Close ${tab.title}`} onPress={() => closeTab(tab.id)} style={tool}><Icon name="x" size={19} color={colors.muted} /></Press>} />
          ))}
        </SheetScroll>
        <View style={{ flexDirection: "row", gap: 10, marginTop: 14 }}>
          <Button style={{ flex: 1 }} icon="plus" label={COPY.newTab} onPress={openHubTab} />
          {tabs.length ? <Button style={{ flex: 1 }} kind="secondary" label={COPY.closeAll} onPress={() => { setTabs([]); setActiveId(null); setHubOpen(true); setFreshTab(false); setTabSheet(false); }} /> : null}
        </View>
      </Sheet>

      <Sheet visible={siteSheet} onClose={() => setSiteSheet(false)} title={active ? domainOf(active.url) : ""}>
        <Row title={session.wallet?.name ?? ""} sub={shortAddress(address ?? "")} lead={<Bead seed={address ?? ""} size={46} />} last right={<T v="label" c={colors.success}>{COPY.connected}</T>} />
        <Button style={{ marginTop: 12 }} kind="danger" label={COPY.disconnect} onPress={async () => {
          if (!active) return;
          const origin = normalizeOrigin(active.url);
          await revokeSite(secureStore, origin);
          await session.reloadPrefs();
          setConnected(false);
          webs.current[active.id]?.injectJavaScript("try{window.__aetherSetAddress&&window.__aetherSetAddress(null);window.solana&&window.solana.disconnect&&window.solana.disconnect()}catch(e){} true;");
          setSiteSheet(false);
        }} />
      </Sheet>

      <Sheet visible={!!approval} onClose={reject} locked={busy} title={approval ? domainOf(approval.origin) : ""}>
        {approval?.kind === "connect" ? (
          <View style={{ gap: 14 }}>
            <Art name="connect" size={150} />
            <T v="display" center>Connect to this app?</T>
            <T v="body" center>{session.wallet?.kind === "vault" ? "It can see your address and ask you to sign. It can never move money on its own." : COPY.connectImported}</T>
            <Notice>{error}</Notice>
            <Button label={COPY.connectSite} busy={busy} onPress={() => void approve()} />
            <Button kind="ghost" label={COPY.reject} disabled={busy} onPress={reject} />
          </View>
        ) : null}
        {approval?.kind === "message" ? (
          <View style={{ gap: 14 }}>
            <T v="display" center>Sign this message?</T>
            <T v="body" center>Signing it can't move your money.</T>
            <SheetScroll style={{ maxHeight: 200 }}><T v="mono" style={{ backgroundColor: colors.raised, borderRadius: radius.md, padding: 16, overflow: "hidden" }}>{messageText(approval.message)}</T></SheetScroll>
            <Notice>{error}</Notice>
            <Button label="Sign" busy={busy} onPress={() => void approve()} />
            <Button kind="ghost" label={COPY.reject} disabled={busy} onPress={reject} />
          </View>
        ) : null}
        {approval?.kind === "tx" ? (
          <View style={{ gap: 14 }}>
            <T v="display" center>Approve this?</T>
            {approval.blocked ? <Notice>{approval.blocked}</Notice> : <SheetScroll style={{ maxHeight: 330 }}><SignPreviewCard preview={approval.preview} loading={!approval.preview} /></SheetScroll>}
            {approval.preview?.needsAck ? <CareAck checked={signAck} onChange={setSignAck} /> : null}
            <Notice>{error}</Notice>
            {approval.blocked ? null : (
              <SlideToSign
                label="Slide to approve"
                busyLabel="Signing"
                busy={busy}
                disabled={!!approval.preview?.needsAck && !signAck}
                single={session.wallet?.kind === "imported"}
                onSign={() => void approve()}
              />
            )}
            <Button kind="ghost" label={approval.blocked ? "Close" : COPY.reject} disabled={busy} onPress={reject} />
          </View>
        ) : null}
      </Sheet>
      <Sheet visible={!!error && !approval} onClose={() => setError("")} title="That didn't work">
        <T v="body" center style={{ marginBottom: 18 }}>{error}</T>
        <Button label="OK" onPress={() => setError("")} />
      </Sheet>
    </View>
  );
}

const tool = { width: 48, height: 48, alignItems: "center", justifyContent: "center" } as const;

function TabCount({ n, onPress }: { n: number; onPress: () => void }) {
  return <Press label={`${n} open tabs`} onPress={onPress} style={tool}><View style={{ minWidth: 26, height: 26, borderRadius: 8, borderWidth: 2, borderColor: colors.text, alignItems: "center", justifyContent: "center" }}><T v="nav" maxFontSizeMultiplier={1}>{n}</T></View></Press>;
}

/** Shows the words when the message is text, and says so when it is not. */
function messageText(bytes: Uint8Array): string {
  try {
    const text = decodeURIComponent(Array.from(bytes, (b) => `%${b.toString(16).padStart(2, "0")}`).join(""));
    if (!/[\u0000-\u0008\u000e-\u001f]/.test(text)) return text;
  } catch {
    /* not UTF-8 */
  }
  return `Data, not text (${bytes.length} bytes)`;
}
