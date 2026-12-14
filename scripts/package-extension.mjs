// Builds the mainnet extension and zips it for the Chrome Web Store.
//   node scripts/package-extension.mjs   ->  store/out/aetherbase-<version>.zip (+ .sha256)
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "packages/extension/dist-mainnet");
const OUT = join(ROOT, "store/out");

execFileSync("npm", ["run", "build", "--workspace", "packages/extension"], { cwd: ROOT, stdio: "inherit", env: { ...process.env, PQ_NETWORK: "SN_MAIN" } });

const manifest = JSON.parse(readFileSync(join(DIST, "manifest.json"), "utf8"));
const bg = readFileSync(join(DIST, "background.js"), "utf8");
const problems = [];
if (manifest.name.includes("Sepolia")) problems.push("manifest name still says Sepolia");
if (manifest.description.length > 132) problems.push(`description is ${manifest.description.length} chars (max 132)`);
if (!bg.includes("aether-relayer.onrender.com/v1/rpc")) problems.push("background is missing the relayer RPC proxy");
if (!bg.includes("https://aether-relayer.onrender.com")) problems.push("background is missing the relayer");
if (/helius|api-key=/i.test(bg)) problems.push("background contains a hosted RPC credential");
if (!bg.includes("0x534e5f4d41494e")) problems.push("background does not carry the SN_MAIN chain id");
if (!bg.includes("0x5045c724cbb4f395231cbdfe41bfd5ca2799a97ac5cd8331356613581fb40d8")) problems.push("background lacks the mainnet account class pin");
const files = [];
const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : files.push(p.slice(DIST.length + 1)); } };
walk(DIST);
if (files.some((f) => f.endsWith(".map"))) problems.push("source maps in the package");
for (const f of ["manifest.json", "background.js", "popup.html", "popup.js", "approve.html", "content.js", "inpage.js", "icons/128.png"]) if (!files.includes(f)) problems.push(`missing ${f}`);
if (problems.length) { console.error("refusing to package:\n- " + problems.join("\n- ")); process.exit(1); }

mkdirSync(OUT, { recursive: true });
const zip = join(OUT, `aetherbase-${manifest.version}.zip`);
if (existsSync(zip)) rmSync(zip);
execFileSync("zip", ["-X", "-q", "-r", zip, "."], { cwd: DIST });
const sha = createHash("sha256").update(readFileSync(zip)).digest("hex");
writeFileSync(zip + ".sha256", `${sha}  ${zip.split("/").pop()}\n`);
console.log(`${zip}\n${files.length} files, ${(statSync(zip).size / 1024).toFixed(0)} KiB, sha256 ${sha}`);
