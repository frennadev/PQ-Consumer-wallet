import type { VaultKeys } from "../crypto/keys";
import { findPursePda, b58encode } from "../../../extension/src/shared/solana-vault";
import { buildHolderProof } from "./holder";
import { dropHold, holdTransaction, takeHold } from "./hold";
import { previewHeld } from "./preview";
import { relay } from "./relayer";
import { bytesToBase64, rpc } from "./rpc";
import type { Preview } from "./vault";
import type { SignPreviewJson } from "../../../extension/src/shared/solana-preview";

export interface PreparedSpend {
  holdId: string;
  preview: Preview;
  signPreview: SignPreviewJson;
}

export async function holdAndPreview(args: {
  bytes: Uint8Array;
  owner: string;
  imported: boolean;
  preview: Preview;
}): Promise<PreparedSpend> {
  const purse = args.imported ? null : b58encode(findPursePda((await import("../../../extension/src/shared/solana-vault")).b58decode(args.owner)).address);
  const holdId = holdTransaction({
    bytes: args.bytes,
    owner: args.owner,
    purse,
    imported: args.imported,
    requested: [],
  });
  return { holdId, preview: args.preview, signPreview: await previewHeld(holdId) };
}

export async function submitHeld(holdId: string, keys: VaultKeys | null, importedSecret: Uint8Array | null): Promise<string> {
  const item = takeHold(holdId);
  if (!item) throw new Error("This review expired. Try again.");
  try {
    if (item.imported) {
      if (!importedSecret) throw new Error("Unlock the wallet first.");
      const signature = await rpc<string>("sendTransaction", [bytesToBase64(item.bytes), { encoding: "base64", skipPreflight: false }]);
      if (!signature) throw new Error("Solana did not accept the transaction.");
      return signature;
    }
    if (!keys) throw new Error("Unlock the wallet first.");
    return await relay(item.bytes, buildHolderProof(keys));
  } finally {
    dropHold(holdId);
  }
}
