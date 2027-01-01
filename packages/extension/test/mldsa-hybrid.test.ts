import { describe, expect, it } from "vitest";
import { mldsaHybridCreateAllowed } from "../src/shared/solana-net.js";
import {
  ML_OFF_PREPARED, ML_OFF_PREPARED_READY, ML_OFF_RENT_PAYER, MLDSA_EXPAND_STEPS, MLDSA_PK_LEN, MLDSA_PREPARED_LEN,
  MLDSA_SIG_LEN, SCHEME_MLDSA, VAULT_LEN, VAULT_LEN_MLDSA, VAULT_LEN_MLDSA_COMPACT, VAULT_RENT, VAULT_RENT_MLDSA,
  mldsaPreparedReady, readNonce, readRentPayer, rentExempt, schemeOfVault, stageInstruction,
} from "../src/shared/solana-vault.js";
import { DEFAULT_SETTINGS } from "../src/shared/types.js";

describe("ML-DSA hybrid vault clients", () => {
  it("keeps the extra-strong setting off and refuses create unless the flag and Devnet are both set", () => {
    expect(DEFAULT_SETTINGS.mldsaHybridVaults).toBe(false);
    expect(mldsaHybridCreateAllowed(false, "devnet")).toBe(false);
    expect(mldsaHybridCreateAllowed(true, "mainnet-beta")).toBe(false);
    expect(mldsaHybridCreateAllowed(true, "edgenet")).toBe(false);
    expect(mldsaHybridCreateAllowed(true, "vector")).toBe(false);
    expect(mldsaHybridCreateAllowed(true, "devnet")).toBe(true);
  });

  it("matches the prepared ML-DSA vault layout and rent", () => {
    expect(VAULT_LEN_MLDSA_COMPACT).toBe(4164);
    expect(ML_OFF_PREPARED_READY).toBe(4164);
    expect(ML_OFF_PREPARED).toBe(4168);
    expect(MLDSA_PREPARED_LEN).toBe(20544);
    expect(VAULT_LEN_MLDSA).toBe(24712);
    expect(MLDSA_EXPAND_STEPS).toBe(3);
    expect(MLDSA_PK_LEN).toBe(1312);
    expect(MLDSA_SIG_LEN).toBe(2420);
    expect(ML_OFF_RENT_PAYER).toBe(4132);
    expect(VAULT_RENT_MLDSA).toBe(rentExempt(24712));
    expect(VAULT_RENT_MLDSA).toBe((128 + 24712) * 6960);
    expect(VAULT_RENT).toBe(rentExempt(VAULT_LEN));
  });

  it("reads nonce and rent payer from an ML-DSA vault account", () => {
    const data = new Uint8Array(VAULT_LEN_MLDSA);
    data[0] = 0x41;
    data[9] = SCHEME_MLDSA;
    new DataView(data.buffer).setBigUint64(12, 7n, true);
    data[ML_OFF_RENT_PAYER] = 11;
    data[ML_OFF_PREPARED_READY] = 1;
    expect(schemeOfVault(data)).toBe("mldsa");
    expect(mldsaPreparedReady(data)).toBe(true);
    expect(readNonce(data)).toBe(7n);
    expect(readRentPayer(data)[0]).toBe(11);
    expect(schemeOfVault(new Uint8Array(VAULT_LEN))).toBe("falcon");
    expect(mldsaPreparedReady(new Uint8Array(VAULT_LEN_MLDSA_COMPACT))).toBe(false);
  });

  it("stages either a Falcon wire key or an ML-DSA public key", () => {
    const ed = new Uint8Array(32);
    const sig = new Uint8Array(64);
    expect(stageInstruction(ed, new Uint8Array(897), sig).length).toBe(1 + 32 + 897 + 64);
    expect(stageInstruction(ed, new Uint8Array(1312), sig).length).toBe(1 + 32 + 1312 + 64);
  });
});
