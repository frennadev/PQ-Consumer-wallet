// Composes Chrome Web Store images from the e2e screenshots (e2e/.shots, 400x760 popup captures).
//   node scripts/store-images.mjs   ->  store/out/images/screenshot-1..5.png (1280x800), promo-small.png (440x280)
import { chromium } from "playwright";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = join(ROOT, "e2e/.shots");
const OUT = join(ROOT, "store/out/images");
mkdirSync(OUT, { recursive: true });

const img = (f) => {
  const p = join(SHOTS, f);
  if (!existsSync(p)) throw new Error(`missing ${p}: run the e2e first`);
  return `data:image/png;base64,${readFileSync(p).toString("base64")}`;
};

const SLIDES = [
  { title: "Same address. Two signatures.", text: "Upgrade a Starknet account in place: every transaction then needs ECDSA and Falcon-512.", shots: ["01-created.png", "02-upgrade-review.png"] },
  { title: "Checked before it counts", text: "After the upgrade the wallet reads the keys back from chain and sends a test transfer.", shots: ["03-upgraded.png", "04-send-review.png"] },
  { title: "Every request in the wallet's own window", text: "Websites connect and ask; you approve each signature in PQ Vault.", shots: ["05-approve-connect.png", "05-approve-sign-and-send.png"] },
  { title: "Rotate keys. Restore from 24 words.", text: "New keys from the same words; a fresh install finds your accounts from the words alone.", shots: ["07-rotated.png", "08-restored.png"] },
  { title: "Always a way back", text: "Rescue an interrupted upgrade, or return an account to a classical one.", shots: ["emergency-banner.png", "09-rollback-review.png"] },
];

const page = await (await chromium.launch()).newPage();
const css = `body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#0f1729;color:#e2e8f0}
.s{width:1280px;height:800px;display:flex;align-items:center;gap:48px;padding:0 64px;box-sizing:border-box}
.t{flex:1}.t h1{font-size:46px;line-height:1.1;margin:0 0 20px;color:#f8fafc}.t p{font-size:24px;line-height:1.4;color:#94a3b8;margin:0}
.t small{display:block;margin-top:28px;font-size:16px;color:#fbbf24}
.i{display:flex;gap:24px}.i img{height:690px;border-radius:14px;box-shadow:0 10px 40px #0008}`;
for (const [n, s] of SLIDES.entries()) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.setContent(`<style>${css}</style><div class="s"><div class="t"><h1>${s.title}</h1><p>${s.text}</p><small>Experimental · not audited · use small amounts</small></div><div class="i">${s.shots.map((f) => `<img src="${img(f)}">`).join("")}</div></div>`);
  await page.screenshot({ path: join(OUT, `screenshot-${n + 1}.png`) });
}
await page.setViewportSize({ width: 440, height: 280 });
await page.setContent(`<style>body{margin:0;width:440px;height:280px;background:#0f1729;color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;flex-direction:column;justify-content:center;padding:0 36px;box-sizing:border-box}
h1{font-size:40px;margin:0 0 10px}p{font-size:19px;color:#7dd3fc;margin:0}</style><h1>PQ Vault</h1><p>Post-quantum signing for your Starknet account: ECDSA + Falcon-512.</p>`);
await page.screenshot({ path: join(OUT, "promo-small.png") });
await page.context().browser().close();
console.log(`wrote ${SLIDES.length} screenshots and promo-small.png to ${OUT}`);
