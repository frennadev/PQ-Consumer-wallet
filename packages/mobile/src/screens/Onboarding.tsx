import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState, ScrollView, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as LocalAuthentication from "expo-local-authentication";
import Animated, { FadeIn, useAnimatedStyle } from "react-native-reanimated";
import { COPY } from "../copy";
import { useSession } from "../state/session";
import { colors, gutter, radius } from "../theme";
import { Art, VaultArt } from "../ui/glass";
import { haptic } from "../ui/haptics";
import { Icon } from "../ui/icons";
import { ImportKey, NO_IMPORT } from "../ui/ImportKey";
import { Lattice, Signatures } from "../ui/Lattice";
import { Press, Rise, Shy, useKeyboard, moves } from "../ui/motion";
import { Sheet, useBack } from "../ui/overlay";
import { Button, Field, Notice, PasswordField, Steps } from "../ui/primitives";
import { T } from "../ui/text";
import { NoScreenshots } from "../ui/NoScreenshots";
import { useCopySecret } from "../ui/toast";

type Step = "welcome" | "import" | "password" | "words" | "quiz" | "finger";

/** A step: what it is, its content, and the one way on, which stays above the keyboard. */
function Page({ onBack, at, total = 3, children, foot }: { onBack?: () => void; at?: number; total?: number; children: ReactNode; foot: ReactNode }) {
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboard();
  const lift = useAnimatedStyle(() => ({ paddingBottom: Math.max(insets.bottom + 14, keyboard.value + 14) }));
  return (
    <Animated.View entering={moves(FadeIn.duration(260))} style={[{ flex: 1, paddingTop: insets.top + 6, paddingHorizontal: gutter, backgroundColor: colors.ground }, lift]}>
      <View style={{ height: 52, flexDirection: "row", alignItems: "center", gap: 8 }}>
        {onBack ? <Press label="Back" onPress={onBack} style={{ width: 48, height: 48, marginLeft: -12, alignItems: "center", justifyContent: "center" }}><Icon name="back" size={23} color={colors.soft} /></Press> : null}
        {at ? <View style={{ flex: 1 }}><Steps at={at} total={total} /></View> : null}
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={{ flexGrow: 1, gap: 14, paddingTop: 10, paddingBottom: 18 }}>{children}</ScrollView>
      <View style={{ gap: 10 }}>{foot}</View>
    </Animated.View>
  );
}

export function Onboarding() {
  const session = useSession();
  if (!session.pendingBackup && session.locked && session.wallet) return <Unlock />;
  return <Setup />;
}

function Setup() {
  const session = useSession();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const copySecret = useCopySecret();
  const [step, setStep] = useState<Step>(session.pendingBackup ? "words" : "welcome");
  const [pick, setPick] = useState(NO_IMPORT);
  const [importing, setImporting] = useState(false);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [struck, setStruck] = useState(false);
  const words = useMemo(() => (session.pendingBackup ?? "").split(" ").filter(Boolean), [session.pendingBackup]);
  const [asks, setAsks] = useState<{ at: number; options: string[] }[]>([]);
  const [asked, setAsked] = useState(0);
  const [wrong, setWrong] = useState(false);

  const to = (next: Step) => { setError(""); setStep(next); };
  const back = step === "import" ? () => to("welcome") : step === "password" ? () => to(importing ? "import" : "welcome") : step === "quiz" ? () => to("words") : undefined;
  useBack(!!back && !busy, () => back?.());

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try { await fn(); } catch (err) { haptic.reject(); setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); }
  };

  const startQuiz = () => {
    // One word from each third of the list, each hidden among five others from the same list.
    const third = Math.floor(words.length / 3);
    setAsks([0, 1, 2].map((part) => {
      const at = part * third + Math.floor(Math.random() * third);
      const others = [...new Set(words)].filter((word) => word !== words[at]).sort(() => Math.random() - 0.5).slice(0, 5);
      return { at, options: [...others, words[at]!].sort(() => Math.random() - 0.5) };
    }));
    setAsked(0);
    setWrong(false);
    to("quiz");
  };
  const answer = async (word: string) => {
    const ask = asks[asked]!;
    if (word !== words[ask.at]) { haptic.reject(); setWrong(true); return; }
    haptic.confirm();
    setWrong(false);
    if (asked < asks.length - 1) { setAsked(asked + 1); return; }
    const ready = !!password && !session.meta.biometric && (await LocalAuthentication.hasHardwareAsync()) && (await LocalAuthentication.isEnrolledAsync());
    if (ready) to("finger");
    else session.confirmBackup();
  };

  if (step === "welcome") {
    const h = Math.max(230, height - insets.top - insets.bottom - 430);
    return (
      <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom + 14, paddingHorizontal: gutter, backgroundColor: colors.ground }}>
        <View style={{ flex: 1, marginHorizontal: -gutter, justifyContent: "center" }}><Lattice size={{ width, height: h }} onStrike={() => setStruck(true)} /></View>
        <Rise index={2} style={{ gap: 12 }}>
          <T v="display" style={{ fontSize: 50, lineHeight: 52, letterSpacing: -2 }} accessibilityRole="header">Safe from{"\n"}<T v="display" c={colors.violet} style={{ fontSize: 50, lineHeight: 52, letterSpacing: -2 }}>tomorrow.</T></T>
          <T v="body" style={{ fontSize: 16.5, lineHeight: 25 }}>{COPY.welcomeLede}</T>
          <View style={{ alignItems: "flex-start", marginTop: 4 }}><Signatures phase={struck ? 2 : 1} /></View>
        </Rise>
        <Rise index={4} style={{ gap: 10, marginTop: 26 }}>
          <Button label={COPY.createWallet} onPress={() => { setImporting(false); to("password"); }} />
          <Button kind="ghost" label="I already have a wallet" onPress={() => { setImporting(true); to("import"); }} />
        </Rise>
      </View>
    );
  }

  if (step === "import") {
    return (
      <Page onBack={back} at={1} total={2} foot={<Button label={COPY.continue} disabled={!pick.text.trim()} onPress={() => to("password")} />}>
        <T v="display" accessibilityRole="header">Bring your wallet</T>
        <T v="body">Works with Phantom and Solflare. Your address stays the same.</T>
        <ImportKey value={pick} onChange={setPick} />
      </Page>
    );
  }

  if (step === "password") {
    const short = password.length > 0 && password.length < 8;
    const differs = again.length > 0 && again !== password && again.length >= password.length;
    return (
      <Page onBack={back} at={importing ? 2 : 1} total={importing ? 2 : 3} foot={
        <Button busy={busy} label={busy ? "Making your keys" : importing ? "Bring it in" : COPY.continue} disabled={password.length < 8 || again !== password} onPress={() => void run(async () => {
          // Let the button draw its busy state before key making takes the thread.
          await new Promise((resolve) => setTimeout(resolve, 60));
          if (importing) await session.importWallet(password, pick.text, undefined, pick.derivation, pick.index);
          else { await session.createWallet(password); to("words"); }
        })} />
      }>
        <Shy height={Math.min(190, height * 0.2)}><VaultArt size={Math.min(190, height * 0.2)} /></Shy>
        <T v="display" center accessibilityRole="header">{COPY.passwordTitle}</T>
        <T v="body" center>It opens the wallet on this phone.</T>
        <PasswordField value={password} onChangeText={setPassword} placeholder="Password" editable={!busy} />
        <PasswordField value={again} onChangeText={setAgain} placeholder="Same password again" editable={!busy} />
        {error ? <Notice>{error}</Notice> : differs ? <Notice>Passwords do not match.</Notice> : short ? <T v="small">Use at least 8 characters.</T> : null}
      </Page>
    );
  }

  if (step === "words") {
    const half = Math.ceil(words.length / 2);
    return (
      <Page at={2} foot={<Button label="I wrote them down" onPress={startQuiz} />}>
        <NoScreenshots tag="backup-words" />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <T v="display" style={{ flex: 1 }} accessibilityRole="header">{COPY.backupTitle}</T>
          <Art name="words" size={92} />
        </View>
        <T v="body">On paper, in order. Whoever has them has your money, and nobody can get them back for you.</T>
        <View style={{ backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, overflow: "hidden" }}>
        <View style={{ flexDirection: "row", paddingVertical: 10 }}>
          {[words.slice(0, half), words.slice(half)].map((column, side) => (
            <View key={side} style={{ flex: 1, paddingHorizontal: 16, borderLeftWidth: side, borderLeftColor: colors.line }}>
              {column.map((word, i) => (
                <View key={i} accessible accessibilityLabel={`${side * half + i + 1}. ${word}`} style={{ flexDirection: "row", alignItems: "center", height: 34, gap: 10 }}>
                  <T v="small" c={colors.subtle} maxFontSizeMultiplier={1.1} style={{ width: 20, textAlign: "right" }}>{side * half + i + 1}</T>
                  <T v="mono" c={colors.text} maxFontSizeMultiplier={1.15} style={{ fontSize: 15.5 }}>{word}</T>
                </View>
              ))}
            </View>
          ))}
        </View>
        <Press label="Copy all the words" scale={0.985} onPress={() => copySecret(words.join(" "), "Words copied")} style={{ height: 54, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 9, borderTopWidth: 1, borderTopColor: colors.line }}>
          <Icon name="copy" size={18} color={colors.text} />
          <T v="row">Copy</T>
        </Press>
        </View>
      </Page>
    );
  }

  if (step === "quiz") {
    const ask = asks[asked];
    return (
      <Page onBack={back} at={3} foot={<Button kind="ghost" label="See the words again" onPress={() => to("words")} />}>
        <NoScreenshots tag="backup-quiz" />
        <View style={{ flex: 1, justifyContent: "center", gap: 22 }}>
          {ask ? (
            <Rise key={asked} style={{ gap: 26 }}>
              <T v="display" center accessibilityRole="header">Which is word {ask.at + 1}?</T>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                {ask.options.map((word) => (
                  <Press key={word} label={word} onPress={() => void answer(word)} style={{ flexGrow: 1, flexBasis: "46%", height: 64, borderRadius: radius.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, alignItems: "center", justifyContent: "center" }}><T v="mono" c={colors.text} style={{ fontSize: 17 }}>{word}</T></Press>
                ))}
              </View>
            </Rise>
          ) : null}
          {wrong ? <Notice>Those words do not match. Check your written copy.</Notice> : null}
        </View>
      </Page>
    );
  }

  return (
    <Page foot={<><Button icon="fingerprint" busy={busy} label="Turn it on" onPress={() => void run(async () => { await session.setBiometric(true, password); session.confirmBackup(); })} /><Button kind="ghost" label="Not now" disabled={busy} onPress={session.confirmBackup} /></>}>
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 18 }}>
        <Icon name="fingerprint" size={104} weight={1.2} color={colors.focus} />
        <T v="display" center>Open with your fingerprint?</T>
        <T v="body" center>Faster than typing your password.</T>
        <Notice>{error}</Notice>
      </View>
    </Page>
  );
}

function Unlock() {
  const session = useSession();
  const { width, height } = useWindowDimensions();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [shatter, setShatter] = useState(0);
  const prompted = useRef(false);
  const finger = session.meta.biometric;
  const [forgot, setForgot] = useState(false);

  const open = async (how: () => Promise<void>, quiet = false) => {
    setBusy(true);
    setError("");
    try {
      await new Promise((resolve) => setTimeout(resolve, 60));
      await how();
    } catch (err) {
      setBusy(false);
      if (quiet) return;
      haptic.reject();
      setShatter((n) => n + 1);
      setPassword("");
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  useEffect(() => {
    if (!finger || prompted.current) return;
    const ask = () => { if (prompted.current || AppState.currentState !== "active") return; prompted.current = true; void open(session.unlockBiometric, true); };
    const timer = setTimeout(ask, 450);
    const sub = AppState.addEventListener("change", ask);
    return () => { clearTimeout(timer); sub.remove(); };
  }, [finger]);

  const h = Math.min(height * 0.42, 420);
  return (
    <Page foot={
      <View style={{ flexDirection: "row", gap: 10 }}>
        <Button style={{ flex: 1 }} busy={busy} disabled={!password} label={busy ? "Opening" : "Unlock"} onPress={() => void open(() => session.unlock(password))} />
        {finger ? <Press label="Unlock with fingerprint or face" disabled={busy} onPress={() => void open(session.unlockBiometric)} style={{ width: 56, height: 56, borderRadius: radius.md, backgroundColor: colors.raised, alignItems: "center", justifyContent: "center" }}><Icon name="fingerprint" size={26} color={colors.text} /></Press> : null}
      </View>
    }>
      <View style={{ marginHorizontal: -gutter }}><Shy height={h} to={0.5} lift={40}><Lattice size={{ width, height: h }} gather={busy ? 1 : Math.min(0.92, password.length / 9)} shatter={shatter} /></Shy></View>
      <T v="display" center accessibilityRole="header">Welcome back</T>
      <T v="body" center>{session.idleLocked ? "It locked itself to keep you safe." : COPY.unlockPrompt}</T>
      <PasswordField value={password} onChangeText={(text) => { setPassword(text); setError(""); }} placeholder="Password" returnKeyType="go" editable={!busy} onSubmitEditing={() => { if (password) void open(() => session.unlock(password)); }} />
      <Notice>{error}</Notice>
      <Button kind="ghost" label="Forgot password?" disabled={busy} onPress={() => setForgot(true)} />
      <Forgot visible={forgot} count={session.meta.wallets.length} onClose={() => setForgot(false)} onErase={session.eraseAll} />
    </Page>
  );
}

const ERASE_WORD = "ERASE";

/**
 * The password cannot be recovered. What can be done is to take every wallet off this
 * phone and bring it back from its recovery words. This is also how someone deletes all
 * of their data from the app.
 */
function Forgot({ visible, count, onClose, onErase }: { visible: boolean; count: number; onClose: () => void; onErase: () => Promise<void> }) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const close = () => { if (busy) return; setTyped(""); setError(""); onClose(); };
  const erase = async () => {
    setBusy(true);
    setError("");
    try {
      await onErase();
      haptic.confirm();
      setTyped("");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet visible={visible} onClose={close} title="Forgot password">
      <View style={{ gap: 14 }}>
        <T v="body">Nobody can reset it, Aetherbase included. You can erase {count === 1 ? "this wallet" : `all ${count} wallets`} from this phone and then restore {count === 1 ? "it" : "each one"} with its recovery words.</T>
        <Notice tone="warning">Your money stays where it is. Without the recovery words or private key, a wallet you erase is gone for good.</Notice>
        <T v="small">This also removes your address book, history and settings from this phone.</T>
        <Field label={`Type ${ERASE_WORD} to confirm`} value={typed} onChangeText={setTyped} autoCapitalize="characters" autoCorrect={false} editable={!busy} />
        <Notice>{error}</Notice>
        <Button kind="danger" icon="trash" busy={busy} disabled={typed.trim().toUpperCase() !== ERASE_WORD} label="Erase this phone's wallets" onPress={() => void erase()} />
        <Button kind="ghost" label="Keep them" disabled={busy} onPress={close} />
      </View>
    </Sheet>
  );
}
