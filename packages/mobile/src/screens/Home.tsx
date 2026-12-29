import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { COPY } from "../copy";
import { shortAddress, formatUsd } from "../amount";
import { createVault } from "../chain/vault";
import { useSession } from "../state/session";
import { colors, radius } from "../theme";
import { PrimaryButton } from "../ui/primitives";
import { formatToken } from "../../../extension/src/shared/solana-ux";
import { WSOL } from "../../../extension/src/shared/solana-net";

export function Home({
  onSend,
  onReceive,
  onSwap,
  onWallets,
}: {
  onSend: () => void;
  onReceive: () => void;
  onSwap: () => void;
  onWallets: () => void;
}) {
  const session = useSession();
  const wallet = session.wallet;
  const overview = session.overview;
  const hidden = session.meta.hideBalance;
  const vaultReady = wallet?.kind === "vault" && overview?.exists;
  const usd = hidden ? "••••" : formatUsd(session.usd);
  const [creating, setCreating] = useState(false);
  const [vaultError, setVaultError] = useState("");

  return (
    <View style={styles.wrap}>
      <View style={styles.top}>
        <Pressable onPress={onWallets} style={styles.walletBtn}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>{(wallet?.name ?? "A").slice(0, 2).toUpperCase()}</Text>
          </View>
          <Text style={styles.walletName}>{wallet?.name ?? "Wallet"}</Text>
        </Pressable>
        <Pressable
          onPress={() => wallet && Clipboard.setStringAsync(wallet.address)}
          style={styles.copy}
        >
          <Text style={styles.copyText}>{wallet ? shortAddress(wallet.address) : ""}</Text>
        </Pressable>
      </View>

      <View style={styles.hero}>
        <Svg width="100%" height={88} viewBox="0 0 360 88" style={StyleSheet.absoluteFill}>
          <Path d="M0 48 C 60 10, 120 78, 180 42 C 240 8, 300 70, 360 36 L 360 88 L 0 88 Z" fill="rgba(155,123,255,0.08)" />
          <Path d="M0 60 C 70 28, 130 80, 200 50 C 260 24, 310 68, 360 44" stroke="rgba(155,123,255,0.35)" strokeWidth="1.5" fill="none" />
        </Svg>
        <Text style={styles.tag}>{COPY.totalBalance.toUpperCase()}</Text>
        <View style={styles.balanceRow}>
          <Text style={styles.balance}>{usd}</Text>
          <Pressable onPress={() => session.setHideBalance(!hidden)}>
            <Text style={styles.eye}>{hidden ? "Show" : "Hide"}</Text>
          </Pressable>
        </View>
        <View style={styles.badges}>
          <View style={[styles.chip, vaultReady && styles.chipOn]}>
            <Text style={[styles.chipText, vaultReady && styles.chipTextOn]}>
              {wallet?.kind === "imported" ? COPY.schemeImported : vaultReady ? COPY.vaultReady : COPY.vaultMissing}
            </Text>
            <Text style={styles.scheme}>{wallet?.kind === "imported" ? "Ed25519" : COPY.schemeVault}</Text>
          </View>
          <View style={styles.chip}>
            <Text style={styles.chipText}>{session.holder?.tierShort ?? "Standard · 0.8%"}</Text>
            <Text style={styles.scheme}>{session.holder?.statusLine ?? "$AETHER fee tier"}</Text>
          </View>
        </View>
      </View>

      {wallet?.kind === "vault" && overview && !overview.exists ? (
        <View style={{ marginBottom: 12 }}>
          <PrimaryButton
            label={creating ? "Creating…" : COPY.createVault}
            disabled={creating}
            onPress={async () => {
              setCreating(true);
              setVaultError("");
              try {
                const keys = session.vaultKeys();
                if (!keys) throw new Error("Unlock the wallet first.");
                await createVault(keys);
                await session.refresh();
              } catch (err) {
                setVaultError(err instanceof Error ? err.message : String(err));
              } finally {
                setCreating(false);
              }
            }}
          />
          {vaultError ? <Text style={styles.error}>{vaultError}</Text> : null}
        </View>
      ) : null}

      <View style={styles.actions}>
        {[
          { label: COPY.receive, onPress: onReceive },
          { label: COPY.send, onPress: onSend, primary: true },
          { label: COPY.swap, onPress: onSwap },
        ].map((action) => (
          <Pressable key={action.label} onPress={action.onPress} style={[styles.action, action.primary && styles.actionPrimary]}>
            <Text style={[styles.actionText, action.primary && styles.actionTextPrimary]}>{action.label}</Text>
          </Pressable>
        ))}
      </View>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 110 }}>
        <Text style={styles.section}>SOL AND TOKENS</Text>
        {(overview?.tokens ?? []).length === 0 ? <Text style={styles.tokenSub}>{COPY.emptyTokens}</Text> : null}
        {(overview?.tokens ?? []).map((token) => {
          const key = token.mint === "SOL" ? WSOL : token.mint;
          const price = session.prices[key];
          const amount = hidden ? "••••" : formatToken(BigInt(token.amount || "0"), token.decimals);
          const fiat = hidden || price == null ? "" : formatUsd((Number(token.amount) / 10 ** token.decimals) * price);
          return (
            <View key={token.mint} style={styles.token}>
              <View style={styles.tokenIcon}>
                <Text style={styles.tokenIconText}>{token.symbol.slice(0, 1)}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.tokenName}>{token.name}</Text>
                <Text style={styles.tokenSub}>{token.symbol}</Text>
              </View>
              <View style={{ alignItems: "flex-end" }}>
                <Text style={styles.tokenAmt}>{amount}</Text>
                {fiat ? <Text style={styles.tokenSub}>{fiat}</Text> : null}
              </View>
            </View>
          );
        })}
        {session.error ? <Text style={styles.error}>{session.error}</Text> : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.ground, paddingHorizontal: 16, paddingTop: 12 },
  top: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 12 },
  walletBtn: { flexDirection: "row", alignItems: "center", gap: 8 },
  avatar: { width: 32, height: 32, borderRadius: 16, backgroundColor: colors.raised, alignItems: "center", justifyContent: "center" },
  avatarText: { color: colors.focus, fontSize: 11, fontWeight: "700" },
  walletName: { color: colors.text, fontSize: 15, fontWeight: "700" },
  copy: { backgroundColor: colors.surface, borderRadius: radius.md, paddingHorizontal: 10, paddingVertical: 8, borderWidth: 1, borderColor: colors.line },
  copyText: { color: colors.muted, fontFamily: "monospace", fontSize: 12 },
  hero: { backgroundColor: colors.surface, borderRadius: radius.xl, borderWidth: 1, borderColor: colors.line, padding: 16, overflow: "hidden", marginBottom: 12 },
  tag: { color: colors.subtle, fontSize: 11, letterSpacing: 1.1, fontWeight: "600" },
  balanceRow: { flexDirection: "row", alignItems: "flex-end", gap: 10, marginTop: 6 },
  balance: { color: colors.text, fontSize: 40, fontWeight: "700", letterSpacing: -1.2 },
  eye: { color: colors.muted, fontSize: 13, marginBottom: 8 },
  badges: { marginTop: 12, gap: 8 },
  chip: { borderRadius: radius.md, borderWidth: 1, borderColor: colors.lineStrong, padding: 10 },
  chipOn: { borderColor: colors.violetLine, backgroundColor: colors.violetSoft },
  chipText: { color: colors.text, fontWeight: "700", fontSize: 13 },
  chipTextOn: { color: colors.focus },
  scheme: { color: colors.subtle, fontSize: 11, marginTop: 2, fontFamily: "monospace" },
  actions: { flexDirection: "row", gap: 8, marginBottom: 16 },
  action: { flex: 1, height: 52, borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, alignItems: "center", justifyContent: "center" },
  actionPrimary: { backgroundColor: colors.primaryBg, borderColor: colors.primaryBg },
  actionText: { color: colors.text, fontWeight: "700" },
  actionTextPrimary: { color: colors.primaryText },
  section: { color: colors.subtle, fontSize: 11, letterSpacing: 1.1, marginBottom: 8 },
  token: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.line },
  tokenIcon: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.raised, alignItems: "center", justifyContent: "center" },
  tokenIconText: { color: colors.text, fontWeight: "700" },
  tokenName: { color: colors.text, fontWeight: "700" },
  tokenSub: { color: colors.muted, fontSize: 12, marginTop: 2 },
  tokenAmt: { color: colors.text, fontWeight: "700" },
  error: { color: colors.danger, marginTop: 12 },
});
