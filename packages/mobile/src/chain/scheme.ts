import { schemeOfVault } from "../../../extension/src/shared/solana-vault";

/**
 * Which vault scheme to rematerialize keys for.
 * An explicit wallet record wins. Otherwise read the chain account.
 * Missing record and missing account stay Falcon (legacy), never ML-DSA.
 */
export function resolveVaultScheme(
  recordScheme: "falcon" | "mldsa" | undefined,
  accountData: Uint8Array | null,
): "falcon" | "mldsa" {
  if (recordScheme === "falcon" || recordScheme === "mldsa") return recordScheme;
  if (accountData) return schemeOfVault(accountData);
  return "falcon";
}
