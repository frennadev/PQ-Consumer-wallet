/**
 * RPC URLs as saved: trimmed, https only (http only to this computer), one per origin (the first wins).
 * Two URLs on one origin are one provider: they must not count as the two agreeing providers
 * the checks before signing need. `rejected` names each dropped line and why, for the Settings screen.
 */
export function reviewRpcLines(urls: unknown): { urls: string[]; rejected: { line: string; why: string }[] } {
  const out: string[] = [];
  const rejected: { line: string; why: string }[] = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(urls) ? urls : []) {
    const u = String(raw ?? "").trim();
    if (!u) continue;
    let url: URL;
    try { url = new URL(u); } catch { rejected.push({ line: u, why: "not a valid URL" }); continue; }
    // https, or plain http to a node on this computer (a local Pathfinder/Juno node, a devnet):
    // that traffic never leaves the machine.
    const local = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
      rejected.push({
        line: u,
        why: url.protocol === "http:" ? "http is only kept for a node on this computer" : "only https URLs are used",
      });
      continue;
    }
    if (seen.has(url.origin)) { rejected.push({ line: u, why: "same provider as an earlier line" }); continue; }
    seen.add(url.origin);
    out.push(u);
  }
  return { urls: out, rejected };
}

export function normalizeRpcUrls(urls: unknown): string[] {
  return reviewRpcLines(urls).urls;
}
