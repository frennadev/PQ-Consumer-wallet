import { describe, expect, it } from "vitest";
import { bytesToHex } from "@noble/hashes/utils";
import { SOLANA_SPEND } from "../src/shared/signing-policy.js";
import { SOLANA_PROGRAM_ID, DEFAULT_SOLANA_CLUSTER, solanaClusterOf } from "../src/shared/solana-net.js";
import { associatedTokenAddress, approvedMemberLabels, b58decode, b58encode, cpiAction, cpiBinding, enableMultisigBody, expiryFor, findMsigPda, findProposalPda, findVaultPda, isVaultDomain, ixBinding, MSIG_DISC, MSIG_LEN, MSIG_DOMAIN, OFF_MSIG_SLOTS, OFF_READY, readMsigMembers, readRecoveryReady, SLOT_ACTIVE, VAULT_LEN, msigMessage, pendingHash, proposalActionHash, SIGN_DOMAIN, SIGN_DOMAIN_V2, solTransferAction, spendMessage, spendMessageV2 } from "../src/shared/solana-vault.js";

describe("Solana vault codec", () => {
  it("derives the frozen program address for a fixed identity", () => {
    const found = findVaultPda(new Uint8Array(32).fill(1));
    expect(found.bump).toBe(255);
    expect(bytesToHex(found.address)).toBe("0432a68b0d3398919eb1f62b74f6800dbe12d28d825f113ef6b1acddc8a0fbcf");
  });

  it("binds a spend to the vault domain, so an Ed25519 signature alone is not a spend", () => {
    const action = solTransferAction(new Uint8Array(32).fill(2), 5n);
    const message = spendMessage(new Uint8Array(32).fill(3), 1, 1n, 0n, action);
    expect(new TextDecoder().decode(message.subarray(0, SIGN_DOMAIN.length))).toBe(SIGN_DOMAIN);
    expect(isVaultDomain(message)).toBe(true);
    expect(SOLANA_SPEND).toBe("hybrid-vault");
  });

  it("refuses a v2 spend with no expiry and binds the cluster", () => {
    const action = solTransferAction(new Uint8Array(32).fill(2), 5n);
    const program = new Uint8Array(32).fill(1);
    const vault = new Uint8Array(32).fill(3);
    const cluster = new Uint8Array(32).fill(8);
    expect(() => spendMessageV2(program, cluster, vault, 1, 1n, 0n, action)).toThrow(/expiry is required/);
    expect(() => expiryFor(-1n)).toThrow(/expiry is required/);
    const expiry = expiryFor(10n);
    expect(expiry).toBe(160n);
    const slot = 1_000_000n;
    const deadline = expiryFor(slot);
    const behind = slot - 40n;
    const ahead = slot + 40n;
    expect(deadline - behind).toBeLessThanOrEqual(300n);
    expect(ahead < deadline).toBe(true);
    expect(deadline - ahead).toBeLessThanOrEqual(300n);
    const message = spendMessageV2(program, cluster, vault, 1, 4n, expiry, action);
    expect(new TextDecoder().decode(message.subarray(0, SIGN_DOMAIN_V2.length))).toBe(SIGN_DOMAIN_V2);
    const other = spendMessageV2(program, new Uint8Array(32).fill(9), vault, 1, 4n, expiry, action);
    expect(Array.from(message)).not.toEqual(Array.from(other));
    expect(isVaultDomain(message)).toBe(true);
  });

  it("commits a CPI action to each program and account, matching the vault program", () => {
    const program = new Uint8Array(32).fill(1);
    const marker = new Uint8Array(32).fill(2);
    const vault = new Uint8Array(32).fill(4);
    const data = Uint8Array.of(9, 8, 7);
    const ix = ixBinding(program, [{ key: marker, flags: 3 }, { key: vault, flags: 1 }], data);
    const swapped = ixBinding(program, [{ key: vault, flags: 1 }, { key: marker, flags: 3 }], data);
    const otherProgram = ixBinding(new Uint8Array(32).fill(5), [{ key: marker, flags: 3 }, { key: vault, flags: 1 }], data);
    expect(Array.from(ix)).not.toEqual(Array.from(swapped));
    expect(Array.from(ix)).not.toEqual(Array.from(otherProgram));
    expect(Array.from(cpiBinding([ix]))).toEqual([
      194, 21, 229, 49, 246, 135, 57, 234, 24, 177, 253, 157, 133, 67, 92, 10, 142, 54, 131, 190, 54, 202, 213, 145, 54, 83, 38, 167, 149, 35, 63, 153,
    ]);
    const action = cpiAction([{ program, accounts: [{ key: marker, signer: true, writable: true }, { key: vault, signer: true, writable: false }], data }], [program, marker, vault]);
    expect(action[0]).toBe(2);
    expect(Array.from(action.subarray(action.length - 32))).toEqual(Array.from(cpiBinding([ix])));
  });

  it("derives the USDC token account the same way as Solana", () => {
    const ata = associatedTokenAddress(new Uint8Array(32).fill(1), b58decode("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"));
    expect(b58encode(ata)).toBe("Gs6NxmndAL3PULGZeYUHCknpMdDVbL46eFCBh856p5z6");
  });

  it("decodes the system address as 32 zero bytes and round-trips a leading zero", () => {
    const system = b58decode("11111111111111111111111111111111");
    expect(system.length).toBe(32);
    expect(Array.from(system).every((b) => b === 0)).toBe(true);
    const raw = new Uint8Array(32);
    raw[1] = 9;
    expect(Array.from(b58decode(b58encode(raw)))).toEqual(Array.from(raw));
  });

  it("derives multisig PDAs and binds shared-vault messages", () => {
    const program = b58decode(SOLANA_PROGRAM_ID);
    const vault = findVaultPda(new Uint8Array(32).fill(3)).address;
    const msig = findMsigPda(vault);
    const prop = findProposalPda(vault, 0n);
    expect(msig.address.length).toBe(32);
    expect(prop.address.length).toBe(32);
    // Regression: onCurve must use Point.fromBytes. A broken check always picked bump 255.
    const localProgram = b58decode("83f9vre57gMgqwA6dUEXuNKozrXgpSaX8jrku9vxBUa9");
    const localVault = b58decode("AuZQ2BwBdto4qXGWYp4wXE7esf654XFjJGBAYooVhjEG");
    const localMsig = findMsigPda(localVault, localProgram);
    expect(localMsig.bump).toBe(254);
    expect(b58encode(localMsig.address)).toBe("AiTRDyTiYHhbd4E57wuBgF9FknLaEo3QBW5HYHQGLoZp");
    const inviteEd = new Uint8Array(32).fill(5);
    const wire = new Uint8Array(897).fill(7);
    const body = enableMultisigBody(2, [{ ed: inviteEd, falconHash: pendingHash(inviteEd, wire) }]);
    expect(body.length).toBe(2 + 64);
    const cluster = new Uint8Array(32).fill(9);
    const msg = msigMessage(program, cluster, vault, 9, 0, 1n, expiryFor(20n), body);
    expect(new TextDecoder().decode(msg.subarray(0, MSIG_DOMAIN.length))).toBe(MSIG_DOMAIN);
    const action = solTransferAction(new Uint8Array(32).fill(2), 9n);
    const approve = msigMessage(program, cluster, vault, 12, 1, 0n, expiryFor(21n), proposalActionHash(action), true);
    expect(approve.length).toBeGreaterThan(32);
    expect(isVaultDomain(approve)).toBe(true);
  });

  it("reads recovery ready and maps approval bits to member labels", () => {
    const vault = new Uint8Array(VAULT_LEN);
    new DataView(vault.buffer).setBigUint64(OFF_READY, 42_000n, true);
    expect(readRecoveryReady(vault)).toBe(42_000n);
    expect(readRecoveryReady(new Uint8Array(100))).toBe(0n);

    const msig = new Uint8Array(MSIG_LEN);
    msig.set(new TextEncoder().encode(MSIG_DISC), 0);
    const ed = new Uint8Array(32).fill(7);
    msig.set(ed, OFF_MSIG_SLOTS);
    msig[OFF_MSIG_SLOTS + 32] = SLOT_ACTIVE;
    const members = readMsigMembers(msig);
    expect(members).toHaveLength(1);
    expect(approvedMemberLabels(1, members)[0]).toContain("Member 0");
    expect(approvedMemberLabels(0, members)).toEqual([]);
  });

  it("defaults to Solana mainnet and keeps the program id", () => {
    expect(DEFAULT_SOLANA_CLUSTER).toBe("mainnet-beta");
    expect(solanaClusterOf(undefined)).toBe("mainnet-beta");
    expect(solanaClusterOf("devnet")).toBe("devnet");
    expect(solanaClusterOf("edgenet")).toBe("edgenet");
    expect(solanaClusterOf("vector")).toBe("vector");
    expect(solanaClusterOf("nope")).toBe("mainnet-beta");
    expect(SOLANA_PROGRAM_ID).toBe("FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK");
  });
});
