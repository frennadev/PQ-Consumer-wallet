#!/usr/bin/env node
// Static build of the web preview, for hosting (render.yaml): web/dist/{index.html,main.js,styles.css}.
// In a web page the words, keys and UI share one origin, which is not the extension's security
// model: the mainnet preview carries a real-funds warning and is meant for small amounts.
//
//   npm run build:web -w packages/extension                     -> web/dist (Sepolia)
//   PQ_NETWORK=SN_MAIN npm run build:web -w packages/extension  -> web/dist-mainnet
import * as esbuild from "esbuild";
import { copyFileSync, cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { page } from "./page.mjs";
import { fontOptions, fontsEntry } from "../fonts.mjs";
import { DEFAULT_RELAYER_URL, DEFAULT_SOLANA_RPC, DEFAULT_STARKNET_RPC, definedUrl } from "../launch-defaults.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const network = process.env.PQ_NETWORK || "SN_SEPOLIA";
if (network !== "SN_SEPOLIA" && network !== "SN_MAIN") throw new Error(`unknown PQ_NETWORK ${network}`);
const mainnet = network === "SN_MAIN";
const out = resolve(here, mainnet ? "dist-mainnet" : "dist");
const starknetRpc = definedUrl("PQ_STARKNET_RPC", DEFAULT_STARKNET_RPC, mainnet);
const defaultRpcUrls = mainnet
  ? [starknetRpc]
  : [
      "https://api.zan.top/public/starknet-sepolia/rpc/v0_10",
      "https://starknet-sepolia.drpc.org",
      "https://starknet-sepolia-rpc.publicnode.com",
    ];

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await esbuild.build({
  entryPoints: { main: resolve(here, "main.ts"), ...fontsEntry },
  ...fontOptions,
  bundle: true,
  format: "esm",
  target: "chrome116",
  outdir: out,
  jsx: "automatic",
  jsxImportSource: "preact",
  minify: true,
  legalComments: "none",
  logLevel: "info",
  define: {
    "process.env.NODE_ENV": '"production"',
    __PQ_NETWORK__: JSON.stringify(network),
    __PQ_VOYAGER_API_KEY__: JSON.stringify(process.env.PQ_VOYAGER_API_KEY ?? ""),
    __PQ_DEFAULT_RPC_URLS__: JSON.stringify(JSON.stringify(defaultRpcUrls)),
    __PQ_SOLANA_RPC__: JSON.stringify(definedUrl("PQ_SOLANA_RPC", DEFAULT_SOLANA_RPC, mainnet)),
    __PQ_STARKNET_RPC__: JSON.stringify(starknetRpc),
    __PQ_RELAYER_URL__: JSON.stringify(definedUrl("PQ_RELAYER_URL", DEFAULT_RELAYER_URL, mainnet)),
    __AETHER_SWAP_FEE_WALLET__: JSON.stringify(process.env.AETHER_SWAP_FEE_WALLET ?? ""),
    __PQ_XLAYER_TESTNET__: JSON.stringify(process.env.PQ_XLAYER_TESTNET === "1"),
  },
});
writeFileSync(resolve(out, "index.html"), page(network));
copyFileSync(resolve(here, "../static/styles.css"), resolve(out, "styles.css"));
copyFileSync(resolve(here, "../static/tokens-polish.css"), resolve(out, "tokens-polish.css"));
cpSync(resolve(here, "../static/brand"), resolve(out, "brand"), { recursive: true });
cpSync(resolve(here, "../static/tokens"), resolve(out, "tokens"), { recursive: true });
cpSync(resolve(here, "../static/art"), resolve(out, "art"), { recursive: true, filter: (src) => !src.endsWith(".webp.json") });
console.log(`web preview (${network}) built in ${out}`);
