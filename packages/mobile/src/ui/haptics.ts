import * as Haptics from "expo-haptics";
import { Platform } from "react-native";

const A = Haptics.AndroidHaptics;
const run = (android: Haptics.AndroidHaptics, other: () => Promise<void>) => {
  void (Platform.OS === "android" ? Haptics.performAndroidHapticsAsync(android) : other()).catch(() => undefined);
};

/** One vocabulary for the whole app: a tick while something moves, a press on a control, a firm end. */
export const haptic = {
  tick: () => run(A.Clock_Tick, () => Haptics.selectionAsync()),
  press: () => run(A.Virtual_Key, () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)),
  confirm: () => run(A.Confirm, () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)),
  reject: () => run(A.Reject, () => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)),
};
