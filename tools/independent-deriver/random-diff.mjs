#!/usr/bin/env node
// Random differential test for gate 6: fresh random words and indexes, every ECDSA profile,
// derived by the TypeScript kit and by derive.py (Python + Falcon reference C). Any difference fails.
//   node tools/independent-deriver/random-diff.mjs [count=60]
import * as esbuild from "esbuild";
import { spawn } from "node:child_process";
import { createHash, randomInt } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const out = resolve(HERE, ".build/kit.mjs");
await esbuild.build({ entryPoints: [resolve(ROOT, "packages/kit/src/index.ts")], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "error" });
const kit = await import(out + "?t=" + Date.now());

const count = Number(process.argv[2] ?? 60);
const py = spawn("python3", ["-I", resolve(HERE, "derive.py"), "--stdin"], { stdio: ["pipe", "inherit", "inherit"] });
for (let i = 0; i < count; i++) {
  const words = kit.newMnemonic();
  const profile = kit.ECDSA_PROFILES[i % kit.ECDSA_PROFILES.length];
  // small indexes (what wallets use) and large ones up to 2^31 - 1 (BIP32 non-hardened limit)
  const index = i % 2 ? randomInt(0, 20) : randomInt(0, 2 ** 31 - 1);
  const k = kit.prepareKeys(kit.deriveAccountKeys(words, index, profile));
  py.stdin.write(JSON.stringify({
    words, index, profile,
    ecdsaPrivateKey: k.ecdsaPrivateKey, ecdsaPublicKey: k.ecdsaPublicKey,
    falconPublicKey: Buffer.from(k.falconPublicKey).toString("hex"),
    falconSecretKeySha256: createHash("sha256").update(k.falconSecretKey).digest("hex"),
    falconPublicKeyFelts: k.falconFelts,
  }) + "\n");
}
py.stdin.end();
py.on("exit", (code) => process.exit(code ?? 1));
