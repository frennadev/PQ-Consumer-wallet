/** Android build snapshot used to tell Seeker/Saga hardware from a stock emulator. */
export interface AndroidBuildInfo {
  os?: string;
  brand?: string;
  manufacturer?: string;
  model?: string;
  fingerprint?: string;
  product?: string;
  device?: string;
}

export type SeekerHardware = "seeker" | "saga" | "emulator" | "android" | "other";

function blobOf(info: AndroidBuildInfo): string {
  return [info.brand, info.manufacturer, info.model, info.fingerprint, info.product, info.device]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

export function classifyAndroidBuild(info: AndroidBuildInfo | null | undefined): SeekerHardware {
  if (!info || (info.os && info.os !== "android")) return "other";
  const blob = blobOf(info);
  if (!blob) return "android";
  if (/emulator|sdk_gphone|generic|goldfish|ranchu|vbox|genymotion|android sdk/.test(blob)) return "emulator";
  if (/seeker|solana mobile|solanamobile/.test(blob)) return "seeker";
  if (/\bsaga\b/.test(blob)) return "saga";
  return "android";
}

export function seekerHardwareLabel(kind: SeekerHardware): string {
  if (kind === "seeker") return "Ready on Seeker";
  if (kind === "saga") return "Ready on Saga";
  if (kind === "emulator") return "Emulator / standard Android";
  if (kind === "android") return "Emulator / standard Android";
  return "Emulator / standard Android";
}

export function isSolanaMobileHardware(kind: SeekerHardware): boolean {
  return kind === "seeker" || kind === "saga";
}

let runtimeInfo: AndroidBuildInfo = { os: "other" };

export function setAndroidBuildInfo(info: AndroidBuildInfo): void {
  runtimeInfo = info;
}

export function currentAndroidBuild(): AndroidBuildInfo {
  return runtimeInfo;
}

export function currentSeekerHardware(): SeekerHardware {
  return classifyAndroidBuild(runtimeInfo);
}
