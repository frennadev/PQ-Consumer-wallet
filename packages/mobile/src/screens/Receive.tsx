import { useEffect, useState } from "react";
import { Image, Share, View, useWindowDimensions } from "react-native";
import QRCode from "react-native-qrcode-svg";
import mark from "../../assets/brand/mark.png";
import { formatTokenAmount } from "../../../extension/src/shared/bridge";
import { readStarknetBalances, type StarknetCoin } from "../chain/starknet-account";
import { COPY } from "../copy";
import { useSession } from "../state/session";
import { colors, radius } from "../theme";
import { Rise } from "../ui/motion";
import { AddressGroups, Button, Chip } from "../ui/primitives";
import { T } from "../ui/text";
import { useCopy } from "../ui/toast";

export function Receive() {
  const session = useSession();
  const copy = useCopy();
  const { width, height } = useWindowDimensions();
  const [chain, setChain] = useState<"solana" | "starknet">("solana");
  const [coins, setCoins] = useState<StarknetCoin[] | null>(null);
  const solana = session.wallet?.address ?? "";
  const starknet = session.starknetAddress ?? "";
  const address = chain === "starknet" ? starknet : solana;
  const size = Math.min(width - 128, height * 0.34, 300);

  useEffect(() => {
    if (chain !== "starknet" || !starknet) { setCoins(null); return; }
    let live = true;
    void readStarknetBalances(starknet).then((rows) => { if (live) setCoins(rows); }).catch(() => { if (live) setCoins([]); });
    return () => { live = false; };
  }, [chain, starknet]);

  return (
    <View style={{ gap: 22, paddingTop: 4 }}>
      {starknet ? (
        <View style={{ flexDirection: "row", gap: 8, justifyContent: "center" }}>
          <Chip label="Solana" on={chain === "solana"} onPress={() => setChain("solana")} />
          <Chip label="Starknet" on={chain === "starknet"} onPress={() => setChain("starknet")} />
        </View>
      ) : null}
      <Rise>
        <View style={{ alignSelf: "center", padding: 22, borderRadius: 30, backgroundColor: "#ffffff" }}>
          {address ? <QRCode value={address} size={size} ecl="Q" backgroundColor="#ffffff" color="#111216" /> : null}
          <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", justifyContent: "center" }}>
            <View style={{ padding: 5, borderRadius: 18, backgroundColor: "#ffffff" }}><View style={{ padding: 7, borderRadius: 14, backgroundColor: "#111216" }}><Image source={mark} style={{ width: size * 0.12, height: size * 0.12 }} /></View></View>
          </View>
        </View>
      </Rise>
      <Rise index={1} style={{ alignItems: "center", gap: 12 }}>
        <T v="headline">{session.wallet?.name}</T>
        <View style={{ maxWidth: 300 }}><AddressGroups address={address} center /></View>
        <T v="small" center style={{ backgroundColor: colors.raised, borderRadius: radius.sm, overflow: "hidden", paddingHorizontal: 12, paddingVertical: 7 }}>
          {chain === "starknet" ? "Only send Starknet coins to this address" : "Only send Solana coins to this address"}
        </T>
        {chain === "starknet" ? (
          <View style={{ alignSelf: "stretch", gap: 6 }}>
            {(coins ?? []).map((coin) => (
              <T key={coin.id} v="small" center>
                {coin.amount == null ? `${coin.symbol} —` : `${formatTokenAmount(coin.amount, coin.decimals)} ${coin.symbol}`}
              </T>
            ))}
            {coins == null && starknet ? <T v="small" center>Reading Starknet…</T> : null}
          </View>
        ) : null}
      </Rise>
      <Rise index={2} style={{ flexDirection: "row", gap: 10 }}>
        <Button style={{ flex: 1.5 }} icon="copy" label={COPY.copyAddress} onPress={() => copy(address, "Address copied")} />
        <Button style={{ flex: 1 }} kind="secondary" icon="share" label={COPY.share} onPress={() => void Share.share({ message: address, title: COPY.receive })} />
      </Rise>
    </View>
  );
}
