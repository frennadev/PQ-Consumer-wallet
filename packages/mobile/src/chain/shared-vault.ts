import {
  MODE_MULTISIG, PROP_ACTIVE, b58encode, findMsigPda, findProposalPda, findVaultPda,
  pendingHash, readMode, readMsigNextProposal, readProposal,
} from "../../../extension/src/shared/solana-vault";
import type { VaultKeys } from "../crypto/keys";
import { base64ToBytes, rpc } from "./rpc";

export async function falconInviteFingerprint(keys: VaultKeys): Promise<string> {
  const hash = pendingHash(keys.edPublic, keys.falconPublic);
  return Buffer.from(hash).toString("hex");
}

export async function listSharedProposals(keys: VaultKeys): Promise<{ shared: boolean; proposals: { id: string; lines: { label: string; value: string }[] }[] }> {
  const vault = findVaultPda(keys.edPublic).address;
  const vaultInfo = await rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [b58encode(vault), { encoding: "base64" }]);
  const vaultRaw = vaultInfo.value?.data?.[0] ? base64ToBytes(vaultInfo.value.data[0]) : null;
  if (!vaultRaw || readMode(vaultRaw) !== MODE_MULTISIG) return { shared: false, proposals: [] };
  const msig = findMsigPda(vault).address;
  const msigInfo = await rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [b58encode(msig), { encoding: "base64" }]);
  const msigRaw = msigInfo.value?.data?.[0] ? base64ToBytes(msigInfo.value.data[0]) : null;
  if (!msigRaw) return { shared: true, proposals: [] };
  const next = readMsigNextProposal(msigRaw);
  const proposals = [];
  for (let id = 0n; id < next; id++) {
    const addr = findProposalPda(vault, id).address;
    const propInfo = await rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [b58encode(addr), { encoding: "base64" }]);
    if (!propInfo.value?.data?.[0]) continue;
    const view = readProposal(base64ToBytes(propInfo.value.data[0]));
    if (view.status !== PROP_ACTIVE) continue;
    proposals.push({ id: id.toString(), lines: [{ label: "Proposal", value: `#${id}` }] });
  }
  return { shared: true, proposals };
}