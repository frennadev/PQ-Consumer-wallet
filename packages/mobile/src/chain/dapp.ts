import {
  payWithPurse,
  readDappTransaction,
  routeAtaOpens,
  type DappPlan,
} from "../../../extension/src/shared/solana-dapp";
import { lookupAddresses, type AddressLookup } from "../../../extension/src/shared/solana-tx";
import { rfqRouteMessage } from "../../../extension/src/shared/solana-swap";
import { b58decode, b58encode, findPursePda, isVaultDomain } from "../../../extension/src/shared/solana-vault";
import { formatToken } from "../../../extension/src/shared/solana-ux";
import { signEd25519 } from "../../../kit/src/solana";
import { signImportedTransaction } from "../../../extension/src/shared/solana-txsign";
import { unavailablePreview, type SignPreviewJson } from "../../../extension/src/shared/solana-preview";
import type { VaultKeys } from "../crypto/keys";
import { vaultOverview } from "./overview";
import { relay } from "./relayer";
import { buildHolderProof } from "./holder";
import { base64ToBytes, bytesToBase64, rpc } from "./rpc";
import { dropHold, holdTransaction, takeHold } from "./hold";
import { previewHeld } from "./preview";
import { compileVaultAction } from "./vault-compile";
import type { Preview } from "./vault";

export interface PreparedDapp {
  holdId: string;
  preview: Preview;
  signPreview: SignPreviewJson;
  blocked?: string;
}

async function lookupTable(key: Uint8Array): Promise<Uint8Array[]> {
  const info = await rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [b58encode(key), { encoding: "base64" }]);
  if (!info.value?.data?.[0]) throw new Error("An address lookup table could not be loaded.");
  return lookupAddresses(base64ToBytes(info.value.data[0]));
}

export async function prepareVaultDapp(keys: VaultKeys, transactions: string[]): Promise<PreparedDapp> {
  const overview = await vaultOverview(keys.address);
  if (!overview.exists) throw new Error("Set up your vault before connecting a site.");
  const vault = keys.vault;
  const plans: { plan: DappPlan; lookups: AddressLookup[]; requested: string }[] = [];
  for (const tx of transactions) {
    const bytes = base64ToBytes(tx);
    let read = readDappTransaction(bytes, vault);
    const lookups: AddressLookup[] = [];
    if (!read.ok && read.lookupKeys?.length) {
      const tables: Uint8Array[][] = [];
      for (const key of read.lookupKeys) {
        const addresses = await lookupTable(key);
        tables.push(addresses);
        lookups.push({ key, addresses });
      }
      read = readDappTransaction(bytes, vault, tables);
    }
    if (!read.ok) {
      return {
        holdId: "",
        preview: { lines: [{ label: "Cannot wrap", value: read.message }], signatures: [], feePayer: "" },
        signPreview: unavailablePreview(),
        blocked: read.message,
      };
    }
    plans.push({ plan: read.plan, lookups, requested: tx });
  }
  const rfq = rfqRouteMessage(plans.flatMap((item) => (item.plan.kind === "cpi" ? item.plan.instructions.map((ix) => b58encode(ix.program)) : [])));
  if (rfq) {
    return {
      holdId: "",
      preview: { lines: [{ label: "JupiterZ", value: rfq }], signatures: [], feePayer: "" },
      signPreview: unavailablePreview(),
      blocked: rfq,
    };
  }
  const first = plans[0]!.plan;
  const purse = findPursePda(vault).address;
  const opened = first.kind === "cpi" ? routeAtaOpens(first.instructions, vault) : [];
  const plan =
    first.kind === "cpi"
      ? { kind: "cpi" as const, instructions: payWithPurse([...opened, ...first.instructions], vault, purse) }
      : first;
  const bytes = await compileVaultAction(keys, plan, plans[0]!.lookups);
  const holdId = holdTransaction({
    bytes,
    owner: keys.address,
    purse: b58encode(purse),
    imported: false,
    requested: transactions,
  });
  const signPreview = await previewHeld(holdId);
  const lines = [
    ...(plan.kind === "sol"
      ? [
          { label: "Amount", value: `${formatToken(plan.lamports, 9, 9)} SOL` },
          { label: "To", value: b58encode(plan.dest) },
        ]
      : plan.kind === "spl"
        ? [
            { label: "Amount", value: `${plan.amount.toString()} token units` },
            { label: "To", value: b58encode(plan.dest) },
          ]
        : [{ label: "Action", value: "Run a program from the vault" }]),
    { label: "Network fee", value: "Paid by the relayer" },
    { label: "Signatures", value: overview.scheme === "mldsa" ? "ML-DSA-44" : "Ed25519 + Falcon-512" },
  ];
  return {
    holdId,
    preview: { lines, signatures: overview.scheme === "mldsa" ? ["ML-DSA-44"] : ["Ed25519", "Falcon-512"], feePayer: "Relayer submits this" },
    signPreview,
  };
}

export async function prepareImportedDapp(secret: Uint8Array, address: string, transactions: string[]): Promise<PreparedDapp> {
  const tx = transactions[0];
  if (!tx) throw new Error("transaction is missing");
  const bytes = base64ToBytes(tx);
  const signed = signImportedTransaction(bytes, secret);
  const holdId = holdTransaction({
    bytes: signed,
    owner: address,
    purse: null,
    imported: true,
    requested: transactions,
  });
  return {
    holdId,
    preview: {
      lines: [
        { label: "Action", value: "Sign a site transaction" },
        { label: "Network fee", value: "Paid by this account" },
        { label: "Scheme", value: "Ed25519. Not post-quantum." },
      ],
      signatures: ["Ed25519"],
      feePayer: "This account pays the network fee",
    },
    signPreview: await previewHeld(holdId),
  };
}

export async function submitDappHold(holdId: string, keys: VaultKeys | null, imported: boolean): Promise<string> {
  const item = takeHold(holdId);
  if (!item) throw new Error("This review expired. Try again.");
  try {
    if (imported) {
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

export function signDappMessage(keys: VaultKeys | null, importedSecret: Uint8Array | null, message: Uint8Array): Uint8Array {
  if (isVaultDomain(message)) throw new Error("This message is a vault authorization, so it is not signed here.");
  if (importedSecret) return signEd25519(message, importedSecret.slice(0, 32));
  if (!keys) throw new Error("Unlock the wallet first.");
  return signEd25519(message, keys.edSecret);
}

export { b58decode };
