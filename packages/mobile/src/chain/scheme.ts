import { schemeOfVault } from "../../../extension/src/shared/solana-vault";

/**
 * Which vault scheme to rematerialize keys for.
 * An explicit wallet record wins. Otherwise prefer an on-chain pure ML-DSA
 * account, then a Falcon account. Missing record and missing accounts stay
 * Falcon (legacy), never assume ML-DSA.
 */
export function resolveVaultScheme(
  recordScheme: "falcon" | "mldsa" | undefined,
  falconAccountData: Uint8Array | null,
  mldsaAccountData: Uint8Array | null = null,
): "falcon" | "mldsa" {
  if (recordScheme === "falcon" || recordScheme === "mldsa") return recordScheme;
  if (mldsaAccountData && schemeOfVault(mldsaAccountData) === "mldsa") return "mldsa";
  if (falconAccountData) return schemeOfVault(falconAccountData);
  return "falcon";
}
