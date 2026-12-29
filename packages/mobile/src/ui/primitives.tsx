import { type ReactNode } from "react";
import { Pressable, StyleSheet, Text, TextInput, View, type TextInputProps, type ViewStyle } from "react-native";
import { colors, control, radius } from "../theme";

export function Screen({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  return <View style={[styles.screen, style]}>{children}</View>;
}

export function Title({ children }: { children: ReactNode }) {
  return <Text style={styles.title}>{children}</Text>;
}

export function Lede({ children }: { children: ReactNode }) {
  return <Text style={styles.lede}>{children}</Text>;
}

export function PrimaryButton({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} style={[styles.primary, disabled && styles.primaryOff]}>
      <Text style={[styles.primaryText, disabled && styles.primaryTextOff]}>{label}</Text>
    </Pressable>
  );
}

export function GhostButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={styles.ghost}>
      <Text style={styles.ghostText}>{label}</Text>
    </Pressable>
  );
}

export function Field(props: TextInputProps) {
  return <TextInput placeholderTextColor={colors.subtle} {...props} style={[styles.field, props.multiline && styles.fieldMulti, props.style]} />;
}

export function Card({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function Row({
  title,
  subtitle,
  onPress,
  right,
  icon,
}: {
  title: string;
  subtitle?: string;
  onPress?: () => void;
  right?: ReactNode;
  icon?: string;
}) {
  return (
    <Pressable onPress={onPress} style={styles.row}>
      {icon ? (
        <View style={styles.rowIcon}>
          <Text style={styles.rowIconText}>{icon}</Text>
        </View>
      ) : null}
      <View style={{ flex: 1 }}>
        <Text style={styles.rowTitle}>{title}</Text>
        {subtitle ? <Text style={styles.rowSub}>{subtitle}</Text> : null}
      </View>
      {right ?? (onPress ? <Text style={styles.chevron}>›</Text> : null)}
    </Pressable>
  );
}

export function ErrorText({ children }: { children: ReactNode }) {
  if (!children) return null;
  return <Text style={styles.error}>{children}</Text>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.ground, paddingHorizontal: 16 },
  title: { color: colors.text, fontSize: 28, fontWeight: "700", letterSpacing: -0.6, marginBottom: 8 },
  lede: { color: colors.soft, fontSize: 15, lineHeight: 22, marginBottom: 16 },
  primary: {
    height: control,
    borderRadius: radius.md,
    backgroundColor: colors.primaryBg,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryOff: { backgroundColor: colors.raised },
  primaryText: { color: colors.primaryText, fontSize: 15, fontWeight: "700" },
  primaryTextOff: { color: colors.muted },
  ghost: {
    height: control,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  ghostText: { color: colors.text, fontSize: 15, fontWeight: "700" },
  field: {
    height: control,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    color: colors.text,
    paddingHorizontal: 14,
    fontSize: 15,
    marginBottom: 12,
  },
  fieldMulti: { height: 112, paddingTop: 12, textAlignVertical: "top" },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
    padding: 14,
  },
  row: {
    minHeight: 64,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  rowIcon: {
    width: 36,
    height: 36,
    borderRadius: 8,
    backgroundColor: colors.raised,
    alignItems: "center",
    justifyContent: "center",
  },
  rowIconText: { color: colors.focus, fontSize: 15, fontWeight: "700" },
  rowTitle: { color: colors.text, fontSize: 15, fontWeight: "700" },
  rowSub: { color: colors.muted, fontSize: 12, marginTop: 2 },
  chevron: { color: colors.muted, fontSize: 22, paddingLeft: 8 },
  error: { color: colors.danger, fontSize: 13, marginBottom: 10 },
});
