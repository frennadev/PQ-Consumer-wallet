// Proves which Solana accounts this unlocked wallet controls, so the relayer can
// add up their $AETHER. Each account signs one short-lived message. Nothing is
// custodial: the relayer never sees a secret, and the binding cannot spend.
import { signEd25519, solanaEd25519 } from "@pq-vault/kit";
import { isUnlocked, listImportedSecrets, sessionSeed } from "./wallet.js";
import * as store from "./store.js";
import { b58encode, findVaultPda } from "../shared/solana-vault.js";
import { publicFromSecret } from "../shared/solana-import.js";
import { configuredRelayerUrl } from "../shared/solana-net.js";
import {
  HOLDER_COPY, HOLDER_MAX_ACCOUNTS, HOLDER_TTL_SEC, feeLineLabel, holderMessage, standardTier, tierShort,
  type TierSpec,
} from "../../../relayer/src/tiers.js";

export interface HolderProofAccount {
  address: string;
  signature: string;
  identity?: string;
}

export interface HolderProof {
  expires: number;
  accounts: HolderProofAccount[];
}

export interface HolderView {
  balance: string;
  supply: string;
  decimals: number;
  tierId: TierSpec["id"];
  tierName: string;
  tierShort: string;
  statusLine: string;
  nextLine: string;
  swapFeeBps: number;
  feeLabel: string;
  dailySponsored: number | null;
  sponsoredToday: number;
  sponsoredRemaining: number | null;
  remainingLine: string | null;
  actionsFree?: boolean;
  supplyKnown?: boolean;
}

const PROOF_CACHE_MS = 60_000;
const STATUS_CACHE_MS = 20_000;

let proofCache: { at: number; proof: HolderProof } | null = null;
let statusCache: { at: number; view: HolderView } | null = null;

function zero(bytes: Uint8Array | undefined) {
  bytes?.fill(0);
}

interface SignerRow {
  address: string;
  secret: Uint8Array;
  identity?: string;
  vault: boolean;
}

/**
 * Vault PDAs first, then the Ed25519 keys that control them, then an imported
 * key that is still in memory. At most 32 accounts.
 */
export async function buildHolderProof(importedSecret: Uint8Array | null, now = Date.now()): Promise<HolderProof | null> {
  if (!(await isUnlocked())) return null;
  // sessionSeed() is the unlocked seed itself. Deriving from it must not wipe it.
  // A wallet started from a private key has no seed. Imported keys still prove themselves.
  let seed: Uint8Array | null = null;
  try { seed = await sessionSeed(); }
  catch { seed = null; }
  const rows: SignerRow[] = [];
  const scratch: Uint8Array[] = [];
  try {
    const accounts = await store.getAccounts();
    const vaults = (await store.getLocal("solanaVaults")) ?? {};
    const seen = new Set<string>();
    const push = (row: SignerRow) => {
      if (seen.has(row.address)) {
        zero(row.secret);
        return;
      }
      seen.add(row.address);
      rows.push(row);
    };
    for (const account of accounts) {
      if (!seed || account.origin === "imported-solana") continue;
      const rec = vaults[account.id] ?? { identityIndex: account.keyIndex, signingIndex: account.keyIndex };
      const idEd = solanaEd25519(seed, rec.identityIndex);
      scratch.push(idEd.secretKey);
      const pda = findVaultPda(idEd.publicKey);
      const identity = b58encode(idEd.publicKey);
      push({ address: b58encode(pda.address), secret: idEd.secretKey.slice(), identity, vault: true });
      push({ address: identity, secret: idEd.secretKey.slice(), vault: false });
      if (rec.signingIndex !== rec.identityIndex) {
        const signEd = solanaEd25519(seed, rec.signingIndex);
        scratch.push(signEd.secretKey);
        push({ address: b58encode(signEd.publicKey), secret: signEd.secretKey.slice(), vault: false });
        zero(signEd.secretKey);
      }
      zero(idEd.secretKey);
    }
    if (importedSecret && importedSecret.length === 64) {
      let address = "";
      try { address = publicFromSecret(importedSecret); }
      catch { address = ""; }
      if (address) push({ address, secret: importedSecret.slice(0, 32), vault: false });
    }
    for (const row of await listImportedSecrets()) {
      try {
        const address = publicFromSecret(row.secret);
        if (address) push({ address, secret: row.secret.slice(0, 32), vault: false });
      } finally {
        row.secret.fill(0);
      }
    }
    if (!rows.length) return null;
    rows.sort((a, b) => Number(b.vault) - Number(a.vault) || (a.address < b.address ? -1 : 1));
    const kept = rows.slice(0, HOLDER_MAX_ACCOUNTS);
    for (const extra of rows.slice(HOLDER_MAX_ACCOUNTS)) zero(extra.secret);
    const expires = Math.floor(now / 1000) + HOLDER_TTL_SEC;
    const message = holderMessage(expires, kept.map((row) => row.address));
    const accountsOut: HolderProofAccount[] = [];
    for (const row of kept) {
      const signature = signEd25519(message, row.secret);
      accountsOut.push({
        address: row.address,
        signature: b58encode(signature),
        ...(row.identity ? { identity: row.identity } : {}),
      });
    }
    return { expires, accounts: accountsOut };
  } finally {
    for (const secret of scratch) zero(secret);
    for (const row of rows) zero(row.secret);
  }
}

export async function cachedHolderProof(importedSecret: Uint8Array | null, now = Date.now()): Promise<HolderProof | null> {
  if (proofCache && now - proofCache.at < PROOF_CACHE_MS && proofCache.proof.expires * 1000 > now + 30_000) {
    return proofCache.proof;
  }
  const proof = await buildHolderProof(importedSecret, now);
  proofCache = proof ? { at: now, proof } : null;
  return proof;
}

export function clearHolderCache() {
  proofCache = null;
  statusCache = null;
}

async function relayerOrigin(): Promise<string> {
  const saved = (await store.getSettings()).relayerUrl?.replace(/\/$/, "") ?? "";
  return saved || configuredRelayerUrl();
}

export async function fetchHolderStatus(proof: HolderProof | null, now = Date.now()): Promise<HolderView> {
  if (statusCache && proofCache?.proof === proof && now - statusCache.at < STATUS_CACHE_MS) return statusCache.view;
  const url = await relayerOrigin();
  if (!url) throw new Error(HOLDER_COPY.unavailable);
  const res = await fetch(`${url}/v1/holder`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ proof }),
    signal: AbortSignal.timeout(12_000),
  });
  const body = await res.json() as HolderView & { error?: string };
  if (!res.ok || !body.statusLine || typeof body.swapFeeBps !== "number") {
    throw new Error(body.error || HOLDER_COPY.unavailable);
  }
  statusCache = { at: now, view: body };
  return body;
}

/** Basis points for the next quote. A failed lookup stays on the standard fee. */
export async function holderSwapFeeBps(importedSecret: Uint8Array | null): Promise<{ bps: number; tierShort: string; feeLabel: string; actionsFree: boolean; supplyKnown: boolean }> {
  const tier = standardTier();
  const standard = { bps: tier.swapFeeBps, tierShort: tierShort(tier), feeLabel: feeLineLabel(tier.swapFeeBps), actionsFree: false, supplyKnown: false };
  try {
    const proof = await cachedHolderProof(importedSecret);
    const view = await fetchHolderStatus(proof);
    return {
      bps: view.swapFeeBps,
      tierShort: view.tierShort,
      feeLabel: view.feeLabel,
      actionsFree: view.actionsFree === true,
      supplyKnown: view.supplyKnown !== false,
    };
  } catch {
    return standard;
  }
}

export { HOLDER_COPY };
