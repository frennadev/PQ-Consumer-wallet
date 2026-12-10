// AetherBase's token: the contract address published on aetherbase.xyz. Kept free of imports
// so the popup can use it without pulling in starknet.js. Matched by address only, never by
// name, so a copycat token called AETHER is still shown as unverified.
export const AETHER_TOKEN = "0x2184716b34e907a79daaafe02e86cb8a1e3853366468bd27f1d474f3789ea19";

export const isFeatured = (token: string): boolean => {
  try { return BigInt(token) === BigInt(AETHER_TOKEN); } catch { return false; }
};
