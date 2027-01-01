// @solana/web3.js 3 is installed for the Vector prototype. The rest of the
// extension tests still speak to web3.js 1.98, which stays at the repo root.
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");
const web3v1 = createRequire(path.join(repoRoot, "package.json")).resolve("@solana/web3.js");

function wantsWeb3v3(importer: string): boolean {
  return importer.includes(`${path.sep}src${path.sep}shared${path.sep}vector.ts`)
    || importer.includes(`${path.sep}src${path.sep}background${path.sep}vector.ts`)
    || importer.includes(`${path.sep}test${path.sep}vector.test.ts`)
    || importer.includes(`${path.sep}@blueshift-gg${path.sep}vector${path.sep}`);
}

const sepoliaRpcs = [
  "https://api.zan.top/public/starknet-sepolia/rpc/v0_10",
  "https://starknet-sepolia.drpc.org",
  "https://starknet-sepolia-rpc.publicnode.com",
];

export default defineConfig({
  define: {
    __PQ_DEFAULT_RPC_URLS__: JSON.stringify(JSON.stringify(sepoliaRpcs)),
  },
  plugins: [
    {
      name: "legacy-solana-web3-for-existing-tests",
      enforce: "pre",
      resolveId(source, importer) {
        if (source !== "@solana/web3.js" || !importer) return null;
        if (wantsWeb3v3(importer)) return null;
        if (!importer.includes(`${path.sep}packages${path.sep}extension${path.sep}`)) return null;
        return web3v1;
      },
    },
  ],
});
