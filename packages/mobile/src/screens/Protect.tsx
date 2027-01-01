import { useEffect, useState } from "react";
import { View } from "react-native";
import { COPY } from "../copy";
import { seedFromMnemonic, vaultKeysFromSeed, wipeKeys } from "../crypto/keys";
import { ensureVaultReady, moveText, reviewProtectMove, stepProtectMove, type ProtectReview } from "../chain/protect";
import { vaultOverview } from "../chain/overview";
import { resolveVaultScheme } from "../chain/scheme";
import { base64ToBytes, rpc } from "../chain/rpc";
import { useSession } from "../state/session";
import { DiscPair } from "../ui/glass";
import { haptic } from "../ui/haptics";
import { Finish } from "../ui/money";
import { Bone } from "../ui/motion";
import { SheetScroll, useSheetLock } from "../ui/overlay";
import { Button, Notice } from "../ui/primitives";
import { Line } from "../ui/SignPreview";
import { SlideToSign } from "../ui/SlideToSign";
import { T } from "../ui/text";

export function Protect({ onClose, onCreate }: { onClose: () => void; onCreate: () => void }) {
  const session = useSession();
  const [review, setReview] = useState<ProtectReview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const from = session.wallet;
  const vault = session.meta.wallets.find((row) => row.kind === "vault");
  useSheetLock(busy);

  useEffect(() => {
    if (!from || from.kind !== "imported" || !vault) return;
    let live = true;
    reviewProtectMove(from.address, vault.address).then((next) => { if (live) setReview(next); }).catch((err) => { if (live) setError(err instanceof Error ? err.message : String(err)); });
    return () => { live = false; };
  }, [from?.address, vault?.address]);

  const run = async () => {
    if (!from || !vault) return;
    setBusy(true);
    setError("");
    try {
      const words = await session.mnemonicFor(vault.id).catch(() => null);
      if (!words) throw new Error("Unlock the vault wallet to receive these funds.");
      const seed = seedFromMnemonic(words);
      // Older records may still store the Falcon PDA. When scheme is missing, check
      // both the Falcon vault and the pure ML-DSA vault on chain before choosing.
      const falconKeys = vaultKeysFromSeed(seed, vault.identityIndex, vault.signingIndex, "falcon");
      const mldsaKeys = vaultKeysFromSeed(seed, vault.identityIndex, vault.signingIndex, "mldsa");
      const [falconInfo, mldsaInfo] = await Promise.all([
        rpc<{ value: { data?: [string, string] } | null }>("getAccountInfo", [falconKeys.address, { encoding: "base64" }]),
        rpc<{ value: { data?: [string, string] } | null }>("getAccountInfo", [mldsaKeys.address, { encoding: "base64" }]),
      ]);
      const falconData = falconInfo.value?.data?.[0] ? base64ToBytes(falconInfo.value.data[0]) : null;
      const mldsaData = mldsaInfo.value?.data?.[0] ? base64ToBytes(mldsaInfo.value.data[0]) : null;
      if (!falconData && !mldsaData) {
        const overview = await vaultOverview(vault.address);
        if (overview.error) throw new Error("Could not read the vault from the network. Try again.");
      }
      const scheme = resolveVaultScheme(vault.scheme, falconData, mldsaData);
      const keys = scheme === "mldsa" ? mldsaKeys : falconKeys;
      wipeKeys(scheme === "mldsa" ? falconKeys : mldsaKeys);
      try {
        if (scheme === "mldsa") {
          await ensureVaultReady(keys, true);
          // Persist scheme + rematerialized pure PDA before moving funds.
          await session.updateVaultRecord({ scheme: "mldsa", address: keys.address });
        } else {
          await ensureVaultReady(keys, false);
        }
        const secret = session.importedSecret();
        if (!secret) throw new Error("Unlock the wallet first.");
        const dest = keys.address;
        let finished = false;
        for (let i = 0; i < 12 && !finished; i++) finished = (await stepProtectMove(secret, from.address, dest)).done;
        if (!finished) throw new Error("Some coins are still here. Slide again to move the rest.");
        haptic.confirm();
        setDone(true);
      } finally {
        keys.edSecret.fill(0);
        keys.signSecret.fill(0);
        keys.falconSecret.fill(0);
        void session.refresh();
      }
    } catch (err) {
      haptic.reject();
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (done) return <Finish art={<DiscPair size={230} lights="two" tilt />} title="Protected" note={`Your money is now in ${vault?.name}.`}><Button label="Done" onPress={onClose} /></Finish>;
  return (
    <View style={{ flex: 1 }}>
      <SheetScroll style={{ flex: 1 }} contentContainerStyle={{ gap: 18, paddingBottom: 20 }}>
        <DiscPair size={200} lights={vault ? "two" : "one"} busy={busy} style={{ alignSelf: "center", marginVertical: 18 }} />
        <T v="display" center>{COPY.moveToVault}</T>
        <T v="body" center>{vault ? `Everything here moves to ${vault.name}. That is a different address.` : "First create a wallet with a vault. Then your coins can move into it."}</T>
        {vault && !review && !error ? <View style={{ gap: 14 }}><Bone w="100%" /><Bone w="70%" /></View> : null}
        {review ? <View>{review.moves.map((row) => <Line key={row.mint} label={row.symbol} value={moveText(row)} />)}<Line label="Network fee" value="Paid by Aetherbase" /></View> : null}
        {review?.empty ? <Notice tone="quiet">There is nothing here to move yet.</Notice> : null}
        <Notice>{error}</Notice>
      </SheetScroll>
      {vault ? <SlideToSign label="Slide to move" busyLabel="Moving" busy={busy} disabled={!review || review.empty} single onSign={() => void run()} /> : <Button label={COPY.createNewWallet} onPress={onCreate} />}
    </View>
  );
}
