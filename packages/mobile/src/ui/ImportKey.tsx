import { usePreventScreenCapture } from "expo-screen-capture";
import { useEffect, useState } from "react";
import { Platform, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { addressesFromMnemonic } from "../../../extension/src/shared/solana-import";
import { shortAddress } from "../amount";
import { COPY } from "../copy";
import { colors } from "../theme";
import { Bead } from "./glass";
import { Icon } from "./icons";
import { Chip, Field, Notice, Row, Section } from "./primitives";

export interface ImportPick { text: string; derivation: "phantom" | "solflare"; index: number }
export const NO_IMPORT: ImportPick = { text: "", derivation: "phantom", index: 0 };

/** Recovery words or a private key. With words, it lists the accounts they open so the right one can be tapped. */
export function ImportKey({ value, onChange, autoFocus }: { value: ImportPick; onChange: (next: ImportPick) => void; autoFocus?: boolean }) {
  usePreventScreenCapture("import-secret");
  const [choices, setChoices] = useState<ReturnType<typeof addressesFromMnemonic>>([]);
  const [bad, setBad] = useState(false);
  const [all, setAll] = useState(false);
  const listed = choices.filter((row, i) => all || i < 2 || (row.kind === value.derivation && row.index === value.index));
  const count = value.text.trim() ? value.text.trim().split(/\s+/).length : 0;
  useEffect(() => {
    setBad(false);
    if (count < 12) { setChoices([]); return; }
    // Working out ten addresses takes a moment; wait until the typing stops.
    const timer = setTimeout(() => {
      try { setChoices(addressesFromMnemonic(value.text.trim(), 5)); }
      catch { setChoices([]); setBad(count === 12 || count === 24); }
    }, 350);
    return () => clearTimeout(timer);
  }, [value.text, count]);
  return (
    <View style={{ gap: 12 }}>
      <Field tall autoFocus={autoFocus} value={value.text} onChangeText={(text) => onChange({ ...NO_IMPORT, text })} placeholder="Recovery words or private key" autoCapitalize="none" autoCorrect={false} autoComplete="off" spellCheck={false} importantForAutofill="no"
        // This keyboard type offers no suggestions and learns nothing, so the words stay out of its dictionary.
        keyboardType={Platform.OS === "android" ? "visible-password" : "default"} />
      {value.text ? null : <Chip icon="copy" label={COPY.paste} style={{ height: 48 }} onPress={async () => onChange({ ...NO_IMPORT, text: (await Clipboard.getStringAsync()).trim() })} />}
      {bad ? <Notice>Those words don&apos;t fit together. Check the spelling and order.</Notice> : null}
      {choices.length ? (
        <Section title="Which one is yours?">
          {listed.map((row, i) => {
            const on = value.derivation === row.kind && value.index === row.index;
            return <Row key={`${row.kind}-${row.index}`} title={row.label} sub={shortAddress(row.address)} lead={<Bead seed={row.address} size={42} />} last={i === listed.length - 1 && all} onPress={() => onChange({ ...value, derivation: row.kind, index: row.index })} right={<View style={{ width: 28, height: 28, borderRadius: 14, borderWidth: 2, borderColor: on ? colors.primaryBg : colors.lineStrong, backgroundColor: on ? colors.primaryBg : "transparent", alignItems: "center", justifyContent: "center" }}>{on ? <Icon name="check" size={16} weight={3} color={colors.primaryText} /> : null}</View>} />;
          })}
          {all ? null : <Chip label="More accounts" onPress={() => setAll(true)} style={{ height: 48, marginTop: 10 }} />}
        </Section>
      ) : null}
    </View>
  );
}
