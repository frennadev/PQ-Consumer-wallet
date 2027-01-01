#!/usr/bin/env node
// DEV PREVIEW: the wallet popup + background in one ordinary browser tab, for looking at the UI
// without installing the extension. Not the extension's security model (see chrome-shim.ts).
// Sepolia test words only.
//
//   npm run web -w packages/extension      then open http://127.0.0.1:5173
import * as esbuild from "esbuild";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 5173);
import { html } from "./page.mjs";
import { fontOptions, fontsEntry } from "../fonts.mjs";

const ctx = await esbuild.context({
  entryPoints: { main: resolve(here, "main.ts"), ...fontsEntry },
  ...fontOptions,
  bundle: true,
  format: "esm",
  target: "chrome116",
  outdir: resolve(here, ".out"),
  jsx: "automatic",
  jsxImportSource: "preact",
  sourcemap: "inline",
  logLevel: "info",
  define: {
    "process.env.NODE_ENV": '"development"',
    __PQ_VOYAGER_API_KEY__: JSON.stringify(process.env.PQ_VOYAGER_API_KEY ?? ""),
    __PQ_DEFAULT_RPC_URLS__: JSON.stringify(JSON.stringify([
      "https://api.zan.top/public/starknet-sepolia/rpc/v0_10",
      "https://starknet-sepolia.drpc.org",
      "https://starknet-sepolia-rpc.publicnode.com",
    ])),
    __PQ_SOLANA_RPC__: JSON.stringify(process.env.PQ_SOLANA_RPC ?? ""),
    __PQ_STARKNET_RPC__: JSON.stringify(process.env.PQ_STARKNET_RPC ?? ""),
    __PQ_RELAYER_URL__: JSON.stringify(process.env.PQ_RELAYER_URL ?? ""),
    __AETHER_SWAP_FEE_WALLET__: JSON.stringify(process.env.AETHER_SWAP_FEE_WALLET ?? ""),
    __PQ_LAYERSWAP_API_KEY__: JSON.stringify(process.env.PQ_LAYERSWAP_API_KEY ?? ""),
    __PQ_NETWORK__: JSON.stringify(process.env.PQ_NETWORK || "SN_SEPOLIA"),
    __PQ_XLAYER_TESTNET__: JSON.stringify(process.env.PQ_XLAYER_TESTNET === "1"),
  },
});
await ctx.watch();
// esbuild picks its own free port; only the front server's port is fixed.
const { port: esPort } = await ctx.serve({ servedir: resolve(here, ".out"), host: "127.0.0.1" });

// Small front server: index.html and styles.css from here, the bundle from esbuild.
const { createServer } = await import("node:http");
const server = createServer(async (req, res) => {
  const path = (req.url ?? "/").split("?")[0];
  if (path === "/" || path === "/index.html") { res.writeHead(200, { "content-type": "text/html" }); return res.end(html); }
  if (path === "/styles.css") { res.writeHead(200, { "content-type": "text/css" }); return res.end(readFileSync(resolve(here, "../static/styles.css"))); }
  if (path === "/tokens-polish.css") { res.writeHead(200, { "content-type": "text/css" }); return res.end(readFileSync(resolve(here, "../static/tokens-polish.css"))); }
  if (/^\/(brand|tokens)\/[\w.-]+\.png$/.test(path)) { res.writeHead(200, { "content-type": "image/png" }); return res.end(readFileSync(resolve(here, "../static" + path))); }
  if (/^\/art\/[\w.-]+\.webp$/.test(path)) { res.writeHead(200, { "content-type": "image/webp" }); return res.end(readFileSync(resolve(here, "../static" + path))); }
  const r = await fetch(`http://127.0.0.1:${esPort}${path}`);
  res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/octet-stream" });
  res.end(Buffer.from(await r.arrayBuffer()));
});
server.on("error", async (e) => {
  await ctx.dispose();
  if (e.code === "EADDRINUSE") {
    console.error(`\nPort ${port} is already in use: the preview is probably already running at http://127.0.0.1:${port}`);
    console.error(`Stop it first, or use another port: PORT=5180 npm run web -w packages/extension\n`);
  } else console.error(e);
  process.exit(1);
});
server.listen(port, "127.0.0.1", () => console.log(`\nAetherBase web preview: http://127.0.0.1:${port}  (Ctrl+C to stop)\n`));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, async () => { await ctx.dispose(); process.exit(0); });
