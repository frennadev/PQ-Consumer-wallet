import { Image, View } from "react-native";
import { dappForUrl, domainOf } from "../dapp/catalog";
import { colors } from "../theme";
import { T } from "./text";
import jupiter from "../../assets/apps/jupiter.png";
import raydium from "../../assets/apps/raydium.png";
import kamino from "../../assets/apps/kamino.png";
import drift from "../../assets/apps/drift.png";
import marinade from "../../assets/apps/marinade.png";
import magiceden from "../../assets/apps/magiceden.png";
import tensor from "../../assets/apps/tensor.png";
import solscan from "../../assets/apps/solscan.png";

// Bundled: the sites only serve .ico files, which Android cannot draw. These marks have a clear ground, so they sit inset.
const ART: Record<string, number> = { Jupiter: jupiter, Raydium: raydium, Kamino: kamino, Drift: drift, Marinade: marinade, "Magic Eden": magiceden, Tensor: tensor, Solscan: solscan };
const INSET = new Set(["Raydium", "Solscan"]);

/** A listed app's own icon, or the site's first letter on graphite. */
export function SiteMark({ url, name, size = 56 }: { url: string; name: string; size?: number }) {
  const app = dappForUrl(url)?.name ?? "";
  const art = ART[app];
  const side = INSET.has(app) ? size * 0.66 : size;
  return (
    <View style={{ width: size, height: size, borderRadius: size * 0.3, overflow: "hidden", backgroundColor: colors.raised, borderWidth: art && side === size ? 0 : 1, borderColor: colors.line, alignItems: "center", justifyContent: "center" }}>
      {art ? <Image source={art} style={{ width: side, height: side }} /> : <T v="title" maxFontSizeMultiplier={1} style={{ fontSize: size * 0.36, lineHeight: size * 0.48 }}>{(name || domainOf(url)).slice(0, 1).toUpperCase()}</T>}
    </View>
  );
}
