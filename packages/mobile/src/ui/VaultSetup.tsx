import { useState } from "react";
import { View } from "react-native";
import { createVault } from "../chain/vault";
import { mldsaCreateAllowed } from "../../../extension/src/shared/solana-net";
import { useSession } from "../state/session";
import { DiscPair } from "./glass";
import { haptic } from "./haptics";
import { Finish } from "./money";
import { useSheetLock } from "./overlay";
import { Button, Notice } from "./primitives";
import { Line } from "./SignPreview";
import { SlideToSign } from "./SlideToSign";
import { T } from "./text";

/** Turning protection on: the cost, then one slide. */
export function VaultSetup({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const onTestNetwork = mldsaCreateAllowed(session.meta.mldsaHybridVaults, session.meta.cluster);
  useSheetLock(busy);
  const run = async () => {
    setBusy(true);
    setError("");
    try {
      if (!onTestNetwork) throw new Error("Creating a vault is only available on the test network for now.");
      const keys = session.vaultKeys();
      if (!keys) throw new Error("Unlock the wallet first.");
      await createVault(keys, "mldsa", true);
      // Rematerialize so session keys / address use the pure ML-DSA PDA.
      await session.updateVaultRecord({ scheme: "mldsa", address: keys.address });
      haptic.confirm();
      setDone(true);
      void session.refresh();
    } catch (err) {
      haptic.reject();
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  if (done) {
    return (
      <View style={{ height: 430 }}>
        <Finish
          art={<DiscPair size={220} lights="two" tilt />}
          title="Protected"
          note="Your money now needs the extra-strong signature to move."
        >
          <Button label="Done" onPress={onClose} />
        </Finish>
      </View>
    );
  }
  return (
    <View style={{ gap: 18 }}>
      <DiscPair size={210} lights={busy ? "two" : "one"} busy={busy} style={{ alignSelf: "center", marginVertical: 14 }} />
      <T v="display" center>Turn on quantum protection</T>
      <T v="body" center>An extra-strong signature guards your money. You set it up once.</T>
      <View><Line label="Cost" value="You pay network rent" /></View>
      <Notice>{error}</Notice>
      <SlideToSign label="Slide to turn on" busyLabel="Turning on" busy={busy} onSign={() => void run()} />
    </View>
  );
}
