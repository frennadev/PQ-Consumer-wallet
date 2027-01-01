import { describe, expect, it } from "vitest";
import { Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { inspect, MSIG_HEADER_MLDSA, MSIG_RENT, PROP_RENT, RelayRefuse, VAULT_PROGRAM_ID } from "../src/policy.js";
import { MSIG_HEADER } from "../../extension/src/shared/solana-vault.ts";
import { compileV1 } from "../../extension/src/shared/solana-v1.ts";
import { RateLimits } from "../src/limits.js";

const program = new PublicKey(VAULT_PROGRAM_ID);

function bytesOf(tx: Transaction, payer: Keypair): Uint8Array {
  tx.feePayer = payer.publicKey;
  tx.recentBlockhash = Keypair.generate().publicKey.toBase58();
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false });
}

describe("multisig relayer policy", () => {
  const payer = Keypair.generate();
  const vault = Keypair.generate().publicKey;

  it("sponsors enable, proposal create, approve, and execute tags 9–14", async () => {
    const enable = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [
        { pubkey: vault, isSigner: false, isWritable: true },
        { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true },
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: PublicKey.default, isSigner: false, isWritable: false },
      ],
      data: (() => { const b = Buffer.alloc(MSIG_HEADER, 0); b[0] = 9; return b; })(),
    }));
    const seenEnable = await inspect(bytesOf(enable, payer), payer.publicKey);
    expect(seenEnable.vaults).toEqual([vault.toBase58()]);
    expect(seenEnable.sponsorLamports).toBeGreaterThanOrEqual(MSIG_RENT);

    const create = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [
        { pubkey: vault, isSigner: false, isWritable: true },
        { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true },
        { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true },
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: PublicKey.default, isSigner: false, isWritable: false },
      ],
      data: (() => { const b = Buffer.alloc(MSIG_HEADER, 0); b[0] = 11; b[1] = 2; return b; })(),
    }));
    const seenCreate = await inspect(bytesOf(create, payer), payer.publicKey);
    expect(seenCreate.proposalCreates).toBe(1);
    expect(seenCreate.proposalSigners).toEqual([`${vault.toBase58()}:2`]);
    expect(seenCreate.sponsorLamports).toBeGreaterThanOrEqual(PROP_RENT);

    const approve = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [{ pubkey: vault, isSigner: false, isWritable: true }],
      data: Buffer.from([12, 0]),
    }));
    expect((await inspect(bytesOf(approve, payer), payer.publicKey)).vaults).toEqual([vault.toBase58()]);

    const execute = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [
        { pubkey: vault, isSigner: false, isWritable: true },
        { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true },
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
      ],
      data: Buffer.from([13, 0, 0, 0, 0, 0, 0, 0, 0]),
    }));
    expect((await inspect(bytesOf(execute, payer), payer.publicKey)).vaults).toEqual([vault.toBase58()]);

    const cancel = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [
        { pubkey: vault, isSigner: false, isWritable: true },
        { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true },
        { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true },
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
      ],
      data: Buffer.from([14, 0, 0, 0, 0, 0, 0, 0, 0]),
    }));
    expect((await inspect(bytesOf(cancel, payer), payer.publicKey)).vaults).toEqual([vault.toBase58()]);
  });

  it("requires proposal rent to return to the fee payer on execute and cancel", async () => {
    const other = Keypair.generate().publicKey;
    const execute = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [
        { pubkey: vault, isSigner: false, isWritable: true },
        { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true },
        { pubkey: other, isSigner: false, isWritable: true },
      ],
      data: Buffer.from([13, 0, 0, 0, 0, 0, 0, 0, 0]),
    }));
    await expect(inspect(bytesOf(execute, payer), payer.publicKey)).rejects.toThrow(/fee payer/);

    const cancel = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [
        { pubkey: vault, isSigner: false, isWritable: true },
        { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true },
        { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true },
        { pubkey: other, isSigner: false, isWritable: true },
      ],
      data: Buffer.from([14, 0, 0, 0, 0, 0, 0, 0, 0]),
    }));
    await expect(inspect(bytesOf(cancel, payer), payer.publicKey)).rejects.toThrow(/fee payer/);
  });

  it("still refuses a drain that names the fee payer on approve", async () => {
    const tx = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [
        { pubkey: vault, isSigner: false, isWritable: true },
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
      ],
      data: Buffer.from([12, 0]),
    }));
    await expect(inspect(bytesOf(tx, payer), payer.publicKey)).rejects.toThrow(/relayer's SOL/);
  });

  it("rate-limits proposal creation per vault, signer, IP, and globally", () => {
    const limits = new RateLimits(10, 100, 10, () => 1_000, 60, 100, 10, 1e12, 12, 1e12, 1e12, 1e12, 30, 30, 120, 1e12, 300, 30, 120, 10, 20, 60, 50n * 10n ** 18n, 5, 1);
    limits.configureProposalLimits({
      proposalsPerVaultPerHour: 1,
      proposalsPerSignerPerHour: 1,
      proposalsPerIpPerHour: 2,
      proposalsGlobalPerHour: 3,
    });
    limits.admit("9.9.9.9", { vaults: ["v1"], inits: [], initLamports: 0, proposalCreates: 1, proposalSigners: ["v1:0"] });
    expect(() => limits.admit("9.9.9.9", { vaults: ["v1"], inits: [], initLamports: 0, proposalCreates: 1, proposalSigners: ["v1:0"] })).toThrow(/proposals/);

    const acrossVaults = new RateLimits(10, 100, 10, () => 1_000, 60, 100, 10, 1e12, 12, 1e12, 1e12, 1e12, 30, 30, 120, 1e12, 300, 30, 120, 10, 20, 60, 50n * 10n ** 18n, 5, 24);
    acrossVaults.configureProposalLimits({
      proposalsPerVaultPerHour: 10,
      proposalsPerSignerPerHour: 10,
      proposalsPerIpPerHour: 1,
      proposalsGlobalPerHour: 10,
    });
    acrossVaults.admit("1.1.1.1", { vaults: ["a"], inits: [], initLamports: 0, proposalCreates: 1, proposalSigners: ["a:0"] });
    expect(() => acrossVaults.admit("1.1.1.1", {
      vaults: ["b"], inits: [], initLamports: 0, proposalCreates: 1, proposalSigners: ["b:0"],
    })).toThrow(/from this address/);

    const global = new RateLimits(10, 100, 10, () => 1_000, 60, 100, 10, 1e12, 12, 1e12, 1e12, 1e12, 30, 30, 120, 1e12, 300, 30, 120, 10, 20, 60, 50n * 10n ** 18n, 5, 24);
    global.configureProposalLimits({
      proposalsPerVaultPerHour: 10,
      proposalsPerSignerPerHour: 10,
      proposalsPerIpPerHour: 10,
      proposalsGlobalPerHour: 1,
    });
    global.admit("2.2.2.2", { vaults: ["c"], inits: [], initLamports: 0, proposalCreates: 1, proposalSigners: ["c:0"] });
    expect(() => global.admit("3.3.3.3", {
      vaults: ["d"], inits: [], initLamports: 0, proposalCreates: 1, proposalSigners: ["d:1"],
    })).toThrow(/right now/);
    expect(() => new RateLimits()).not.toThrow();
    void RelayRefuse;
  });

  it("sponsors a pure ML-DSA owner approve and signed cancel without a prepared-key account", async () => {
    const msig = Keypair.generate().publicKey;
    const proposal = Keypair.generate().publicKey;
    const approveData = Buffer.alloc(MSIG_HEADER_MLDSA, 0);
    approveData[0] = 12;
    approveData[1] = 0;
    const approve = compileV1({
      signers: [payer.publicKey.toBytes()],
      writableUnsigned: [vault.toBytes(), msig.toBytes(), proposal.toBytes()],
      readonlyUnsigned: [program.toBytes()],
      blockhash: Keypair.generate().publicKey.toBytes(),
      instructions: [{
        program: program.toBytes(),
        accounts: [vault.toBytes(), msig.toBytes(), proposal.toBytes()],
        data: approveData,
      }],
      computeUnitLimit: 200_000,
      loadedAccountsDataSizeLimit: 512 * 1024,
    });
    expect((await inspect(approve, payer.publicKey)).vaults).toEqual([vault.toBase58()]);

    const cancelData = Buffer.alloc(MSIG_HEADER_MLDSA, 0);
    cancelData[0] = 14;
    cancelData[1] = 0;
    const cancel = compileV1({
      signers: [payer.publicKey.toBytes()],
      writableUnsigned: [vault.toBytes(), msig.toBytes(), proposal.toBytes()],
      readonlyUnsigned: [program.toBytes()],
      blockhash: Keypair.generate().publicKey.toBytes(),
      instructions: [{
        program: program.toBytes(),
        accounts: [vault.toBytes(), msig.toBytes(), proposal.toBytes(), payer.publicKey.toBytes()],
        data: cancelData,
      }],
      computeUnitLimit: 200_000,
      loadedAccountsDataSizeLimit: 512 * 1024,
    });
    expect((await inspect(cancel, payer.publicKey)).vaults).toEqual([vault.toBase58()]);
  });
});
