import { describe, expect, it } from "vitest";
import { falconKeygen, falconSign } from "../src/falcon_ref.js";
import { FALCON_SOLANA_SIG_LEN, padFalconSignature, slip10Ed25519, solanaEd25519 } from "../src/solana.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

describe("Solana Falcon adapter", () => {
  it("zero-pads a compressed signature to 666 bytes and leaves the header", () => {
    const seed = new Uint8Array(48);
    for (let i = 0; i < 48; i++) seed[i] = (i * 17 + 9) & 0xff;
    const { secretKey } = falconKeygen(seed);
    const sig = falconSign(new TextEncoder().encode("aether"), secretKey);
    expect(sig[0]).toBe(0x39);
    expect(sig.length).toBeLessThan(FALCON_SOLANA_SIG_LEN);
    const padded = padFalconSignature(sig);
    expect(padded.length).toBe(666);
    expect(padded[0]).toBe(0x39);
    expect(Array.from(padded.subarray(sig.length)).every((b) => b === 0)).toBe(true);
    expect(() => padFalconSignature(padded)).not.toThrow();
    secretKey.fill(0);
  });
});

describe("SLIP-0010 ed25519", () => {
  const seed = hexToBytes("000102030405060708090a0b0c0d0e0f");
  it("matches the SLIP-0010 ed25519 test vector", () => {
    expect(bytesToHex(slip10Ed25519(seed, []))).toBe("2b4be7f19ee27bbf30c667b642d5f4aa69fd169872f8fc3059c08ebae2eb19e7");
    expect(bytesToHex(slip10Ed25519(seed, [0x80000000]))).toBe("68e0fe46dfb67e368c75379acec591dad19df3cde26e63b93a8e704f1dade7a3");
  });
  it("derives a 32-byte Solana public key", () => {
    const { publicKey, secretKey } = solanaEd25519(seed, 0);
    expect(publicKey.length).toBe(32);
    expect(secretKey.length).toBe(32);
    secretKey.fill(0);
  });
});
