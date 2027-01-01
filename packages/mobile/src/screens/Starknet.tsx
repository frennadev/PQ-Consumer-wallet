import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import { formatToken } from "../../../extension/src/shared/solana-ux";
import { nextStarknetStep, type StarknetStep } from "../chain/starknet";
import { plainError } from "../chain/networks";
import { COPY } from "../copy";
import { useSession } from "../state/session";
import { DiscPair } from "../ui/glass";
import { haptic } from "../ui/haptics";
import { Finish } from "../ui/money";
import { Bone } from "../ui/motion";
import { useSheetLock } from "../ui/overlay";
import { Button, Notice } from "../ui/primitives";
import { Line } from "../ui/SignPreview";
import { SlideToSign } from "../ui/SlideToSign";
import { T } from "../ui/text";

/** Switching a Starknet wallet on, then giving it its second key. Each is one slide, priced first. */
export function Starknet({ onClose, onReceive }: { onClose: () => void; onReceive: () => void }) {
  const session = useSession();
  const [step, setStep] = useState<StarknetStep | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const walletId = session.wallet?.id ?? "";
  const held = session.sides.starknet.coins?.find((coin) => coin.mint === "starknet:STRK")?.amount;
  useSheetLock(busy);

  const load = useCallback(async () => {
    setError("");
    setStep(null);
    try {
      const next = await nextStarknetStep(walletId);
      if (next) setStep(next);
      else setDone(true);
    } catch (err) {
      setError(plainError(err, "starknet"));
    }
  }, [walletId]);
  // Again when STRK arrives: the sheet moves on by itself.
  useEffect(() => { if (!busy) void load(); }, [load, held]);

  const run = async () => {
    if (!step || step.kind === "add") return;
    setBusy(true);
    setError("");
    try {
      await step.go();
      haptic.confirm();
      void session.refresh();
      await load();
    } catch (err) {
      haptic.reject();
      const said = plainError(err, "starknet");
      await load();
      setError(said);
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return <View style={{ height: 430 }}><Finish art={<DiscPair size={220} lights="two" tilt />} title="Protected" note="Your Starknet money now needs both keys to move."><Button label="Done" onPress={onClose} /></Finish></View>;
  }
  const protect = step?.kind === "protect" || (step?.kind === "add" && session.sides.starknet.stage !== "off");
  const add = step?.kind === "add" ? step : null;
  return (
    <View style={{ gap: 18 }}>
      <DiscPair size={190} lights={busy && protect ? "two" : "one"} busy={busy} style={{ alignSelf: "center", marginVertical: 12 }} />
      <T v="display" center>{protect ? "Make Starknet quantum-safe" : "Switch on Starknet"}</T>
      <T v="body" center>{add ? `Starknet charges a small fee for this. Add at least ${formatToken(add.need + add.need / 10n, 18, 2)} STRK and come back.` : protect ? "Add your second key, so it takes both to move your money." : step && "sponsored" in step && step.sponsored ? "No STRK needed for this step. Then you can send and swap here." : "One small fee, once. Then you can send and swap here."}</T>
      <View>
        {!step ? (error ? null : <View style={{ gap: 16, paddingVertical: 10 }}><Bone w="100%" /></View>)
          : step.kind === "add" ? <Line label="You have" value={`${formatToken(step.have, 18)} STRK`} />
            : step.sponsored
              ? <Line label="Network fee" value="Sponsored" />
              : <><Line label="Network fee" value={`about ${step.fee}`} /><Line label="Never more than" value={step.most} /></>}
      </View>
      <Notice>{error}</Notice>
      {!step ? (error ? <Button kind="secondary" icon="rotate" label="Try again" onPress={() => void load()} /> : null)
        : add ? <Button icon="receive" label="Add STRK" onPress={onReceive} />
          : <SlideToSign single={!protect} label={protect ? "Slide to protect" : "Slide to switch on"} busyLabel={protect ? "Protecting" : "Switching on"} busy={busy} onSign={() => void run()} />}
      {add ? <Button kind="ghost" label={COPY.cancel} onPress={onClose} /> : null}
    </View>
  );
}
