import { describe, expect, it } from "vitest";
import { Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { inspect, MSIG_RENT, PROP_RENT, RelayRefuse, VAULT_PROGRAM_ID } from "../src/policy.js";
import { MSIG_HEADER } from "../../extension/src/shared/solana-vault.ts";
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

  it("sponsors enable, proposal create, approve, and execute tags", async () => {
    const enable = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [
        { pubkey: vault, isSigner: false, isWritable: true },
        { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true },
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: PublicKey.default, isSigner: false, isWritable: false },
      ],
      data: (() => { const b = Buffer.alloc(MSIG_HEADER, 0); b[0] = 8; return b; })(),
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
      data: (() => { const b = Buffer.alloc(MSIG_HEADER, 0); b[0] = 10; return b; })(),
    }));
    const seenCreate = await inspect(bytesOf(create, payer), payer.publicKey);
    expect(seenCreate.proposalCreates).toBe(1);
    expect(seenCreate.sponsorLamports).toBeGreaterThanOrEqual(PROP_RENT);

    const approve = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [{ pubkey: vault, isSigner: false, isWritable: true }],
      data: Buffer.from([11, 0]),
    }));
    expect((await inspect(bytesOf(approve, payer), payer.publicKey)).vaults).toEqual([vault.toBase58()]);

    const execute = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [{ pubkey: vault, isSigner: false, isWritable: true }],
      data: Buffer.from([12, 0, 0, 0, 0, 0, 0, 0, 0]),
    }));
    expect((await inspect(bytesOf(execute, payer), payer.publicKey)).vaults).toEqual([vault.toBase58()]);
  });

  it("still refuses a drain that names the fee payer on tag 11", async () => {
    const tx = new Transaction().add(new TransactionInstruction({
      programId: program,
      keys: [
        { pubkey: vault, isSigner: false, isWritable: true },
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
      ],
      data: Buffer.from([11, 0]),
    }));
    await expect(inspect(bytesOf(tx, payer), payer.publicKey)).rejects.toThrow(/relayer's SOL/);
  });

  it("rate-limits proposal creation per vault", () => {
    const limits = new RateLimits(10, 100, 10, () => 1_000, 60, 100, 10, 1e12, 12, 1e12, 1e12, 1e12, 30, 30, 120, 1e12, 300, 30, 120, 10, 20, 60, 50n * 10n ** 18n, 5, 1);
    limits.configureProposalLimits({ proposalsPerVaultPerHour: 1 });
    limits.admit("9.9.9.9", { vaults: ["v"], inits: [], initLamports: 0, proposalCreates: 1 });
    expect(() => limits.admit("9.9.9.9", { vaults: ["v"], inits: [], initLamports: 0, proposalCreates: 1 })).toThrow(/proposals/);
    expect(() => new RateLimits()).not.toThrow();
    void RelayRefuse;
  });
});