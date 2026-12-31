import { describe, expect, it } from "vitest";
import { mnemonicToSeed } from "@pq-vault/kit";
import { ethereumPrivateKey } from "@pq-vault/kit";
import { addressFromPrivateKey } from "../src/shared/xlayer-tx.js";
import {
  MLDSA65_PK, MLDSA65_SIG, encodeMlDsaVerifyInput, xlayerMldsaFromSeed, xlayerMldsaSignDeterministic, xlayerMldsaVerify,
} from "../src/shared/xlayer-mldsa.js";
import { mldsaFromSeed } from "../src/shared/mldsa.js";
import {
  ML_DSA_PRECOMPILE, encodeCalls, encodeCreateAccount, encodeExecuteSigned, pqAccountSalt, pqDigest, predictPqAccount, relayerConfigured,
} from "../src/shared/xlayer-pq.js";
import { XLAYER_PQ_FACTORY_MAINNET } from "../src/shared/xlayer-net.js";
import { XLAYER_PQ_RELAYER_URL } from "../src/shared/xlayer-pq.js";

const WORDS = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

describe("X Layer ML-DSA-65 derivation", () => {
  it("is deterministic, separate from the Solana ML-DSA-44 key, and verifies", () => {
    const seed = mnemonicToSeed(WORDS);
    const a = xlayerMldsaFromSeed(seed, 0);
    const b = xlayerMldsaFromSeed(seed, 0);
    const other = xlayerMldsaFromSeed(seed, 1);
    expect(a.publicKey).toEqual(b.publicKey);
    expect(a.publicKey.length).toBe(MLDSA65_PK);
    expect(a.publicKey).not.toEqual(other.publicKey);
    const solana = mldsaFromSeed(seed, 0);
    expect(Buffer.from(a.publicKey).equals(Buffer.from(solana.publicKey))).toBe(false);
    const msg = new Uint8Array(32).fill(3);
    const sig = xlayerMldsaSignDeterministic(msg, a.secretKey);
    expect(sig.length).toBe(MLDSA65_SIG);
    expect(xlayerMldsaVerify(sig, msg, a.publicKey)).toBe(true);
    expect(xlayerMldsaVerify(sig, new Uint8Array(32).fill(4), a.publicKey)).toBe(false);
    const input = encodeMlDsaVerifyInput(a.publicKey, sig, msg);
    expect(input.length).toBe(1952 + 3309 + 32);
    a.secretKey.fill(0);
    b.secretKey.fill(0);
    other.secretKey.fill(0);
    solana.secretKey.fill(0);
  });
});

describe("post-quantum account encoding", () => {
  it("predicts a CREATE2 address and binds chain id, account, and nonce", () => {
    const seed = mnemonicToSeed(WORDS);
    const owner = addressFromPrivateKey(ethereumPrivateKey(seed, 0));
    const keys = xlayerMldsaFromSeed(seed, 0);
    const factory = "0x1111111111111111111111111111111111111111";
    const account = predictPqAccount(factory, keys.publicKey, owner, 0);
    expect(account).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(predictPqAccount(factory, keys.publicKey, owner, 0)).toBe(account);
    const salt = pqAccountSalt(owner, 0);
    expect(encodeCreateAccount(keys.publicKey, salt).startsWith("0x")).toBe(true);
    const calls = [{ target: "0x2222222222222222222222222222222222222222", value: 1n, data: "0x" }];
    const d1 = pqDigest(196, account, 0n, calls);
    const d2 = pqDigest(1952, account, 0n, calls);
    const d3 = pqDigest(196, account, 1n, calls);
    expect(Buffer.from(d1).equals(Buffer.from(d2))).toBe(false);
    expect(Buffer.from(d1).equals(Buffer.from(d3))).toBe(false);
    const sig = xlayerMldsaSignDeterministic(d1, keys.secretKey);
    const data = encodeExecuteSigned(calls, 0n, sig);
    expect(data.length).toBeGreaterThan(MLDSA65_SIG * 2);
    expect(encodeCalls(calls).length).toBeGreaterThan(32);
    keys.secretKey.fill(0);
  });

  it("pins the official ML-DSA precompile and leaves the relayer empty", () => {
    expect(ML_DSA_PRECOMPILE).toBe("0x786c617965720000000000000000000000000100");
    expect(XLAYER_PQ_RELAYER_URL).toBe("");
    expect(relayerConfigured()).toBe(false);
    expect(XLAYER_PQ_FACTORY_MAINNET).toBe("");
  });
});
