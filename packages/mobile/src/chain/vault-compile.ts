import { compileDappWrap, swapCpiAction } from "../../../extension/src/shared/solana-swap";
import type { DappPlan } from "../../../extension/src/shared/solana-dapp";
import type { AddressLookup } from "../../../extension/src/shared/solana-tx";
import {
  b58encode,
  findPursePda,
  solTransferAction,
  splitSolSend,
  splTransferAction,
} from "../../../extension/src/shared/solana-vault";
import type { VaultKeys } from "../crypto/keys";
import { bytesToBase64 } from "./rpc";
import {
  compileSigned,
  purseNeedsSeed,
  solPools,
  solSpendMany,
  solSpendTx,
  splSpendTx,
} from "./vault";

export async function compileVaultAction(keys: VaultKeys, plan: DappPlan, lookups: AddressLookup[]): Promise<Uint8Array> {
  const overviewNonce = await import("./overview").then((mod) => mod.vaultOverview(keys.address));
  const nonce = BigInt(overviewNonce.nonce);
  const purse = findPursePda(keys.vault).address;
  const pools = plan.kind === "sol" || plan.kind === "cpi" ? await solPools(keys.address) : null;
  const solParts =
    plan.kind === "sol" && pools
      ? splitSolSend(plan.lamports, pools.vaultFree, pools.purseFree) ?? [{ amount: plan.lamports, fromPurse: true }]
      : [];
  const usesPurse =
    solParts.some((part) => part.fromPurse) ||
    (plan.kind === "cpi" && plan.instructions.some((ix) => ix.accounts.some((account) => b58encode(account.key) === b58encode(purse))));
  const seedPurse = usesPurse ? await purseNeedsSeed(purse) : false;
  let action: Uint8Array;
  if (plan.kind === "sol") action = solTransferAction(plan.dest, plan.lamports);
  else if (plan.kind === "spl") action = splTransferAction(plan.program, plan.source, plan.dest, plan.amount);
  else {
    action = swapCpiAction(
      keys.vault,
      plan.instructions.map((ix) => ({
        programId: b58encode(ix.program),
        data: bytesToBase64(ix.data),
        accounts: ix.accounts.map((account) => ({
          pubkey: b58encode(account.key),
          isSigner: account.signer,
          isWritable: account.writable,
        })),
      })),
      usesPurse ? purse : undefined,
    );
  }
  const needSweep = usesPurse && plan.kind === "cpi" && !!pools && pools.vaultFree > 0n;
  const seedLamports = usesPurse && pools ? pools.purseRent : 0n;
  return compileSigned(
    keys,
    needSweep
      ? [{ nonce, action: solTransferAction(keys.vault, 0n) }, { nonce: nonce + 1n, action }]
      : plan.kind === "sol"
        ? solParts.map((part, i) => ({ nonce: nonce + BigInt(i), action: solTransferAction(plan.dest, part.amount) }))
        : [{ nonce, action }],
    false,
    ({ feePayer, blockhash, datas }) => {
      if (plan.kind === "sol") {
        return solParts.length > 1
          ? solSpendMany(feePayer, keys.vault, plan.dest, purse, blockhash, datas, solParts.map((part) => part.fromPurse), seedPurse, seedLamports || 1n)
          : solSpendTx(feePayer, keys.vault, plan.dest, purse, blockhash, datas[0]!, seedPurse, solParts[0]?.fromPurse ?? true, seedLamports || 1n);
      }
      if (plan.kind === "spl") return splSpendTx(feePayer, keys.vault, plan.source, plan.dest, plan.program, blockhash, datas[0]!);
      if (plan.kind !== "cpi") throw new Error("this transaction cannot be wrapped");
      return compileDappWrap({
        feePayer,
        vault: keys.vault,
        purse: usesPurse ? purse : undefined,
        blockhash,
        spendData: datas[datas.length - 1]!,
        inner: plan.instructions.map((ix) => ({
          programId: b58encode(ix.program),
          data: bytesToBase64(ix.data),
          accounts: ix.accounts.map((account) => ({
            pubkey: b58encode(account.key),
            isSigner: account.signer,
            isWritable: account.writable,
          })),
        })),
        lookups,
        seedPurse,
        seedLamports: Number(seedLamports || 0),
        sweepData: needSweep ? datas[0] : undefined,
      });
    },
  );
}
