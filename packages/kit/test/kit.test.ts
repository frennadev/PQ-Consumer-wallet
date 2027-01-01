import { describe, it, expect, beforeAll } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { hash, ec, num } from "starknet";
import { falcon512 } from "@noble/post-quantum/falcon.js";
import * as kit from "../src/index.js";
// Upstream reference implementation (0xjuno/starknet-pq-account b92ee9c), run unmodified.
// @ts-ignore
import * as up from "../../../upstream/signer/pq_account_kit.mjs";
// @ts-ignore
import * as upFalcon from "../../../upstream/signer/falcon_adapter.mjs";

const UPSTREAM = resolve(__dirname, "../../../upstream");
const ROOTS = JSON.parse(readFileSync(resolve(UPSTREAM, "signer/falcon_ntt_roots.json"), "utf8"));
const README = readFileSync(resolve(UPSTREAM, "README.md"), "utf8");
const DEMO_WORDS = README.match(/```text\n((?:[a-z]+ ){23}[a-z]+)\n```/)![1];
const DEMO_ACCOUNT = "0x343e3df576edca452f2cc6ac5247fc38a3641912f545e25468e3b7e7de1c0db";

let demo: kit.PreparedKeys;
beforeAll(() => {
  demo = kit.prepareKeys(kit.deriveAccountKeys(DEMO_WORDS, 0, "pq"));
});

describe("key backup profile v0.1", () => {
  it("public demo words give the public demo account (OZ address, salt = ECDSA key)", () => {
    const addr = hash.calculateContractAddressFromHash(demo.ecdsaPublicKey, kit.OZ_ACCOUNT_CLASS, [demo.ecdsaPublicKey], 0);
    expect(BigInt(addr)).toBe(BigInt(DEMO_ACCOUNT));
    expect(demo.falconFelts).toHaveLength(29);
  });

  for (const profile of kit.ECDSA_PROFILES) {
    for (const index of [0, 1]) {
      it(`matches upstream deriveAccountKeys (${profile}, index ${index})`, () => {
        const a = kit.prepareKeys(kit.deriveAccountKeys(DEMO_WORDS, index, profile));
        const b = up.prepareKeys(up.deriveAccountKeys(DEMO_WORDS, index, profile), ROOTS);
        expect(a.ecdsaPrivateKey).toBe(b.ecdsaPrivateKey);
        expect(a.ecdsaPublicKey).toBe(b.ecdsaPublicKey);
        expect(Buffer.from(a.falconPublicKey).equals(Buffer.from(b.falconPublicKey))).toBe(true);
        expect(a.falconFelts).toEqual(b.falconFelts);
      });
    }
  }

  it("normalizes whitespace and case in the words", () => {
    const messy = "  " + DEMO_WORDS.toUpperCase().split(" ").join("   ") + "\n";
    expect(kit.deriveAccountKeys(messy, 0, "pq").ecdsaPublicKey).toBe(demo.ecdsaPublicKey);
  });

  it("rejects an invalid mnemonic and bad index", () => {
    expect(() => kit.deriveAccountKeys("abandon ".repeat(24).trim())).toThrow(/invalid mnemonic/);
    expect(() => kit.deriveAccountKeys(DEMO_WORDS, -1)).toThrow(/index/);
  });

  it("new mnemonics are 24 valid words", () => {
    const m = kit.newMnemonic();
    expect(m.split(" ")).toHaveLength(24);
    expect(kit.isValidMnemonic(m)).toBe(true);
  });
});

describe("hybrid signature", () => {
  it("is 62 felts: ECDSA r,s + 60 Falcon felts, both verify", () => {
    const h = "0x1234567890abcdef";
    const sig = kit.hybridSignature(h, demo);
    expect(sig).toHaveLength(62);
    const ok = ec.starkCurve.verify(new ec.starkCurve.Signature(BigInt(sig[0]), BigInt(sig[1])), num.toHex(h), ec.starkCurve.getPublicKey(demo.ecdsaPrivateKey));
    expect(ok).toBe(true);
  });

  it("Falcon layout matches upstream adapter on the same signature bytes", () => {
    const raw = kit.signTxHash(0xdeadbeefn, demo.falconSecretKey, demo.falconPublicKey);
    expect(falcon512.verify(raw, kit.hashToMessage(0xdeadbeefn), demo.falconPublicKey)).toBe(true);
    const a = kit.signatureFelts(raw, demo.falconPublicKey);
    const b = upFalcon.signatureFelts(raw, demo.falconPublicKey);
    expect(a.map(String)).toEqual(b.map(String));
    expect(a).toHaveLength(60);
  });

  it("registration and rotation hashes match upstream", () => {
    expect(kit.registrationHash(demo.ecdsaPublicKey, demo.falconFelts)).toBe(up.registrationHash(demo.ecdsaPublicKey, demo.falconFelts));
    expect(kit.rotationHash(demo.ecdsaPublicKey, demo.falconFelts)).toBe(up.rotationHash(demo.ecdsaPublicKey, demo.falconFelts));
  });
});

describe("migration calls (safety rules)", () => {
  const base = (over: Partial<kit.AccountInfo> = {}): kit.AccountInfo => ({
    address: "0x123", classHash: "0x1", kind: "openzeppelin", migratable: true, needs: [], drops: [], reason: "", currentEcdsaKey: null, ...over,
  });
  const verifierClass = kit.VERIFIERS["shake-baseline"];

  it("OpenZeppelin/Braavos: [upgrade, migrate] in one tx, upgrade never alone", () => {
    const calls = kit.migrationCalls(base(), demo, { verifierClass });
    expect(calls.map((c) => c.entrypoint)).toEqual(["upgrade", "migrate"]);
    expect(BigInt((calls[0].calldata as string[])[0])).toBe(BigInt(kit.CLASSES.HybridMigratableAccount));
  });

  it("Argent: one upgrade(class, data) call carrying the migration data", () => {
    const calls = kit.migrationCalls(base({ kind: "argent" }), demo, { verifierClass });
    expect(calls).toHaveLength(1);
    expect(calls[0].entrypoint).toBe("upgrade");
    const cd = calls[0].calldata as string[];
    expect(Number(BigInt(cd[1]))).toBe(cd.length - 2);
  });

  it("argument layout equals upstream migrationArgs except the (random) Falcon proof part", () => {
    const a = kit.migrationArgs(demo, verifierClass);
    const b = up.migrationArgs(demo, verifierClass);
    // [ecdsa, 29, falcon x29, verifier, 62, r, s, ...]
    expect(a.length).toBe(b.length);
    expect(a.slice(0, 1 + 1 + 29 + 1 + 1 + 2).map(BigInt)).toEqual(b.slice(0, 1 + 1 + 29 + 1 + 1 + 2).map(BigInt));
  });

  it("refuses: not migratable, guardian co-sign needed, drops not accepted", () => {
    expect(() => kit.migrationCalls(base({ migratable: false, reason: "Braavos multisig" }), demo, { verifierClass })).toThrow(/multisig/);
    expect(() => kit.migrationCalls(base({ needs: ["guardian co-signature"] }), demo, { verifierClass })).toThrow(/guardian/);
    expect(() => kit.migrationCalls(base({ drops: ["Braavos daily withdrawal limit"] }), demo, { verifierClass })).toThrow(/acceptDroppedProtections/);
    expect(kit.migrationCalls(base({ drops: ["x"] }), demo, { verifierClass, acceptDroppedProtections: true })).toHaveLength(2);
  });

  it("refuses unpinned verifier or migratable class", () => {
    expect(() => kit.migrationCalls(base(), demo, { verifierClass: "0xbad" })).toThrow(/allowedVerifiers/);
    expect(() => kit.migrationCalls(base(), demo, { verifierClass, migratableClass: "0xbad" })).toThrow(/pinned/);
    // the Poseidon verifier is pinned upstream but needs a different signer: not allowed here
    expect(() => kit.migrationCalls(base(), demo, { verifierClass: kit.CLASSES.HybridPoseidonAccount })).toThrow(/allowedVerifiers/);
  });

  it("refuses words that do not control the account", () => {
    expect(() => kit.migrationCalls(base({ currentEcdsaKey: "0x999" }), demo, { verifierClass })).toThrow(/do not control/);
    expect(kit.migrationCalls(base({ currentEcdsaKey: demo.ecdsaPublicKey }), demo, { verifierClass })).toHaveLength(2);
  });

  it("the kit exports no classical→hybrid upgrade without migrate (test gate 4); V2 upgrade is separate", () => {
    const names = Object.keys(kit).filter((n) => /upgrade/i.test(n));
    expect(names).toEqual(["upgradeToV2Calls"]);
  });
});

describe("upgrade to V2 (SNIP-9)", () => {
  const good = (): kit.HybridState => ({
    classHash: kit.CLASSES.HybridMigratableAccount,
    registered: true,
    ecdsaPublicKey: demo.ecdsaPublicKey,
    falconFelts: demo.falconFelts,
    verifierClassHash: kit.VERIFIERS["shake-baseline"],
  });

  it("builds a single upgrade(HYBRID_V2_CLASS) when keys match", () => {
    const calls = kit.upgradeToV2Calls("0x123", good(), demo);
    expect(calls.map((c) => c.entrypoint)).toEqual(["upgrade"]);
    expect(BigInt((calls[0].calldata as string[])[0])).toBe(BigInt(kit.HYBRID_V2_CLASS));
  });

  it("refuses already-v2, unpinned, or mismatched keys", () => {
    expect(() => kit.upgradeToV2Calls("0x123", { ...good(), classHash: kit.HYBRID_V2_CLASS }, demo)).toThrow(/already runs/);
    expect(() => kit.upgradeToV2Calls("0x123", { ...good(), classHash: "0xbad" }, demo)).toThrow(/unpinned/);
    expect(() => kit.upgradeToV2Calls("0x123", { ...good(), ecdsaPublicKey: "0x1" }, demo)).toThrow(/cannot upgrade/);
  });

  it("MIGRATE_TO_V2 stays off until declare; migrationCalls still targets v1", () => {
    expect(kit.MIGRATE_TO_V2).toBe(false);
    expect(BigInt(kit.migratableClassTarget())).toBe(BigInt(kit.CLASSES.HybridMigratableAccount));
  });

  it("builds SNIP-9 V2 typed data and a 62-felt hybrid signature", () => {
    const build = kit.outsideExecutionTypedData(
      "SN_SEPOLIA",
      { caller: "0x22", nonce: "0x1", execute_after: 1, execute_before: 9_999_999_999 },
      [{ contractAddress: "0x33", entrypoint: "transfer", calldata: ["0x1", "0x0"] }],
    );
    expect(build.typedData.domain.name).toBe("Account.execute_from_outside");
    expect(build.typedData.domain.version).toBe("2");
    expect(build.typedData.domain.revision).toBe("1");
    const sig = kit.signOutsideExecution("0x11", build, demo);
    expect(sig).toHaveLength(62);
  });
});

describe("bootstrap-exposed accounts (threat model C3)", () => {
  const verifierClass = kit.VERIFIERS["shake-baseline"];
  const exposed = (over: Partial<kit.HybridState> = {}): kit.HybridState => ({
    classHash: kit.CLASSES.HybridMigratableAccount, registered: false, ecdsaPublicKey: demo.ecdsaPublicKey, falconFelts: [], verifierClassHash: "0x0", ...over,
  });

  it("detects only a pinned migratable class without registered keys", () => {
    expect(kit.isBootstrapExposed(exposed())).toBe(true);
    for (const legacy of kit.LEGACY_ACCOUNT_CLASSES) expect(kit.isBootstrapExposed(exposed({ classHash: legacy }))).toBe(true);
    expect(kit.isBootstrapExposed(exposed({ registered: true }))).toBe(false);
    expect(kit.isBootstrapExposed(exposed({ classHash: kit.OZ_ACCOUNT_CLASS }))).toBe(false);
  });

  it("rescue is migrate alone with the registration proof, never upgrade", () => {
    const calls = kit.rescueMigrationCalls("0x123", exposed(), demo, { verifierClass });
    expect(calls.map((c) => c.entrypoint)).toEqual(["migrate"]);
    const args = calls[0]!.calldata as string[];
    expect(args.slice(0, 31).map(BigInt)).toEqual(kit.migrationArgs(demo, verifierClass).slice(0, 31).map(BigInt));
  });

  it("rescue refuses: not exposed, foreign key, no stored key, unpinned verifier", () => {
    expect(() => kit.rescueMigrationCalls("0x123", exposed({ registered: true }), demo, { verifierClass })).toThrow(/not waiting/);
    expect(() => kit.rescueMigrationCalls("0x123", exposed({ ecdsaPublicKey: "0x999" }), demo, { verifierClass })).toThrow(/do not control/);
    expect(() => kit.rescueMigrationCalls("0x123", exposed({ ecdsaPublicKey: "0x0" }), demo, { verifierClass })).toThrow(/no ECDSA key/);
    expect(() => kit.rescueMigrationCalls("0x123", exposed(), demo, { verifierClass: kit.CLASSES.HybridPoseidonAccount })).toThrow(/allowedVerifiers/);
  });
});

describe("rotation", () => {
  it("builds falcon and ecdsa rotations, matching upstream structure", () => {
    const next = kit.prepareKeys(kit.deriveAccountKeys(DEMO_WORDS, 1, "pq"));
    const calls = kit.rotationCalls("0x123", demo, next);
    expect(calls.map((c) => c.entrypoint)).toEqual(["rotate_falcon_public_key", "rotate_ecdsa_public_key"]);
    expect(kit.rotationCalls("0x123", demo, demo)).toEqual([]);
  });
});

describe("stored-key verification", () => {
  it("accepts matching state, flags each mismatch", () => {
    const good = { classHash: kit.CLASSES.HybridMigratableAccount, registered: true, ecdsaPublicKey: demo.ecdsaPublicKey, falconFelts: demo.falconFelts, verifierClassHash: kit.VERIFIERS["shake-baseline"] };
    expect(kit.verifyStoredKeys(good, demo)).toEqual([]);
    expect(kit.verifyStoredKeys({ ...good, ecdsaPublicKey: "0x1" }, demo)).toHaveLength(1);
    expect(kit.verifyStoredKeys({ ...good, falconFelts: demo.falconFelts.slice(1) }, demo)).toHaveLength(1);
    expect(kit.verifyStoredKeys({ ...good, verifierClassHash: "0x5" }, demo)).toHaveLength(1);
  });
});

describe("pinned release", () => {
  it.skipIf(kit.IS_MAINNET)("release.ts equals upstream release/testnet-v1.json (Sepolia pins)", () => {
    const m = JSON.parse(readFileSync(resolve(UPSTREAM, "release/testnet-v1.json"), "utf8"));
    for (const [name, h] of Object.entries(kit.CLASSES)) expect(BigInt(m.classes[name].class_hash)).toBe(BigInt(h));
    for (const [id, h] of Object.entries(kit.VERIFIERS)) expect(BigInt(m.classes[m.verifiers[id]].class_hash)).toBe(BigInt(h));
    expect(BigInt(m.guard_instance)).toBe(BigInt(kit.GUARD_INSTANCE));
    expect(m.default_verifier).toBe(kit.DEFAULT_VERIFIER);
    for (const h of kit.LEGACY_ACCOUNT_CLASSES) expect(Object.keys(m.legacy_account_classes).map(BigInt)).toContain(BigInt(h));
  });

  // Mainnet pins are this repo's Scarb 2.22 build (contracts/, `scarb build`); skipped without it.
  const BUILT = resolve(UPSTREAM, "../contracts/target/dev");
  it.runIf(kit.IS_MAINNET && existsSync(BUILT))("mainnet pins equal the hashes of the contracts/ build, guard address from its salt", () => {
    const built = (n: string) => hash.computeContractClassHash(JSON.parse(readFileSync(resolve(BUILT, `pq_vault_contracts_${n}.contract_class.json`), "utf8")));
    for (const [name, h] of Object.entries(kit.CLASSES)) expect(BigInt(built(name))).toBe(BigInt(h));
    expect(BigInt(built("ClassicalRollback"))).toBe(BigInt(kit.ROLLBACK_CLASS));
    expect(BigInt(built("HybridMigratableAccountV2"))).toBe(BigInt(kit.HYBRID_V2_CLASS));
    const guard = hash.calculateContractAddressFromHash("0x5051205661756c7420677561726420763120", kit.CLASSES.VerifierSwitchGuard, [], 0);
    expect(BigInt(guard)).toBe(BigInt(kit.GUARD_INSTANCE));
    expect(kit.LEGACY_ACCOUNT_CLASSES).toEqual([]);
  });

  it("HYBRID_V2_CLASS matches the Scarb 2.22 build when present (network-independent Sierra hash)", () => {
    const path = resolve(UPSTREAM, "../contracts/target/dev/pq_vault_contracts_HybridMigratableAccountV2.contract_class.json");
    if (!existsSync(path)) return;
    const h = hash.computeContractClassHash(JSON.parse(readFileSync(path, "utf8")));
    expect(BigInt(h)).toBe(BigInt(kit.HYBRID_V2_CLASS));
    expect(kit.isPinnedAccountClass(kit.HYBRID_V2_CLASS)).toBe(true);
    expect(kit.isHybridV2Class(kit.HYBRID_V2_CLASS)).toBe(true);
  });
});
