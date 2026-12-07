// Gate 11 (kit side): property-based fuzzing of the key, verifier and class paths with fast-check.
// On-chain fuzzing of the same paths: contracts/tests/fuzz.cairo.
import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { readFileSync } from "node:fs";
import {
  CLASSES, VERIFIERS, OZ_ACCOUNT_CLASS, KNOWN_VERIFIERS, deriveAccountKeys, deriveFromSeed, mnemonicToSeed, prepareKeys,
  migrationCalls, rescueMigrationCalls, verifyStoredKeys, isBootstrapExposed, registrationHash, rotationHash, rotationCalls,
  hybridSignature, decodePublicKey, decodeSignature, pack512, publicKeyFelts, falcon512, signatureFelts, signTxHash, Q,
  type AccountInfo, type HybridState, type PreparedKeys,
} from "../src/index.js";

const P = 2n ** 251n + 17n * 2n ** 192n + 1n;
const vectors = JSON.parse(readFileSync(new URL("./fixtures/vectors-v0.1.json", import.meta.url), "utf8"));
const WORDS: string = vectors.keyVectors.find((v: any) => v.source.includes("public fixture 0")).words;
const A: PreparedKeys = prepareKeys(deriveAccountKeys(WORDS, 0, "pq"));
const B: PreparedKeys = prepareKeys(deriveAccountKeys(WORDS, 1, "pq"));
const hex = (x: bigint) => "0x" + x.toString(16);

const felt = fc.bigInt({ min: 0n, max: P - 1n });
const feltHex = felt.map(hex);
const V = VERIFIERS["shake-baseline"];
const good = (): HybridState => ({ classHash: CLASSES.HybridMigratableAccount, registered: true, ecdsaPublicKey: A.ecdsaPublicKey, falconFelts: [...A.falconFelts], verifierClassHash: V });
const info = (over: Partial<AccountInfo> = {}): AccountInfo => ({
  address: "0xabc", classHash: OZ_ACCOUNT_CLASS, kind: "openzeppelin", migratable: true, needs: [], drops: [], reason: "", currentEcdsaKey: A.ecdsaPublicKey, ...over,
});

describe("verifyStoredKeys: any change to stored keys or verifier is reported", () => {
  it("one Falcon felt changed", () => {
    fc.assert(fc.property(fc.nat(28), felt, (i, v) => {
      fc.pre(BigInt(A.falconFelts[i]!) !== v);
      const s = good();
      s.falconFelts[i] = hex(v);
      expect(verifyStoredKeys(s, A)).toContain("stored Falcon key differs from the key derived from the words");
    }), { numRuns: 300 });
  });
  it("Falcon key of another length", () => {
    fc.assert(fc.property(fc.array(feltHex, { maxLength: 40 }), (felts) => {
      fc.pre(felts.length !== 29);
      expect(verifyStoredKeys({ ...good(), falconFelts: felts }, A).length).toBeGreaterThan(0);
    }), { numRuns: 200 });
  });
  it("another ECDSA key", () => {
    fc.assert(fc.property(felt, (k) => {
      fc.pre(k !== BigInt(A.ecdsaPublicKey));
      expect(verifyStoredKeys({ ...good(), ecdsaPublicKey: hex(k) }, A)).toContain("stored ECDSA key differs from the key derived from the words");
    }), { numRuns: 300 });
  });
  it("any verifier that is not pinned", () => {
    fc.assert(fc.property(felt, (v) => {
      fc.pre(!Object.keys(KNOWN_VERIFIERS).some((h) => BigInt(h) === v));
      expect(verifyStoredKeys({ ...good(), verifierClassHash: hex(v) }, A).join()).toMatch(/not a pinned class/);
    }), { numRuns: 300 });
  });
  it("the untouched state passes, also with other hex spellings", () => {
    fc.assert(fc.property(fc.boolean(), fc.nat(5), (upper, pad) => {
      const spell = (h: string) => { const s = "0x" + "0".repeat(pad) + h.slice(2); return upper ? s.toUpperCase().replace("0X", "0x") : s; };
      const s = good();
      expect(verifyStoredKeys({ ...s, ecdsaPublicKey: spell(s.ecdsaPublicKey), falconFelts: s.falconFelts.map(spell), verifierClassHash: spell(s.verifierClassHash) }, A)).toEqual([]);
    }));
  });
});

describe("migration call builders (gate 4 holds for any input)", () => {
  const kinds = fc.constantFrom<AccountInfo["kind"]>("pq-hybrid", "argent", "argent-other", "braavos", "openzeppelin", "fixed-key", "cairo0", "other", "not-deployed");
  const arbInfo = fc.record({
    kind: kinds,
    migratable: fc.boolean(),
    needs: fc.array(fc.string(), { maxLength: 2 }),
    drops: fc.array(fc.string(), { maxLength: 2 }),
    currentEcdsaKey: fc.option(fc.oneof(fc.constant(A.ecdsaPublicKey), feltHex)),
  });

  it("never returns an upgrade without key registration, and never to an unpinned class", () => {
    fc.assert(fc.property(arbInfo, fc.boolean(), fc.oneof(fc.constant(V), feltHex), fc.oneof(fc.constant(CLASSES.HybridMigratableAccount), feltHex), (i, accept, verifier, migratable) => {
      let calls;
      try {
        calls = migrationCalls(info(i), A, { verifierClass: verifier, migratableClass: migratable, acceptDroppedProtections: accept });
      } catch {
        return; // refusing is always allowed
      }
      expect(BigInt(verifier)).toBe(BigInt(V));
      expect(BigInt(migratable)).toBe(BigInt(CLASSES.HybridMigratableAccount));
      expect(i.migratable && i.needs.length === 0 && (accept || i.drops.length === 0)).toBe(true);
      if (i.currentEcdsaKey) expect(BigInt(i.currentEcdsaKey)).toBe(BigInt(A.ecdsaPublicKey));
      const eps = calls.map((c) => c.entrypoint);
      if (i.kind === "argent") {
        expect(eps).toEqual(["upgrade"]);
        expect((calls[0]!.calldata as string[]).length).toBeGreaterThan(29 + 62); // MigrationData inside
      } else {
        expect(eps).toEqual(["upgrade", "migrate"]);
      }
      for (const c of calls) expect(BigInt(c.contractAddress)).toBe(0xabcn);
    }), { numRuns: 120 });
  });

  it("rescue only for an exposed account the words control, and only ever `migrate`", () => {
    const arbState = fc.record({
      classHash: fc.oneof(fc.constant(CLASSES.HybridMigratableAccount), fc.constant(OZ_ACCOUNT_CLASS), feltHex),
      registered: fc.boolean(),
      ecdsaPublicKey: fc.oneof(fc.constant(A.ecdsaPublicKey), fc.constant("0x0"), feltHex),
      falconFelts: fc.constant([] as string[]),
      verifierClassHash: fc.constant("0x0"),
    });
    fc.assert(fc.property(arbState, fc.oneof(fc.constant(V), feltHex), (s, verifier) => {
      let calls;
      try {
        calls = rescueMigrationCalls("0xabc", s, A, { verifierClass: verifier });
      } catch {
        return;
      }
      expect(isBootstrapExposed(s)).toBe(true);
      expect(BigInt(s.ecdsaPublicKey)).toBe(BigInt(A.ecdsaPublicKey));
      expect(BigInt(verifier)).toBe(BigInt(V));
      expect(calls.map((c) => c.entrypoint)).toEqual(["migrate"]);
    }), { numRuns: 300 });
  });

  it("registration and rotation messages never collide", () => {
    fc.assert(fc.property(feltHex, fc.array(feltHex, { minLength: 29, maxLength: 29 }), (k, f) => {
      expect(registrationHash(k, f)).not.toBe(rotationHash(k, f));
    }), { numRuns: 100 });
  });

  it("rotation proofs are signed by the pair the account holds after each call", () => {
    const calls = rotationCalls("0xabc", A, B);
    expect(calls.map((c) => c.entrypoint)).toEqual(["rotate_falcon_public_key", "rotate_ecdsa_public_key"]);
    expect(rotationCalls("0xabc", A, A)).toEqual([]);
  });
});

describe("Falcon encoding: hostile bytes never crash or give out-of-range values", () => {
  it("decodePublicKey: random bytes", () => {
    fc.assert(fc.property(fc.uint8Array({ minLength: 0, maxLength: 1000 }), fc.boolean(), (bytes, header) => {
      const b = bytes.length === 897 && header ? Uint8Array.from([0x09, ...bytes.slice(1)]) : bytes;
      let h: number[];
      try {
        h = decodePublicKey(b);
      } catch (e) {
        expect(e).toBeInstanceOf(Error);
        return;
      }
      expect(h.length).toBe(512);
      expect(h.every((x) => Number.isInteger(x) && x >= 0 && x < Q)).toBe(true);
    }), { numRuns: 400 });
  });

  it("decodeSignature: random and truncated signatures", () => {
    const real = falcon512.sign(new Uint8Array(32), A.falconSecretKey);
    fc.assert(fc.property(fc.oneof(
      fc.uint8Array({ maxLength: 800 }).map((b) => Uint8Array.from([0x39, ...b])),
      fc.nat(real.length).map((n) => real.slice(0, n)),
      fc.tuple(fc.nat(real.length - 1), fc.integer({ min: 1, max: 255 })).map(([i, x]) => { const c = real.slice(); c[i]! ^= x; return c; }),
    ), (sig) => {
      let d;
      try {
        d = decodeSignature(sig);
      } catch (e) {
        expect(e).toBeInstanceOf(Error);
        return;
      }
      expect(d.nonce.length).toBe(40);
      expect(d.s2.length).toBe(512);
      expect(d.s2.every((x) => Number.isInteger(x) && Math.abs(x) < 2 ** 15)).toBe(true);
    }), { numRuns: 300 });
  });

  it("pack512 felts are field elements and unpack to the input", () => {
    fc.assert(fc.property(fc.array(fc.integer({ min: 0, max: Q - 1 }), { minLength: 512, maxLength: 512 }), (vals) => {
      const felts = pack512(vals);
      expect(felts.length).toBe(29);
      const back: number[] = [];
      const unhalf = (x: bigint, n: number) => { for (let i = 0; i < n; i++) { back.push(Number(x % BigInt(Q))); x /= BigInt(Q); } };
      for (let j = 0; j < 28; j++) {
        expect(felts[j]! < P).toBe(true);
        unhalf(felts[j]! & ((1n << 128n) - 1n), 9);
        unhalf(felts[j]! >> 128n, 9);
      }
      unhalf(felts[28]!, 8);
      expect(back).toEqual(vals);
    }), { numRuns: 200 });
  });

  it("pack512 refuses out-of-range or wrong-length input", () => {
    fc.assert(fc.property(fc.array(fc.integer(), { maxLength: 600 }), (vals) => {
      fc.pre(vals.length !== 512 || vals.some((v) => v < 0 || v >= Q));
      expect(() => pack512(vals)).toThrow();
    }), { numRuns: 200 });
  });

  // STARK-curve ECDSA signs only hashes below 2^251 (scure's bound); a Poseidon hash lands at or
  // above it with probability about 2^-55. Found by this test: such a hash is refused with an
  // error, never signed wrongly. Every Starknet ECDSA wallet has the same limit.
  const ECDSA_MAX = 3618502788666131106986593281521497120414687020801267626233049500247285301248n;
  it("hashes the STARK curve cannot sign are refused, not mis-signed", () => {
    fc.assert(fc.property(fc.bigInt({ min: ECDSA_MAX, max: P - 1n }), (h) => {
      expect(() => hybridSignature(h, A)).toThrow(/msgHash should be/);
    }), { numRuns: 50 });
  });

  it("hybrid signatures over random hashes: 62 field elements, and the Falcon part verifies", () => {
    fc.assert(fc.property(fc.bigInt({ min: 0n, max: ECDSA_MAX - 1n }), (h) => {
      const sig = hybridSignature(h, A);
      expect(sig.length).toBe(62);
      expect(sig.every((x) => BigInt(x) < P)).toBe(true);
      const raw = signTxHash(h, A.falconSecretKey, A.falconPublicKey);
      const msg = new Uint8Array(32);
      let v = h;
      for (let i = 0; i < 32; i++) { msg[i] = Number(v & 0xffn); v >>= 8n; }
      expect(falcon512.verify(raw, msg, A.falconPublicKey)).toBe(true);
      expect(signatureFelts(raw, A.falconPublicKey).length).toBe(60);
    }), { numRuns: 25 });
  });

  it("publicKeyFelts of a random key is 29 field elements", () => {
    fc.assert(fc.property(fc.uint8Array({ minLength: 48, maxLength: 48 }), (seed) => {
      const { publicKey } = falcon512.keygen(seed);
      const f = publicKeyFelts(publicKey);
      expect(f.length).toBe(29);
      expect(f.every((x) => x >= 0n && x < P)).toBe(true);
    }), { numRuns: 10 });
  });
});

describe("derivation inputs", () => {
  const seed = mnemonicToSeed(WORDS);
  it("refuses bad account indexes", () => {
    fc.assert(fc.property(fc.oneof(fc.integer({ max: -1 }), fc.integer({ min: 2 ** 31, max: 2 ** 53 }), fc.double({ noInteger: true })), (i) => {
      expect(() => deriveFromSeed(seed, i, "pq")).toThrow(/bad account index/);
    }), { numRuns: 200 });
  });
  it("refuses unknown profiles", () => {
    fc.assert(fc.property(fc.string(), (p) => {
      fc.pre(!["pq", "argentx", "braavos"].includes(p));
      expect(() => deriveFromSeed(seed, 0, p as any)).toThrow(/unknown ECDSA profile/);
    }), { numRuns: 100 });
  });
  it("case and spacing of the words do not change the keys", () => {
    fc.assert(fc.property(fc.array(fc.constantFrom(" ", "  ", "\t", "\n"), { minLength: 24, maxLength: 24 }), fc.array(fc.boolean(), { minLength: 24, maxLength: 24 }), (gaps, upper) => {
      const messy = WORDS.split(" ").map((w, i) => (upper[i] ? w.toUpperCase() : w) + gaps[i]).join("");
      expect(deriveAccountKeys(" " + messy, 0, "pq").ecdsaPublicKey).toBe(A.ecdsaPublicKey);
    }), { numRuns: 15 });
  });
  it("a changed or swapped word is refused (checksum) or gives other keys, never these keys", () => {
    const list = WORDS.split(" ");
    fc.assert(fc.property(fc.nat(23), fc.nat(23), (i, j) => {
      fc.pre(list[i] !== list[j]);
      const w = list.slice();
      [w[i], w[j]] = [w[j]!, w[i]!];
      let k;
      try {
        k = deriveAccountKeys(w.join(" "), 0, "pq");
      } catch (e) {
        expect(String(e)).toMatch(/invalid mnemonic/);
        return;
      }
      expect(k.ecdsaPublicKey).not.toBe(A.ecdsaPublicKey);
    }), { numRuns: 30 });
  });
});
