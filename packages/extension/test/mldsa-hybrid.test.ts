import { describe, expect, it } from "vitest";
import { mldsaCreateAllowed, mldsaHybridCreateAllowed, mldsaPureCreateAllowed } from "../src/shared/solana-net.js";
import {
  ML_OFF_BACKUP_PREPARED, ML_OFF_BACKUP_PREPARED_READY, ML_OFF_PREPARED, ML_OFF_PREPARED_READY, ML_OFF_RENT_PAYER,
  MLDSA_EXPAND_STEPS, MLDSA_ID_DOMAIN, MLDSA_PK_LEN, MLDSA_PREPARED_LEN, MLDSA_SIG_LEN, SCHEME_MLDSA, VAULT_LEN,
  VAULT_LEN_MLDSA, VAULT_LEN_MLDSA_COMPACT, VAULT_LEN_MLDSA_FULL, VAULT_RENT, VAULT_RENT_MLDSA, VAULT_RENT_MLDSA_FULL,
  initMldsaInstruction, mldsaPendingHash, mldsaPreparedReady, mldsaVaultId, readNonce, readRentPayer, rentExempt,
  schemeOfVault, spendHeaderLen, spendInstruction, stageInstruction, stageMldsaInstruction,
} from "../src/shared/solana-vault.js";
import { DEFAULT_SETTINGS } from "../src/shared/types.js";

describe("pure ML-DSA vault clients", () => {
  it("creates pure ML-DSA by default on Devnet with no opt-in flag", () => {
    expect(DEFAULT_SETTINGS.mldsaHybridVaults).toBe(false);
    expect(mldsaCreateAllowed(false, "devnet")).toBe(true);
    expect(mldsaCreateAllowed(true, "devnet")).toBe(true);
    expect(mldsaCreateAllowed(false, "mainnet-beta")).toBe(false);
    expect(mldsaCreateAllowed(true, "mainnet-beta")).toBe(false);
    expect(mldsaCreateAllowed(true, "edgenet")).toBe(false);
    expect(mldsaCreateAllowed(true, "vector")).toBe(false);
    expect(mldsaHybridCreateAllowed(false, "devnet")).toBe(true);
    expect(mldsaPureCreateAllowed(false, "devnet")).toBe(true);
  });

  it("matches the prepared ML-DSA vault layout and rent", () => {
    expect(VAULT_LEN_MLDSA_COMPACT).toBe(4164);
    expect(ML_OFF_PREPARED_READY).toBe(4164);
    expect(ML_OFF_PREPARED).toBe(4168);
    expect(MLDSA_PREPARED_LEN).toBe(20544);
    expect(VAULT_LEN_MLDSA).toBe(24712);
    expect(ML_OFF_BACKUP_PREPARED_READY).toBe(24712);
    expect(ML_OFF_BACKUP_PREPARED).toBe(24716);
    expect(VAULT_LEN_MLDSA_FULL).toBe(45260);
    expect(MLDSA_EXPAND_STEPS).toBe(3);
    expect(MLDSA_PK_LEN).toBe(1312);
    expect(MLDSA_SIG_LEN).toBe(2420);
    expect(ML_OFF_RENT_PAYER).toBe(4132);
    expect(VAULT_RENT_MLDSA).toBe(rentExempt(24712));
    expect(VAULT_RENT_MLDSA).toBe((128 + 24712) * 6960);
    expect(VAULT_RENT_MLDSA_FULL).toBe(rentExempt(45260));
    expect(VAULT_RENT_MLDSA_FULL).toBe((128 + 45260) * 6960);
    expect(VAULT_RENT).toBe(rentExempt(VAULT_LEN));
    expect(MLDSA_ID_DOMAIN).toBe("aetherbase-vault-mldsa-id-v1");
    // Create funds FULL rent so arming a backup key can grow without a later top-up.
    expect(VAULT_RENT_MLDSA_FULL).toBeGreaterThan(VAULT_RENT_MLDSA);
  });

  it("derives a vault id from the ML-DSA public key and packs pure init/spend/stage", () => {
    const pk = new Uint8Array(MLDSA_PK_LEN);
    pk[0] = 7;
    const id = mldsaVaultId(pk);
    expect(id.length).toBe(32);
    expect(mldsaPendingHash(pk).length).toBe(32);
    expect(initMldsaInstruction(pk, 0n, 1n).length).toBe(1 + MLDSA_PK_LEN + 8 + 8);
    expect(spendHeaderLen("mldsa")).toBe(1 + 8 + 8 + MLDSA_SIG_LEN);
    expect(spendHeaderLen("falcon")).toBe(1 + 8 + 8 + 64 + 666);
    const sig = new Uint8Array(MLDSA_SIG_LEN);
    const spend = spendInstruction(1, 0n, 10n, Uint8Array.of(0), { scheme: "mldsa", pqSig: sig });
    expect(spend.length).toBe(spendHeaderLen("mldsa") + 1);
    expect(spend[0]).toBe(1);
    expect(stageMldsaInstruction(pk, sig).length).toBe(1 + MLDSA_PK_LEN + MLDSA_SIG_LEN);
  });

  it("reads nonce and rent payer from an ML-DSA vault account", () => {
    const data = new Uint8Array(VAULT_LEN_MLDSA);
    data[0] = 0x41;
    data[9] = SCHEME_MLDSA;
    new DataView(data.buffer).setBigUint64(12, 7n, true);
    data[ML_OFF_RENT_PAYER] = 11;
    data[ML_OFF_PREPARED_READY] = 1;
    expect(schemeOfVault(data)).toBe("mldsa");
    const sized = data.slice();
    sized[9] = 0;
    expect(schemeOfVault(sized)).toBe("mldsa");
    expect(mldsaPreparedReady(data)).toBe(true);
    expect(readNonce(data)).toBe(7n);
    expect(readRentPayer(data)[0]).toBe(11);
    expect(schemeOfVault(new Uint8Array(VAULT_LEN))).toBe("falcon");
    expect(mldsaPreparedReady(new Uint8Array(VAULT_LEN_MLDSA_COMPACT))).toBe(false);
  });

  it("stages a legacy Falcon wire key only through the Falcon stage helper", () => {
    const ed = new Uint8Array(32);
    const sig = new Uint8Array(64);
    expect(stageInstruction(ed, new Uint8Array(897), sig).length).toBe(1 + 32 + 897 + 64);
    expect(() => stageInstruction(ed, new Uint8Array(1312), sig)).toThrow(/bad stage/);
  });
});
