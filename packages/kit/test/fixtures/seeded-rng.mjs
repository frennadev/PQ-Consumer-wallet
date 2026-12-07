// Replaces crypto.getRandomValues with a deterministic SHA-256 counter stream, so Falcon signing
// (randomized) gives the same bytes in the upstream reference and in the port. TESTS ONLY.
import { createHash } from "node:crypto";

export function seedRandom(label) {
  const original = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
  let counter = 0;
  let buf = Buffer.alloc(0);
  const next = (n) => {
    while (buf.length < n) {
      buf = Buffer.concat([buf, createHash("sha256").update(`${label}/${counter++}`).digest()]);
    }
    const out = buf.subarray(0, n);
    buf = buf.subarray(n);
    return out;
  };
  globalThis.crypto.getRandomValues = (arr) => {
    const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
    bytes.set(next(bytes.length));
    return arr;
  };
  return () => {
    globalThis.crypto.getRandomValues = original;
  };
}
