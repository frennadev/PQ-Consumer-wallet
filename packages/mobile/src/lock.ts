/** Same idle choices the v0.3.5 extension offers. */
export const LOCK_CHOICES = [1, 5, 15, 30, 60, 120, 240] as const;
export const DEFAULT_AUTO_LOCK_MINUTES = 15;

export function minutesLabel(minutes: number): string {
  if (minutes === 1) return "1 minute";
  if (minutes < 60) return `${minutes} minutes`;
  if (minutes === 60) return "1 hour";
  if (minutes % 60 === 0) return `${minutes / 60} hours`;
  return `${minutes} minutes`;
}

export function clampAutoLock(minutes: number): number {
  if (!Number.isFinite(minutes)) return DEFAULT_AUTO_LOCK_MINUTES;
  return Math.min(240, Math.max(1, Math.round(minutes)));
}
