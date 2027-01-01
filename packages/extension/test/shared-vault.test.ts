// Shared vaults: the codes people pass around, the network gate, the set-up steps, and the
// transactions, for wallets that are not the vault's owner.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { inspect } from "../../relayer/src/policy.js";
import { PublicKey } from "@solana/web3.js";
import { SOLANA_PROGRAM_ID, SYSTEM_PROGRAM, TOKEN_PROGRAM, sharedVaultUiAllowed } from "../src/shared/solana-net.js";
import {
  CANCEL_RECOVERY, ML_OFF_PREPARED_READY, MLDSA_PK_LEN, MODE_SINGLE, MPREP_COMPACT_LEN, MPREP_LEN, MPREP_RENT_COMPACT, MSIG_DOMAIN, MSIG_HEADER, MSIG_HEADER_MLDSA, OFF_MODE, OFF_READY, SCHEME_MLDSA, TAG_ACCEPT_INVITE, TAG_APPROVE_PROPOSAL, TAG_CANCEL_PROPOSAL, TAG_CREATE_PROPOSAL, TAG_ENABLE_MULTISIG, TAG_EXECUTE_PROPOSAL, VAULT_LEN_MLDSA,
  associatedTokenAddress, b58decode, b58encode, bytesToHex, encodeMemberCode, encodeSharedInvite, findMprepPda, findMsigPda, findProposalPda, findPursePda, msigMessage, parseMemberCode, parseSharedInvite, pendingHash, proposalActionHash,
  removeSignerAction, removeSignerActionMldsa, setBackupAction, setInviteAction, setInviteActionMldsa, setThresholdAction, solTransferAction, splTransferAction,
} from "../src/shared/solana-vault.js";
import {
  SHARED_BLOCKS_DIRECT, SHARED_SETUP, prepareEnableShared, prepareSharedStep, readSharedVault, refuseDirectWhenShared, setupInvites, sharedErrorText, sharedSetup, timeLeftText,
  type SharedSetup, type SharedStepKind,
} from "../src/shared/shared-vault.js";
import { FEE_PAYER, GENERATION, GENESIS, chain, instructionOf, mldsaPerson, person, putProposal, putShared, putSharedMldsa, putWallet, tokenAccount, type Chain, type MldsaPerson, type Person } from "./shared-vault-chain.js";
import { shownText } from "./shown-text.js";

const [owner, ann, bob, cat] = [11, 12, 13, 14].map(person) as [Person, Person, Person, Person];
const vault = b58encode(owner.vault);
const msig = b58encode(findMsigPda(owner.vault).address);
const proposalAt = (id: number) => b58encode(findProposalPda(owner.vault, GENERATION, BigInt(id)).address);
const payer = b58encode(FEE_PAYER);
const code = (who: Person) => encodeMemberCode({ ed: who.address, falconHash: who.falconHash });
const invite = (who: Person, memberIndex: number) => encodeSharedInvite({ vault, memberIndex, ed: who.address, falconHash: who.falconHash });

async function run(c: Chain, who: Person, step: SharedStepKind) {
  const prepared = await prepareSharedStep(c.rpc, who, { ...step, vault }, FEE_PAYER);
  return { prepared, ix: instructionOf(await prepared.build(who.sign)) };
}
const members = (...rest: ({ who: Person; invited?: boolean } | null)[]) => [{ who: owner }, ...rest];

describe("codes people share", () => {
  it("round-trips an invite in the agreed one-line format", () => {
    const line = invite(ann, 1);
    expect(line).toBe(`pq-shared-vault:1:${vault}:1:${ann.address}:${ann.falconHash}`);
    expect(parseSharedInvite(line)).toEqual({ vault, memberIndex: 1, ed: ann.address, falconHash: ann.falconHash });
    expect(parseSharedInvite(`  ${line.slice(0, 60)}\n${line.slice(60)} `).vault).toBe(vault);
    expect(parseSharedInvite(line.replace(ann.falconHash, ann.falconHash.toUpperCase())).falconHash).toBe(ann.falconHash);
  });

  it.each([
    ["nothing", "", /not a shared vault invite/],
    ["an address", vault, /not a shared vault invite/],
    ["a later version", invite(ann, 1).replace(":1:", ":3:"), /newer version/],
    ["a cut-off line", invite(ann, 1).slice(0, -3), /incomplete/],
    ["the owner's slot", invite(ann, 1).replace(`${vault}:1:`, `${vault}:0:`), /incomplete/],
    ["a slot past the last", invite(ann, 1).replace(`${vault}:1:`, `${vault}:5:`), /incomplete/],
    ["extra parts", `${invite(ann, 1)}:x`, /incomplete/],
    ["a member code", code(ann), /member code/],
  ])("refuses %s", (_, text, why) => { expect(() => parseSharedInvite(text)).toThrow(why); });

  it("round-trips a member code, and reads an address and fingerprint typed side by side", () => {
    const want = { ed: ann.address, falconHash: ann.falconHash };
    expect(parseMemberCode(code(ann))).toEqual(want);
    expect(parseMemberCode(`${ann.address}  ${ann.falconHash}`)).toEqual(want);
    expect(() => parseMemberCode(invite(ann, 1))).toThrow(/an invite, not a member code/);
    expect(() => parseMemberCode(ann.address)).toThrow(/incomplete/);
    expect(() => parseMemberCode(`${vault} ${ann.falconHash}`)).toThrow(/is a vault, not a person/);
  });
});

describe("network gate", () => {
  it("allows shared vaults on Devnet only", () => {
    expect(sharedVaultUiAllowed("devnet")).toBe(true);
    for (const net of ["mainnet-beta", "edgenet", "vector", "", undefined, null, "DEVNET "]) expect(sharedVaultUiAllowed(net)).toBe(false);
  });

  it("gates the row in Settings and every background call", () => {
    const popup = readFileSync(resolve(__dirname, "../src/ui/popup.tsx"), "utf8");
    expect(popup).toContain("sharedAllowed={sharedVaultUiAllowed(solanaCluster)}");
    expect(popup).toMatch(/\{sharedAllowed && <SetRow icon="users" title="Shared vault"/);
  });
});

describe("set-up steps", () => {
  const you = owner.address;
  const go = (state: SharedSetup, ...events: Parameters<typeof sharedSetup>[1][]) => events.reduce(sharedSetup, state);

  it("goes from members to approvals to review, and back", () => {
    let s = go(SHARED_SETUP, { type: "open" }, { type: "code", key: 1, code: code(ann) }, { type: "add" }, { type: "code", key: 2, code: code(bob) }, { type: "next", you });
    expect(s).toMatchObject({ step: "threshold", threshold: "2", error: null });
    s = go(s, { type: "threshold", value: "3" }, { type: "next", you });
    expect(s.step).toBe("review");
    expect(setupInvites(s).map((row) => row.ed)).toEqual([ann.address, bob.address]);
    expect(go(s, { type: "back" }, { type: "back" }, { type: "back" }).step).toBe("closed");
  });

  it("stops on a bad code, your own code, a repeated person, and a number that cannot be met", () => {
    const open = go(SHARED_SETUP, { type: "open" });
    expect(go(open, { type: "next", you })).toMatchObject({ step: "members", error: "Add at least one member." });
    expect(go(open, { type: "code", key: 1, code: "hello" }, { type: "next", you }).error).toMatch(/incomplete/);
    expect(go(open, { type: "code", key: 1, code: code(owner) }, { type: "next", you }).error).toMatch(/your own member code/);
    expect(go(open, { type: "code", key: 1, code: code(ann) }, { type: "add" }, { type: "code", key: 2, code: code(ann) }, { type: "next", you }).error).toMatch(/listed twice/);
    const two = go(open, { type: "code", key: 1, code: code(ann) }, { type: "next", you });
    for (const value of ["0", "3", "1.5", "", "two"]) expect(go(two, { type: "threshold", value }, { type: "next", you })).toMatchObject({ step: "threshold", error: "Pick a whole number from 1 to 2." });
  });

  it("keeps one row, adds at most four, and lowers a number that no longer fits", () => {
    let s = go(SHARED_SETUP, { type: "open" }, { type: "remove", key: 1 }, { type: "add" }, { type: "add" }, { type: "add" }, { type: "add" });
    expect(s.rows).toHaveLength(4);
    s = go(s, { type: "code", key: 1, code: code(ann) }, { type: "threshold", value: "4" }, { type: "next", you });
    expect(s.threshold).toBe("2");
  });
});

describe("joining somebody else's vault", () => {
  it("signs for the vault in the invite, with the slot it names, not for the wallet's own vault", async () => {
    const c = chain();
    putShared(c, owner, members({ who: ann, invited: true }, { who: bob, invited: true }));
    const parsed = parseSharedInvite(invite(bob, 2));
    const { ix, prepared } = await run(c, bob, { kind: "accept", vault: parsed.vault, signerIndex: parsed.memberIndex, ed: parsed.ed, falconHash: parsed.falconHash });
    expect(ix.accounts).toEqual([vault, msig]);
    expect(ix.accounts[0]).not.toBe(b58encode(bob.vault));
    expect(ix.data[0]).toBe(TAG_ACCEPT_INVITE);
    expect(ix.data[1]).toBe(2);
    expect(bytesToHex(ix.data.slice(MSIG_HEADER))).toBe(bytesToHex(bob.falcon));
    expect(new TextDecoder().decode(bob.messages.at(-1)!.slice(0, MSIG_DOMAIN.length))).toBe(MSIG_DOMAIN);
    expect(prepared.vault).toBe(vault);
  });

  it("refuses another person's invite, a used one, and one made for an older quantum key", async () => {
    const c = chain();
    putShared(c, owner, members({ who: ann, invited: true }, { who: bob }));
    const step = (signerIndex: number) => ({ kind: "accept", vault, signerIndex }) as const;
    await expect(run(c, cat, step(1))).rejects.toThrow(/made for a different wallet/);
    await expect(run(c, bob, step(2))).rejects.toThrow(/already joined/);
    await expect(run(c, bob, step(3))).rejects.toThrow(/not open any more/);
    await expect(run(c, { ...ann, falcon: new Uint8Array(897).fill(99) }, step(1))).rejects.toThrow(/quantum key/);
  });

  it("rebuilds each open invite from the chain and says who is who", async () => {
    const c = chain();
    putShared(c, owner, members({ who: ann }, { who: bob, invited: true }));
    const view = await readSharedVault(c.rpc, vault, ann.ed);
    expect(view).toMatchObject({ shared: true, signerIndex: 1, joined: true, threshold: 2 });
    expect(view.members.map((m) => m.invite)).toEqual([undefined, undefined, invite(bob, 2)]);
    expect(await readSharedVault(c.rpc, vault, bob.ed)).toMatchObject({ signerIndex: 2, joined: false });
    expect(await readSharedVault(c.rpc, vault, cat.ed)).toMatchObject({ signerIndex: null, joined: false });
  });

  it("says so when the vault is not on this network", async () => {
    await expect(run(chain(), ann, { kind: "accept", vault, signerIndex: 1 })).rejects.toThrow("There is no vault at that address on this network.");
  });
});

describe("proposals", () => {
  const dest = person(40).ed;
  const ready = (opts: Parameters<typeof putShared>[3] = {}) => {
    const c = chain();
    putWallet(c, dest);
    putShared(c, owner, members({ who: ann }, null, { who: bob }), { next: 1, ...opts });
    return c;
  };

  it("uses the member's own slot from the chain, past a hole left by a removed member", async () => {
    const c = ready();
    const { ix } = await run(c, bob, { kind: "createSol", to: b58encode(dest), amount: "0.5" });
    expect(ix.accounts).toEqual([vault, msig, proposalAt(1), payer, SYSTEM_PROGRAM]);
    expect([ix.data[0], ix.data[1]]).toEqual([TAG_CREATE_PROPOSAL, 3]);
    expect(bytesToHex(ix.data.slice(MSIG_HEADER))).toBe(bytesToHex(solTransferAction(dest, 500_000_000n)));
    putProposal(c, owner, 0, solTransferAction(dest, 1n));
    expect((await run(c, bob, { kind: "approve", proposalId: "0" })).ix.data[1]).toBe(3);
    await expect(run(c, cat, { kind: "approve", proposalId: "0" })).rejects.toThrow(/not a member/);
  });

  it("sends approve and live cancel as a bare header, and expired cancel and execute unsigned", async () => {
    const c = ready();
    putProposal(c, owner, 0, solTransferAction(dest, 1_000n));
    const approve = (await run(c, ann, { kind: "approve", proposalId: "0" })).ix;
    expect(approve.data[0]).toBe(TAG_APPROVE_PROPOSAL);
    expect(approve.data).toHaveLength(MSIG_HEADER);
    expect(approve.accounts).toEqual([vault, msig, proposalAt(0)]);

    const cancel = await run(c, ann, { kind: "cancel", proposalId: "0" });
    expect(cancel.prepared.signed).toBe(true);
    expect(cancel.ix.data[0]).toBe(TAG_CANCEL_PROPOSAL);
    expect(cancel.ix.data).toHaveLength(MSIG_HEADER);
    expect(cancel.ix.accounts).toEqual([vault, msig, proposalAt(0), payer]);

    c.slot = 1201;
    const clear = await run(c, cat, { kind: "cancel", proposalId: "0" });
    expect(clear.prepared.signed).toBe(false);
    expect(clear.ix.data).toHaveLength(9);
    await expect(run(c, ann, { kind: "approve", proposalId: "0" })).rejects.toThrow(/Time is up/);
    await expect(run(c, ann, { kind: "execute", proposalId: "0" })).rejects.toThrow(/Time is up/);
  });

  it("runs only once enough current members approved, and ignores a removed member's approval", async () => {
    const c = ready();
    putProposal(c, owner, 0, solTransferAction(dest, 1_000n), { mask: 0b0101 });
    expect((await readSharedVault(c.rpc, vault, ann.ed)).proposals[0]).toMatchObject({ approvals: 1, ready: false, approvedBy: ["Owner"], youApproved: false });
    await expect(run(c, ann, { kind: "execute", proposalId: "0" })).rejects.toThrow("This still needs 1 more approval.");
    putProposal(c, owner, 0, solTransferAction(dest, 1_000n), { mask: 0b0011 });
    expect((await readSharedVault(c.rpc, vault, ann.ed)).proposals[0]).toMatchObject({ approvals: 2, ready: true, approvedBy: ["Owner", "You"], youApproved: true });
    const { ix, prepared } = await run(c, cat, { kind: "execute", proposalId: "0" });
    expect(prepared.signed).toBe(false);
    expect(ix.data[0]).toBe(TAG_EXECUTE_PROPOSAL);
    expect(ix.data).toHaveLength(9);
    expect(ix.accounts).toEqual([vault, b58encode(dest), SYSTEM_PROGRAM, msig, proposalAt(0), payer]);
  });

  it("signs the proposal hash with the vault's generation when opening and approving", async () => {
    const c = ready();
    const action = solTransferAction(dest, 500_000_000n);
    const signedBy = (tag: number, slot: number, id: bigint, expiry: bigint) =>
      bytesToHex(msigMessage(b58decode(SOLANA_PROGRAM_ID), b58decode(GENESIS), owner.vault, tag, slot, id, expiry, proposalActionHash(GENERATION, action), true));
    await run(c, bob, { kind: "createSol", to: b58encode(dest), amount: "0.5" });
    expect(bytesToHex(bob.messages.at(-1)!)).toBe(signedBy(TAG_CREATE_PROPOSAL, 3, 1n, 1240n));
    putProposal(c, owner, 0, action);
    await run(c, ann, { kind: "approve", proposalId: "0" });
    expect(bytesToHex(ann.messages.at(-1)!)).toBe(signedBy(TAG_APPROVE_PROPOSAL, 1, 0n, 1150n));
  });

  it("retires what was open before a member was removed, and lets anyone clear it", async () => {
    const c = ready({ epoch: 1 });
    putProposal(c, owner, 0, solTransferAction(dest, 1_000n), { mask: 3, epoch: 0 });
    expect((await readSharedVault(c.rpc, vault, ann.ed)).proposals[0]).toMatchObject({ stale: true, expired: false, ready: false });
    await expect(run(c, ann, { kind: "approve", proposalId: "0" })).rejects.toThrow(/Propose it again/);
    await expect(run(c, ann, { kind: "execute", proposalId: "0" })).rejects.toThrow(/Propose it again/);
    const clear = await run(c, cat, { kind: "cancel", proposalId: "0" });
    expect(clear.prepared.signed).toBe(false);
    expect(clear.ix.data).toHaveLength(9);
  });

  it("asks for the stricter of the proposal's number and today's", async () => {
    const c = ready({ threshold: 3 });
    putProposal(c, owner, 0, solTransferAction(dest, 1_000n), { mask: 3, threshold: 2 });
    expect((await readSharedVault(c.rpc, vault, ann.ed)).proposals[0]).toMatchObject({ threshold: 3, ready: false });
    await expect(run(c, ann, { kind: "execute", proposalId: "0" })).rejects.toThrow("This still needs 1 more approval.");
  });

  it("pays SOL from the second address when the vault account is short", async () => {
    const purse = findPursePda(owner.vault).address;
    const c = ready({ lamports: 30_000_000 });
    putWallet(c, purse, 2_000_000_000);
    putProposal(c, owner, 0, solTransferAction(dest, 1_000_000_000n), { mask: 3 });
    expect((await run(c, ann, { kind: "execute", proposalId: "0" })).ix.accounts).toEqual([vault, b58encode(dest), SYSTEM_PROGRAM, b58encode(purse), msig, proposalAt(0), payer]);
    await expect(run(c, ann, { kind: "createSol", to: b58encode(dest), amount: "50" })).rejects.toThrow("The vault does not hold that much SOL.");
  });

  it("proposes and runs a token send to the person's token account", async () => {
    const c = ready();
    const token = person(50).ed;
    const from = associatedTokenAddress(owner.vault, token);
    const to = associatedTokenAddress(dest, token);
    c.tokens.push({ pubkey: b58encode(from), owner: vault, mint: b58encode(token), amount: "5000000", decimals: 6 });
    const step = { kind: "createToken", to: b58encode(dest), token: b58encode(token), amount: "1.25" } as const;
    await expect(run(c, ann, step)).rejects.toThrow(/never held this token/);
    c.put(to, tokenAccount(token, dest), TOKEN_PROGRAM);
    const { ix, prepared } = await run(c, ann, step);
    const action = ix.data.slice(MSIG_HEADER);
    expect(prepared.lines).toContainEqual({ label: "To", value: b58encode(dest) });
    putProposal(c, owner, 0, action, { mask: 3 });
    expect((await run(c, bob, { kind: "execute", proposalId: "0" })).ix.accounts).toEqual([vault, b58encode(from), b58encode(to), TOKEN_PROGRAM, msig, proposalAt(0), payer]);
    await expect(run(c, ann, { ...step, amount: "6" })).rejects.toThrow(/does not hold that much/);
    expect(action).toHaveLength(splTransferAction(person(1).ed, from, to, 1n).length);
  });

  it("proposes member, approval and recovery changes, and runs them on the vault alone", async () => {
    const c = ready({ ready: 5000 });
    const body = async (step: SharedStepKind) => bytesToHex((await run(c, ann, step)).ix.data.slice(MSIG_HEADER));
    expect(await body({ kind: "setThreshold", threshold: 3 })).toBe(bytesToHex(setThresholdAction(3)));
    expect(await body({ kind: "inviteMember", ...parseMemberCode(code(cat)) })).toBe(bytesToHex(setInviteAction(cat.ed, pendingHash(cat.ed, cat.falcon))));
    expect(await body({ kind: "removeMember", ed: bob.address })).toBe(bytesToHex(removeSignerAction(bob.ed)));
    expect(await body({ kind: "cancelRecovery" })).toBe(bytesToHex(CANCEL_RECOVERY));
    expect(await readSharedVault(c.rpc, vault, ann.ed)).toMatchObject({ recoveryPending: true, recoverySlotsLeft: 4000 });
    for (const action of [setThresholdAction(3), removeSignerAction(bob.ed), setInviteAction(cat.ed, new Uint8Array(32)), CANCEL_RECOVERY, setBackupAction(5n, new Uint8Array(32))]) {
      putProposal(c, owner, 0, action, { mask: 3 });
      expect((await run(c, ann, { kind: "execute", proposalId: "0" })).ix.accounts).toEqual([vault, msig, proposalAt(0), payer]);
    }
  });

  it("refuses changes the program would refuse", async () => {
    const c = ready({ threshold: 3 });
    await expect(run(c, ann, { kind: "setThreshold", threshold: 4 })).rejects.toThrow("Pick a number from 1 to 3.");
    await expect(run(c, ann, { kind: "removeMember", ed: bob.address })).rejects.toThrow(/Lower the number of approvals/);
    await expect(run(c, ann, { kind: "inviteMember", ed: bob.address, falconHash: bob.falconHash })).rejects.toThrow(/already in this vault/);
    await expect(run(c, ann, { kind: "cancelRecovery" })).rejects.toThrow("No recovery is in progress.");
    putProposal(c, owner, 0, solTransferAction(dest, 1n), { mask: 0b1011, threshold: 3, rentPayer: cat.ed });
    await expect(run(c, ann, { kind: "execute", proposalId: "0" })).rejects.toThrow(/another relayer/);
  });

  it("builds packets the relayer accepts", async () => {
    const c = ready();
    putProposal(c, owner, 0, solTransferAction(dest, 1_000n), { mask: 3 });
    putProposal(c, owner, 2, solTransferAction(dest, 1_000n), { mask: 1 });
    for (const step of [{ kind: "createSol", to: b58encode(dest), amount: "1" }, { kind: "approve", proposalId: "2" }, { kind: "execute", proposalId: "0" }, { kind: "cancel", proposalId: "2" }] as const) {
      const bytes = await (await prepareSharedStep(c.rpc, ann, { ...step, vault }, FEE_PAYER)).build(ann.sign);
      expect((await inspect(bytes, new PublicKey(FEE_PAYER))).vaults).toEqual([vault]);
    }
  });
});

describe("sharing and its limits", () => {
  it("turns on sharing with the owner as member 0", async () => {
    const c = chain();
    putShared(c, owner, []);
    await expect(prepareEnableShared(c.rpc, owner, vault, 2, [parseMemberCode(code(ann))], FEE_PAYER)).rejects.toThrow("This vault is already shared.");
    const body = c.accounts.get(vault)!.data;
    body[11] = 0;
    body[OFF_READY] = 9;
    await expect(prepareEnableShared(c.rpc, owner, vault, 2, [parseMemberCode(code(ann))], FEE_PAYER)).rejects.toThrow(/recovery is in progress/);
    body[OFF_READY] = 0;
    const prepared = await prepareEnableShared(c.rpc, owner, vault, 2, [parseMemberCode(code(ann))], FEE_PAYER);
    const ix = instructionOf(await prepared.build(owner.sign));
    expect([ix.data[0], ix.data[1]]).toEqual([TAG_ENABLE_MULTISIG, 0]);
    expect(ix.accounts).toEqual([vault, msig, payer, SYSTEM_PROGRAM]);
    await expect(prepareEnableShared(c.rpc, owner, vault, 3, [parseMemberCode(code(ann))], FEE_PAYER)).rejects.toThrow("Pick a whole number from 1 to 2.");
  });

  it("blocks spends signed by the owner alone, but not recovery", async () => {
    const c = chain();
    putShared(c, owner, members({ who: ann }));
    await expect(refuseDirectWhenShared(c.rpc, owner.vault, [1])).rejects.toThrow(SHARED_BLOCKS_DIRECT);
    await expect(refuseDirectWhenShared(c.rpc, owner.vault, [2])).resolves.toBeUndefined();
    await expect(refuseDirectWhenShared(c.rpc, ann.vault, [1])).resolves.toBeUndefined();
  });

  it("explains the program's refusals and time left in plain words", () => {
    expect(sharedErrorText("custom program error: 0x12")).toBe("You already approved this.");
    expect(sharedErrorText('{"InstructionError":[0,{"Custom":15}]}')).toMatch(/not open any more/);
    expect(sharedErrorText("blockhash not found")).toBeNull();
    expect([0, 10, 200, 600, 30_000].map(timeLeftText)).toEqual(["Time is up", "4 seconds left", "80 seconds left", "4 minutes left", "3 hours left"]);
  });

  it("never says mint to people", () => {
    for (const file of ["../src/ui/shared-vault.tsx", "../src/shared/shared-vault.ts"]) {
      const shown = shownText(readFileSync(resolve(__dirname, file), "utf8"));
      expect(shown.length).toBeGreaterThan(20);
      expect(shown.filter((text) => /\bmint/i.test(text))).toEqual([]);
    }
  });
});

describe("pure ML-DSA shared vaults", () => {
  const [mlOwner, mlAnn, mlBob] = [21, 22, 23].map(mldsaPerson) as [MldsaPerson, MldsaPerson, MldsaPerson];
  const mlVault = b58encode(mlOwner.vault);
  const mlMsig = b58encode(findMsigPda(mlOwner.vault).address);
  const mlProposal = (id: number) => b58encode(findProposalPda(mlOwner.vault, GENERATION, BigInt(id)).address);
  const mlCode = (who: MldsaPerson) => encodeMemberCode({ ed: who.address, falconHash: who.falconHash, scheme: "mldsa" });
  const mlMembers = (...rest: ({ who: MldsaPerson; invited?: boolean } | null)[]) => [{ who: mlOwner }, ...rest];

  async function runMl(c: Chain, who: MldsaPerson, step: SharedStepKind) {
    const prepared = await prepareSharedStep(c.rpc, who, { ...step, vault: mlVault }, FEE_PAYER);
    return { prepared, ix: instructionOf(await prepared.build(who.sign)) };
  }

  function putUnshared(c: Chain, prepared = true) {
    const vault = new Uint8Array(VAULT_LEN_MLDSA);
    vault.set(new TextEncoder().encode("AETHRVT1"));
    vault[9] = SCHEME_MLDSA;
    vault[OFF_MODE] = MODE_SINGLE;
    vault[ML_OFF_PREPARED_READY] = prepared ? 1 : 0;
    c.put(mlOwner.vault, vault, undefined, 2_000_000_000);
  }

  it("round-trips a version-2 member code and invite", () => {
    expect(mlCode(mlAnn)).toBe(`pq-shared-member:2:${mlAnn.falconHash}`);
    expect(parseMemberCode(mlCode(mlAnn))).toEqual({ ed: mlAnn.address, falconHash: mlAnn.falconHash, scheme: "mldsa" });
    const line = encodeSharedInvite({ vault: mlVault, memberIndex: 1, ed: mlAnn.address, falconHash: mlAnn.falconHash });
    expect(line).toBe(`pq-shared-vault:2:${mlVault}:1:${mlAnn.falconHash}`);
    expect(parseSharedInvite(line)).toEqual({ vault: mlVault, memberIndex: 1, ed: mlAnn.address, falconHash: mlAnn.falconHash });
  });

  it("turns on sharing only after the vault is prepared, and stores invite hashes", async () => {
    const c = chain();
    putUnshared(c, false);
    await expect(prepareEnableShared(c.rpc, mlOwner, mlVault, 2, [parseMemberCode(mlCode(mlAnn))], FEE_PAYER)).rejects.toThrow(/Finish preparing/);
    putUnshared(c, true);
    await expect(prepareEnableShared(c.rpc, mlOwner, mlVault, 2, [parseMemberCode(code(ann))], FEE_PAYER)).rejects.toThrow(/extra-strong member code/);
    const prepared = await prepareEnableShared(c.rpc, mlOwner, mlVault, 2, [parseMemberCode(mlCode(mlAnn))], FEE_PAYER);
    const bytes = await prepared.build(mlOwner.sign);
    const ix = instructionOf(bytes);
    expect([ix.data[0], ix.data[1], ix.data.length]).toEqual([TAG_ENABLE_MULTISIG, 0, MSIG_HEADER_MLDSA + 2 + 32]);
    expect(bytesToHex(ix.data.slice(MSIG_HEADER_MLDSA))).toBe(bytesToHex(Uint8Array.of(2, 1, ...b58decode(mlAnn.address))));
    expect(ix.accounts).toEqual([mlVault, mlMsig, payer, SYSTEM_PROGRAM]);
    expect((await inspect(bytes, new PublicKey(FEE_PAYER))).vaults).toEqual([mlVault]);
  });

  it("joins in three packets: park the key, prepare it, then confirm", async () => {
    const c = chain();
    putSharedMldsa(c, mlOwner, mlMembers({ who: mlAnn, invited: true }));
    const invite = parseSharedInvite(encodeSharedInvite({ vault: mlVault, memberIndex: 1, ed: mlAnn.address, falconHash: mlAnn.falconHash }));
    const first = await prepareSharedStep(c.rpc, mlAnn, { kind: "accept", vault: invite.vault, signerIndex: invite.memberIndex, ed: invite.ed, falconHash: invite.falconHash }, FEE_PAYER);
    const park = await first.build(mlAnn.sign);
    expect(park.length).toBeLessThanOrEqual(4096);
    const parkIx = instructionOf(park);
    const mprep = b58encode(findMprepPda(mlOwner.vault, 1).address);
    expect(parkIx.accounts).toEqual([mlVault, mlMsig, mprep, payer, SYSTEM_PROGRAM]);
    expect([parkIx.data[0], parkIx.data[1], parkIx.data.length]).toEqual([TAG_ACCEPT_INVITE, 1, MSIG_HEADER_MLDSA + MLDSA_PK_LEN]);
    expect(bytesToHex(parkIx.data.slice(MSIG_HEADER_MLDSA))).toBe(bytesToHex(mlAnn.mldsa));
    expect((await inspect(park, new PublicKey(FEE_PAYER))).vaults).toEqual([mlVault]);
    expect(first.follow).toBeTypeOf("function");

    const compact = new Uint8Array(MPREP_COMPACT_LEN);
    c.put(findMprepPda(mlOwner.vault, 1).address, compact, undefined, MPREP_RENT_COMPACT);
    const parked = await prepareSharedStep(c.rpc, mlAnn, { kind: "accept", vault: mlVault, signerIndex: 1 }, FEE_PAYER);
    const expand = await parked.build(mlAnn.sign);
    expect((await inspect(expand, new PublicKey(FEE_PAYER))).vaults.length).toBeGreaterThan(0);
    const confirm = instructionOf((await parked.follow!(mlAnn.sign))[0]!);
    expect([confirm.data[0], confirm.data[1]]).toEqual([TAG_ACCEPT_INVITE, 1]);

    const ready = new Uint8Array(MPREP_LEN);
    ready[0] = 1;
    c.put(findMprepPda(mlOwner.vault, 1).address, ready);
    const done = await prepareSharedStep(c.rpc, mlAnn, { kind: "accept", vault: mlVault, signerIndex: 1 }, FEE_PAYER);
    expect(done.follow).toBeUndefined();
    expect(instructionOf(await done.build(mlAnn.sign)).data[0]).toBe(TAG_ACCEPT_INVITE);
  });

  it("lets a member propose, and lets the owner approve or cancel with the vault prepared key", async () => {
    const dest = person(40).ed;
    const c = chain();
    putWallet(c, dest);
    putSharedMldsa(c, mlOwner, mlMembers({ who: mlAnn }), { next: 1 });
    const view = await readSharedVault(c.rpc, mlVault, mlAnn.ed);
    expect(view).toMatchObject({ shared: true, scheme: "mldsa", signerIndex: 1, joined: true, threshold: 2 });

    const ownerCreate = await runMl(c, mlOwner, { kind: "createSol", to: b58encode(dest), amount: "0.5" });
    expect(ownerCreate.ix.accounts).toEqual([mlVault, mlMsig, mlProposal(1), payer, SYSTEM_PROGRAM]);
    expect([ownerCreate.ix.data[0], ownerCreate.ix.data[1]]).toEqual([TAG_CREATE_PROPOSAL, 0]);
    expect(ownerCreate.ix.data).toHaveLength(MSIG_HEADER_MLDSA + 41);

    const memberCreate = await runMl(c, mlAnn, { kind: "createSol", to: b58encode(dest), amount: "0.5" });
    expect(memberCreate.ix.accounts).toEqual([mlVault, mlMsig, mlProposal(1), payer, SYSTEM_PROGRAM, b58encode(findMprepPda(mlOwner.vault, 1).address)]);

    // Member proposed (mask bit 1). Owner has not approved yet.
    putProposal(c, mlOwner, 0, solTransferAction(dest, 1_000n), { mask: 0b0010 });
    const ownerApprove = await runMl(c, mlOwner, { kind: "approve", proposalId: "0" });
    expect(ownerApprove.ix.data).toHaveLength(MSIG_HEADER_MLDSA);
    expect([ownerApprove.ix.data[0], ownerApprove.ix.data[1]]).toEqual([TAG_APPROVE_PROPOSAL, 0]);
    expect(ownerApprove.ix.accounts).toEqual([mlVault, mlMsig, mlProposal(0)]);
    expect((await inspect(await (await prepareSharedStep(c.rpc, mlOwner, { kind: "approve", vault: mlVault, proposalId: "0" }, FEE_PAYER)).build(mlOwner.sign), new PublicKey(FEE_PAYER))).vaults).toEqual([mlVault]);

    const ownerCancel = await runMl(c, mlOwner, { kind: "cancel", proposalId: "0" });
    expect(ownerCancel.ix.accounts).toEqual([mlVault, mlMsig, mlProposal(0), payer]);
    expect((await inspect(await (await prepareSharedStep(c.rpc, mlOwner, { kind: "cancel", vault: mlVault, proposalId: "0" }, FEE_PAYER)).build(mlOwner.sign), new PublicKey(FEE_PAYER))).vaults).toEqual([mlVault]);
    const cancel = await runMl(c, mlAnn, { kind: "cancel", proposalId: "0" });
    expect(cancel.ix.accounts).toEqual([mlVault, mlMsig, mlProposal(0), payer, b58encode(findMprepPda(mlOwner.vault, 1).address)]);
    expect((await inspect(await (await prepareSharedStep(c.rpc, mlAnn, { kind: "cancel", vault: mlVault, proposalId: "0" }, FEE_PAYER)).build(mlAnn.sign), new PublicKey(FEE_PAYER))).vaults).toEqual([mlVault]);

    // Owner proposed (mask bit 0). Member has not approved yet.
    putProposal(c, mlOwner, 0, solTransferAction(dest, 1_000n), { mask: 0b0001 });
    const approve = await runMl(c, mlAnn, { kind: "approve", proposalId: "0" });
    expect(approve.ix.data).toHaveLength(MSIG_HEADER_MLDSA);
    expect(approve.ix.accounts).toEqual([mlVault, mlMsig, mlProposal(0), b58encode(findMprepPda(mlOwner.vault, 1).address)]);
    expect((await inspect(await (await prepareSharedStep(c.rpc, mlAnn, { kind: "approve", vault: mlVault, proposalId: "0" }, FEE_PAYER)).build(mlAnn.sign), new PublicKey(FEE_PAYER))).vaults).toEqual([mlVault]);

    putSharedMldsa(c, mlOwner, mlMembers({ who: mlAnn }, { who: mlBob }), { threshold: 2, next: 1 });
    const invite = await runMl(c, mlAnn, { kind: "inviteMember", ed: mldsaPerson(24).address, falconHash: mldsaPerson(24).falconHash });
    expect(bytesToHex(invite.ix.data.slice(MSIG_HEADER_MLDSA))).toBe(bytesToHex(setInviteActionMldsa(mldsaPerson(24).ed)));
    const remove = await runMl(c, mlAnn, { kind: "removeMember", ed: mlBob.address });
    expect(bytesToHex(remove.ix.data.slice(MSIG_HEADER_MLDSA))).toBe(bytesToHex(removeSignerActionMldsa(mlBob.ed)));
    await expect(runMl(c, mlAnn, { kind: "inviteMember", ed: ann.address, falconHash: ann.falconHash })).rejects.toThrow(/extra-strong member code/);

    putSharedMldsa(c, mlOwner, mlMembers({ who: mlAnn }), { next: 1 });
    putProposal(c, mlOwner, 0, solTransferAction(dest, 1_000n), { mask: 0b0011 });
    const execute = await runMl(c, mlAnn, { kind: "execute", proposalId: "0" });
    expect(execute.prepared.signed).toBe(false);
    expect(execute.ix.data[0]).toBe(TAG_EXECUTE_PROPOSAL);
  });
});
