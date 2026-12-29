import { useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { COPY } from "../copy";
import { shortAddress } from "../amount";
import { useSession } from "../state/session";
import { colors, radius } from "../theme";
import { CheckIcon, CopyIcon, ShieldIcon } from "../ui/icons";
import { AnimatedBottomSheet, SpringPressable } from "../ui/motion";
import { PrimaryButton } from "../ui/primitives";

export function WalletSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const session = useSession();
  const [mode, setMode] = useState<"list" | "create" | "import">("list");
  const [password, setPassword] = useState("");
  const [importText, setImportText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const close = () => {
    setMode("list");
    setPassword("");
    setImportText("");
    setError("");
    onClose();
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AnimatedBottomSheet visible={visible} onClose={close}>
      <Text style={styles.sheetTitle}>{mode === "list" ? "Wallets" : mode === "create" ? COPY.createNewWallet : COPY.importWallet}</Text>
      {mode === "list" ? (
        <>
          {session.meta.wallets.map((wallet) => {
            const active = wallet.id === session.wallet?.id;
            return (
              <SpringPressable
                key={wallet.id}
                onPress={async () => {
                  await session.selectWallet(wallet.id);
                  close();
                }}
                style={[styles.walletRow, active && styles.walletOn]}
              >
                <View style={styles.avatar}>
                  <Text style={styles.avatarText}>{wallet.name.slice(0, 2).toUpperCase()}</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.walletName}>{wallet.name}</Text>
                  <Text style={styles.walletAddr}>{shortAddress(wallet.address)}</Text>
                  <View style={styles.badge}>
                    <ShieldIcon size={12} color={wallet.kind === "vault" ? colors.amethystSoft : colors.muted} />
                    <Text style={styles.badgeText}>{wallet.kind === "vault" ? COPY.hybridPqVault : COPY.schemeImported}</Text>
                  </View>
                </View>
                <SpringPressable
                  onPress={async () => {
                    await Clipboard.setStringAsync(wallet.address);
                    setCopiedId(wallet.id);
                    setTimeout(() => setCopiedId((cur) => (cur === wallet.id ? null : cur)), 1400);
                  }}
                  style={styles.copyBtn}
                  accessibilityLabel={COPY.copyAddress}
                >
                  {copiedId === wallet.id ? <CheckIcon /> : <CopyIcon />}
                </SpringPressable>
                {active ? (
                  <View style={styles.check}>
                    <CheckIcon color={colors.violet} />
                  </View>
                ) : null}
              </SpringPressable>
            );
          })}
          <View style={styles.footer}>
            <SpringPressable onPress={() => setMode("create")} style={styles.footerBtn}>
              <Text style={styles.footerText}>{COPY.createNewWallet}</Text>
            </SpringPressable>
            <SpringPressable onPress={() => setMode("import")} style={[styles.footerBtn, styles.footerGhost]}>
              <Text style={styles.footerGhostText}>{COPY.importWallet}</Text>
            </SpringPressable>
          </View>
        </>
      ) : (
        <>
          {mode === "import" ? (
            <TextInput
              value={importText}
              onChangeText={setImportText}
              placeholder="Recovery words or private key"
              placeholderTextColor={colors.muted}
              autoCapitalize="none"
              multiline
              style={[styles.input, { height: 88, paddingTop: 12 }]}
            />
          ) : null}
          <TextInput
            value={password}
            onChangeText={setPassword}
            placeholder="Password"
            placeholderTextColor={colors.muted}
            secureTextEntry
            style={styles.input}
          />
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <PrimaryButton
            label={busy ? "Working…" : mode === "create" ? COPY.createNewWallet : COPY.importWallet}
            disabled={busy}
            onPress={() =>
              run(async () => {
                if (mode === "create") await session.addWallet(password);
                else await session.importWallet(password, importText);
              })
            }
          />
          <SpringPressable onPress={() => setMode("list")} style={{ marginTop: 12 }}>
            <Text style={styles.close}>Back</Text>
          </SpringPressable>
        </>
      )}
    </AnimatedBottomSheet>
  );
}

const styles = StyleSheet.create({
  sheetTitle: { color: colors.text, fontSize: 18, fontWeight: "700", marginBottom: 12 },
  walletRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 12,
    paddingHorizontal: 10,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.glass,
    marginBottom: 8,
  },
  walletOn: { borderColor: colors.violetLine, backgroundColor: colors.violetSoft },
  avatar: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.raised, alignItems: "center", justifyContent: "center" },
  avatarText: { color: colors.focus, fontSize: 12, fontWeight: "700" },
  walletName: { color: colors.text, fontWeight: "700" },
  walletAddr: { color: colors.muted, fontFamily: "monospace", marginTop: 2, fontSize: 12 },
  badge: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 4 },
  badgeText: { color: colors.muted, fontSize: 11, fontWeight: "700" },
  copyBtn: { width: 34, height: 34, borderRadius: 17, backgroundColor: colors.raised, alignItems: "center", justifyContent: "center" },
  check: { width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  footer: { gap: 8, marginTop: 8 },
  footerBtn: { height: 46, borderRadius: radius.md, backgroundColor: colors.primaryBg, alignItems: "center", justifyContent: "center" },
  footerText: { color: colors.primaryText, fontWeight: "700" },
  footerGhost: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.lineStrong },
  footerGhostText: { color: colors.text, fontWeight: "700" },
  close: { color: colors.focus, textAlign: "center", marginTop: 8, fontWeight: "700" },
  input: {
    height: 48,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    color: colors.text,
    paddingHorizontal: 12,
    marginBottom: 10,
  },
  error: { color: colors.danger, marginBottom: 8 },
});
