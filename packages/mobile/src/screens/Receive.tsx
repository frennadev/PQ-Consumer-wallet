import { useState } from "react";
import { Share, View, useWindowDimensions } from "react-native";
import { useSharedValue } from "react-native-reanimated";
import { infoOf, listOut, type Network } from "../chain/networks";
import { COPY } from "../copy";
import { useSession } from "../state/session";
import { colors, gutter, radius } from "../theme";
import { Bone, Rise, Segments } from "../ui/motion";
import { Pager } from "../ui/Pager";
import { QrCard } from "../ui/QrCard";
import { AddressGroups, Button } from "../ui/primitives";
import { T } from "../ui/text";
import { useCopy } from "../ui/toast";

interface Page { networks: Network[]; address: string; label: string }

/** One address each. Networks that share an address share a page, so nobody has to choose between three that look the same. */
function pagesOf(session: ReturnType<typeof useSession>): Page[] {
  const pages: Page[] = [];
  for (const id of session.networks) {
    const { kind, label } = infoOf(id);
    const address = id === "solana" ? session.wallet?.address ?? "" : session.sides[id].address;
    const same = pages.find((page) => infoOf(page.networks[0]!).kind === kind && (!address || !page.address || page.address === address));
    if (same) { same.networks.push(id); same.address ||= address; } else pages.push({ networks: [id], address, label: pages.some((page) => page.label === kind) ? label : kind });
  }
  return pages;
}

/** Swipe between addresses; each says which networks it is for. */
export function Receive({ start = "solana" }: { start?: Network }) {
  const session = useSession();
  const pages = pagesOf(session);
  const [index, setIndex] = useState(() => Math.max(0, pages.findIndex((page) => page.networks.includes(start))));
  const at = useSharedValue(index);
  if (pages.length < 2) return <Address page={pages[0]!} />;
  return (
    <View style={{ gap: 20 }}>
      <Segments items={pages.map(({ label }) => ({ id: label, label }))} value={pages[index]?.label ?? pages[0]!.label} onChange={(label) => setIndex(pages.findIndex((page) => page.label === label))} follow={at} />
      <View style={{ marginHorizontal: -20 }}>
        <Pager fit count={pages.length} index={index} onIndex={setIndex} at={at} render={(i) => <View style={{ paddingHorizontal: gutter }}><Address page={pages[i]!} /></View>} />
      </View>
    </View>
  );
}

function Address({ page: { networks, address, label } }: { page: Page }) {
  const copy = useCopy();
  const { width, height } = useWindowDimensions();
  const size = Math.min(width - 150, height * 0.28, 280);
  return (
    <View style={{ gap: 20, paddingTop: 2 }}>
      <Rise>
        <QrCard value={address} size={size} />
      </Rise>
      <Rise index={1} style={{ alignItems: "center", gap: 12 }}>
        <T v="headline">{`Your ${label} address`}</T>
        <View style={{ maxWidth: 300, minHeight: 72, justifyContent: "center" }}>{address ? <AddressGroups address={address} center /> : <Bone w={240} />}</View>
        <T v="small" center style={{ backgroundColor: colors.raised, borderRadius: radius.sm, overflow: "hidden", paddingHorizontal: 12, paddingVertical: 7 }}>{networks.length > 1 ? `One address for ${listOut(networks.map((id) => infoOf(id).label))}. Coins sent on any other network will not show here.` : `Only send ${label} coins to this address`}</T>
      </Rise>
      <Rise index={2} style={{ flexDirection: "row", gap: 10 }}>
        <Button style={{ flex: 1.5 }} icon="copy" disabled={!address} label={COPY.copyAddress} onPress={() => copy(address, `${label} address copied`)} />
        <Button style={{ flex: 1 }} kind="secondary" icon="share" disabled={!address} label={COPY.share} onPress={() => void Share.share({ message: address, title: COPY.receive })} />
      </Rise>
    </View>
  );
}
