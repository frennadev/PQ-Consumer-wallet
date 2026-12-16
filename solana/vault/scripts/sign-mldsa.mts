// Signs one ML-DSA-44 message for the vault tests. Seed on stdin is not logged.
// Usage: node sign-mldsa.mjs <seed-hex> <message-hex>
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";

function unhex(s: string): Uint8Array {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const seed = unhex(process.argv[2] ?? "");
const message = unhex(process.argv[3] ?? "");
const keys = ml_dsa44.keygen(seed);
const sig = ml_dsa44.sign(message, keys.secretKey, { extraEntropy: false });
process.stdout.write(`PUB ${hex(keys.publicKey)}\nSIG ${hex(sig)}\n`);
keys.secretKey.fill(0);
