// Classic (not upgraded) accounts: the class allowlist, reading the signer setup, and the refusals
// for accounts this wallet cannot sign for with the ECDSA key alone. No network: a scripted provider.
import { describe, expect, it } from "vitest";
import { num } from "starknet";
import * as kit from "@pq-vault/kit";

const KEY = "0x5e7a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abc";
const OTHER = "0x123";
const OZ = kit.OZ_ACCOUNT_CLASS;
const ARGENT_031 = "0x29927c8af6bccf3f6fda035981e765a7bdbf18a2dc0d630494f8758aa908e2b";
const ARGENT_040 = "0x036078334509b514626504edc9fb252328d1a240e4e948bef8d0c08dff45927f";
const ARGENT_050 = "0x073414441639dcd11d1846f287650a00c60c416b9d3ba45d31c651672125b2c2";
const OKX = "0x1c0bb51e2ce73dc007601a1e7725453627254016c28f118251a71bbb0507fcb";
const BRAAVOS_120 = "0x3957f9f5a1cbfe918cedc2015c85200ca51a5f7506ecb6de98a5207b759bf8a";

/** A provider that knows one account: its class and what each view returns. */
function fakeProvider(classHash: string, views: Record<string, (string | number | bigint)[]>) {
  const asked: string[] = [];
  return {
    asked,
    getClassHashAt: async () => classHash,
    callContract: async ({ entrypoint }: { entrypoint: string }) => {
      asked.push(entrypoint);
      const r = views[entrypoint];
      if (!r) throw new Error(`Entry point ${entrypoint} not found in contract`);
      return r.map((x) => num.toHex(x));
    },
  } as any;
}

describe("allowlist of wallet classes", () => {
  it("covers OpenZeppelin, Ready/Argent, Xverse, OKX and Braavos, and nothing pinned as hybrid", () => {
    const families = Object.values(kit.CLASSIC_CLASSES).map((c) => c.family);
    expect(new Set(families)).toEqual(new Set(["openzeppelin", "argent", "braavos"]));
    for (const h of Object.keys(kit.CLASSIC_CLASSES)) {
      expect(h).toMatch(/^0x[0-9a-f]{1,64}$/);
      expect(kit.isPinnedAccountClass(h)).toBe(false);
    }
    expect(Object.values(kit.CLASSIC_CLASSES).filter((c) => c.family === "argent").every((c) => !!c.argentApi)).toBe(true);
  });

  it("matches hashes however they are padded", () => {
    expect(kit.classicClass(ARGENT_040)?.label).toBe("Ready / Argent X 0.4.0");
    expect(kit.classicClass("0x" + BigInt(ARGENT_040).toString(16))?.family).toBe("argent");
    expect(kit.classicClass("0x05b4b537eaa2399e3aa99c4e2e0208ebd6c71bc1467938cd52c798c601e43564")?.family).toBe("openzeppelin");
    expect(kit.classicClass("0x1234")).toBeNull();
    expect(kit.classicClass(kit.CLASSES.HybridMigratableAccount)).toBeNull();
    expect(kit.classicClass(kit.ROLLBACK_CLASS)).toBeNull();
  });

  it("OKX gets no message signatures (its own check rejects [r, s]); others do", () => {
    expect(kit.classicMessageRefusal(OKX)).toMatch(/OKX accounts do not accept message signatures/);
    for (const h of [OZ, ARGENT_031, ARGENT_040, ARGENT_050, BRAAVOS_120]) expect(kit.classicMessageRefusal(h)).toBeNull();
  });
});

describe("reading the signer setup from chain", () => {
  it("OpenZeppelin: the public key", async () => {
    const st = await kit.readClassicSigner(fakeProvider(OZ, { get_public_key: [KEY] }), "0xa");
    expect(st).toMatchObject({ family: "openzeppelin", starkKeys: [KEY] });
    expect(kit.classicRefusal(st, KEY)).toBeNull();
    expect(kit.classicRefusal(st, OTHER)).toMatch(/not the key from your recovery words/);
  });

  it("Argent 0.3: owner, guardian and backup guardian", async () => {
    const p = fakeProvider(ARGENT_031, { get_owner: [KEY], get_guardian: [0], get_guardian_backup: [0] });
    expect(kit.classicRefusal(await kit.readClassicSigner(p, "0xa"), KEY)).toBeNull();
    const g = await kit.readClassicSigner(fakeProvider(ARGENT_031, { get_owner: [KEY], get_guardian: [0x77], get_guardian_backup: [0] }), "0xa");
    expect(g.guardian).toBe(true);
    expect(kit.classicRefusal(g, KEY)).toMatch(/has a guardian \(two-factor protection\)/);
    const b = await kit.readClassicSigner(fakeProvider(ARGENT_031, { get_owner: [KEY], get_guardian: [0], get_guardian_backup: [0x88] }), "0xa");
    expect(kit.classicRefusal(b, KEY)).toMatch(/has a guardian/);
  });

  it("Argent 0.4: a non-STARK owner is refused without reading its key", async () => {
    const p = fakeProvider(ARGENT_040, { get_owner_type: [2], get_guardian: [0], get_guardian_backup: [0] });
    const st = await kit.readClassicSigner(p, "0xa");
    expect(p.asked).not.toContain("get_owner");
    expect(kit.classicRefusal(st, KEY)).toMatch(/owner is not a Starknet key/);
    const ok = await kit.readClassicSigner(fakeProvider(ARGENT_040, { get_owner_type: [0], get_owner: [KEY], get_guardian: [0], get_guardian_backup: [0] }), "0xa");
    expect(kit.classicRefusal(ok, KEY)).toBeNull();
  });

  it("Argent 0.5: one owner and no guardians, or refused", async () => {
    const views = { get_owners_guids: [1, 0x99], get_guardians_guids: [0], get_owner_type: [0], get_owner: [KEY] };
    expect(kit.classicRefusal(await kit.readClassicSigner(fakeProvider(ARGENT_050, views), "0xa"), KEY)).toBeNull();
    const two = await kit.readClassicSigner(fakeProvider(ARGENT_050, { ...views, get_owners_guids: [2, 0x99, 0x98] }), "0xa");
    expect(kit.classicRefusal(two, KEY)).toMatch(/has 2 owners/);
    const guarded = await kit.readClassicSigner(fakeProvider(ARGENT_050, { ...views, get_guardians_guids: [1, 0x55] }), "0xa");
    expect(kit.classicRefusal(guarded, KEY)).toMatch(/has a guardian/);
  });

  it("Braavos: one STARK signer only; hardware, passkey and multisig are refused", async () => {
    const st = await kit.readClassicSigner(fakeProvider(BRAAVOS_120, { get_signers: [1, KEY, 0, 0], get_multisig_threshold: [0] }), "0xa");
    expect(st).toMatchObject({ family: "braavos", starkKeys: [KEY], strongSigners: 0, multisigThreshold: 0 });
    expect(kit.classicRefusal(st, KEY)).toBeNull();
    const hw = await kit.readClassicSigner(fakeProvider(BRAAVOS_120, { get_signers: [1, KEY, 1, 0xabc, 0], get_multisig_threshold: [0] }), "0xa");
    expect(kit.classicRefusal(hw, KEY)).toMatch(/hardware or passkey signer/);
    const passkey = await kit.readClassicSigner(fakeProvider(BRAAVOS_120, { get_signers: [1, KEY, 0, 1, 0xdef], get_multisig_threshold: [0] }), "0xa");
    expect(kit.classicRefusal(passkey, KEY)).toMatch(/hardware or passkey signer/);
    const multi = await kit.readClassicSigner(fakeProvider(BRAAVOS_120, { get_signers: [1, KEY, 0, 0], get_multisig_threshold: [2] }), "0xa");
    expect(kit.classicRefusal(multi, KEY)).toMatch(/is a multisig/);
  });

  it("unknown and hybrid classes are refused without further reads", async () => {
    const p = fakeProvider("0x1234", {});
    const st = await kit.readClassicSigner(p, "0xa");
    expect(st.family).toBe("unknown");
    expect(p.asked).toEqual([]);
    expect(kit.classicRefusal(st, KEY)).toMatch(/does not know \(0x1234\)/);
    const h = await kit.readClassicSigner(fakeProvider(kit.CLASSES.HybridMigratableAccount, {}), "0xa");
    expect(kit.classicRefusal(h, KEY)).toMatch(/upgraded to hybrid/);
  });

  it("a read that fails throws (the caller refuses to sign)", async () => {
    await expect(kit.readClassicSigner(fakeProvider(ARGENT_031, { get_owner: [KEY] }), "0xa")).rejects.toThrow(/get_guardian/);
  });

  it("fails closed on missing or partial fields", () => {
    const base = { classHash: ARGENT_031, family: "argent" as const, label: "x", starkKeys: [KEY], owners: 1, ownerType: 0 };
    expect(kit.classicRefusal(base, KEY)).toMatch(/has a guardian/); // guardian not read: refused
    expect(kit.classicRefusal({ ...base, guardian: false, starkKeys: [] }, KEY)).toMatch(/single signing key/);
    expect(kit.classicRefusal({ ...base, guardian: false, starkKeys: [KEY, KEY] }, KEY)).toMatch(/single signing key/);
    expect(kit.classicRefusal({ classHash: BRAAVOS_120, family: "braavos", starkKeys: [KEY] }, KEY)).toMatch(/hardware or passkey/);
  });

  it("the state is plain JSON, so provider answers compare as they are", async () => {
    const st = await kit.readClassicSigner(fakeProvider(BRAAVOS_120, { get_signers: [1, KEY, 0, 0], get_multisig_threshold: [0] }), "0xa");
    expect(JSON.parse(JSON.stringify(st))).toEqual(st);
  });
});
