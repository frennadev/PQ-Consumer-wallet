/** In-memory store for unit tests. The app uses SecureStore. */
const rows = new Map<string, string>();

export const memoryStore = {
  async get(key: string): Promise<string | null> {
    return rows.get(key) ?? null;
  },
  async set(key: string, value: string): Promise<void> {
    rows.set(key, value);
  },
  async remove(key: string): Promise<void> {
    rows.delete(key);
  },
  clear() {
    rows.clear();
  },
};
