import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { ActivityIndicator, StyleSheet, TextInput, View, type ScrollViewInstance, type StyleProp, type TextInputProps, type ViewStyle } from "react-native";
import Animated, { FadeInDown, FadeOut, interpolateColor, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { colors, control, fonts, gutter, radius, type } from "../theme";
import { Icon, type IconName } from "./icons";
import { Press, spring, moves } from "./motion";
import { SideScroll } from "./Pager";
import { T } from "./text";

/** One white button per screen: the next step. Everything else is graphite or outlined. */
export function Button({ label, onPress, disabled, busy, kind = "primary", icon, style }: { label: string; onPress: () => void; disabled?: boolean; busy?: boolean; kind?: "primary" | "secondary" | "ghost" | "danger"; icon?: IconName; style?: StyleProp<ViewStyle> }) {
  const off = disabled || busy;
  const ink = off && kind === "primary" ? colors.muted : kind === "primary" ? colors.primaryText : kind === "danger" ? colors.danger : colors.text;
  return (
    <Press onPress={onPress} disabled={off} state={{ busy: !!busy }} label={label} style={[styles.button, styles[kind], off && (kind === "primary" ? styles.off : { opacity: 0.5 }), style]}>
      {busy ? <ActivityIndicator size="small" color={ink} /> : icon ? <Icon name={icon} size={19} color={ink} /> : null}
      <T v="button" c={ink} numberOfLines={1}>{label}</T>
    </Press>
  );
}

export function IconButton({ icon, label, onPress, color = colors.soft, filled = true, solid }: { icon: IconName; label: string; onPress: () => void; color?: string; filled?: boolean; solid?: boolean }) {
  return (
    <Press label={label} onPress={onPress} scale={0.9} style={[styles.iconButton, filled && styles.iconFilled]}>
      <Icon name={icon} size={21} color={color} solid={solid} />
    </Press>
  );
}

/** A field with room for one or two actions inside it. The caret and focus ring are the extension's lavender. */
export function Field({ ref, label, actions, mono, tall, style, onFocus, onBlur, ...props }: TextInputProps & { ref?: ComponentProps<typeof TextInput>["ref"]; label?: string; actions?: ReactNode; mono?: boolean; tall?: boolean }) {
  const [on, setOn] = useState(false);
  return (
    <View style={{ gap: 8 }}>
      {label ? <T v="label" c={colors.soft}>{label}</T> : null}
      <View style={[styles.field, tall && { minHeight: 118, alignItems: "flex-start" }, on && { borderColor: colors.focus }]}>
        <TextInput
          ref={ref}
          accessibilityLabel={label ?? props.placeholder}
          placeholderTextColor={colors.subtle}
          cursorColor={colors.focus}
          selectionColor="rgba(155,123,255,0.5)"
          maxFontSizeMultiplier={1.3}
          multiline={tall}
          {...props}
          onFocus={(e) => { setOn(true); onFocus?.(e); }}
          onBlur={(e) => { setOn(false); onBlur?.(e); }}
          style={[styles.input, mono && { fontFamily: fonts.mono, fontSize: 14.5 }, tall && { minHeight: 112, textAlignVertical: "top", paddingTop: 15 }, style]}
        />
        {actions}
      </View>
    </View>
  );
}

export function PasswordField(props: TextInputProps & { ref?: ComponentProps<typeof TextInput>["ref"]; label?: string }) {
  const [shown, setShown] = useState(false);
  return (
    <Field autoCapitalize="none" autoCorrect={false} autoComplete="off" {...props} secureTextEntry={!shown} actions={
      <Press quiet label={shown ? "Hide password" : "Show password"} onPress={() => setShown(!shown)} style={styles.inset}><Icon name={shown ? "eyeOff" : "eye"} size={20} color={colors.muted} /></Press>
    } />
  );
}

/** A small action inside a field: Paste, Max. */
export function Chip({ label, onPress, icon, on, style }: { label: string; onPress: () => void; icon?: IconName; on?: boolean; style?: StyleProp<ViewStyle> }) {
  return (
    <Press onPress={onPress} hitSlop={6} state={on == null ? undefined : { selected: on }} label={label} style={[styles.chip, on && { backgroundColor: colors.primaryBg, borderColor: colors.primaryBg }, style]}>
      {icon ? <Icon name={icon} size={15} color={on ? colors.primaryText : colors.text} /> : null}
      <T v="label" c={on ? colors.primaryText : colors.text}>{label}</T>
    </Press>
  );
}

/** Choices in one line. The chosen one scrolls into view, however it was chosen. */
export function ChipRow<K extends string>({ items, value, onChange, icons }: { items: readonly K[]; value: K; onChange: (next: K) => void; icons?: Partial<Record<K, IconName>> }) {
  const row = useRef<ScrollViewInstance>(null);
  const places = useRef<Partial<Record<K, number>>>({});
  useEffect(() => { row.current?.scrollTo({ x: Math.max(0, (places.current[value] ?? 0) - 90), animated: true }); }, [value]);
  return (
    <SideScroll scroller={row} style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 8, paddingHorizontal: gutter, paddingVertical: 12 }}>
      {items.map((item) => (
        <View key={item} onLayout={(e) => { places.current[item] = e.nativeEvent.layout.x; }}>
          <Chip label={item} icon={icons?.[item]} on={value === item} onPress={() => onChange(item)} />
        </View>
      ))}
    </SideScroll>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function Section({ title, right, children, style }: { title?: string; right?: ReactNode; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={style}>
      {title ? <View style={styles.section}><T v="headline" accessibilityRole="header">{title}</T>{right}</View> : null}
      {children}
    </View>
  );
}

export function Row({ title, sub, icon, lead, right, onPress, danger, last, chevron = true }: { title: string; sub?: string; icon?: IconName; lead?: ReactNode; right?: ReactNode; onPress?: () => void; danger?: boolean; last?: boolean; chevron?: boolean }) {
  return (
    <Press onPress={onPress} scale={0.985} label={sub ? `${title}, ${sub}` : title} style={[styles.row, last && { borderBottomWidth: 0 }]}>
      {lead ?? (icon ? <View style={[styles.well, danger && { backgroundColor: colors.dangerSoft }]}><Icon name={icon} size={20} color={danger ? colors.danger : colors.soft} /></View> : null)}
      <View style={{ flex: 1, gap: 2 }}>
        <T v="row" c={danger ? colors.danger : undefined}>{title}</T>
        {sub ? <T v="small">{sub}</T> : null}
      </View>
      {right ?? (onPress && chevron ? <Icon name="chevronRight" size={18} color={colors.subtle} /> : null)}
    </Press>
  );
}

export function Toggle({ on }: { on: boolean }) {
  const t = useSharedValue(on ? 1 : 0);
  useEffect(() => { t.value = withSpring(on ? 1 : 0, spring.snap); }, [on, t]);
  const track = useAnimatedStyle(() => ({ backgroundColor: interpolateColor(t.value, [0, 1], [colors.raisedHover, colors.primaryBg]) }));
  const knob = useAnimatedStyle(() => ({ transform: [{ translateX: t.value * 20 }], backgroundColor: interpolateColor(t.value, [0, 1], [colors.muted, colors.primaryText]) }));
  return <Animated.View style={[{ width: 50, height: 30, borderRadius: 15, padding: 4 }, track]}><Animated.View style={[{ width: 22, height: 22, borderRadius: 11 }, knob]} /></Animated.View>;
}

export function Notice({ tone = "danger", children }: { tone?: "danger" | "warning" | "success" | "quiet"; children: ReactNode }) {
  if (!children) return null;
  const c = tone === "quiet" ? colors.muted : colors[tone];
  return (
    <Animated.View entering={moves(FadeInDown.duration(240))} accessibilityLiveRegion="polite" style={[styles.notice, { backgroundColor: tone === "quiet" ? colors.raised : colors[`${tone}Soft`] }]}>
      <View style={{ marginTop: 1 }}><Icon name={tone === "success" ? "simOk" : tone === "quiet" ? "info" : "alert"} size={18} color={c} /></View>
      <T v="small" c={tone === "quiet" ? colors.soft : c} style={{ flex: 1 }}>{children}</T>
    </Animated.View>
  );
}

export function Delta({ pct, text, style }: { pct: number | null | undefined; text: string; style?: StyleProp<ViewStyle> }) {
  if (pct == null) return null;
  const flat = Math.abs(pct) < 0.005;
  const c = flat ? colors.muted : pct > 0 ? colors.success : colors.danger;
  return <View style={style}><T v="small" c={c} style={{ fontVariant: ["tabular-nums"] }}>{text}</T></View>;
}

/** Steps through a flow, as the extension's bar. */
export function Steps({ at, total }: { at: number; total: number }) {
  return <View accessible accessibilityLabel={`Step ${at} of ${total}`} style={{ flexDirection: "row", gap: 6 }}>{Array.from({ length: total }, (_, i) => <Step key={i} on={i < at} />)}</View>;
}
function Step({ on }: { on: boolean }) {
  const t = useSharedValue(on ? 1 : 0);
  useEffect(() => { t.value = withTiming(on ? 1 : 0, { duration: 420 }); }, [on, t]);
  const fill = useAnimatedStyle(() => ({ width: `${t.value * 100}%` }));
  return <View style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: colors.raisedHover, overflow: "hidden" }}><Animated.View style={[{ height: 4, borderRadius: 2, backgroundColor: colors.violet }, fill]} /></View>;
}

/** An address in fours, alternating in weight, so it can be checked by eye. */
export function AddressGroups({ address, center }: { address: string; center?: boolean }) {
  const parts = address.match(/.{1,4}/g) ?? [];
  return (
    <View accessible accessibilityLabel={address} style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 10, rowGap: 4, justifyContent: center ? "center" : "flex-start" }}>
      {parts.map((part, i) => <T key={i} v="mono" c={i % 2 ? colors.subtle : colors.text}>{part}</T>)}
    </View>
  );
}

/** Short confirmation that floats in under the status bar and leaves by itself. */
export function ToastView({ text, top }: { text: string; top: number }) {
  return (
    <Animated.View pointerEvents="none" entering={moves(FadeInDown.springify().damping(20).stiffness(240))} exiting={moves(FadeOut.duration(160))} style={{ position: "absolute", top, left: 0, right: 0, alignItems: "center" }}>
      <View accessibilityLiveRegion="polite" style={styles.toast}><Icon name="check" size={17} weight={2.6} color={colors.success} /><T v="label">{text}</T></View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  button: { minHeight: control, borderRadius: radius.md, paddingHorizontal: 18, flexDirection: "row", gap: 9, alignItems: "center", justifyContent: "center" },
  primary: { backgroundColor: colors.primaryBg },
  secondary: { backgroundColor: colors.raised },
  ghost: { borderWidth: 1, borderColor: colors.lineStrong },
  danger: { borderWidth: 1, borderColor: "rgba(255,155,179,0.45)" },
  off: { backgroundColor: colors.raised },
  iconButton: { width: 48, height: 48, borderRadius: radius.md, alignItems: "center", justifyContent: "center" },
  iconFilled: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  field: { minHeight: control, borderRadius: radius.md, backgroundColor: colors.ground, borderWidth: 1, borderColor: colors.lineStrong, flexDirection: "row", alignItems: "center", paddingRight: 6 },
  input: { ...type.body, color: colors.text, flex: 1, fontSize: 16, lineHeight: undefined, paddingHorizontal: 16, paddingVertical: 12 },
  inset: { width: 46, height: 46, alignItems: "center", justifyContent: "center" },
  chip: { height: 40, paddingHorizontal: 14, borderRadius: 10, backgroundColor: colors.raised, borderWidth: 1, borderColor: colors.line, flexDirection: "row", gap: 7, alignItems: "center", justifyContent: "center" },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, padding: 18 },
  section: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 44, marginBottom: 4 },
  row: { minHeight: 68, paddingVertical: 12, flexDirection: "row", alignItems: "center", gap: 14, borderBottomWidth: 1, borderBottomColor: colors.line },
  well: { width: 42, height: 42, borderRadius: 13, backgroundColor: colors.raised, alignItems: "center", justifyContent: "center" },
  notice: { borderRadius: radius.md, padding: 14, flexDirection: "row", gap: 10 },
  toast: { flexDirection: "row", gap: 9, alignItems: "center", backgroundColor: colors.raisedHover, borderRadius: radius.md, borderWidth: 1, borderColor: colors.lineStrong, paddingHorizontal: 18, height: 46 },
});
