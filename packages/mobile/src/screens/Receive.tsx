import { useState } from "react";
import { Image, Share, View, useWindowDimensions } from "react-native";
import { useSharedValue } from "react-native-reanimated";
import QRCode from "react-native-qrcode-svg";
import mark from "../../assets/brand/mark.png";
import { infoOf, type Network } from "../chain/networks";
import { COPY } from "../copy";
import { useSession } from "../state/session";
import { colors, gutter, radius } from "../theme";
import { Bone, Rise, Segments } from "../ui/motion";
import { Pager } from "../ui/Pager";
import { AddressGroups, Button } from "../ui/primitives";
import { T } from "../ui/text";
import { useCopy } from "../ui/toast";

/** One address per network. Swipe between them; each says which coins it is for. */
export function Receive({ start = "solana" }: { start?: Network }) {
  const session = useSession();
  const { networks } = session;
  const [index, setIndex] = useState(Math.max(0, networks.indexOf(start)));
  const at = useSharedValue(index);
  if (networks.length < 2) return <Address network="solana" />;
  return (
    <View style={{ gap: 20 }}>
      <Segments items={networks.map((id) => ({ id, label: infoOf(id).label }))} value={networks[index]!} onChange={(id) => setIndex(networks.indexOf(id))} follow={at} />
      <View style={{ marginHorizontal: -20 }}>
        <Pager fit count={networks.length} index={index} onIndex={setIndex} at={at} render={(i) => <View style={{ paddingHorizontal: gutter }}><Address network={networks[i]!} /></View>} />
      </View>
    </View>
  );
}

function Address({ network }: { network: Network }) {
  const session = useSession();
  const copy = useCopy();
  const { width, height } = useWindowDimensions();
  const { label } = infoOf(network);
  const address = network === "solana" ? session.wallet?.address ?? "" : session.sides[network].address;
  const size = Math.min(width - 150, height * 0.28, 280);
  return (
    <View style={{ gap: 20, paddingTop: 2 }}>
      <Rise>
        <View style={{ alignSelf: "center", padding: 20, borderRadius: 30, backgroundColor: "#ffffff" }}>
          {address ? <QRCode value={address} size={size} ecl="Q" backgroundColor="#ffffff" color="#111216" /> : <View style={{ width: size, height: size }} />}
          <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", justifyContent: "center" }}>
            <View style={{ padding: 5, borderRadius: 18, backgroundColor: "#ffffff" }}><View style={{ padding: 7, borderRadius: 14, backgroundColor: "#111216" }}><Image source={mark} style={{ width: size * 0.12, height: size * 0.12 }} /></View></View>
          </View>
        </View>
      </Rise>
      <Rise index={1} style={{ alignItems: "center", gap: 12 }}>
        <T v="headline">{session.wallet?.name}</T>
        <View style={{ maxWidth: 300, minHeight: 72, justifyContent: "center" }}>{address ? <AddressGroups address={address} center /> : <Bone w={240} />}</View>
        <T v="small" center style={{ backgroundColor: colors.raised, borderRadius: radius.sm, overflow: "hidden", paddingHorizontal: 12, paddingVertical: 7 }}>{`Only send ${label} coins to this address`}</T>
      </Rise>
      <Rise index={2} style={{ flexDirection: "row", gap: 10 }}>
        <Button style={{ flex: 1.5 }} icon="copy" disabled={!address} label={COPY.copyAddress} onPress={() => copy(address, `${label} address copied`)} />
        <Button style={{ flex: 1 }} kind="secondary" icon="share" disabled={!address} label={COPY.share} onPress={() => void Share.share({ message: address, title: COPY.receive })} />
      </Rise>
    </View>
  );
}
