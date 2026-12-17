// AetherBase's own website. Its exposure checker can open the wallet on the Protect screen. The
// request carries no address, amount or key: the page only says "open", and the user does the rest
// in the wallet. Every other site is refused like any unknown request.
export const SITE_ORIGINS: readonly string[] = ["https://www.aetherbase.xyz", "https://aetherbase.xyz"];
export const PROTECT_HASH = "#protect";

export function isOwnSite(origin: string): boolean {
  return SITE_ORIGINS.includes(origin);
}
