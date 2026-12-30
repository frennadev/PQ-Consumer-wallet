import { useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { shortAddress } from "../amount";
import { COPY } from "../copy";
import { useSession } from "../state/session";
import { colors, radius } from "../theme";
import { Bead } from "../ui/glass";
import { haptic } from "../ui/haptics";
import { Icon } from "../ui/icons";
import { ImportKey, NO_IMPORT } from "../ui/ImportKey";
import { Press } from "../ui/motion";
import { SheetHead, SheetScroll, useBack, useSheetLock } from "../ui/overlay";
import { Button, Notice, PasswordField, Row } from "../ui/primitives";
import { T } from "../ui/text";
import { useCopy } from "../ui/toast";

type Mode = "list" | "add" | "create" | "import";
const TITLE: Record<Mode, string> = { list: "Your wallets", add: "Add a wallet", create: "New wallet", import: "Bring a wallet" };

export function Wallets({ onClose, start = "list" }: { onClose: () => void; start?: Mode }) {
  const session = useSession();
  const copy = useCopy();
  const [mode, setMode] = useState<Mode>(start);
  const [password, setPassword] = useState("");
  const [pick, setPick] = useState(NO_IMPORT);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  useSheetLock(!!busy);
  const back = mode === "list" ? undefined : () => { setError(""); setPassword(""); setMode(mode === "add" ? "list" : "add"); };
  useBack(!!back && !busy, () => back?.());
  const run = async (tag: string, fn: () => Promise<unknown>) => {
    setBusy(tag);
    setError("");
    try {
      await fn();
      haptic.confirm();
      onClose();
    } catch (err) {
      haptic.reject();
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };
  return (
    <View>
      <View style={{ marginHorizontal: -20 }}><SheetHead title={TITLE[mode]} onBack={back} /></View>
      {mode === "list" ? (
        <>
          <SheetScroll style={{ maxHeight: 430 }}>
            {session.meta.wallets.map((wallet) => {
              const on = wallet.id === session.wallet?.id;
              return (
                <View key={wallet.id} style={{ flexDirection: "row", alignItems: "center", borderRadius: radius.lg, marginBottom: 8, backgroundColor: on ? colors.raised : "transparent", borderWidth: 1, borderColor: on ? colors.lineStrong : colors.line }}>
                  <Press label={`${wallet.name}${on ? ", in use" : ""}`} state={{ selected: on }} disabled={!!busy} onPress={() => { if (on) onClose(); else void run(wallet.id, () => session.selectWallet(wallet.id)); }} scale={0.98} style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 14, minHeight: 76, paddingLeft: 16 }}>
                    <Bead seed={wallet.address} size={44} />
                    <View style={{ flex: 1, gap: 3 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                        <T v="row" numberOfLines={1} style={{ flexShrink: 1 }}>{wallet.name}</T>
                        {on ? <Icon name="check" size={17} weight={2.8} color={colors.text} /> : null}
                      </View>
                      <T v="small">{shortAddress(wallet.address)}  {wallet.kind === "vault" ? "Two keys" : "One key"}</T>
                    </View>
                    {busy === wallet.id ? <ActivityIndicator color={colors.text} /> : null}
                  </Press>
                  <Press label={`Copy ${wallet.name} address`} onPress={() => copy(wallet.address, "Address copied")} style={{ width: 56, height: 60, alignItems: "center", justifyContent: "center" }}><Icon name="copy" size={20} color={colors.muted} /></Press>
                </View>
              );
            })}
          </SheetScroll>
          <Notice>{error}</Notice>
          <Button style={{ marginTop: 8 }} icon="plus" label="Add a wallet" onPress={() => setMode("add")} />
        </>
      ) : null}
      {mode === "add" ? (
        <View>
          <Row icon="plus" title="Make a new one" sub="Two keys, quantum-safe" onPress={() => setMode("create")} />
          <Row icon="download" title="Bring one you have" sub="Phantom, Solflare, or a private key" last onPress={() => setMode("import")} />
        </View>
      ) : null}
      {mode === "create" || mode === "import" ? (
        <SheetScroll style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 12 }}>
          {mode === "import" ? <ImportKey value={pick} onChange={setPick} /> : null}
          <PasswordField autoFocus={mode === "create"} value={password} onChangeText={(text) => { setPassword(text); setError(""); }} placeholder="Your password" />
          <Notice>{error}</Notice>
          <Button busy={!!busy} disabled={!password || (mode === "import" && !pick.text.trim())} label={mode === "create" ? COPY.createNewWallet : "Bring it in"} onPress={() => void run("add", () => mode === "create" ? session.addWallet(password) : session.importWallet(password, pick.text, undefined, pick.derivation, pick.index))} />
        </SheetScroll>
      ) : null}
    </View>
  );
}
