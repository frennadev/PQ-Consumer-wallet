import { describe, expect, it } from "vitest";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { inspect, VAULT_PROGRAM_ID } from "../src/policy.js";
import { MAX_PROTECT_PRIORITY, PROTECT_ATA_BUDGET, PROTECT_TX_FEE } from "../src/protect.js";
import { RateLimits } from "../src/limits.js";
import { compileV1 } from "../../extension/src/shared/solana-v1.ts";
import { compileProtectTransaction, protectInstructions, type ProtectToken } from "../../extension/src/shared/solana-protect.ts";
import { ATA_PROGRAM, TOKEN_PROGRAM } from "../../extension/src/shared/solana-net.ts";
import { associatedTokenAddress, b58decode } from "../../extension/src/shared/solana-vault.ts";

const program = new PublicKey(VAULT_PROGRAM_ID);
const tokenProgram = new PublicKey(TOKEN_PROGRAM);
const ataProgram = new PublicKey(ATA_PROGRAM);

function ownerOf(vault: PublicKey) {
  return async (key: PublicKey) => key.equals(vault) ? VAULT_PROGRAM_ID : "11111111111111111111111111111111";
}

function row(amount: bigint, create: boolean, decimals = 6): ProtectToken {
  return {
    mint: Keypair.generate().publicKey.toBytes(),
    source: Keypair.generate().publicKey.toBytes(),
    amount,
    decimals,
    program: tokenProgram.toBytes(),
    createAta: create,
  };
}

describe("protect policy", () => {
  const payer = Keypair.generate();
  const user = Keypair.generate();
  const vault = Keypair.generate().publicKey;
  const blockhash = Keypair.generate().publicKey.toBytes();

  function compile(tokens: ProtectToken[], lamports: bigint, priority?: number) {
    return compileProtectTransaction({
      feePayer: payer.publicKey.toBytes(),
      user: user.publicKey.toBytes(),
      vault: vault.toBytes(),
      blockhash,
      tokens,
      lamports,
      priorityFeeLamports: priority,
    });
  }

  it("accepts a full move into the signer's vault and budgets the new token account", async () => {
    const tokens = [row(1_000n, true), row(2n, false, 0)];
    const raw = compile(tokens, 50n);
    const seen = await inspect(raw, payer.publicKey, program, undefined, undefined, ownerOf(vault));
    expect(seen.vaults).toEqual([vault.toBase58()]);
    expect(seen.inits).toEqual([]);
    expect(seen.protect?.rentLamports).toBe(PROTECT_TX_FEE + PROTECT_ATA_BUDGET);
    const ixs = protectInstructions({
      feePayer: payer.publicKey.toBytes(),
      user: user.publicKey.toBytes(),
      vault: vault.toBytes(),
      tokens,
      lamports: 50n,
    });
    const dest = associatedTokenAddress(vault.toBytes(), tokens[0].mint, tokenProgram.toBytes());
    expect(ixs[0].accounts[1]).toEqual(dest);
  });

  it("accepts a token move when the vault account already exists and reads its owner from the account", async () => {
    const token = row(7n, false);
    const raw = compile([token], 0n);
    const dest = new PublicKey(associatedTokenAddress(vault.toBytes(), token.mint, tokenProgram.toBytes()));
    const data = new Uint8Array(165);
    data.set(vault.toBytes(), 32);
    const seen = await inspect(raw, payer.publicKey, program, undefined, undefined, ownerOf(vault), async (key) => key.equals(dest) ? data : null);
    expect(seen.vaults).toEqual([vault.toBase58()]);
    expect(seen.protect?.rentLamports).toBe(PROTECT_TX_FEE);
  });

  it("refuses a transfer that does not pay the vault, a relayer signature on the transfer, and an extra create", async () => {
    const stranger = Keypair.generate().publicKey;
    const mint = Keypair.generate().publicKey;
    const source = Keypair.generate().publicKey;
    const amount = new Uint8Array(10);
    amount[0] = 12;
    new DataView(amount.buffer).setBigUint64(1, 5n, true);
    amount[9] = 6;
    const sol = new Uint8Array(12);
    new DataView(sol.buffer).setUint32(0, 2, true);
    new DataView(sol.buffer).setBigUint64(4, 5n, true);
    const wrongDest = compileV1({
      signers: [payer.publicKey.toBytes(), user.publicKey.toBytes()],
      writableUnsigned: [vault.toBytes(), source.toBytes(), stranger.toBytes()],
      readonlyUnsigned: [SystemProgram.programId.toBytes(), tokenProgram.toBytes(), mint.toBytes()],
      blockhash,
      instructions: [
        { program: SystemProgram.programId.toBytes(), accounts: [user.publicKey.toBytes(), vault.toBytes()], data: sol },
        { program: tokenProgram.toBytes(), accounts: [source.toBytes(), mint.toBytes(), stranger.toBytes(), user.publicKey.toBytes()], data: amount },
      ],
      computeUnitLimit: 1_400_000,
      loadedAccountsDataSizeLimit: 512 * 1024,
    });
    await expect(inspect(wrongDest, payer.publicKey, program, undefined, undefined, ownerOf(vault))).rejects.toThrow(/not the vault/);

    const relayerAuthority = compileV1({
      signers: [payer.publicKey.toBytes(), user.publicKey.toBytes()],
      writableUnsigned: [vault.toBytes(), source.toBytes(), new PublicKey(associatedTokenAddress(vault.toBytes(), mint.toBytes(), tokenProgram.toBytes())).toBytes()],
      readonlyUnsigned: [SystemProgram.programId.toBytes(), tokenProgram.toBytes(), mint.toBytes()],
      blockhash,
      instructions: [
        { program: tokenProgram.toBytes(), accounts: [source.toBytes(), mint.toBytes(), associatedTokenAddress(vault.toBytes(), mint.toBytes(), tokenProgram.toBytes()), payer.publicKey.toBytes()], data: amount },
      ],
      computeUnitLimit: 1_400_000,
      loadedAccountsDataSizeLimit: 512 * 1024,
    });
    await expect(inspect(relayerAuthority, payer.publicKey, program, undefined, undefined, ownerOf(vault))).rejects.toThrow(/imported key must sign|spend the relayer/);

    const many = Array.from({ length: 9 }, () => row(1n, true));
    await expect(inspect(compile(many, 0n), payer.publicKey, program, undefined, undefined, ownerOf(vault))).rejects.toThrow(/too many/);

    await expect(inspect(compile([row(1n, true)], 1n, Number(MAX_PROTECT_PRIORITY) + 1), payer.publicKey, program, undefined, undefined, ownerOf(vault))).rejects.toThrow(/compute budget/);
    await expect(inspect(compile([row(1n, false)], 1n), payer.publicKey, program, undefined, undefined, async () => "11111111111111111111111111111111")).rejects.toThrow(/must pay a vault/);
  });

  it("still accepts an import the wallet already sends, and refuses a relayer-funded create on that path", async () => {
    const mint = Keypair.generate().publicKey;
    const source = Keypair.generate().publicKey;
    const dest = associatedTokenAddress(vault.toBytes(), mint.toBytes(), tokenProgram.toBytes());
    const transfer = new Uint8Array(9);
    transfer[0] = 3;
    new DataView(transfer.buffer).setBigUint64(1, 10n, true);
    const sol = new Uint8Array(12);
    new DataView(sol.buffer).setUint32(0, 2, true);
    new DataView(sol.buffer).setBigUint64(4, 1000n, true);
    const shared = {
      signers: [payer.publicKey.toBytes(), user.publicKey.toBytes()],
      writableUnsigned: [vault.toBytes(), source.toBytes(), dest],
      readonlyUnsigned: [SystemProgram.programId.toBytes(), tokenProgram.toBytes(), ataProgram.toBytes(), mint.toBytes()],
      blockhash,
      computeUnitLimit: 400_000,
      loadedAccountsDataSizeLimit: 512 * 1024,
    };
    const legacy = compileV1({
      ...shared,
      instructions: [
        { program: ataProgram.toBytes(), accounts: [user.publicKey.toBytes(), dest, vault.toBytes(), mint.toBytes(), SystemProgram.programId.toBytes(), tokenProgram.toBytes()], data: Uint8Array.of(1) },
        { program: tokenProgram.toBytes(), accounts: [source.toBytes(), dest, user.publicKey.toBytes()], data: transfer },
        { program: SystemProgram.programId.toBytes(), accounts: [user.publicKey.toBytes(), vault.toBytes()], data: sol },
      ],
    });
    const seen = await inspect(legacy, payer.publicKey, program, undefined, undefined, ownerOf(vault));
    expect(seen.vaults).toEqual([vault.toBase58()]);
    expect(seen.protect).toBeUndefined();

    const funded = compileV1({
      ...shared,
      instructions: [
        { program: ataProgram.toBytes(), accounts: [payer.publicKey.toBytes(), dest, vault.toBytes(), mint.toBytes(), SystemProgram.programId.toBytes(), tokenProgram.toBytes()], data: Uint8Array.of(1) },
        { program: tokenProgram.toBytes(), accounts: [source.toBytes(), dest, user.publicKey.toBytes()], data: transfer },
        { program: SystemProgram.programId.toBytes(), accounts: [user.publicKey.toBytes(), vault.toBytes()], data: sol },
      ],
    });
    await expect(inspect(funded, payer.publicKey, program, undefined, undefined, ownerOf(vault))).rejects.toThrow(/pay for its own token accounts/);
  });

  it("accepts a SOL-only protect as a sweep into the vault", async () => {
    const raw = compile([], 5n);
    const seen = await inspect(raw, payer.publicKey, program, undefined, undefined, ownerOf(vault));
    expect(seen.vaults).toEqual([vault.toBase58()]);
    expect(seen.protect).toBeUndefined();
    await expect(inspect(raw, payer.publicKey)).rejects.toThrow(/was not checked/);
  });
});

describe("protect budgets", () => {
  it("caps one vault, one address, and the process, and does not record a relay the budget refused", () => {
    let now = 1_000_000;
    const perVault = new RateLimits(5, 100, 5, () => now, 60, 20, 5, 1_000_000_000, 10, 100, 10_000, 100_000, 10);
    perVault.admit("1.1.1.1", { vaults: ["vault-a"], inits: [], initLamports: 0, protect: { rentLamports: 60 } });
    expect(() => perVault.admit("1.1.1.1", { vaults: ["vault-a"], inits: [], initLamports: 0, protect: { rentLamports: 50 } })).toThrow(/this vault is spent/);
    perVault.hitRelay("1.1.1.1", ["vault-a"], [], 0);
    now += 86_400_001;
    expect(() => perVault.admit("1.1.1.1", { vaults: ["vault-a"], inits: [], initLamports: 0, protect: { rentLamports: 60 } })).not.toThrow();

    const perIp = new RateLimits(5, 100, 5, () => now, 60, 20, 5, 1_000_000_000, 10, 10_000, 100, 100_000, 10);
    perIp.admit("1.1.1.1", { vaults: ["vault-a"], inits: [], initLamports: 0, protect: { rentLamports: 60 } });
    expect(() => perIp.admit("1.1.1.1", { vaults: ["vault-b"], inits: [], initLamports: 0, protect: { rentLamports: 50 } })).toThrow(/this address is spent/);
    now += 3_600_001;
    expect(() => perIp.admit("1.1.1.1", { vaults: ["vault-b"], inits: [], initLamports: 0, protect: { rentLamports: 40 } })).not.toThrow();

    const counts = new RateLimits(10, 100, 5, () => 5_000, 60, 20, 5, 1_000_000_000, 2, 1_000_000_000, 1_000_000_000, 1_000_000_000, 2);
    counts.hitProtect("9.9.9.9", "vault-a", 1);
    counts.hitProtect("9.9.9.9", "vault-a", 1);
    expect(() => counts.hitProtect("9.9.9.9", "vault-a", 1)).toThrow(/this vault/);
    expect(() => counts.hitProtect("9.9.9.9", "vault-b", 1)).toThrow(/from this address/);
    expect(() => counts.hitProtect("8.8.8.8", "vault-b", 1)).not.toThrow();

    const global = new RateLimits(10, 100, 5, () => 5_000, 60, 20, 5, 1_000_000_000, 10, 1_000_000_000, 1_000_000_000, 100, 10);
    global.hitProtect("1.1.1.1", "vault-a", 80);
    expect(() => global.hitProtect("8.8.8.8", "vault-b", 30)).toThrow(/protect budget is spent/);
  });
});
