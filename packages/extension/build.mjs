// Builds the unpacked extension into dist/. `node build.mjs --watch` rebuilds on change.
import * as esbuild from "esbuild";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fontOptions, fontsEntry } from "./fonts.mjs";
import { readdirSync } from "node:fs";
import { DEFAULT_RELAYER_URL, DEFAULT_SOLANA_RPC, DEFAULT_STARKNET_RPC, definedUrl } from "./launch-defaults.mjs";

const here = dirname(fileURLToPath(import.meta.url));
// PQ_NETWORK=SN_MAIN builds the mainnet extension into dist-mainnet/; default is Sepolia in dist/.
const NETWORK = process.env.PQ_NETWORK || "SN_SEPOLIA";
if (NETWORK !== "SN_SEPOLIA" && NETWORK !== "SN_MAIN") throw new Error(`unknown PQ_NETWORK ${NETWORK}`);
const MAINNET = NETWORK === "SN_MAIN";
const out = resolve(here, MAINNET ? "dist-mainnet" : "dist");
const watch = process.argv.includes("--watch");
// Mainnet Starknet and Solana reads go through the relayer proxies. A keyed node URL must not be inlined.
// Sepolia and unit tests leave these empty unless the env var is set. Never print the values.
const SOLANA_RPC = definedUrl("PQ_SOLANA_RPC", DEFAULT_SOLANA_RPC, MAINNET);
const STARKNET_RPC = definedUrl("PQ_STARKNET_RPC", DEFAULT_STARKNET_RPC, MAINNET);
const RELAYER_URL = definedUrl("PQ_RELAYER_URL", DEFAULT_RELAYER_URL, MAINNET);
const DEFAULT_RPC_URLS = MAINNET
  ? [STARKNET_RPC]
  : [
      "https://api.zan.top/public/starknet-sepolia/rpc/v0_10",
      "https://starknet-sepolia.drpc.org",
      "https://starknet-sepolia-rpc.publicnode.com",
    ];

/** Mainnet builds must not ship starknet.js's built-in zan.top / Alchemy / Starknet publicnode hosts. */
function scrubMainnetBundle(dir) {
  if (!MAINNET) return;
  const banned = [
    /https:\/\/api\.zan\.top\/public\/starknet-[^"'`\s]*/g,
    /https:\/\/starknet-rpc\.publicnode\.com[^"'`\s]*/g,
    /https:\/\/starknet-mainnet\.g\.alchemy\.com[^"'`\s]*/g,
    /https:\/\/[^"'`\s]*alchemy[^"'`\s]*/gi,
  ];
  for (const name of readdirSync(dir)) {
    if (!/\.(js|json|css|html)$/.test(name)) continue;
    const path = resolve(dir, name);
    let text = readFileSync(path, "utf8");
    const next = banned.reduce((body, rx) => body.replace(rx, "https://invalid.local/rpc"), text);
    if (next !== text) writeFileSync(path, next);
  }
}
const SWAP_FEE_WALLET = (process.env.AETHER_SWAP_FEE_WALLET ?? "").trim();
if (SWAP_FEE_WALLET && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(SWAP_FEE_WALLET)) throw new Error("AETHER_SWAP_FEE_WALLET must be a base58 public key");
function originOf(url, name) {
  if (!url) return "";
  let parsed;
  try { parsed = new URL(url); }
  catch { throw new Error(`${name} must be a URL`); }
  const local = parsed.protocol === "http:" && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
  if (parsed.protocol !== "https:" && !local) throw new Error(`${name} must be an https URL`);
  return `${parsed.origin}/*`;
}
const extraHosts = [
  originOf(SOLANA_RPC, "PQ_SOLANA_RPC"),
  originOf(STARKNET_RPC, "PQ_STARKNET_RPC"),
  originOf(RELAYER_URL, "PQ_RELAYER_URL"),
].filter(Boolean);

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
// static/ holds the pages, styles, manifest and the AetherBase icons and mark.
// Provenance sidecars (art/*.webp.json) record how each raster was made; they stay in the repo, not the package.
cpSync(resolve(here, "static"), out, { recursive: true, filter: (src) => !src.endsWith(".webp.json") });
if (MAINNET) {
  const m = JSON.parse(readFileSync(resolve(out, "manifest.json"), "utf8"));
  m.name = "AetherBase";
  m.description = "Post-quantum wallet for Solana and Starknet. Adds a quantum-resistant second signature. Solana swaps carry a fee of up to 0.8%.";
  // Mainnet Starknet goes only through the relayer. No publicnode, zan, or Alchemy host.
  m.host_permissions = ["https://solana-rpc.publicnode.com/*", "https://api.devnet.solana.com/*", "https://edgenet.solana.com/*", "https://lite-api.jup.ag/*", "https://api.geckoterminal.com/*", "https://api.coingecko.com/*", "https://li.quest/*", "https://rpc.xlayer.tech/*", "https://xlayerrpc.okx.com/*", "https://xlayer.drpc.org/*", "https://testrpc.xlayer.tech/*", "https://aether-relayer.onrender.com/*", "https://api.layerswap.io/*"];
  writeFileSync(resolve(out, "manifest.json"), JSON.stringify(m, null, 2) + "\n");
}
{
  const manifestPath = resolve(out, "manifest.json");
  const m = JSON.parse(readFileSync(manifestPath, "utf8"));
  let changed = false;
  for (const host of extraHosts) {
    if (!m.host_permissions.includes(host)) { m.host_permissions.push(host); changed = true; }
  }
  if (changed) writeFileSync(manifestPath, JSON.stringify(m, null, 2) + "\n");
}
// Opt-in. The Web Store public key makes an unpacked build use the published extension id
// (fpdpncdcckpddippjlpgdiefoojmfchf). Without it, Chrome assigns a new id and the relayer
// answers "origin is not allowed". The value is public; it is not committed.
const extensionKey = (process.env.PQ_EXTENSION_KEY ?? "").trim();
if (extensionKey) {
  if (!/^[A-Za-z0-9+/=]+$/.test(extensionKey) || extensionKey.length < 80) {
    throw new Error("PQ_EXTENSION_KEY must be the Chrome Web Store public key");
  }
  const manifestPath = resolve(out, "manifest.json");
  const m = JSON.parse(readFileSync(manifestPath, "utf8"));
  m.key = extensionKey;
  writeFileSync(manifestPath, JSON.stringify(m, null, 2) + "\n");
}

const common = {
  bundle: true,
  format: "esm",
  target: "chrome116",
  outdir: out,
  jsx: "automatic",
  jsxImportSource: "preact",
  minify: !watch,
  sourcemap: watch ? "inline" : false,
  legalComments: "none",
  // The in-page script hands dapps our logo as a data URL.
  loader: { ".png": "dataurl" },
  logLevel: "info",
  define: {
    "process.env.NODE_ENV": '"production"',
    __PQ_NETWORK__: JSON.stringify(NETWORK),
    // The wallet version dapps see (window.starknet_pqvault.version, Wallet Standard walletVersion).
    // __PQ_NETWORK__ also picks the dapp-facing id and the page<->content channels (shared/network.ts):
    // mainnet stays "pqvault", Sepolia is "pqvault_sepolia", so both builds can be installed at once.
    __PQ_VERSION__: JSON.stringify(JSON.parse(readFileSync(resolve(here, "static/manifest.json"), "utf8")).version),
    // Inlined at build time. Empty when unset. Never commit the value.
    __PQ_VOYAGER_API_KEY__: JSON.stringify(process.env.PQ_VOYAGER_API_KEY ?? ""),
    __PQ_DEFAULT_RPC_URLS__: JSON.stringify(JSON.stringify(DEFAULT_RPC_URLS)),
    __PQ_STARKNET_RPC__: JSON.stringify(STARKNET_RPC),
    __PQ_SOLANA_RPC__: JSON.stringify(SOLANA_RPC),
    __PQ_RELAYER_URL__: JSON.stringify(RELAYER_URL),
    __AETHER_SWAP_FEE_WALLET__: JSON.stringify(SWAP_FEE_WALLET),
    __PQ_LAYERSWAP_API_KEY__: JSON.stringify(process.env.PQ_LAYERSWAP_API_KEY ?? ""),
    __PQ_XLAYER_TESTNET__: JSON.stringify(process.env.PQ_XLAYER_TESTNET === "1"),
  },
};

const configs = [
  { ...common, entryPoints: { background: resolve(here, "src/background/index.ts"), popup: resolve(here, "src/ui/popup.tsx"), approve: resolve(here, "src/ui/approve.tsx") } },
  // content scripts cannot be ES modules
  { ...common, format: "iife", entryPoints: { content: resolve(here, "src/content.ts"), inpage: resolve(here, "src/inpage.ts") } },
  { ...common, ...fontOptions, entryPoints: fontsEntry },
];

if (watch) {
  for (const c of configs) await (await esbuild.context(c)).watch();
} else {
  for (const c of configs) await esbuild.build(c);
  scrubMainnetBundle(out);
}
