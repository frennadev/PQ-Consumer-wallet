// Published test vectors for key backup profile v0.1 (decision D6, test gate 6), and byte-for-byte
// parity with upstream for the randomized Falcon proofs.
//
// fixtures/vectors-v0.1.json was generated from the UPSTREAM reference code (signer/pq_keys.mjs and
// falcon_adapter.mjs at b92ee9c): 7 public phrases x 3 ECDSA profiles x indices 0-1, plus
// signature-encoding vectors. Every phrase is PUBLIC test data. If a vector fails, the kit is wrong:
// never regenerate the file to make a test pass.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import * as kit from "../src/index.js";
// @ts-ignore upstream reference, run unmodified
import * as up from "../../../upstream/signer/pq_account_kit.mjs";
// @ts-ignore plain JS test helper
import { seedRandom } from "./fixtures/seeded-rng.mjs";

interface KeyVector {
  source: string;
  words: string;
  profile: kit.EcdsaProfile;
  index: number;
  ecdsaPrivateKey: string;
  ecdsaPublicKey: string;
  falconPublicKey: string;
  falconSecretKeySha256: string;
  falconPublicKeyFelts: string[];
}
interface SigVector {
  falconPublicKey: string;
  hash: string;
  signature: string;
  signatureFelts: string[];
}
const fx = JSON.parse(readFileSync(resolve(__dirname, "fixtures/vectors-v0.1.json"), "utf8")) as {
  profile: string;
  keyVectors: KeyVector[];
  sigVectors: SigVector[];
};
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const unhex = (h: string) => new Uint8Array(Buffer.from(h, "hex"));
const felt = (x: bigint) => "0x" + x.toString(16);
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

describe("profile v0.1 vectors", () => {
  it("are for this profile", () => expect(fx.profile).toBe(kit.PROFILE));

  it.each(fx.keyVectors.map((v) => [`${v.source} / ${v.profile} / ${v.index}`, v] as const))("%s", (_, v) => {
    const k = kit.prepareKeys(kit.deriveAccountKeys(v.words, v.index, v.profile));
    expect(k.ecdsaPrivateKey).toBe(v.ecdsaPrivateKey);
    expect(k.ecdsaPublicKey).toBe(v.ecdsaPublicKey);
    expect(hex(k.falconPublicKey)).toBe(v.falconPublicKey);
    expect(sha256(k.falconSecretKey)).toBe(v.falconSecretKeySha256);
    expect(k.falconFelts).toEqual(v.falconPublicKeyFelts);
  });

  it.each(fx.sigVectors.map((v, i) => [i, v] as const))("signature encoding vector %i", (_, v) => {
    expect(kit.signatureFelts(unhex(v.signature), unhex(v.falconPublicKey)).map(felt)).toEqual(v.signatureFelts);
  });
});

describe("Falcon proofs equal upstream byte for byte (seeded RNG)", () => {
  // Falcon signing is randomized; with crypto.getRandomValues seeded identically, the kit and the
  // upstream kit must produce the same proof, which checks the part kit.test.ts cannot compare.
  const words = fx.keyVectors.find((v) => v.source.includes("public fixture 0"))!.words;
  const keys = kit.prepareKeys(kit.deriveAccountKeys(words, 0, "argentx"));
  const next = kit.prepareKeys(kit.deriveAccountKeys(words, 1, "argentx"));
  const seeded = <T>(label: string, fn: () => T): T => {
    const restore = seedRandom(label);
    try {
      return fn();
    } finally {
      restore();
    }
  };

  it("migrationArgs, including the key-possession proof", () => {
    const v = kit.VERIFIERS["shake-baseline"];
    const a = seeded("migration", () => kit.migrationArgs(keys, v));
    const b = seeded("migration", () => up.migrationArgs(keys, v));
    expect(a.map(BigInt)).toEqual(b.map(BigInt));
  });

  it("rotationCalls, including both rotation proofs", () => {
    const a = seeded("rotation", () => kit.rotationCalls("0x1234", keys, next));
    const b = seeded("rotation", () => up.rotationCalls("0x1234", keys, next));
    expect(a.map((c) => [c.entrypoint, (c.calldata as string[]).map(BigInt)])).toEqual(b.map((c: any) => [c.entrypoint, c.calldata.map(BigInt)]));
  });

  it("the seed really drives the proof (different label, different proof)", () => {
    const v = kit.VERIFIERS["shake-baseline"];
    const a = seeded("one", () => kit.migrationArgs(keys, v));
    const b = seeded("two", () => kit.migrationArgs(keys, v));
    expect(a).not.toEqual(b);
  });
});
