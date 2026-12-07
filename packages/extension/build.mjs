// Builds the unpacked extension into dist/. `node build.mjs --watch` rebuilds on change.
import * as esbuild from "esbuild";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// PQ_NETWORK=SN_MAIN builds the mainnet extension into dist-mainnet/; default is Sepolia in dist/.
const NETWORK = process.env.PQ_NETWORK || "SN_SEPOLIA";
if (NETWORK !== "SN_SEPOLIA" && NETWORK !== "SN_MAIN") throw new Error(`unknown PQ_NETWORK ${NETWORK}`);
const MAINNET = NETWORK === "SN_MAIN";
const out = resolve(here, MAINNET ? "dist-mainnet" : "dist");
const watch = process.argv.includes("--watch");

rmSync(out, { recursive: true, force: true });
mkdirSync(resolve(out, "icons"), { recursive: true });
cpSync(resolve(here, "static"), out, { recursive: true });
writeIcons();
if (MAINNET) {
  const m = JSON.parse(readFileSync(resolve(out, "manifest.json"), "utf8"));
  m.name = "PQ Vault (experimental)";
  m.description = "Upgrade a Starknet account in place to hybrid ECDSA + Falcon-512 signing. Experimental and unaudited: real funds at risk.";
  m.host_permissions = ["https://api.zan.top/*", "https://starknet-rpc.publicnode.com/*"];
  writeFileSync(resolve(out, "manifest.json"), JSON.stringify(m, null, 2) + "\n");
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
  logLevel: "info",
  define: { "process.env.NODE_ENV": '"production"', __PQ_NETWORK__: JSON.stringify(NETWORK) },
};

const configs = [
  { ...common, entryPoints: { background: resolve(here, "src/background/index.ts"), popup: resolve(here, "src/ui/popup.tsx"), approve: resolve(here, "src/ui/approve.tsx") } },
  // content scripts cannot be ES modules
  { ...common, format: "iife", entryPoints: { content: resolve(here, "src/content.ts"), inpage: resolve(here, "src/inpage.ts") } },
];

if (watch) {
  for (const c of configs) await (await esbuild.context(c)).watch();
} else {
  for (const c of configs) await esbuild.build(c);
}

// ---------------------------------------------------------------- icons (no binary assets in the repo)

function writeIcons() {
  for (const size of [16, 48, 128]) writeFileSync(resolve(out, `icons/${size}.png`), shieldPng(size));
}

function shieldPng(n) {
  const px = Buffer.alloc(n * (n * 4 + 1));
  const bg = [15, 23, 41], fg = [56, 189, 248], ok = [167, 243, 208];
  for (let y = 0; y < n; y++) {
    px[y * (n * 4 + 1)] = 0;
    for (let x = 0; x < n; x++) {
      const u = (x + 0.5) / n, v = (y + 0.5) / n;
      const r = 0.22, cx = Math.min(Math.max(u, r), 1 - r), cy = Math.min(Math.max(v, r), 1 - r);
      const inRounded = Math.hypot(u - cx, v - cy) <= r;
      const half = 0.3 * (v < 0.55 ? 1 : Math.max(0, 1 - (v - 0.55) / 0.35));
      const inShield = v > 0.15 && v < 0.9 && Math.abs(u - 0.5) < half;
      const inCheck = Math.abs((v - 0.55) - (u < 0.47 ? (u - 0.47) * -1 : (u - 0.47) * -1.4)) < 0.06 && u > 0.36 && u < 0.64 && v > 0.4 && v < 0.65;
      const c = !inRounded ? null : inCheck ? ok : inShield ? fg : bg;
      const o = y * (n * 4 + 1) + 1 + x * 4;
      if (c) { px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2]; px[o + 3] = 255; }
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(n, 0); ihdr.writeUInt32BE(n, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(px)), chunk("IEND", Buffer.alloc(0))]);
}

function crc32(buf) {
  let c = ~0;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; }
  return ~c;
}
