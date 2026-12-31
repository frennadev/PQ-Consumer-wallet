import { memo, useEffect, useState } from "react";
import { Image, View, type ImageSourcePropType } from "react-native";
import { colors } from "../theme";
import { T } from "./text";
import { Icon } from "./icons";
import { infoOf, networkOf } from "../chain/networks";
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

export const TokenMark = memo(function TokenMark({
  symbol,
  mint,
  logo,
  size = 36,
  chain,
}: {
  symbol: string;
  mint?: string;
  logo?: string;
  size?: number;
  /** Say which network it is on. Always said for a coin that is not on Solana. */
  chain?: boolean;
}) {
  const [bad, setBad] = useState(false);
  const [shown, setShown] = useState<string>();
  useEffect(() => setBad(false), [logo, mint]);
  const bundled = localLogo(symbol, mint);
  const remote = !bad ? logo || knownLogo(symbol, mint) : undefined;
  const source: ImageSourcePropType | undefined = bundled ?? (remote ? { uri: remote } : undefined);
  // The letter sits under the picture, so a slow or missing logo never leaves an empty circle. It goes once the picture is in, or it would show through a transparent one.
  const network = networkOf(mint ?? "");
  const tag = Math.max(16, Math.round(size * 0.42));
  const badge = chain || network !== "solana" ? (
    <View style={{ position: "absolute", right: -4, bottom: -3, width: tag, height: tag, borderRadius: tag * 0.34, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.lineStrong, alignItems: "center", justifyContent: "center" }}>
      <Icon name={infoOf(network).icon} size={Math.round(tag * 0.66)} color={colors.text} weight={2.2} />
    </View>
  ) : null;
  return (
    <View style={{ width: size, height: size }}>
    <View style={{ width: size, height: size, borderRadius: size / 2, overflow: "hidden", backgroundColor: colors.raised, borderWidth: bundled ? 0 : 1, borderColor: colors.lineStrong, alignItems: "center", justifyContent: "center" }}>
      {bundled || (remote && shown === remote) ? null : <T v="title" maxFontSizeMultiplier={1} style={{ fontSize: Math.round(size * 0.4), lineHeight: Math.round(size * 0.52) }}>{(symbol || "?").replace(/^\$/, "").slice(0, 1).toUpperCase()}</T>}
      {source ? <Image source={source} style={{ position: "absolute", width: size, height: size, borderRadius: size / 2 }} onLoad={() => setShown(remote)} onError={() => setBad(true)} /> : null}
    </View>
    {badge}
    </View>
  );
});
