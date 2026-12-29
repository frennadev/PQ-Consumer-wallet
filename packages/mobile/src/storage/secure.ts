import * as SecureStore from "expo-secure-store";
import type { KeyValueStore } from "./vault";

const BIO_KEY = "aether.bio.password";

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

export async function saveBiometricPassword(password: string): Promise<void> {
  await SecureStore.setItemAsync(BIO_KEY, password, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    requireAuthentication: true,
    authenticationPrompt: "Unlock Aetherbase",
  });
}

export async function readBiometricPassword(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(BIO_KEY, {
      requireAuthentication: true,
      authenticationPrompt: "Unlock Aetherbase",
    });
  } catch {
    return null;
  }
}

export async function clearBiometricPassword(): Promise<void> {
  await SecureStore.deleteItemAsync(BIO_KEY);
}
