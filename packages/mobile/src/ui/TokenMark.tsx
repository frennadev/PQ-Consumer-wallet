import { useState } from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import { colors } from "../theme";
import { knownLogo } from "../chain/token-meta";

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
  const src = !bad ? logo || knownLogo(symbol, mint) : undefined;
  if (src) {
    return (
      <Image
        source={{ uri: src }}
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
