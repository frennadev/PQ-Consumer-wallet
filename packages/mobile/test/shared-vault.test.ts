// Shared vaults on the phone: which vault and which member slot a step signs for, what is kept
// after joining, and the network gate. The transactions themselves are tested in the extension.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SOLANA_PROGRAM_ID } from "../../extension/src/shared/solana-net";
import { FALCON_SIG, MSIG_HEADER, MSIG_HEADER_MLDSA, TAG_ACCEPT_INVITE, TAG_APPROVE_PROPOSAL, TAG_CREATE_PROPOSAL, TAG_ENABLE_MULTISIG, VAULT_LEN, b58encode, bytesToHex, mldsaPendingHash, solTransferAction } from "../../extension/src/shared/solana-vault";
import type { SharedMembership } from "../../extension/src/shared/shared-vault";
import { FEE_PAYER, chain, instructionOf, person, putProposal, putShared, putSharedMldsa, putWallet, type Chain, type Person } from "../../extension/test/shared-vault-chain";
import { shownText } from "../../extension/test/shown-text";
import { setCluster } from "../src/chain/config";
import {
  encodeSharedInvite, joinedHere, myMemberCode, parseMemberCode, parseSharedInvite, prepareSharedProposalStep, prepareSharedSetup, sharedVaultState, sharedVaultUiAllowed, waitForShared, withMembership,
  type PreparedSharedStep, type SharedWallet,
} from "../src/chain/shared-vault";
import { seedFromMnemonic, vaultKeysFromSeed, type VaultKeys } from "../src/crypto/keys";
import { COPY } from "../src/copy";

const OWNER_WORDS = `${"abandon ".repeat(23)}art`;
const MEMBER_WORDS = `${"zoo ".repeat(23)}vote`;
const ownerKeys = vaultKeysFromSeed(seedFromMnemonic(OWNER_WORDS), 0);
const memberKeys = vaultKeysFromSeed(seedFromMnemonic(MEMBER_WORDS), 0);
/** The member's wallet after it changed its own keys. */
const laterKeys = vaultKeysFromSeed(seedFromMnemonic(MEMBER_WORDS), 0, 1);

const asPerson = (keys: VaultKeys): Person => ({ ...person(1), ed: keys.signPublic, falcon: keys.falconPublic, address: b58encode(keys.signPublic), vault: keys.vault });
const owner = asPerson(ownerKeys);
const member = asPerson(memberKeys);
const ann = person(12);
const vault = ownerKeys.address;
const dest = person(40).ed;

const walletOf = (keys: VaultKeys, mnemonic: string, joined?: SharedMembership[]): SharedWallet => ({ keys, joined, mnemonic: async () => mnemonic });
const invite = (memberIndex: number, keys = memberKeys) => { const { ed, falconHash } = myMemberCode(keys); return encodeSharedInvite({ vault, memberIndex, ed, falconHash }); };
const acceptOf = (line: string) => { const got = parseSharedInvite(line); return { kind: "accept", vault: got.vault, signerIndex: got.memberIndex, ed: got.ed, falconHash: got.falconHash } as const; };

let net: Chain;
let relayed: Uint8Array[];
let refuse = "";
let status: unknown;
const realFetch = globalThis.fetch;

beforeEach(() => {
  net = chain();
  relayed = [];
  refuse = "";
  status = { err: null, confirmationStatus: "confirmed" };
  setCluster("devnet");
  const answer = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url).endsWith("/v1/info")) return answer({ feePayer: b58encode(FEE_PAYER), programId: SOLANA_PROGRAM_ID });
    const body = JSON.parse(String(init?.body));
    if (String(url).endsWith("/v1/relay")) {
      if (refuse) return answer({ error: refuse }, 400);
      relayed.push(Uint8Array.from(Buffer.from(body.transaction, "base64")));
      return answer({ signature: "sent" });
    }
    if (body.method === "getSignatureStatuses") return answer({ result: { value: [status] } });
    return answer({ result: await net.rpc(body.method, body.params) });
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; setCluster("mainnet-beta"); });

async function sent(prepared: PreparedSharedStep) {
  expect(await prepared.send()).toBe("sent");
  return instructionOf(relayed.at(-1)!);
}

describe("codes", () => {
  it("makes a member code from the phone's keys that the owner's wallet can read, and an invite that comes back whole", () => {
    const mine = myMemberCode(memberKeys);
    expect(parseMemberCode(mine.code)).toEqual({ ed: member.address, falconHash: mine.falconHash });
    expect(invite(2)).toBe(`pq-shared-vault:1:${vault}:2:${member.address}:${mine.falconHash}`);
    expect(parseSharedInvite(invite(2))).toEqual({ vault, memberIndex: 2, ed: member.address, falconHash: mine.falconHash });
  });

  it("fingerprints the signing key, which is the one the program checks after a key change", () => {
    expect(laterKeys.signPublic).not.toEqual(laterKeys.edPublic);
    expect(myMemberCode(laterKeys).ed).toBe(b58encode(laterKeys.signPublic));
  });

  it("makes an extra-strong member code from a pure ML-DSA wallet", () => {
    const keys = vaultKeysFromSeed(seedFromMnemonic(MEMBER_WORDS), 0, 0, "mldsa");
    const mine = myMemberCode(keys);
    expect(mine.code).toBe(`pq-shared-member:2:${bytesToHex(mldsaPendingHash(keys.mldsaPublic))}`);
    expect(parseMemberCode(mine.code).scheme).toBe("mldsa");
  });
});

describe("member slot", () => {
  it("joins a pure ML-DSA vault in park, prepare, and confirm packets", async () => {
    const ownerMl = vaultKeysFromSeed(seedFromMnemonic(OWNER_WORDS), 0, 0, "mldsa");
    const memberMl = vaultKeysFromSeed(seedFromMnemonic(MEMBER_WORDS), 0, 0, "mldsa");
    const ownerPerson = { vault: ownerMl.vault, mldsa: ownerMl.mldsaPublic };
    putSharedMldsa(net, ownerPerson, [{ who: ownerPerson }, { who: { mldsa: memberMl.mldsaPublic }, invited: true }]);
    const code = myMemberCode(memberMl);
    const line = encodeSharedInvite({ vault: ownerMl.address, memberIndex: 1, ed: code.ed, falconHash: code.falconHash });
    const prepared = await prepareSharedProposalStep(walletOf(memberMl, MEMBER_WORDS), acceptOf(line));
    expect(await prepared.send()).toBe("sent");
    expect(relayed).toHaveLength(3);
    const park = instructionOf(relayed[0]!);
    expect([park.accounts[0], park.data[0], park.data[1], park.data.length]).toEqual([ownerMl.address, TAG_ACCEPT_INVITE, 1, MSIG_HEADER_MLDSA + 1312]);
    expect(instructionOf(relayed[2]!).data[0]).toBe(TAG_ACCEPT_INVITE);
  });

  it("joins the vault in the invite, in the slot it names, and returns what to keep", async () => {
    putShared(net, owner, [{ who: owner }, { who: ann }, { who: member, invited: true }]);
    const prepared = await prepareSharedProposalStep(walletOf(memberKeys, MEMBER_WORDS), acceptOf(invite(2)));
    expect(prepared.membership).toEqual({ vault, signerIndex: 2, signingIndex: 0, cluster: "devnet" });
    const ix = await sent(prepared);
    expect(ix.accounts[0]).toBe(vault);
    expect(ix.accounts[0]).not.toBe(memberKeys.address);
    expect([ix.data[0], ix.data[1]]).toEqual([TAG_ACCEPT_INVITE, 2]);
  });

  it("approves and proposes as the joined member, not as member 0", async () => {
    putWallet(net, dest);
    putShared(net, owner, [{ who: owner }, null, null, { who: member }], { next: 1 });
    putProposal(net, owner, 0, solTransferAction(dest, 1_000n));
    const wallet = walletOf(memberKeys, MEMBER_WORDS, [{ vault, signerIndex: 3, signingIndex: 0, cluster: "devnet" }]);
    const approve = await sent(await prepareSharedProposalStep(wallet, { kind: "approve", vault, proposalId: "0" }));
    expect([approve.accounts[0], approve.data[0], approve.data[1]]).toEqual([vault, TAG_APPROVE_PROPOSAL, 3]);
    const create = await sent(await prepareSharedProposalStep(wallet, { kind: "createSol", vault, to: b58encode(dest), amount: "0.5" }));
    expect([create.data[0], create.data[1]]).toEqual([TAG_CREATE_PROPOSAL, 3]);
    expect(bytesToHex(create.data.slice(MSIG_HEADER))).toBe(bytesToHex(solTransferAction(dest, 500_000_000n)));
    expect(await sharedVaultState(wallet, vault)).toMatchObject({ signerIndex: 3, joined: true });
  });

  it("acts as member 0 on the wallet's own vault", async () => {
    putShared(net, owner, [{ who: owner }, { who: member }], { next: 1 });
    putProposal(net, owner, 0, solTransferAction(dest, 1_000n), { mask: 2 });
    const ix = await sent(await prepareSharedProposalStep(walletOf(ownerKeys, OWNER_WORDS), { kind: "approve", proposalId: "0" }));
    expect([ix.accounts[0], ix.data[1]]).toEqual([vault, 0]);
  });

  it("lets the pure ML-DSA owner approve a member proposal without a prepared-key account", async () => {
    const ownerMl = vaultKeysFromSeed(seedFromMnemonic(OWNER_WORDS), 0, 0, "mldsa");
    const memberMl = vaultKeysFromSeed(seedFromMnemonic(MEMBER_WORDS), 0, 0, "mldsa");
    const extraMl = vaultKeysFromSeed(seedFromMnemonic(MEMBER_WORDS), 1, 0, "mldsa");
    const ownerPerson = { vault: ownerMl.vault, mldsa: ownerMl.mldsaPublic };
    putWallet(net, dest);
    putSharedMldsa(net, ownerPerson, [
      { who: ownerPerson },
      { who: { mldsa: memberMl.mldsaPublic } },
      { who: { mldsa: extraMl.mldsaPublic } },
    ], { next: 1 });
    putProposal(net, ownerPerson, 0, solTransferAction(dest, 1_000n), { mask: 2 });
    const ix = await sent(await prepareSharedProposalStep(walletOf(ownerMl, OWNER_WORDS), { kind: "approve", proposalId: "0" }));
    expect([ix.accounts[0], ix.data[0], ix.data[1], ix.accounts.length]).toEqual([ownerMl.address, TAG_APPROVE_PROPOSAL, 0, 3]);
    const inviteHash = mldsaPendingHash(new Uint8Array(1312).fill(91));
    const inviteIx = await sent(await prepareSharedProposalStep(walletOf(ownerMl, OWNER_WORDS), {
      kind: "inviteMember", ed: b58encode(inviteHash), falconHash: bytesToHex(inviteHash),
    }));
    expect(inviteIx.data.slice(MSIG_HEADER_MLDSA)).toEqual(Uint8Array.of(12, ...inviteHash));
    const removeIx = await sent(await prepareSharedProposalStep(walletOf(ownerMl, OWNER_WORDS), {
      kind: "removeMember", ed: b58encode(mldsaPendingHash(memberMl.mldsaPublic)),
    }));
    expect(removeIx.data.slice(MSIG_HEADER_MLDSA)).toEqual(Uint8Array.of(11, ...mldsaPendingHash(memberMl.mldsaPublic)));
  });

  it("keeps working in a joined vault after the member changed the keys of their own", async () => {
    putShared(net, owner, [{ who: owner }, { who: member }], { next: 1 });
    putProposal(net, owner, 0, solTransferAction(dest, 1_000n));
    const joined = [{ vault, signerIndex: 1, signingIndex: 0, cluster: "devnet" }];
    const ix = await sent(await prepareSharedProposalStep(walletOf(laterKeys, MEMBER_WORDS, joined), { kind: "approve", vault, proposalId: "0" }));
    expect(ix.data[1]).toBe(1);
    // Signed by the older key, the one the vault knows: everything up to the Falcon signature matches.
    const same = await sent(await prepareSharedProposalStep(walletOf(memberKeys, MEMBER_WORDS, joined), { kind: "approve", vault, proposalId: "0" }));
    const head = MSIG_HEADER - FALCON_SIG;
    expect(bytesToHex(ix.data.slice(0, head))).toBe(bytesToHex(same.data.slice(0, head)));
    await expect(prepareSharedProposalStep(walletOf(laterKeys, MEMBER_WORDS), { kind: "approve", vault, proposalId: "0" })).rejects.toThrow(/not a member/);
    expect(laterKeys.signSecret.some(Boolean)).toBe(true);
  });

  it("keeps one entry per vault and network, and lists only this network's", () => {
    const row = { vault, signerIndex: 1, signingIndex: 0, cluster: "devnet" };
    const rows = withMembership(withMembership([{ ...row, cluster: "edgenet" }], row), { ...row, signerIndex: 2 });
    expect(rows).toHaveLength(2);
    expect(joinedHere(rows)).toEqual([{ ...row, signerIndex: 2 }]);
  });
});

describe("sharing and sending", () => {
  it("turns on sharing for the wallet's own vault", async () => {
    const data = new Uint8Array(VAULT_LEN);
    data.set(new TextEncoder().encode("AETHRVT1"));
    net.put(ownerKeys.vault, data);
    const ix = await sent(await prepareSharedSetup(walletOf(ownerKeys, OWNER_WORDS), 2, [parseMemberCode(myMemberCode(memberKeys).code)]));
    expect([ix.accounts[0], ix.data[0]]).toEqual([vault, TAG_ENABLE_MULTISIG]);
  });

  it("says why the program refused, and when the network has answered", async () => {
    putShared(net, owner, [{ who: owner }, { who: member }], { next: 1 });
    putProposal(net, owner, 0, solTransferAction(dest, 1_000n), { mask: 2 });
    const step = await prepareSharedProposalStep(walletOf(ownerKeys, OWNER_WORDS), { kind: "approve", proposalId: "0" });
    refuse = "custom program error: 0x12";
    await expect(step.send()).rejects.toThrow("You already approved this.");
    await expect(waitForShared("sent", 1, 0)).resolves.toBeUndefined();
    status = { err: { InstructionError: [0, { Custom: 15 }] } };
    await expect(waitForShared("sent", 1, 0)).rejects.toThrow(/not open any more/);
    status = null;
    await expect(waitForShared("sent", 2, 0)).rejects.toThrow(/not confirmed/);
  });
});

describe("network gate", () => {
  it("refuses every call outside Devnet, also when the network changed after review", async () => {
    putShared(net, owner, [{ who: owner }, { who: member, invited: true }]);
    const wallet = walletOf(memberKeys, MEMBER_WORDS);
    const ready = await prepareSharedProposalStep(wallet, acceptOf(invite(1)));
    for (const cluster of ["mainnet-beta", "edgenet", "vector"] as const) {
      setCluster(cluster);
      expect(sharedVaultUiAllowed(cluster)).toBe(false);
      await expect(sharedVaultState(wallet, vault)).rejects.toThrow(/test network/);
      await expect(prepareSharedProposalStep(wallet, acceptOf(invite(1)))).rejects.toThrow(/test network/);
      await expect(prepareSharedSetup(wallet, 1, [])).rejects.toThrow(/test network/);
      await expect(ready.send()).rejects.toThrow(/test network/);
    }
    expect(relayed).toEqual([]);
  });

  it("hides the row in Settings outside Devnet", () => {
    const settings = readFileSync(resolve(__dirname, "../src/screens/Settings.tsx"), "utf8");
    expect(settings).toMatch(/\{vault && sharedVaultUiAllowed\(meta\.cluster\) \? <Row icon="users"/);
    expect(settings.match(/setPanel\("shared"\)/g)).toHaveLength(1);
  });
});

it("never says the forbidden token-program word", () => {
  const shown = [
    ...shownText(readFileSync(resolve(__dirname, "../src/screens/SharedVault.tsx"), "utf8")),
    ...Object.entries(COPY).flatMap(([key, value]) => (key.startsWith("sharedVault") && typeof value === "string" ? [value] : [])),
  ];
  expect(shown.length).toBeGreaterThan(50);
  expect(shown.filter((text) => /\bmint/i.test(text))).toEqual([]);
});
