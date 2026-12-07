#!/usr/bin/env node
// Static build of the web preview, for hosting (render.yaml): web/dist/{index.html,main.js,styles.css}.
// Sepolia only: in a web page the words, keys and UI share one origin, which is not the
// extension's security model, so a mainnet build of the preview is refused.
//
//   npm run build:web -w packages/extension
import * as esbuild from "esbuild";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { html } from "./page.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(here, "dist");
const network = process.env.PQ_NETWORK || "SN_SEPOLIA";
if (network !== "SN_SEPOLIA") throw new Error(`the hosted web preview is Sepolia only (PQ_NETWORK=${network} refused)`);

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await esbuild.build({
  entryPoints: { main: resolve(here, "main.ts") },
  bundle: true,
  format: "esm",
  target: "chrome116",
  outdir: out,
  jsx: "automatic",
  jsxImportSource: "preact",
  minify: true,
  legalComments: "none",
  logLevel: "info",
  define: { "process.env.NODE_ENV": '"production"', __PQ_NETWORK__: JSON.stringify(network) },
});
writeFileSync(resolve(out, "index.html"), html);
copyFileSync(resolve(here, "../static/styles.css"), resolve(out, "styles.css"));
console.log(`web preview (${network}) built in ${out}`);
