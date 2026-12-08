// Which Starknet network this build runs on. Fixed at build time (build.mjs defines
// __PQ_NETWORK__ from PQ_NETWORK); tests read PQ_NETWORK. Same rule as @pq-vault/kit's release.ts,
// without importing the kit, so the in-page script stays small. A test checks the two agree.
declare const __PQ_NETWORK__: string | undefined;
const requested =
  typeof __PQ_NETWORK__ !== "undefined"
    ? __PQ_NETWORK__
    : (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.PQ_NETWORK;

export const IS_MAINNET = requested === "SN_MAIN";
export const NETWORK_LABEL = IS_MAINNET ? "Mainnet" : "Sepolia";
/** Wallet name shown to dapps and in the browser. */
export const WALLET_NAME = IS_MAINNET ? "AetherBase (experimental)" : "AetherBase (Sepolia, experimental)";
export const CHAIN_ID = IS_MAINNET ? "0x534e5f4d41494e" : "0x534e5f5345504f4c4941"; // "SN_MAIN" / "SN_SEPOLIA"
