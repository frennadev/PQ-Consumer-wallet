import { useState } from "react";
import { Image, StyleSheet, Text, View, type ImageSourcePropType } from "react-native";
import { colors } from "../theme";
import { knownLogo } from "../chain/token-meta";
import { AETHER_MINT } from "../../../relayer/src/tiers";
import { WSOL } from "../../../extension/src/shared/solana-net";
import solLogo from "../../assets/tokens/sol.png";
import usdcLogo from "../../assets/tokens/usdc.png";
import usdtLogo from "../../assets/tokens/usdt.png";
import aetherLogo from "../../assets/brand/mark.png";

function localLogo(symbol: string, mint?: string): number | undefined {
  const key = symbol.trim().toUpperCase();
  if (key === "SOL" || mint === "SOL" || mint === WSOL) return solLogo;
  if (key === "USDC") return usdcLogo;
  if (key === "USDT") return usdtLogo;
  if (key === "$AETHER" || key === "AETHER" || mint === AETHER_MINT) return aetherLogo;
  return undefined;
}

export function TokenMark({
  symbol,
  mint,
  logo,
  size = 36,
}: {
  symbol: string;
  mint?: string;
  logo?: string;
  size?: number;
}) {
  const [bad, setBad] = useState(false);
  const bundled = localLogo(symbol, mint);
  const remote = !bad ? logo || knownLogo(symbol, mint) : undefined;
  const source: ImageSourcePropType | undefined = bundled ?? (remote ? { uri: remote } : undefined);
  if (source) {
    return (
      <Image
        source={source}
        style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: colors.raised }}
        onError={() => setBad(true)}
      />
    );
  }
  return (
    <View style={[styles.fallback, { width: size, height: size, borderRadius: size / 2 }]}>
      <Text style={[styles.letter, { fontSize: Math.round(size * 0.42) }]}>{(symbol || "?").slice(0, 1)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fallback: { backgroundColor: colors.raised, alignItems: "center", justifyContent: "center" },
  letter: { color: colors.text, fontWeight: "700" },
});
