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
import { EyeIcon } from "../ui/icons";
import { TokenMark } from "../ui/TokenMark";
import { formatToken } from "../../../extension/src/shared/solana-ux";
import { WSOL } from "../../../extension/src/shared/solana-net";
import type { TokenRow } from "../chain/tokens";

export function Home({
  onSend,
  onReceive,
  onSwap,
  onWallets,
  onToken,
  onProtect,
  onAddToken,
}: {
  onSend: () => void;
  onReceive: () => void;
  onSwap: () => void;
  onWallets: () => void;
  onToken: (token: TokenRow) => void;
  onProtect: () => void;
  onAddToken: () => void;
}) {
  const session = useSession();
  const wallet = session.wallet;
  const overview = session.overview;
  const hidden = session.meta.hideBalance;
  const vaultReady = wallet?.kind === "vault" && overview?.exists;
  const usd = hidden ? "••••" : formatUsd(session.usd ?? 0);
  const [creating, setCreating] = useState(false);
  const [vaultError, setVaultError] = useState("");
  const tokens = overview?.tokens?.length
    ? overview.tokens.some((token) => token.mint === "SOL")
      ? overview.tokens
      : [{ mint: "SOL", amount: overview.sol || "0", decimals: 9, symbol: "SOL", name: "Solana" }, ...overview.tokens]
    : [{ mint: "SOL", amount: overview?.sol || "0", decimals: 9, symbol: "SOL", name: "Solana" }];
  const emptyPortfolio = tokens.every((token) => BigInt(token.amount || "0") === 0n);
  const needsVault = wallet?.kind === "vault" && overview != null && !overview.exists;

  const setupVault = async () => {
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
  };

  return (
    <View style={styles.wrap}>
      <View style={styles.top}>
        <Pressable onPress={onWallets} style={styles.walletBtn}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>{(wallet?.name ?? "A").slice(0, 2).toUpperCase()}</Text>
          </View>
          <Text style={styles.walletName}>{wallet?.name ?? "Wallet"}</Text>
        </Pressable>
        <Pressable onPress={() => wallet && Clipboard.setStringAsync(wallet.address)} style={styles.copy}>
          <Text style={styles.copyText}>{wallet ? shortAddress(wallet.address) : ""}</Text>
        </Pressable>
      </View>

      <View style={styles.hero}>
        <View style={styles.heroHead}>
          <Text style={styles.tag}>{COPY.totalBalance.toUpperCase()}</Text>
          <Pressable onPress={() => session.setHideBalance(!hidden)} style={styles.eyeBtn} accessibilityLabel={hidden ? COPY.showBalance : COPY.hideBalance}>
            <EyeIcon off={hidden} />
          </Pressable>
        </View>
        <Text style={styles.balance}>{usd}</Text>
        <Svg width="100%" height={56} viewBox="0 0 360 56" style={styles.chart}>
          <Path d="M0 34 C 60 8, 120 50, 180 26 C 240 4, 300 44, 360 22 L 360 56 L 0 56 Z" fill="rgba(155,123,255,0.08)" />
          <Path d="M0 40 C 70 16, 130 50, 200 30 C 260 12, 310 42, 360 26" stroke="rgba(155,123,255,0.35)" strokeWidth="1.5" fill="none" />
        </Svg>
        <View style={styles.pills}>
          <View style={[styles.pill, vaultReady && styles.pillOn]}>
            <Text style={[styles.pillText, vaultReady && styles.pillTextOn]}>
              {wallet?.kind === "imported" ? COPY.schemeImported : vaultReady ? COPY.vaultReady : COPY.vaultMissing}
            </Text>
          </View>
          <View style={styles.pill}>
            <Text style={styles.pillText}>{session.holder?.tierShort ?? "Standard · 0.8%"}</Text>
          </View>
        </View>
      </View>

      {needsVault ? (
        <View style={{ marginBottom: 12 }}>
          <Text style={styles.hint}>{COPY.createVaultLede}</Text>
          <PrimaryButton label={creating ? COPY.vaultCreating : COPY.createVault} disabled={creating} onPress={setupVault} />
          {vaultError ? <Text style={styles.error}>{vaultError}</Text> : null}
        </View>
      ) : null}

      {wallet?.kind === "imported" ? (
        <Pressable onPress={onProtect} style={styles.protect}>
          <Text style={styles.protectText}>{COPY.moveToVault}</Text>
        </Pressable>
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
        {emptyPortfolio ? (
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>{COPY.getStarted}</Text>
            <Text style={styles.emptyLede}>{COPY.getStartedLede}</Text>
            <Pressable onPress={onReceive} style={styles.emptyAction}>
              <Text style={styles.emptyActionText}>{COPY.receiveSol}</Text>
            </Pressable>
            <Pressable onPress={onWallets} style={styles.emptyAction}>
              <Text style={styles.emptyActionText}>{COPY.importWallet}</Text>
            </Pressable>
          </View>
        ) : null}
        <View style={styles.sectionRow}>
          <Text style={styles.section}>SOL AND TOKENS</Text>
          <Pressable onPress={onAddToken}>
            <Text style={styles.add}>{COPY.addToken}</Text>
          </Pressable>
        </View>
        {tokens.map((token) => {
          const key = token.mint === "SOL" ? WSOL : token.mint;
          const price = session.prices[key];
          const amount = hidden ? "••••" : formatToken(BigInt(token.amount || "0"), token.decimals);
          const fiat = hidden || price == null ? "" : formatUsd((Number(token.amount) / 10 ** token.decimals) * price);
          const unit = hidden || price == null ? "" : formatUsd(price);
          return (
            <Pressable key={token.mint} onPress={() => onToken(token)} style={styles.token}>
              <TokenMark symbol={token.symbol} mint={token.mint === "SOL" ? WSOL : token.mint} logo={session.logos[token.mint] || session.logos[key]} />
              <View style={{ flex: 1 }}>
                <Text style={styles.tokenName}>{token.name}</Text>
                <Text style={styles.tokenSub}>{unit ? `${token.symbol} · ${unit}` : token.symbol}</Text>
              </View>
              <View style={{ alignItems: "flex-end" }}>
                <Text style={styles.tokenAmt}>{amount}</Text>
                {fiat ? <Text style={styles.tokenSub}>{fiat}</Text> : null}
              </View>
            </Pressable>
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
  heroHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  tag: { color: colors.subtle, fontSize: 11, letterSpacing: 1.1, fontWeight: "600" },
  eyeBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.raised, alignItems: "center", justifyContent: "center" },
  balance: { color: colors.text, fontSize: 40, fontWeight: "700", letterSpacing: -1.2, marginTop: 6 },
  chart: { marginTop: 8 },
  pills: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 },
  pill: { borderRadius: radius.md, borderWidth: 1, borderColor: colors.lineStrong, paddingHorizontal: 10, paddingVertical: 6 },
  pillOn: { borderColor: colors.violetLine, backgroundColor: colors.violetSoft },
  pillText: { color: colors.soft, fontWeight: "700", fontSize: 12 },
  pillTextOn: { color: colors.focus },
  hint: { color: colors.muted, fontSize: 13, marginBottom: 8, lineHeight: 18 },
  protect: { height: 44, borderRadius: radius.md, borderWidth: 1, borderColor: colors.violetLine, backgroundColor: colors.violetSoft, alignItems: "center", justifyContent: "center", marginBottom: 12 },
  protectText: { color: colors.focus, fontWeight: "700" },
  actions: { flexDirection: "row", gap: 8, marginBottom: 16 },
  action: { flex: 1, height: 52, borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, alignItems: "center", justifyContent: "center" },
  actionPrimary: { backgroundColor: colors.primaryBg, borderColor: colors.primaryBg },
  actionText: { color: colors.text, fontWeight: "700" },
  actionTextPrimary: { color: colors.primaryText },
  sectionRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 8 },
  section: { color: colors.subtle, fontSize: 11, letterSpacing: 1.1 },
  add: { color: colors.focus, fontWeight: "700", fontSize: 12 },
  empty: { backgroundColor: colors.surface, borderRadius: radius.xl, borderWidth: 1, borderColor: colors.line, padding: 16, gap: 8 },
  emptyTitle: { color: colors.text, fontSize: 18, fontWeight: "700" },
  emptyLede: { color: colors.muted, fontSize: 13, lineHeight: 18, marginBottom: 4 },
  emptyAction: { height: 44, borderRadius: radius.md, borderWidth: 1, borderColor: colors.lineStrong, alignItems: "center", justifyContent: "center" },
  emptyActionText: { color: colors.text, fontWeight: "700" },
  token: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.line },
  tokenName: { color: colors.text, fontWeight: "700" },
  tokenSub: { color: colors.muted, fontSize: 12, marginTop: 2 },
  tokenAmt: { color: colors.text, fontWeight: "700" },
  error: { color: colors.danger, marginTop: 12 },
});
