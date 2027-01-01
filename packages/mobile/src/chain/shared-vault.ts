// Shared vaults on the phone. The rules and transactions are the extension's own engine; this
// adds the phone's keys, its relayer, and the list of vaults a wallet joined.
import { b58decode, b58encode, bytesToHex, encodeMemberCode, findVaultPda, mldsaPendingHash, pendingHash, schemeOfVault, type MemberCode } from "../../../extension/src/shared/solana-vault";
import { sharedVaultUiAllowed } from "../../../extension/src/shared/solana-net";
import {
  prepareEnableShared, prepareSharedStep, readSharedVault, sharedErrorText, sharedMemberId,
  type PreparedShared, type SharedMe, type SharedMembership, type SharedStep, type SharedVaultView,
} from "../../../extension/src/shared/shared-vault";
import { seedFromMnemonic, signVaultMessage, vaultKeysFromSeed, wipeKeys, type VaultKeys } from "../crypto/keys";
import { getCluster } from "./config";
import { buildHolderProof } from "./holder";
import { relay, relayerInfo } from "./relayer";
import { rpc } from "./rpc";

export { encodeSharedInvite, parseMemberCode, parseSharedInvite } from "../../../extension/src/shared/solana-vault";
export { sharedVaultUiAllowed };

/** What a shared step needs from the wallet: its keys, the vaults it joined, and its words in case a vault knows an older key. */
export interface SharedWallet {
  keys: VaultKeys;
  joined?: SharedMembership[];
  mnemonic: () => Promise<string>;
}

export interface PreparedSharedStep {
  vault: string;
  lines: PreparedShared["lines"];
  /** False for a step that needs no signature from this wallet. */
  signed: boolean;
  /** Set when this step joins a vault. Save it once `send` succeeds. */
  membership?: SharedMembership;
  /** Signs now and sends. Returns the signature. */
  send: () => Promise<string>;
}

function requireShared() {
  if (!sharedVaultUiAllowed(getCluster())) throw new Error("Shared vaults only work on the Solana test network for now.");
}

const meOf = (keys: VaultKeys): SharedMe => ({ ed: keys.signPublic, falcon: keys.falconPublic, mldsa: keys.mldsaPublic });

async function schemeOfAddress(address: string): Promise<"falcon" | "mldsa"> {
  const info = await rpc<{ value: { data?: [string, string] } | null }>("getAccountInfo", [address, { encoding: "base64" }]).catch(() => ({ value: null }));
  const raw = info.value?.data?.[0] ? Uint8Array.from(atob(info.value.data[0]), (ch) => ch.charCodeAt(0)) : null;
  return schemeOfVault(raw);
}

export const joinedHere = (joined: SharedMembership[] | undefined): SharedMembership[] => (joined ?? []).filter((row) => row.cluster === getCluster());

export function withMembership(joined: SharedMembership[] | undefined, row: SharedMembership): SharedMembership[] {
  return [...(joined ?? []).filter((have) => have.vault !== row.vault || have.cluster !== row.cluster), row];
}

/** This wallet's fingerprint, and the line it sends to a vault owner. */
function schemeOfKeys(keys: VaultKeys): "falcon" | "mldsa" {
  return b58encode(findVaultPda(keys.edPublic).address) === keys.address ? "falcon" : "mldsa";
}

export function myMemberCode(keys: VaultKeys, scheme: "falcon" | "mldsa" = schemeOfKeys(keys)): MemberCode & { code: string } {
  if (scheme === "mldsa") {
    const hash = bytesToHex(mldsaPendingHash(keys.mldsaPublic));
    const member = { ed: b58encode(mldsaPendingHash(keys.mldsaPublic)), falconHash: hash, scheme: "mldsa" as const };
    return { ...member, code: encodeMemberCode(member) };
  }
  const member = { ed: b58encode(keys.signPublic), falconHash: bytesToHex(pendingHash(keys.signPublic, keys.falconPublic)) };
  return { ...member, code: encodeMemberCode(member) };
}

/**
 * Runs `use` with the keys `vault` knows this wallet by. A joined vault keeps the key from the
 * day of joining, so those are derived again, and wiped after, if the wallet changed its keys since.
 */
async function withMemberKeys<T>(wallet: SharedWallet, vault: string, use: (keys: VaultKeys) => T | Promise<T>): Promise<T> {
  const { keys } = wallet;
  const signingIndex = joinedHere(wallet.joined).find((row) => row.vault === vault)?.signingIndex;
  if (vault === keys.address || signingIndex == null || signingIndex === keys.signingIndex) return use(keys);
  const seed = seedFromMnemonic(await wallet.mnemonic());
  const older = vaultKeysFromSeed(seed, keys.identityIndex, signingIndex, schemeOfKeys(keys));
  seed.fill(0);
  try { return await use(older); } finally { wipeKeys(older); }
}

export async function sharedVaultState(wallet: SharedWallet, vault = wallet.keys.address): Promise<SharedVaultView> {
  requireShared();
  return withMemberKeys(wallet, vault, async (keys) => {
    const scheme = await schemeOfAddress(vault);
    return readSharedVault(rpc, vault, sharedMemberId(meOf(keys), scheme));
  });
}

function toSend(wallet: SharedWallet, prepared: PreparedShared, membership?: SharedMembership): PreparedSharedStep {
  return {
    vault: prepared.vault, lines: prepared.lines, signed: prepared.signed, membership,
    send: async () => {
      requireShared();
      const scheme = await schemeOfAddress(prepared.vault);
      const sign = (keys: VaultKeys) => (message: Uint8Array) => signVaultMessage(keys, message, scheme);
      const bytes = await withMemberKeys(wallet, prepared.vault, (keys) => prepared.build(sign(keys)));
      try {
        let signature = await relay(bytes, buildHolderProof(wallet.keys));
        if (prepared.follow) {
          await waitForShared(signature);
          const extra = await withMemberKeys(wallet, prepared.vault, (keys) => prepared.follow!(sign(keys)));
          for (const packet of extra) {
            signature = await relay(packet, buildHolderProof(wallet.keys));
            await waitForShared(signature);
          }
        }
        return signature;
      } catch (error) {
        const raw = error instanceof Error ? error.message : String(error);
        throw new Error(sharedErrorText(raw) ?? raw);
      }
    },
  };
}

export async function prepareSharedSetup(wallet: SharedWallet, threshold: number, invites: MemberCode[]): Promise<PreparedSharedStep> {
  requireShared();
  const { feePayer } = await relayerInfo();
  return toSend(wallet, await prepareEnableShared(rpc, meOf(wallet.keys), wallet.keys.address, threshold, invites, b58decode(feePayer)));
}

/** Any member step, on `step.vault` or the wallet's own vault. The member's slot is read from the chain, never assumed. */
export async function prepareSharedProposalStep(wallet: SharedWallet, step: SharedStep): Promise<PreparedSharedStep> {
  requireShared();
  const { feePayer } = await relayerInfo();
  const vault = step.vault ?? wallet.keys.address;
  // Joining uses today's keys: they are the ones in the member code.
  const joined = step.kind === "accept" ? [] : wallet.joined;
  const scoped = { ...wallet, joined };
  const prepared = await withMemberKeys(scoped, vault, (keys) => prepareSharedStep(rpc, meOf(keys), { ...step, vault }, b58decode(feePayer)));
  return toSend(scoped, prepared, step.kind === "accept"
    ? { vault: prepared.vault, signerIndex: step.signerIndex, signingIndex: wallet.keys.signingIndex, cluster: getCluster() }
    : undefined);
}

/** Waits for the network, so the next read already shows the change. */
export async function waitForShared(signature: string, tries = 20, pauseMs = 1_500): Promise<void> {
  for (let i = 0; i < tries; i++) {
    const found = await rpc<{ value: ({ err: unknown; confirmationStatus?: string } | null)[] }>("getSignatureStatuses", [[signature]]).catch(() => null);
    const row = found?.value[0];
    if (row?.err) throw new Error(sharedErrorText(JSON.stringify(row.err)) ?? "The network rejected this. Nothing changed.");
    if (row?.confirmationStatus === "confirmed" || row?.confirmationStatus === "finalized") return;
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
  }
  throw new Error("The network has not confirmed this yet. Check again in a moment.");
}
