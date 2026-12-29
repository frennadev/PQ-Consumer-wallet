import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
  },
  resolve: {
    alias: {
      "@pq-vault/kit": path.resolve(__dirname, "../kit/src/index.ts"),
      "@shared": path.resolve(__dirname, "../extension/src/shared"),
      "@tiers": path.resolve(__dirname, "../relayer/src/tiers.ts"),
    },
    extensionAlias: {
      ".js": [".ts", ".tsx", ".js"],
    },
  },
});
