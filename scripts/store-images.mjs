// Composes Chrome Web Store images (1280x800 screenshots, 440x280 promo tile) from popup screenshots.
//   node scripts/store-images.mjs [dir]   ->  store/out/images/screenshot-N.png, promo-small.png
// dir (default store/shots) holds popup screenshots taken from the real mainnet extension, named:
//   home.png       home screen with balances (USD total, tokens)
//   approve.png    a dapp transaction approval (You send / You receive, fee)
//   connect.png    a dapp connect approval
//   upgrade.png    the "Upgrade to hybrid" review
//   settings.png   settings (rotate keys, connected sites)
// Any subset works; each present file becomes one slide, in this order.
import { chromium } from "playwright";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = resolve(process.argv[2] ?? join(ROOT, "store/shots"));
const OUT = join(ROOT, "store/out/images");
mkdirSync(OUT, { recursive: true });
for (const f of readdirSync(OUT)) if (/^screenshot-\d+\.png$/.test(f)) rmSync(join(OUT, f));

const SLIDES = [
  { file: "home.png", title: "Post-quantum security for your Starknet account", text: "Same address, same funds. Every transaction is signed with ECDSA and Falcon-512." },
  { file: "approve.png", title: "See what you send and receive", text: "Every site request opens in the wallet's own window, with token changes, allowances and the fee." },
  { file: "connect.png", title: "Works with Starknet apps", text: "Connect to dapps that use get-starknet or starknet.js. You choose which account a site sees." },
  { file: "upgrade.png", title: "Upgrade in place", text: "Keep your address and balances. The wallet adds a Falcon-512 key next to ECDSA and checks it on chain." },
  { file: "settings.png", title: "Rotate keys. Restore from 24 words.", text: "New keys from the same recovery words. Your keys never leave your device." },
];

const present = SLIDES.filter((s) => existsSync(join(SHOTS, s.file)));
if (!present.length) {
  console.error(`no screenshots found in ${SHOTS} (expected any of: ${SLIDES.map((s) => s.file).join(", ")})`);
  process.exit(1);
}
const img = (f) => `data:image/png;base64,${readFileSync(join(SHOTS, f)).toString("base64")}`;

const browser = await chromium.launch();
const page = await browser.newPage();
const css = `body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:radial-gradient(1200px 700px at 80% 20%,#2a1f4d 0%,#0b0b12 60%);color:#e2e8f0}
.s{width:1280px;height:800px;display:flex;align-items:center;gap:64px;padding:0 80px;box-sizing:border-box}
.t{flex:1}.t h1{font-size:48px;line-height:1.1;margin:0 0 22px;color:#f8fafc}.t p{font-size:24px;line-height:1.45;color:#a5b4c8;margin:0}
.t b{display:inline-block;margin-bottom:26px;font-size:18px;letter-spacing:.04em;color:#7ee0b5}
.i img{max-height:700px;max-width:480px;border-radius:16px;box-shadow:0 20px 60px #000a}`;
for (const [n, s] of present.entries()) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.setContent(`<style>${css}</style><div class="s"><div class="t"><b>AETHERBASE</b><h1>${s.title}</h1><p>${s.text}</p></div><div class="i"><img src="${img(s.file)}"></div></div>`);
  await page.screenshot({ path: join(OUT, `screenshot-${n + 1}.png`) });
}
await page.setViewportSize({ width: 440, height: 280 });
await page.setContent(`<style>body{margin:0;width:440px;height:280px;background:radial-gradient(500px 300px at 85% 10%,#2a1f4d 0%,#0b0b12 65%);color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;flex-direction:column;justify-content:center;padding:0 36px;box-sizing:border-box}
h1{font-size:40px;margin:0 0 10px}p{font-size:19px;line-height:1.35;color:#7ee0b5;margin:0}</style><h1>AetherBase</h1><p>Post-quantum signing for your Starknet account: ECDSA + Falcon-512.</p>`);
await page.screenshot({ path: join(OUT, "promo-small.png") });
await browser.close();
console.log(`wrote ${present.length} screenshots and promo-small.png to ${OUT}`);
