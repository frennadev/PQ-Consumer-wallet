// Pinned classes from upstream release/testnet-v1.json (0xjuno/starknet-pq-account b92ee9c).
// The extension accepts ONLY these class hashes (spec section 8 item 5). Never take a class hash
// from user input or from a dapp. test/release.test.ts checks this file against the manifest.

export const RELEASE_ID = "testnet-v1";
export const NETWORK = "SN_SEPOLIA";

export const CLASSES = {
  HybridMigratableAccount: "0x5faf94f20ce4b58b22805b4199b889adb302904301890d3d723bea7b62a9f72",
  HybridShakeAccount: "0x2255fc213bf39d1df2129c9e068b363f2b11a27b70b4b2c48df8ea4275f1c92",
  HybridPoseidonAccount: "0x7f10b6f2f70e72ef87e97844b5f6f13d384c92afcfed2a1233a03524d359d6f",
  HybridShakeVerifierPfSmall: "0x333aa6a603a1edcf37867d774d65220528e684ed496f5d8a73ce24fcafb0fb1",
  VerifierSwitchGuard: "0x44779ad7a4ea11318759272383a06d06fdf1b7c007ba1e5f38a2096e6e26178",
} as const;

/** Verifier ids -> class hashes. SHAKE-256 only: the browser signer signs with SHAKE-256 Falcon. */
export const VERIFIERS = {
  "shake-baseline": CLASSES.HybridShakeAccount,
  "shake-pf-small-v1": CLASSES.HybridShakeVerifierPfSmall,
} as const;
export type VerifierId = keyof typeof VERIFIERS;

/** Decision D3 (suggested): start on the OpenZeppelin baseline; move to small once audited. */
export const DEFAULT_VERIFIER: VerifierId = "shake-baseline";

export const GUARD_INSTANCE = "0x5093253fe6ee74bce57ae826a72bc94ddf02b6fbe20db5512e744a9a304945e";

/** Plain OpenZeppelin account class used upstream for fresh accounts (deploy, then migrate). */
export const OZ_ACCOUNT_CLASS = "0x05b4b537eaa2399e3aa99c4e2e0208ebd6c71bc1467938cd52c798c601e43564";

/**
 * Return to a classical account (gate 7, decision D10): contracts/src/rollback.cairo, built with
 * Scarb 2.18.0. NOT YET DECLARED ON SEPOLIA (needs a funded account); the wallet checks the class
 * is declared before offering a rollback. Pinned here so a rollback can only ever install this.
 */
export const ROLLBACK_CLASS = "0x2cfbfc7eb5887ab13aebea5d444c7b22da8503a34b9e4af756f07c39e992da5";
/** What a rolled-back account runs: the plain OpenZeppelin account, on the same ECDSA key. */
export const ROLLBACK_TARGET_CLASS = OZ_ACCOUNT_CLASS;

/**
 * Pinned verifiers later found to be flawed: class hash -> what is wrong (decision D10). A flaw in
 * a verifier can only make it accept forged Falcon signatures (the account is then as safe as a
 * classical one, the ECDSA check still holds) or reject valid ones. Accounts on a listed verifier
 * are told to switch verifier or return to classical. Empty: no flaw known.
 */
export const REVOKED_VERIFIERS: Record<string, string> = {};

export function revokedVerifier(classHash: string): string | null {
  for (const [h, why] of Object.entries(REVOKED_VERIFIERS)) if (same(h, classHash)) return why;
  return null;
}

/** Hybrid account classes accounts may legitimately run (current + legacy builds still on Sepolia). */
export const LEGACY_ACCOUNT_CLASSES = ["0x7efafbfbaf02af30bc17d55366392e129fea252d7597650da45a61d0869f75a"];

export const TOKENS = {
  STRK: { address: "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d", decimals: 18 },
  ETH: { address: "0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7", decimals: 18 },
} as const;

export const same = (a: string | bigint, b: string | bigint) => BigInt(a) === BigInt(b);

export function verifierId(classHash: string): VerifierId | null {
  for (const [id, h] of Object.entries(VERIFIERS)) if (same(h, classHash)) return id as VerifierId;
  return null;
}

export function isPinnedAccountClass(classHash: string): boolean {
  return same(classHash, CLASSES.HybridMigratableAccount) || LEGACY_ACCOUNT_CLASSES.some((h) => same(h, classHash));
}
