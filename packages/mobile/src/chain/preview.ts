import { previewToJson, unavailablePreview, type SignPreviewJson } from "../../../extension/src/shared/solana-preview";
import { parseWithTables, previewWrapped, type PreviewCall } from "../../../extension/src/shared/solana-preview-run";
import { findPursePda, b58decode, b58encode } from "../../../extension/src/shared/solana-vault";
import { rpc } from "./rpc";
import { dropHold, holdTransaction, takeHold } from "./hold";

const call: PreviewCall = (method, params) => rpc(method, params);

export async function previewHeld(holdId: string): Promise<SignPreviewJson> {
  const item = takeHold(holdId);
  if (!item) return unavailablePreview();
  const requested = [];
  for (const tx of item.requested) {
    try {
      const bytes = Uint8Array.from(atob(tx), (ch) => ch.charCodeAt(0));
      const parsed = await parseWithTables(bytes, call);
      if (parsed) requested.push(parsed);
    } catch {
      /* warnings still run from the wrapped packet */
    }
  }
  try {
    const preview = await previewWrapped({
      owner: item.owner,
      purse: item.purse ?? (item.imported ? item.owner : b58encode(findPursePda(b58decode(item.owner)).address)),
      wrapped: item.bytes,
      requested,
      call,
      rebuild: item.rebuild,
    });
    return previewToJson(preview);
  } catch {
    return unavailablePreview();
  }
}

export async function previewBytes(args: {
  owner: string;
  purse?: string | null;
  bytes: Uint8Array;
  imported?: boolean;
  requested?: string[];
}): Promise<SignPreviewJson> {
  const id = holdTransaction({
    bytes: args.bytes,
    owner: args.owner,
    purse: args.purse ?? null,
    imported: !!args.imported,
    requested: args.requested ?? [],
  });
  try {
    return await previewHeld(id);
  } finally {
    dropHold(id);
  }
}
