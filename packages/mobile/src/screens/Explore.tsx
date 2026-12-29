import { useMemo, useRef, useState } from "react";
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { COPY } from "../copy";
import { bytesToBase64 } from "../chain/rpc";
import { prepareImportedDapp, prepareVaultDapp, signDappMessage, submitDappHold } from "../chain/dapp";
import { grantSite, hasSiteGrant } from "../storage/prefs";
import { secureStore } from "../storage/secure";
import { injectedProvider } from "../dapp/inject";
import { useSession } from "../state/session";
import { colors, radius } from "../theme";
import { ErrorText, PrimaryButton } from "../ui/primitives";
import { SignPreviewCard } from "../ui/SignPreview";
import type { SignPreviewJson } from "../../../extension/src/shared/solana-preview";

const HOME = "https://jup.ag";

type Approval =
  | { kind: "connect"; origin: string; id: string }
  | { kind: "message"; origin: string; id: string; message: Uint8Array }
  | { kind: "tx"; origin: string; id: string; transactions: string[]; send: boolean; preview: SignPreviewJson | null; holdId: string; blocked?: string };

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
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

export function Explore() {
  const session = useSession();
  const web = useRef<WebView<object>>(null);
  const [url, setUrl] = useState(HOME);
  const [draft, setDraft] = useState(HOME);
  const [tabs, setTabs] = useState(1);
  const [approval, setApproval] = useState<Approval | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const address = session.wallet?.address ?? null;
  const injected = useMemo(() => injectedProvider(address), [address]);

  const reply = (id: string, ok: boolean, value: unknown) => {
    const payload = JSON.stringify(value);
    web.current?.injectJavaScript(`window.__aetherReply(${JSON.stringify(id)}, ${ok ? "true" : "false"}, ${ok ? payload : JSON.stringify(String(value))}); true;`);
  };

  const onMessage = async (event: WebViewMessageEvent) => {
    try {
      const msg = JSON.parse(event.nativeEvent.data) as { id: string; method: string; params: Record<string, unknown> };
      const origin = originOf(url);
      if (msg.method === "connect") {
        if (session.wallet && (await hasSiteGrant(secureStore, origin, session.wallet.id))) {
          reply(msg.id, true, { address: session.wallet.address });
          return;
        }
        setApproval({ kind: "connect", origin, id: msg.id });
        return;
      }
      if (msg.method === "disconnect") {
        reply(msg.id, true, true);
        return;
      }
      if (!session.wallet || !(await hasSiteGrant(secureStore, origin, session.wallet.id))) {
        reply(msg.id, false, "Connect this site first.");
        return;
      }
      if (msg.method === "signMessage") {
        const raw = msg.params.message;
        const message = Array.isArray(raw) ? Uint8Array.from(raw as number[]) : Uint8Array.from(atob(String(raw ?? "")), (ch) => ch.charCodeAt(0));
        setApproval({ kind: "message", origin, id: msg.id, message });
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
        await grantSite(secureStore, approval.origin, session.wallet.id);
        await session.reloadPrefs();
        reply(approval.id, true, { address: session.wallet.address });
      } else if (approval.kind === "message") {
        const signature = signDappMessage(session.vaultKeys(), session.importedSecret(), approval.message);
        reply(approval.id, true, Array.from(signature));
      } else {
        if (approval.blocked || !approval.holdId) throw new Error(approval.blocked || "This transaction cannot be signed.");
        if (approval.send) {
          const signature = await submitDappHold(approval.holdId, session.vaultKeys(), session.wallet?.kind === "imported");
          reply(approval.id, true, { signature });
        } else {
          reply(approval.id, true, approval.transactions[0]);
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
    if (approval) reply(approval.id, false, "Rejected");
    setApproval(null);
  };

  return (
    <View style={[styles.wrap, { paddingBottom: 86 }]}>
      <View style={styles.chrome}>
        <Pressable onPress={() => { setUrl(HOME); setDraft(HOME); }} style={styles.iconBtn}>
          <Text style={styles.iconText}>⌂</Text>
        </Pressable>
        <TextInput
          value={draft}
          onChangeText={setDraft}
          onSubmitEditing={() => {
            const next = draft.startsWith("http") ? draft : `https://${draft}`;
            setUrl(next);
            setDraft(next);
          }}
          autoCapitalize="none"
          style={styles.url}
          placeholder="Search or enter a site"
          placeholderTextColor={colors.subtle}
        />
        <View style={styles.tabCount}>
          <Text style={styles.tabText}>{tabs}</Text>
        </View>
      </View>
      <WebView<object>
        ref={web}
        source={{ uri: url }}
        style={{ flex: 1, backgroundColor: colors.ground }}
        injectedJavaScriptBeforeContentLoaded={injected}
        injectedJavaScript={injected}
        javaScriptEnabled
        domStorageEnabled
        onMessage={onMessage}
        onNavigationStateChange={(nav: { url?: string }) => {
          if (nav.url) {
            setUrl(nav.url);
            setDraft(nav.url);
          }
        }}
        setSupportMultipleWindows={false}
      />
      <ErrorText>{error}</ErrorText>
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
      <Pressable onPress={() => setTabs((n) => n + 1)} style={{ height: 0 }} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.ground },
  chrome: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
    backgroundColor: colors.surface,
  },
  iconBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.raised, alignItems: "center", justifyContent: "center" },
  iconText: { color: colors.text, fontSize: 16 },
  url: { flex: 1, height: 36, borderRadius: radius.md, backgroundColor: colors.raised, color: colors.text, paddingHorizontal: 12 },
  tabCount: { width: 28, height: 28, borderRadius: 6, borderWidth: 1, borderColor: colors.lineStrong, alignItems: "center", justifyContent: "center" },
  tabText: { color: colors.text, fontWeight: "700", fontSize: 12 },
  scrim: { flex: 1, backgroundColor: colors.trayScrim, justifyContent: "flex-end" },
  sheet: { backgroundColor: colors.surface, padding: 18, borderTopLeftRadius: 16, borderTopRightRadius: 16 },
  title: { color: colors.text, fontSize: 18, fontWeight: "700", marginBottom: 8 },
  lede: { color: colors.muted, fontSize: 13, lineHeight: 18, marginBottom: 8 },
  origin: { color: colors.focus, marginBottom: 12 },
  reject: { color: colors.focus, textAlign: "center", marginTop: 12, fontWeight: "700" },
});
