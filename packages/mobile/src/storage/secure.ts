import * as SecureStore from "expo-secure-store";
import type { KeyValueStore } from "./vault";

export const secureStore: KeyValueStore = {
  async get(key) {
    return SecureStore.getItemAsync(key);
  },
  async set(key, value) {
    await SecureStore.setItemAsync(key, value, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
  },
  async remove(key) {
    await SecureStore.deleteItemAsync(key);
  },
};
