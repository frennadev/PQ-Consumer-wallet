import { useState } from "react";
import { View } from "react-native";
import { createVault } from "../chain/vault";
import { mldsaHybridCreateAllowed } from "../../../extension/src/shared/solana-net";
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
  const offerExtra = mldsaHybridCreateAllowed(session.meta.mldsaHybridVaults, session.meta.cluster);
  useSheetLock(busy);
  const run = async () => {
    setBusy(true);
    setError("");
    try {
      const keys = session.vaultKeys();
      if (!keys) throw new Error("Unlock the wallet first.");
      // Under the Devnet flag, new vaults are pure ML-DSA only. Falcon create is legacy elsewhere.
      const scheme = offerExtra ? "mldsa" : "falcon";
      await createVault(keys, scheme, session.meta.mldsaHybridVaults === true);
      // Rematerialize so session keys / address use the pure ML-DSA PDA.
      if (scheme === "mldsa") await session.updateVaultRecord({ scheme: "mldsa" });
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
          note={offerExtra ? "Your money now needs the extra-strong signature to move." : "Your money now needs both keys to move."}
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
      <T v="body" center>{offerExtra ? "An extra-strong signature guards your money. You set it up once." : "Two keys guard your money instead of one. You set it up once."}</T>
      <View><Line label="Cost" value={offerExtra ? "You pay network rent" : "Free"} /></View>
      <Notice>{error}</Notice>
      <SlideToSign label="Slide to turn on" busyLabel="Turning on" busy={busy} onSign={() => void run()} />
    </View>
  );
}
