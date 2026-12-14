// One place for the pre-upgrade signing rule. No starknet or chrome imports: the popup,
// the approval window, the background and the unit tests all share it.
import type { AccountView, MigrationProgress } from "./types.js";

export type TxVerb = "send" | "swap" | "stake" | "approve" | "sign";

/** Solana spends have no classical path. Both signatures are required, every time. */
export const SOLANA_SPEND = "hybrid-vault" as const;

export type SigningGate =
  | { kind: "hybrid" }
  | { kind: "ecdsa-warn" }
  | { kind: "hold-upgrading" }
  | { kind: "register-keys" }
  | { kind: "cannot-sign"; why: string }
  | { kind: "undeployed" };

/**
 * What a screen may offer. Order is the policy: an undeployed account, a missing key
 * registration and an account this wallet cannot sign for all outrank the hybrid/classical
 * choice. An in-flight upgrade holds only a classical account; once status is hybrid the
 * hold is over.
 */
export function signingGate(a: Pick<AccountView, "status" | "emergency" | "cannotSign" | "upgrade">): SigningGate {
  if (a.status === "undeployed") return { kind: "undeployed" };
  if (a.emergency) return { kind: "register-keys" };
  if (a.cannotSign) return { kind: "cannot-sign", why: a.cannotSign };
  if (a.status === "hybrid") return { kind: "hybrid" };
  if (a.upgrade === "in-flight") return { kind: "hold-upgrading" };
  return { kind: "ecdsa-warn" };
}

/**
 * The stored upgrade is in flight when this account's migration is on step 1 or 2 with no
 * error, or when a transaction was sent and verification did not finish. A failure before
 * anything was sent (an error and no txHash) leaves the account classical.
 */
export function upgradeInFlight(accountId: string, migration: Pick<MigrationProgress, "accountId" | "step" | "txHash" | "error"> | null | undefined): "in-flight" | undefined {
  if (!migration || migration.accountId !== accountId) return undefined;
  const moving = (migration.step === 1 || migration.step === 2) && !migration.error;
  const unfinished = !!migration.txHash && !!migration.error;
  return moving || unfinished ? "in-flight" : undefined;
}

/** Exact warning copy, one sentence per verb. "Quantum-safe" only in the negative. */
export const ECDSA_WARNING: Record<TxVerb, string> = {
  send: "This account is not upgraded yet, so this send would be signed with ECDSA only. That is not quantum-safe. Upgrade first to sign with ECDSA and Falcon.",
  swap: "This account is not upgraded yet, so this swap would be signed with ECDSA only. That is not quantum-safe. Upgrade first to sign with ECDSA and Falcon.",
  stake: "This account is not upgraded yet, so this would be signed with ECDSA only. That is not quantum-safe. Upgrade first to sign with ECDSA and Falcon.",
  approve: "This account is not upgraded yet, so this transaction would be signed with ECDSA only. That is not quantum-safe. Upgrading closes this request, and you can try again from the site afterwards.",
  sign: "This account is not upgraded yet, so this message would be signed with ECDSA only. That is not quantum-safe. Upgrading closes this request, and you can try again from the site afterwards.",
};

export const UPGRADE_FIRST = "Upgrade first";

const VERB_LABEL: Record<TxVerb, string> = {
  send: "Send with ECDSA only",
  swap: "Swap with ECDSA only",
  stake: "Stake with ECDSA only",
  approve: "Approve with ECDSA only",
  sign: "Sign with ECDSA only",
};

/**
 * Secondary button. For stake, `ctaOverride` is the review button ("Sign and claim"): the
 * leading "Sign and " is dropped, the first letter capitalised, then " with ECDSA only".
 */
export function ecdsaOnlyLabel(verb: TxVerb, ctaOverride?: string): string {
  if (verb === "stake" && ctaOverride) {
    const action = ctaOverride.replace(/^Sign and /, "").replace(/^./, (c) => c.toUpperCase());
    return `${action} with ECDSA only`;
  }
  return VERB_LABEL[verb];
}

/** Background refuses a classical signature that the user did not explicitly choose. */
export const ECDSA_ACK_REQUIRED = "Choose Upgrade first, or confirm ECDSA only.";

/** Thrown while an upgrade transaction is still settling. */
export const UPGRADE_HOLD = "Your upgrade is still finishing. Wait for it, then try again.";

/** A quote prepared before the upgrade must not be signed after the account is hybrid. */
export const JUST_UPGRADED = "This account was just upgraded. Review again to sign with ECDSA and Falcon.";

export const HOLD_SEND = "Your upgrade is still finishing. You can send once it is done.";
export const HOLD_STAKE = "Your upgrade is still finishing. You can continue once it is done.";
export const HOLD_APPROVE = "Your upgrade is still finishing. Reject this request and try again from the site once it is done.";
export const REGISTER_FIRST = "Register your keys first. Open the wallet and press Register keys now.";
export const CONNECT_CLASSICAL = "This account is not upgraded yet. Requests from this site are signed with ECDSA only unless you upgrade first.";

/** Shown when the chain says hybrid but the screen still has the old status. */
export const JUST_UPGRADED_REOPEN = "This account was just upgraded. Close this screen and open the wallet again, then try once more.";

/** A review that was open while the upgrade landed: drop it and start again. */
export const upgradedDuringReview = (msg: string) => /just upgraded|this account is upgraded to hybrid/i.test(msg);
