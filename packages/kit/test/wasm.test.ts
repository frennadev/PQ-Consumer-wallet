// Falcon-512 from the PQClean reference in WebAssembly (src/falcon_ref.ts, threat model K6).
import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { createHash } from "node:crypto";
import { falcon512 } from "@noble/post-quantum/falcon.js";
import { FALCON_WASM_BASE64, FALCON_WASM_SHA256 } from "../src/falcon_wasm.js";
import { falconKeygen, falconSign, falconVerify, signTxHash, hashToMessage } from "../src/index.js";

const seed48 = fc.uint8Array({ minLength: 48, maxLength: 48 });

describe("Falcon-512 WebAssembly build", () => {
  it("the embedded module is the one build.sh recorded", () => {
    const sha = createHash("sha256").update(Buffer.from(FALCON_WASM_BASE64, "base64")).digest("hex");
    expect(sha).toBe(FALCON_WASM_SHA256);
  });

  it("its only import is the randomness hook", () => {
    const m = new WebAssembly.Module(Buffer.from(FALCON_WASM_BASE64, "base64"));
    expect(WebAssembly.Module.imports(m)).toEqual([{ module: "env", name: "random", kind: "function" }]);
  });

  it("gives exactly noble's keys for the same seed (backups keep restoring)", () => {
    fc.assert(fc.property(seed48, (seed) => {
      const a = falconKeygen(seed.slice());
      const b = falcon512.keygen(seed.slice());
      expect(Buffer.from(a.publicKey).equals(Buffer.from(b.publicKey))).toBe(true);
      expect(Buffer.from(a.secretKey).equals(Buffer.from(b.secretKey))).toBe(true);
    }), { numRuns: 12 });
  });

  it("signatures cross-verify with noble both ways; changed ones are rejected", () => {
    const { publicKey, secretKey } = falconKeygen(new Uint8Array(48).fill(3));
    fc.assert(fc.property(fc.uint8Array({ minLength: 1, maxLength: 64 }), fc.nat(), (msg, pos) => {
      const sig = falconSign(msg, secretKey);
      expect(falcon512.verify(sig, msg, publicKey)).toBe(true);
      expect(falconVerify(sig, msg, publicKey)).toBe(true);
      expect(falconVerify(falcon512.sign(msg, secretKey), msg, publicKey)).toBe(true);
      const bad = sig.slice();
      bad[1 + (pos % (bad.length - 1))]! ^= 1;
      expect(falconVerify(bad, msg, publicKey)).toBe(false);
      expect(falcon512.verify(bad, msg, publicKey)).toBe(false);
    }), { numRuns: 25 });
  });

  it("signatures are randomized (fresh nonce each time)", () => {
    const { secretKey } = falconKeygen(new Uint8Array(48).fill(4));
    const m = hashToMessage(123n);
    expect(Buffer.from(falconSign(m, secretKey)).equals(Buffer.from(falconSign(m, secretKey)))).toBe(false);
  });

  it("hundreds of signatures in a row (no leak in the SHAKE context pool)", () => {
    const k = falconKeygen(new Uint8Array(48).fill(5));
    for (let i = 0; i < 300; i++) expect(signTxHash(BigInt(i), k.secretKey, k.publicKey).length).toBeGreaterThan(600);
  });

  it("refuses bad inputs", () => {
    expect(() => falconKeygen(new Uint8Array(47))).toThrow(/48 bytes/);
    expect(() => falconSign(new Uint8Array(32), new Uint8Array(1281))).toThrow(/secret key/);
    expect(falconVerify(new Uint8Array(10), new Uint8Array(32), new Uint8Array(5))).toBe(false);
  });

  it("verify-after-sign: a signature that fails its own check is never returned", () => {
    const a = falconKeygen(new Uint8Array(48).fill(6));
    const b = falconKeygen(new Uint8Array(48).fill(7));
    // signing with A's secret key but checking against B's public key = a "faulty" signature
    expect(() => signTxHash(1n, a.secretKey, b.publicKey)).toThrow(/failed its own check/);
  });
});
