import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { COPY } from "../copy";
import { addressesFromMnemonic } from "../../../extension/src/shared/solana-import";
import { useSession } from "../state/session";
import { colors } from "../theme";
import { ErrorText, Field, GhostButton, Lede, PrimaryButton, Screen, Title } from "../ui/primitives";
import { LatticeHero } from "../ui/icons";
import { LatticeHeroBackdrop } from "../ui/motion";

type Step = "welcome" | "create-pass" | "backup" | "import" | "unlock";

function initialStep(hasWallet: boolean, pendingBackup: string | null, locked: boolean): Step {
  if (pendingBackup) return "backup";
  if (hasWallet && locked) return "unlock";
  return "welcome";
}

export function Onboarding() {
  const session = useSession();
  const [step, setStep] = useState<Step>(() => initialStep(session.meta.wallets.length > 0, session.pendingBackup, session.locked));
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [words, setWords] = useState("");
  const [importText, setImportText] = useState("");
  const [derivation, setDerivation] = useState<"phantom" | "solflare">("phantom");
  const [index, setIndex] = useState(0);
  const [choices, setChoices] = useState<{ kind: "phantom" | "solflare"; index: number; address: string; label: string }[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const shownError = error || session.error;
  const insets = useSafeAreaInsets();

  useEffect(() => {
    const words = importText.trim();
    if (words.split(/\s+/).length < 12) {
      setChoices([]);
      return;
    }
    try {
      setChoices(addressesFromMnemonic(words, 5));
    } catch {
      setChoices([]);
    }
  }, [importText]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (session.pendingBackup || step === "backup") {
    const shown = words || session.pendingBackup || "";
    return (
      <Screen style={{ paddingTop: Math.max(insets.top, 24) + 24, paddingBottom: insets.bottom + 28 }}>
        <Title>{COPY.backupTitle}</Title>
        <Lede>{COPY.backupLede}</Lede>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 16 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {shown.split(" ").map((word, i) => (
              <View key={`${word}-${i}`} style={{ width: "30%", backgroundColor: colors.surface, borderRadius: 8, padding: 10, borderWidth: 1, borderColor: colors.line }}>
                <Text style={{ color: colors.subtle, fontSize: 11 }}>{i + 1}</Text>
                <Text style={{ color: colors.text, fontFamily: "monospace", marginTop: 2 }}>{word}</Text>
              </View>
            ))}
          </View>
        </ScrollView>
        <View style={{ paddingTop: 12, paddingBottom: 8 }}>
          <PrimaryButton
            label={COPY.backupConfirm}
            onPress={() => {
              session.confirmBackup();
              setStep("welcome");
            }}
          />
        </View>
      </Screen>
    );
  }

  if ((session.locked && session.wallet) || step === "unlock") {
    return (
      <Screen style={{ paddingTop: 72 }}>
        <View style={{ height: 120, marginBottom: 16, borderRadius: 22, overflow: "hidden", borderWidth: 1, borderColor: colors.violetLine }}>
          <LatticeHeroBackdrop height={120} />
        </View>
        <Title>{COPY.unlockTitle}</Title>
        <Lede>{session.idleLocked ? COPY.unlockIdle : COPY.unlockPrompt}</Lede>
        <Field secureTextEntry value={password} onChangeText={setPassword} placeholder="Password" />
        <ErrorText>{shownError}</ErrorText>
        <PrimaryButton
          label={busy ? "Unlocking…" : "Unlock"}
          disabled={busy}
          onPress={() =>
            run(async () => {
              if (!password) throw new Error("Enter the password for this phone.");
              await session.unlock(password);
            })
          }
        />
        {session.meta.biometric ? (
          <>
            <View style={{ height: 10 }} />
            <GhostButton
              label="Unlock with biometrics"
              onPress={() =>
                run(async () => {
                  await session.unlockBiometric();
                })
              }
            />
          </>
        ) : null}
      </Screen>
    );
  }

  if (step === "create-pass") {
    return (
      <Screen style={{ paddingTop: 56 }}>
        <Title>{COPY.passwordTitle}</Title>
        <Lede>{COPY.passwordLede}</Lede>
        <Field secureTextEntry value={password} onChangeText={setPassword} placeholder="Password" />
        <Field secureTextEntry value={confirm} onChangeText={setConfirm} placeholder="Confirm password" />
        <ErrorText>{shownError}</ErrorText>
        <PrimaryButton
          label={busy ? "Creating…" : COPY.createWallet}
          disabled={busy}
          onPress={() =>
            run(async () => {
              if (password !== confirm) throw new Error("Those passwords do not match.");
              const next = await session.createWallet(password);
              setWords(next);
              setStep("backup");
            })
          }
        />
        <View style={{ height: 10 }} />
        <GhostButton label="Back" onPress={() => setStep("welcome")} />
      </Screen>
    );
  }

  if (step === "import") {
    return (
      <Screen style={{ paddingTop: 56 }}>
        <Title>{COPY.importWallet}</Title>
        <Lede>{COPY.importLede}</Lede>
        <Field value={importText} onChangeText={setImportText} placeholder="Recovery words or private key" autoCapitalize="none" multiline />
        <View style={{ flexDirection: "row", gap: 8, marginBottom: 12 }}>
          {(["phantom", "solflare"] as const).map((kind) => (
            <Pressable
              key={kind}
              onPress={() => setDerivation(kind)}
              style={{
                flex: 1,
                height: 44,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: derivation === kind ? colors.violetLine : colors.lineStrong,
                backgroundColor: derivation === kind ? colors.violetSoft : colors.surface,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Text style={{ color: colors.text, fontWeight: "700" }}>{kind === "phantom" ? "Phantom path" : "Solflare path"}</Text>
            </Pressable>
          ))}
        </View>
        {choices.length ? (
          <ScrollView style={{ maxHeight: 180, marginBottom: 12 }}>
            {choices.map((row) => (
              <Pressable
                key={`${row.kind}-${row.index}`}
                onPress={() => {
                  setDerivation(row.kind);
                  setIndex(row.index);
                }}
                style={{
                  paddingVertical: 10,
                  borderBottomWidth: 1,
                  borderBottomColor: colors.line,
                  backgroundColor: derivation === row.kind && index === row.index ? colors.violetSoft : "transparent",
                }}
              >
                <Text style={{ color: colors.text, fontWeight: "700" }}>{row.label}</Text>
                <Text style={{ color: colors.muted, fontFamily: "monospace", fontSize: 11 }}>{row.address}</Text>
              </Pressable>
            ))}
          </ScrollView>
        ) : (
          <Lede>{derivation === "phantom" ? "Using the Phantom derivation path." : "Using the Solflare derivation path."}</Lede>
        )}
        <Field secureTextEntry value={password} onChangeText={setPassword} placeholder="Password for this phone" />
        <ErrorText>{shownError}</ErrorText>
        <PrimaryButton
          label={busy ? "Importing…" : COPY.importWallet}
          disabled={busy}
          onPress={() => run(async () => session.importWallet(password, importText, undefined, derivation, index))}
        />
        <View style={{ height: 10 }} />
        <GhostButton label="Back" onPress={() => setStep(session.meta.wallets.length ? "unlock" : "welcome")} />
      </Screen>
    );
  }

  return (
    <Screen style={{ paddingTop: 36, paddingBottom: 28 }}>
      <View style={{ height: 188, marginTop: 8, marginBottom: 20, borderRadius: 22, overflow: "hidden", borderWidth: 1, borderColor: colors.violetLine, alignItems: "center", justifyContent: "center" }}>
        <LatticeHeroBackdrop height={188} />
        <LatticeHero />
      </View>
      <Text style={{ color: colors.violet, fontSize: 12, fontWeight: "700", letterSpacing: 1.4, marginBottom: 8 }}>GLASS LATTICE</Text>
      <Title>{COPY.welcomeTitle}</Title>
      <Lede>{COPY.welcomeLede}</Lede>
      <View style={{ flex: 1 }} />
      <PrimaryButton label={COPY.createWallet} onPress={() => setStep("create-pass")} />
      <View style={{ height: 10 }} />
      <GhostButton label={COPY.importWallet} onPress={() => setStep("import")} />
    </Screen>
  );
}
