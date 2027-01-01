// Public production endpoints. The node URL with its key stays on the relayer.
// These values are not secrets: they are the relayer's own origin.
export const RELAYER_ORIGIN = "https://aether-relayer.onrender.com";
export const DEFAULT_RELAYER_URL = RELAYER_ORIGIN;
export const DEFAULT_SOLANA_RPC = `${RELAYER_ORIGIN}/v1/rpc`;
export const DEFAULT_STARKNET_RPC = `${RELAYER_ORIGIN}/starknet/rpc`;

/** An explicit env value wins. Production builds fall back to the public relayer. */
export function definedUrl(envName, productionDefault, production) {
  const raw = (process.env[envName] ?? "").trim();
  if (raw) return raw;
  return production ? productionDefault : "";
}
