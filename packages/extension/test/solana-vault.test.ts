import { describe, expect, it } from "vitest";
import { bytesToHex } from "@noble/hashes/utils";
import { SOLANA_SPEND } from "../src/shared/signing-policy.js";
import { SOLANA_PROGRAM_ID, DEFAULT_SOLANA_CLUSTER, edgenetExplorerTx, formatLamports, solanaClusterOf } from "../src/shared/solana-net.js";
import { associatedTokenAddress, b58decode, b58encode, cpiAction, cpiBinding, expiryFor, findVaultPda, isVaultDomain, ixBinding, SIGN_DOMAIN, SIGN_DOMAIN_V2, solTransferAction, spendMessage, spendMessageV2 } from "../src/shared/solana-vault.js";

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

  it("defaults to Solana mainnet and keeps the program id", () => {
    expect(DEFAULT_SOLANA_CLUSTER).toBe("mainnet-beta");
    expect(solanaClusterOf(undefined)).toBe("mainnet-beta");
    expect(solanaClusterOf("devnet")).toBe("devnet");
    expect(solanaClusterOf("edgenet")).toBe("edgenet");
    expect(solanaClusterOf("other")).toBe("mainnet-beta");
    expect(SOLANA_PROGRAM_ID).toBe("FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK");
    expect(edgenetExplorerTx("66a1d858a2d023dd64f71dfe62b4895b746c940f1cc98399a6d0fd3be065b8bb"))
      .toBe("https://explorer.solana.com/tx/66a1d858a2d023dd64f71dfe62b4895b746c940f1cc98399a6d0fd3be065b8bb?cluster=custom&customUrl=https%3A%2F%2Fedgenet.solana.com");
    expect(formatLamports(1_000_000_000n)).toBe("1");
    expect(formatLamports(5_000n)).toBe("0.000005");
  });
});
