import { ScrollView, StyleSheet, Text, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { COPY } from "../copy";
import { shortAddress, formatUsd, formatUsdParts } from "../amount";
import { createVault } from "../chain/vault";
import { portfolioDelta } from "../chain/overview";
import { change24hFor, formatChangePct, usdPriceFor } from "../price";
import { useSession } from "../state/session";
import { colors, dockPad, radius } from "../theme";
import { EyeIcon, ReceiveIcon, SendIcon, ShieldIcon, SwapIcon, VaultIcon } from "../ui/icons";
import { TokenMark } from "../ui/TokenMark";
import { FadeSlideIn, LatticeHeroBackdrop, PrivacyMask, ShimmerBar, SpringPressable } from "../ui/motion";
import { formatToken } from "../../../extension/src/shared/solana-ux";
import { WSOL } from "../../../extension/src/shared/solana-net";
import { visiblePortfolioTokens } from "../chain/spam";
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
  const needsVault = wallet?.kind === "vault" && overview != null && !overview.exists;
  const parts = formatUsdParts(session.usd ?? 0);
  const [creating, setCreating] = useState(false);
  const [vaultError, setVaultError] = useState("");
  const held = overview?.tokens?.length
    ? overview.tokens.some((token) => token.mint === "SOL")
      ? overview.tokens
      : [{ mint: "SOL", amount: overview.sol || "0", decimals: 9, symbol: "SOL", name: "Solana" }, ...overview.tokens]
    : [{ mint: "SOL", amount: overview?.sol || "0", decimals: 9, symbol: "SOL", name: "Solana" }];
  const tokens = visiblePortfolioTokens(held, session.prices, session.meta.hideSpamTokens !== false);
  const delta = overview ? portfolioDelta(overview, session.prices, session.changes) : null;
  const loading = overview == null;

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

  const fourth = wallet?.kind === "imported"
    ? { label: "Import", onPress: onProtect, Icon: VaultIcon }
    : { label: "Vault", onPress: needsVault ? setupVault : onWallets, Icon: VaultIcon };

  return (
    <View style={styles.wrap}>
      <FadeSlideIn>
        <View style={styles.top}>
          <SpringPressable onPress={onWallets} style={styles.walletBtn} accessibilityLabel="Switch wallet">
            <View style={styles.avatar}>
              <Text style={styles.avatarText}>{(wallet?.name ?? "A").slice(0, 2).toUpperCase()}</Text>
            </View>
            <Text style={styles.walletName}>
              {(wallet?.name ?? "Wallet").slice(0, 2).toUpperCase()} · {wallet?.name ?? "Wallet"}
            </Text>
          </SpringPressable>
          <SpringPressable onPress={() => wallet && Clipboard.setStringAsync(wallet.address)} style={styles.copy}>
            <Text style={styles.copyText}>{wallet ? shortAddress(wallet.address) : ""}</Text>
          </SpringPressable>
        </View>
      </FadeSlideIn>

      <FadeSlideIn index={1}>
        <View style={styles.hero}>
          <LatticeHeroBackdrop height={248} />
          <View style={styles.heroHead}>
            <Text style={styles.tag}>{COPY.totalBalance.toUpperCase()}</Text>
            <SpringPressable
              onPress={() => session.setHideBalance(!hidden)}
              style={styles.eyeBtn}
              accessibilityLabel={hidden ? COPY.showBalance : COPY.hideBalance}
            >
              <EyeIcon off={hidden} />
            </SpringPressable>
          </View>
          {loading ? (
            <View style={{ marginTop: 14, gap: 10 }}>
              <ShimmerBar width="62%" height={28} />
              <ShimmerBar width="34%" height={12} />
            </View>
          ) : (
            <PrivacyMask hidden={hidden} masked={<Text style={styles.balance}>••••</Text>}>
              <Text style={styles.balance}>
                {parts.whole}
                <Text style={styles.balanceFrac}>{parts.frac}</Text>
              </Text>
            </PrivacyMask>
          )}
          {delta && !hidden ? (
            <Text style={[styles.delta, delta.usd >= 0 ? styles.deltaUp : styles.deltaDown]}>
              {delta.usd >= 0 ? "+" : ""}
              {formatUsd(delta.usd)} · {formatChangePct(delta.pct)} {COPY.change24h}
            </Text>
          ) : (
            <View style={{ height: 18 }} />
          )}
          <SpringPressable
            onPress={needsVault ? setupVault : wallet?.kind === "imported" ? onProtect : undefined}
            style={styles.ribbon}
          >
            <ShieldIcon size={16} color={colors.amethystSoft} />
            <Text style={styles.ribbonTitle}>
              {wallet?.kind === "imported" ? COPY.schemeImported : vaultReady ? COPY.vaultProtected : COPY.hybridPqVault}
            </Text>
            {needsVault ? <Text style={styles.ribbonAction}>{creating ? COPY.vaultCreating : COPY.vaultSetup}</Text> : null}
            {vaultReady ? (
              <View style={styles.tierPill}>
                <Text style={styles.tierText}>{session.holder?.tierShort ?? "Standard · 0.8%"}</Text>
              </View>
            ) : null}
          </SpringPressable>
        </View>
        {vaultError ? <Text style={styles.error}>{vaultError}</Text> : null}
      </FadeSlideIn>

      <FadeSlideIn index={2}>
        <View style={styles.actions}>
          {[
            { label: COPY.receive, onPress: onReceive, Icon: ReceiveIcon },
            { label: COPY.send, onPress: onSend, Icon: SendIcon },
            { label: COPY.swap, onPress: onSwap, Icon: SwapIcon },
            fourth,
          ].map((action) => (
            <SpringPressable key={action.label} onPress={action.onPress} style={styles.action}>
              <View style={styles.actionIcon}>
                <action.Icon size={18} color={colors.text} />
              </View>
              <Text style={styles.actionText}>{action.label}</Text>
            </SpringPressable>
          ))}
        </View>
      </FadeSlideIn>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: dockPad }}>
        <FadeSlideIn index={3}>
          <View style={styles.sectionRow}>
            <Text style={styles.section}>{COPY.tokens.toUpperCase()}</Text>
            <View style={styles.sectionActions}>
              <SpringPressable onPress={() => session.setHideSpamTokens(!(session.meta.hideSpamTokens !== false))}>
                <Text style={styles.add}>{session.meta.hideSpamTokens !== false ? "Hide spam" : "Show all"}</Text>
              </SpringPressable>
              <SpringPressable onPress={onAddToken}>
                <Text style={styles.add}>{COPY.addToken}</Text>
              </SpringPressable>
            </View>
          </View>
        </FadeSlideIn>
        {tokens.map((token, index) => {
          const key = token.mint === "SOL" ? WSOL : token.mint;
          const price = usdPriceFor(token.mint, session.prices);
          const change = change24hFor(token.mint, session.changes);
          const amount = hidden ? "••••" : formatToken(BigInt(token.amount || "0"), token.decimals);
          const fiat = hidden || price == null ? "" : formatUsd((Number(token.amount) / 10 ** token.decimals) * price);
          const unit = hidden || price == null ? "" : formatUsd(price);
          return (
            <FadeSlideIn key={token.mint} index={4 + index}>
              <SpringPressable onPress={() => onToken(token)} style={styles.token}>
                <TokenMark symbol={token.symbol} mint={token.mint === "SOL" ? WSOL : token.mint} logo={session.logos[token.mint] || session.logos[key]} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.tokenName}>{token.name}</Text>
                  <View style={styles.tokenMeta}>
                    <Text style={styles.tokenSub}>{unit ? `${token.symbol} · ${unit}` : token.symbol}</Text>
                    {change != null && !hidden ? (
                      <View style={[styles.chg, change >= 0 ? styles.chgUp : styles.chgDown]}>
                        <Text style={[styles.chgText, change >= 0 ? styles.deltaUp : styles.deltaDown]}>{formatChangePct(change)}</Text>
                      </View>
                    ) : null}
                  </View>
                </View>
                <View style={{ alignItems: "flex-end" }}>
                  <Text style={styles.tokenAmt}>{amount}</Text>
                  {fiat ? <Text style={styles.tokenSub}>{fiat}</Text> : loading ? <ShimmerBar width={54} height={10} /> : null}
                </View>
              </SpringPressable>
            </FadeSlideIn>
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
  walletBtn: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: colors.glass, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 6, borderWidth: 1, borderColor: colors.line },
  avatar: { width: 32, height: 32, borderRadius: 16, backgroundColor: colors.raised, alignItems: "center", justifyContent: "center" },
  avatarText: { color: colors.focus, fontSize: 11, fontWeight: "700" },
  walletName: { color: colors.text, fontSize: 15, fontWeight: "700" },
  copy: { backgroundColor: colors.glass, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 8, borderWidth: 1, borderColor: colors.line },
  copyText: { color: colors.muted, fontFamily: "monospace", fontSize: 12 },
  hero: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.violetLine,
    overflow: "hidden",
    marginBottom: 14,
    minHeight: 214,
  },
  heroHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 16, paddingTop: 16 },
  tag: { color: colors.subtle, fontSize: 11, letterSpacing: 1.1, fontWeight: "600" },
  eyeBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: "rgba(28,30,34,0.72)", alignItems: "center", justifyContent: "center" },
  balance: { color: colors.text, fontSize: 42, fontWeight: "700", letterSpacing: -1.4, marginTop: 8, paddingHorizontal: 16, fontVariant: ["tabular-nums"] },
  balanceFrac: { color: colors.muted, fontSize: 28, fontWeight: "600" },
  delta: { paddingHorizontal: 16, marginTop: 4, fontSize: 13, fontWeight: "700", fontVariant: ["tabular-nums"] },
  deltaUp: { color: colors.success },
  deltaDown: { color: colors.coral },
  ribbon: {
    marginTop: 16,
    minHeight: 46,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "rgba(139,124,255,0.14)",
    borderTopWidth: 1,
    borderTopColor: "rgba(167,139,250,0.28)",
  },
  ribbonTitle: { color: colors.focus, fontWeight: "700", fontSize: 13, flex: 1 },
  ribbonAction: { color: colors.amethystSoft, fontWeight: "700", fontSize: 13 },
  tierPill: { borderRadius: radius.pill, backgroundColor: "rgba(12,13,19,0.45)", paddingHorizontal: 8, paddingVertical: 4, borderWidth: 1, borderColor: colors.violetLine },
  tierText: { color: colors.focus, fontSize: 11, fontWeight: "700" },
  actions: { flexDirection: "row", justifyContent: "space-between", marginBottom: 18, paddingHorizontal: 4 },
  action: { alignItems: "center", gap: 8, width: 72 },
  actionIcon: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: colors.glass,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  actionText: { color: colors.soft, fontWeight: "700", fontSize: 12 },
  sectionRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 8, gap: 8 },
  sectionActions: { flexDirection: "row", alignItems: "center", gap: 12, flexShrink: 1 },
  section: { color: colors.subtle, fontSize: 11, letterSpacing: 1.1 },
  add: { color: colors.focus, fontWeight: "700", fontSize: 12 },
  token: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 12,
    marginBottom: 8,
    backgroundColor: colors.glass,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
  },
  tokenName: { color: colors.text, fontWeight: "700" },
  tokenMeta: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 3 },
  tokenSub: { color: colors.muted, fontSize: 12 },
  tokenAmt: { color: colors.text, fontWeight: "700", fontVariant: ["tabular-nums"] },
  chg: { borderRadius: radius.pill, paddingHorizontal: 6, paddingVertical: 2 },
  chgUp: { backgroundColor: colors.successSoft },
  chgDown: { backgroundColor: colors.dangerSoft },
  chgText: { fontSize: 11, fontWeight: "700" },
  error: { color: colors.danger, marginTop: 8, marginBottom: 8 },
});
