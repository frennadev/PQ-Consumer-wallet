import { signEd25519 } from "../../../kit/src/solana";
import { SOLANA_PROGRAM_ID, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "../../../extension/src/shared/solana-net";
import {
  CANCEL_RECOVERY,
  CLOSE_VAULT,
  FINISH_RECOVERY,
  START_RECOVERY,
  vaultRentOf,
  associatedTokenAddress,
  b58decode,
  b58encode,
  mldsaPendingHash,
  pendingHash,
  readRentPayer,
  rotateAction,
  setRecoveryAction,
  stageInstruction,
  stageMessage,
  stageMessageMldsa,
  stageMldsaInstruction,
} from "../../../extension/src/shared/solana-vault";
import { compileFitting, V1_COMPUTE_UNITS, V1_LOADED_DATA } from "../../../extension/src/shared/solana-v1";
import { formatToken } from "../../../extension/src/shared/solana-ux";
import type { VaultKeys } from "../crypto/keys";
import { vaultKeysFromSeed, seedFromMnemonic, signVaultMessage } from "../crypto/keys";
import { vaultOverview } from "./overview";
import { relayerInfo, relay } from "./relayer";
import { buildHolderProof } from "./holder";
import { base64ToBytes, concatBytes, rpc } from "./rpc";
import { compileSigned } from "./vault";
import type { Preview } from "./vault";

export interface VaultAdminState {
  signingIndex: number;
  recoveryIndex: number | null;
  pending: { role: "rotate" | "recover"; index: number; hash: string } | null;
  nextIndex: number;
}

export function nextKeyIndex(state: { identityIndex: number; signingIndex: number; recoveryIndex?: number; pending?: { index: number } }): number {
  const used = new Set([state.signingIndex, state.identityIndex]);
  if (state.recoveryIndex != null) used.add(state.recoveryIndex);
  if (state.pending) used.add(state.pending.index);
  let next = state.signingIndex + 1;
  while (used.has(next)) next += 1;
  return next;
}

function vaultOnlyTx(feePayer: Uint8Array, vault: Uint8Array, data: Uint8Array, blockhash: Uint8Array): Uint8Array {
  const program = b58decode(SOLANA_PROGRAM_ID);
  return compileFitting({
    signers: [feePayer],
    writableUnsigned: [vault],
    readonlyUnsigned: [program],
    blockhash,
    instructions: [{ program, accounts: [vault], data }],
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: V1_LOADED_DATA,
  });
}

/** Spend plus optional tag-8 prepares after ML-DSA rotate / arm recovery / finish recovery. */
function vaultAdminTx(
  feePayer: Uint8Array,
  vault: Uint8Array,
  data: Uint8Array,
  blockhash: Uint8Array,
  expand: boolean,
): Uint8Array {
  if (!expand) return vaultOnlyTx(feePayer, vault, data, blockhash);
  const program = b58decode(SOLANA_PROGRAM_ID);
  return compileFitting({
    signers: [feePayer],
    writableUnsigned: [vault],
    readonlyUnsigned: [program],
    blockhash,
    instructions: [
      { program, accounts: [vault], data },
      { program, accounts: [vault], data: Uint8Array.of(8) },
      { program, accounts: [vault], data: Uint8Array.of(8) },
      { program, accounts: [vault], data: Uint8Array.of(8) },
    ],
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: 2 * 1024 * 1024,
  });
}

function sameKey(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sigLabels(scheme: "falcon" | "mldsa" | undefined): string[] {
  return scheme === "mldsa" ? ["ML-DSA-44"] : ["Ed25519", "Falcon-512"];
}

export async function stageVaultKey(
  mnemonic: string,
  keys: VaultKeys,
  role: "rotate" | "recover",
  index: number,
): Promise<{ preview: Preview; hash: string; index: number; signature: string }> {
  const overview = await vaultOverview(keys.address);
  if (!overview.exists) throw new Error("this vault is not on chain yet");
  if (index === keys.signingIndex) throw new Error("pick a different key");
  const scheme = overview.scheme === "mldsa" ? "mldsa" : "falcon";
  const seed = seedFromMnemonic(mnemonic);
  const next = vaultKeysFromSeed(seed, keys.identityIndex, index, scheme);
  seed.fill(0);
  try {
    let data: Uint8Array;
    let hash: string;
    let signatures: string[];
    if (scheme === "mldsa") {
      const message = stageMessageMldsa(keys.vault, keys.mldsaPublic, next.mldsaPublic);
      const signed = signVaultMessage(keys, message, "mldsa");
      data = stageMldsaInstruction(next.mldsaPublic, signed.falcon);
      hash = b58encode(mldsaPendingHash(next.mldsaPublic));
      signatures = ["ML-DSA-44"];
    } else {
      // LEGACY Falcon hybrid stage.
      const message = stageMessage(keys.vault, keys.signPublic, next.signPublic, next.falconPublic);
      const edSig = signEd25519(message, keys.signSecret);
      data = stageInstruction(next.signPublic, next.falconPublic, edSig);
      hash = b58encode(pendingHash(next.signPublic, next.falconPublic));
      signatures = ["Ed25519"];
    }
    const info = await relayerInfo();
    const block = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
    const bytes = vaultOnlyTx(b58decode(info.feePayer), keys.vault, data, b58decode(block.value.blockhash));
    const signature = await relay(bytes, buildHolderProof(keys));
    return {
      preview: {
        lines: [
          { label: "Action", value: role === "rotate" ? "Stage a new signing key" : "Stage a recovery key" },
          { label: "Key", value: `${keys.signingIndex} → ${index}` },
        ],
        signatures,
        feePayer: "Relayer submits this",
      },
      hash,
      index,
      signature,
    };
  } finally {
    next.edSecret.fill(0);
    next.signSecret.fill(0);
    next.falconSecret.fill(0);
    next.mldsaSecret.fill(0);
  }
}

export async function rotateVaultKeys(keys: VaultKeys, pending: { role: "rotate" | "recover"; index: number; hash: string } | undefined): Promise<{ preview: Preview; signature: string; signingIndex: number }> {
  if (!pending || pending.role !== "rotate") throw new Error("stage a new key first");
  const overview = await vaultOverview(keys.address);
  if (!overview.exists) throw new Error("this vault is not on chain yet");
  const scheme = overview.scheme === "mldsa" ? "mldsa" : "falcon";
  const nonce = BigInt(overview.nonce);
  const action = rotateAction(b58decode(pending.hash));
  const bytes = await compileSigned(
    keys,
    [{ nonce, action }],
    false,
    ({ feePayer, blockhash, datas }) => vaultAdminTx(feePayer, keys.vault, datas[0]!, blockhash, scheme === "mldsa"),
  );
  const signature = await relay(bytes, buildHolderProof(keys));
  return {
    preview: {
      lines: [
        { label: "Action", value: "Install the staged key" },
        { label: "Key", value: `${keys.signingIndex} → ${pending.index}` },
      ],
      signatures: sigLabels(scheme),
      feePayer: "Relayer submits this",
    },
    signature,
    signingIndex: pending.index,
  };
}

export async function armRecovery(
  keys: VaultKeys,
  pending: { role: "rotate" | "recover"; index: number; hash: string } | undefined,
  delaySlots: number,
): Promise<{ preview: Preview; signature: string; recoveryIndex: number }> {
  if (!pending || pending.role !== "recover") throw new Error("stage a recovery key first");
  const overview = await vaultOverview(keys.address);
  if (!overview.exists) throw new Error("this vault is not on chain yet");
  const scheme = overview.scheme === "mldsa" ? "mldsa" : "falcon";
  const delay = BigInt(Math.max(0, Math.floor(delaySlots)));
  const action = setRecoveryAction(delay, b58decode(pending.hash));
  const bytes = await compileSigned(
    keys,
    [{ nonce: BigInt(overview.nonce), action }],
    false,
    ({ feePayer, blockhash, datas }) => vaultAdminTx(feePayer, keys.vault, datas[0]!, blockhash, scheme === "mldsa"),
  );
  const signature = await relay(bytes, buildHolderProof(keys));
  return {
    preview: {
      lines: [
        { label: "Action", value: "Arm recovery" },
        { label: "Delay", value: `${delay} slots` },
        { label: "Key", value: String(pending.index) },
      ],
      signatures: sigLabels(scheme),
      feePayer: "Relayer submits this",
    },
    signature,
    recoveryIndex: pending.index,
  };
}

export async function recoveryStep(
  mnemonic: string,
  keys: VaultKeys,
  recoveryIndex: number | undefined,
  kind: "start" | "finish" | "cancel",
): Promise<{ preview: Preview; signature: string; signingIndex?: number }> {
  const overview = await vaultOverview(keys.address);
  if (!overview.exists) throw new Error("this vault is not on chain yet");
  const scheme = overview.scheme === "mldsa" ? "mldsa" : "falcon";
  let signer = keys;
  let wipe: VaultKeys | null = null;
  let action: Uint8Array;
  let tag = 1;
  let lines: { label: string; value: string }[];
  if (kind === "cancel") {
    action = CANCEL_RECOVERY;
    lines = [{ label: "Action", value: "Cancel recovery" }];
  } else {
    if (recoveryIndex == null) throw new Error("arm recovery first");
    const seed = seedFromMnemonic(mnemonic);
    signer = vaultKeysFromSeed(seed, keys.identityIndex, recoveryIndex, scheme);
    seed.fill(0);
    wipe = signer;
    tag = kind === "start" ? 2 : 3;
    action = kind === "start" ? START_RECOVERY : FINISH_RECOVERY;
    lines =
      kind === "start"
        ? [{ label: "Action", value: "Start recovery" }, { label: "Recovery key", value: String(recoveryIndex) }]
        : [{ label: "Action", value: "Finish recovery" }, { label: "Key", value: `${keys.signingIndex} → ${recoveryIndex}` }];
  }
  try {
    const bytes = await compileSigned(
      signer,
      [{ nonce: BigInt(overview.nonce), action, tag }],
      false,
      ({ feePayer, blockhash, datas }) =>
        vaultAdminTx(feePayer, keys.vault, datas[0]!, blockhash, scheme === "mldsa" && kind === "finish"),
    );
    const signature = await relay(bytes, buildHolderProof(keys));
    return {
      preview: { lines, signatures: sigLabels(scheme), feePayer: "Relayer submits this" },
      signature,
      signingIndex: kind === "finish" ? recoveryIndex : undefined,
    };
  } finally {
    if (wipe) {
      wipe.edSecret.fill(0);
      wipe.signSecret.fill(0);
      wipe.falconSecret.fill(0);
      wipe.mldsaSecret.fill(0);
    }
  }
}

export async function closeVault(keys: VaultKeys): Promise<{ preview: Preview; signature: string }> {
  const overview = await vaultOverview(keys.address);
  if (!overview.exists) throw new Error("this vault is not on chain yet");
  const infoAccount = await rpc<{ value: { lamports: number; data: [string, string] } | null }>("getAccountInfo", [
    overview.address,
    { encoding: "base64" },
  ]);
  if (!infoAccount.value) throw new Error("this vault is not on chain yet");
  const raw = base64ToBytes(infoAccount.value.data[0] ?? "");
  const rentPayer = readRentPayer(raw);
  if (BigInt(infoAccount.value.lamports) > BigInt(vaultRentOf(raw))) throw new Error("withdraw the SOL above rent before closing the vault");
  const tokens: { address: Uint8Array; program: Uint8Array; amount: bigint }[] = [];
  for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    const page = await rpc<{
      value: { pubkey: string; account: { data: { parsed?: { info?: { tokenAmount?: { amount?: string } } } } } }[];
    }>("getTokenAccountsByOwner", [overview.address, { programId }, { encoding: "jsonParsed" }]).catch(() => ({ value: [] }));
    for (const row of page.value ?? []) {
      tokens.push({
        address: b58decode(row.pubkey),
        program: b58decode(programId),
        amount: BigInt(row.account?.data?.parsed?.info?.tokenAmount?.amount ?? "0"),
      });
    }
  }
  if (tokens.some((row) => row.amount > 0n)) throw new Error("withdraw every token before closing the vault");
  const bytes = await compileSigned(
    keys,
    [{ nonce: BigInt(overview.nonce), action: CLOSE_VAULT, tag: 6 }],
    false,
    ({ feePayer, blockhash, datas }) => {
      const writable = [keys.vault, ...tokens.map((row) => row.address)];
      if (!sameKey(rentPayer, feePayer)) writable.splice(1, 0, rentPayer);
      const programs: Uint8Array[] = [];
      for (const row of tokens) {
        if (!programs.some((program) => sameKey(program, row.program))) programs.push(row.program);
      }
      const accounts = [keys.vault, rentPayer];
      for (const row of tokens) accounts.push(row.program, row.address);
      return compileFitting({
        signers: [feePayer],
        writableUnsigned: writable,
        readonlyUnsigned: [b58decode(SOLANA_PROGRAM_ID), ...programs],
        blockhash,
        instructions: [{ program: b58decode(SOLANA_PROGRAM_ID), accounts, data: datas[0]! }],
        computeUnitLimit: V1_COMPUTE_UNITS,
        loadedAccountsDataSizeLimit: V1_LOADED_DATA,
      });
    },
  );
  const signature = await relay(bytes, buildHolderProof(keys));
  return {
    preview: {
      lines: [
        { label: "Action", value: "Close the vault" },
        { label: "Rent returns to", value: b58encode(rentPayer) },
        { label: "Token accounts closed", value: String(tokens.length) },
      ],
      signatures: sigLabels(overview.scheme),
      feePayer: "Relayer submits this",
    },
    signature,
  };
}

export { associatedTokenAddress, concatBytes, formatToken, SYSTEM_PROGRAM };
