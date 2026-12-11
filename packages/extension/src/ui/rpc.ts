/** Fired on window when the background answers "locked" (auto-lock while a screen was open). */
export const LOCKED_EVENT = "wallet-locked";

export async function rpc<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const res = await chrome.runtime.sendMessage({ kind: "ui", method, params });
  if (!res) throw new Error("no response from the wallet background");
  if (!res.ok) {
    // One place for every flow (send, swap, stake, approvals): the page shows Unlock over the
    // screen and keeps what was typed; the error itself reads as a plain sentence (errors.ts).
    if (res.error === "locked" && typeof window !== "undefined") window.dispatchEvent(new CustomEvent(LOCKED_EVENT));
    throw new Error(res.error);
  }
  return res.result as T;
}
