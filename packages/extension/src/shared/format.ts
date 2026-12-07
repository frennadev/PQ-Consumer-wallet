export function formatUnits(wei: string | bigint, decimals = 18, maxFrac = 6): string {
  const v = BigInt(wei);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  let frac = (abs % base).toString().padStart(decimals, "0").slice(0, maxFrac).replace(/0+$/, "");
  if (!frac && abs % base !== 0n && whole === 0n) return (neg ? "-" : "") + "<0." + "0".repeat(maxFrac - 1) + "1";
  return (neg ? "-" : "") + whole.toLocaleString("en-US") + (frac ? "." + frac : "");
}

export function parseUnits(amount: string, decimals = 18): bigint {
  const s = amount.trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error("enter a number like 1.5");
  const [w, f = ""] = s.split(".");
  if (f.length > decimals) throw new Error(`at most ${decimals} decimals`);
  return BigInt(w) * 10n ** BigInt(decimals) + BigInt(f.padEnd(decimals, "0") || "0");
}

export const shortAddr = (a: string) => (a.length > 14 ? `${a.slice(0, 8)}…${a.slice(-6)}` : a);

export function isAddress(a: string) {
  return /^0x[0-9a-fA-F]{1,64}$/.test(a.trim()) && BigInt(a.trim()) < 2n ** 251n && BigInt(a.trim()) > 0n;
}
