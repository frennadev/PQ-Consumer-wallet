// Pinned classes per network. The extension accepts ONLY these class hashes (spec section 8 item
// 5). Never take a class hash from user input or from a dapp.
//
// SN_SEPOLIA: upstream release/testnet-v1.json (0xjuno/starknet-pq-account b92ee9c), Sierra 1.8.0
// (Scarb 2.18.0); test/release.test.ts checks it against that manifest.
// SN_MAIN: the same sources built with Scarb 2.22.0 (Sierra 1.10.0, the only version mainnet
// accepts since Dec 2026), so every hash differs; contracts/scripts/gen_fixtures.mjs and
// scripts/deploy-mainnet.mts check that a fresh build reproduces them. release/mainnet.json
// records the declare transactions.
//
// The network is fixed at build time: the extension build defines __PQ_NETWORK__; Node tooling
// reads PQ_NETWORK. Default: SN_SEPOLIA.

declare const __PQ_NETWORK__: string | undefined;
const requested =
  typeof __PQ_NETWORK__ !== "undefined"
    ? __PQ_NETWORK__
    : (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.PQ_NETWORK;
if (requested !== undefined && requested !== "" && requested !== "SN_SEPOLIA" && requested !== "SN_MAIN") {
  throw new Error(`unknown network ${requested}`);
}
export type Network = "SN_SEPOLIA" | "SN_MAIN";
export const NETWORK: Network = requested === "SN_MAIN" ? "SN_MAIN" : "SN_SEPOLIA";
export const IS_MAINNET = NETWORK === "SN_MAIN";

const SEPOLIA = {
  release: "testnet-v1",
  classes: {
    HybridMigratableAccount: "0x5faf94f20ce4b58b22805b4199b889adb302904301890d3d723bea7b62a9f72",
    HybridShakeAccount: "0x2255fc213bf39d1df2129c9e068b363f2b11a27b70b4b2c48df8ea4275f1c92",
    HybridPoseidonAccount: "0x7f10b6f2f70e72ef87e97844b5f6f13d384c92afcfed2a1233a03524d359d6f",
    HybridShakeVerifierPfSmall: "0x333aa6a603a1edcf37867d774d65220528e684ed496f5d8a73ce24fcafb0fb1",
    VerifierSwitchGuard: "0x44779ad7a4ea11318759272383a06d06fdf1b7c007ba1e5f38a2096e6e26178",
  },
  guard: "0x5093253fe6ee74bce57ae826a72bc94ddf02b6fbe20db5512e744a9a304945e",
  legacy: ["0x7efafbfbaf02af30bc17d55366392e129fea252d7597650da45a61d0869f75a"],
};

// All declared on mainnet Dec 7, 2026 (release/mainnet.json has the transactions).
// HybridShakeVerifierPfSmall is declared but not selected (DEFAULT_VERIFIER), pending review.
const MAINNET = {
  release: "mainnet-v1",
  classes: {
    HybridMigratableAccount: "0x5045c724cbb4f395231cbdfe41bfd5ca2799a97ac5cd8331356613581fb40d8",
    HybridShakeAccount: "0x57ee28a53d97b8a6d209cbbce454767546abad45332f32e394028b59c987a4c",
    HybridPoseidonAccount: "0x3297fd14cdff829c74f581d9ce4d5f578fe273435d26589ef9a1483a7d5baa0",
    HybridShakeVerifierPfSmall: "0x4321d51ad923202d31007b907a1bd39dcba06bb7e0cf090aadb33c1fbdd451b",
    VerifierSwitchGuard: "0x5c9ec30a24e573e08cad04ad71204f8fd638767b8a6c80a3ba085f3bf3c38d5",
  },
  // Deployed by scripts/deploy-mainnet.mts with unique = false: the address depends only on the
  // class and salt, so anyone can check it. The guard has no storage and no owner.
  guard: "0x4b7dc4f864e1ed4f4d5aff8982e9dc306f501bbdeb9c7dc565ca23539116f81",
  legacy: [] as string[],
};

const R = IS_MAINNET ? MAINNET : SEPOLIA;

export const RELEASE_ID = R.release;
export const CLASSES = R.classes;

/** Verifier ids -> class hashes. SHAKE-256 only: the browser signer signs with SHAKE-256 Falcon. */
export const VERIFIERS = {
  "shake-baseline": CLASSES.HybridShakeAccount,
  "shake-pf-small-v1": CLASSES.HybridShakeVerifierPfSmall,
} as const;
export type VerifierId = keyof typeof VERIFIERS;

/** Decision D3 (suggested): start on the OpenZeppelin baseline; move to small once audited. */
export const DEFAULT_VERIFIER: VerifierId = "shake-baseline";

export const GUARD_INSTANCE = R.guard;

/** Plain OpenZeppelin account class used upstream for fresh accounts (deploy, then migrate). */
export const OZ_ACCOUNT_CLASS = "0x05b4b537eaa2399e3aa99c4e2e0208ebd6c71bc1467938cd52c798c601e43564";

/**
 * Return to a classical account (gate 7, decision D10): contracts/src/rollback.cairo, built with
 * Scarb 2.22.0 (Sierra 1.10.0) for both networks. Declared on mainnet (release/mainnet.json);
 * NOT YET DECLARED ON SEPOLIA. The wallet checks the class is declared before offering a rollback.
 * Pinned here so a rollback can only ever install this.
 */
export const ROLLBACK_CLASS = "0x5a4139df6b927db5a46cc915525b6e1f6b7e9d757ef91014139409d69257f7a";
/** What a rolled-back account runs: the plain OpenZeppelin account, on the same ECDSA key. */
export const ROLLBACK_TARGET_CLASS = OZ_ACCOUNT_CLASS;

/**
 * HybridMigratableAccount V2 = v1 + SNIP-9 V2 outside execution (contracts/src/migratable_v2.cairo),
 * built with Scarb 2.22.0 (Sierra 1.10.0). Sierra class hash computed locally — NOT declared on
 * any network yet. Do not declare or deploy without an audit and an explicit go.
 *
 * TODO(mainnet declare): after declare, keep this pin (hash is network-independent) and record the
 * declare transaction in release/mainnet.json. Approx cost: a fraction of the ~253 STRK paid for
 * the six current mainnet classes (one account class; dry-run with scripts/deploy-mainnet.mts).
 *
 * Sepolia: same hash once declared; pin is safe to use for local/hash checks now.
 */
export const HYBRID_V2_CLASS = "0x172c405161634d0acee7694eaddf1947f56064508afcdbaf14bd1c8f35ef468";

/**
 * When true, `migrationCalls` targets HYBRID_V2_CLASS instead of HybridMigratableAccount.
 * Stays false until V2 is declared on the network the build targets.
 */
export const MIGRATE_TO_V2 = false;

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

/** Hybrid account classes accounts may legitimately run (legacy builds still on Sepolia). */
export const LEGACY_ACCOUNT_CLASSES: readonly string[] = R.legacy;

/** Class hash new migrations install: V2 only when MIGRATE_TO_V2 is on and the class is declared. */
export function migratableClassTarget(): string {
  return MIGRATE_TO_V2 ? HYBRID_V2_CLASS : CLASSES.HybridMigratableAccount;
}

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
  return (
    same(classHash, CLASSES.HybridMigratableAccount) ||
    same(classHash, HYBRID_V2_CLASS) ||
    LEGACY_ACCOUNT_CLASSES.some((h) => same(h, classHash))
  );
}

/** True when the account already runs the SNIP-9 V2 hybrid class. */
export function isHybridV2Class(classHash: string): boolean {
  return same(classHash, HYBRID_V2_CLASS);
}
