import { Platform } from "react-native";
import { setAndroidBuildInfo, type AndroidBuildInfo } from "./device";

/** Read the live Android build. Safe on emulators and non-Android hosts. */
export function captureAndroidBuild(): AndroidBuildInfo {
  if (Platform.OS !== "android") {
    const info = { os: Platform.OS };
    setAndroidBuildInfo(info);
    return info;
  }
  const constants = Platform.constants as AndroidBuildInfo & {
    Brand?: string;
    Manufacturer?: string;
    Model?: string;
    Fingerprint?: string;
    Product?: string;
  };
  const info: AndroidBuildInfo = {
    os: "android",
    brand: constants.Brand ?? constants.brand,
    manufacturer: constants.Manufacturer ?? constants.manufacturer,
    model: constants.Model ?? constants.model,
    fingerprint: constants.Fingerprint ?? constants.fingerprint,
    product: constants.Product ?? constants.product,
  };
  setAndroidBuildInfo(info);
  return info;
}
