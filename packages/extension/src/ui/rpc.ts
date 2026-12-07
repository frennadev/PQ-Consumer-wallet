export async function rpc<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const res = await chrome.runtime.sendMessage({ kind: "ui", method, params });
  if (!res) throw new Error("no response from the wallet background");
  if (!res.ok) throw new Error(res.error);
  return res.result as T;
}
