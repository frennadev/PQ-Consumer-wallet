//! Gate 7 / D10: return to a classical account in one transaction, with storage cleared.
use core::pedersen::pedersen;
use pq_hybrid::migratable::HybridMigratableAccount::ALREADY_REGISTERED;
use pq_hybrid::migratable::{
    IMigratableDispatcher, IMigratableDispatcherTrait, IMigratableSafeDispatcher,
    IMigratableSafeDispatcherTrait,
};
use pq_hybrid::utils::interface::{IHybridAccountDispatcher, IHybridAccountDispatcherTrait};
use pq_vault_contracts::mocks::OzLikeAccount::{IOzLikeDispatcher, IOzLikeDispatcherTrait};
use pq_vault_contracts::rollback::ClassicalRollback::{INVALID_CLASS, NO_ECDSA_KEY, ONLY_SELF};
use pq_vault_contracts::rollback::{
    ISRC6_ID, IClassicalRollbackDispatcher, IClassicalRollbackDispatcherTrait,
    IClassicalRollbackSafeDispatcher, IClassicalRollbackSafeDispatcherTrait,
};
use snforge_std::{get_class_hash, load, store};
use starknet::ContractAddress;
use crate::fixtures::{
    ECDSA_A, ECDSA_B, TX_HASH, falcon_a, falcon_b, reg_proof_a, reg_proof_b, tx_sig_a,
};
use crate::helpers::{
    as_self, as_tx, deploy_oz, end_self, first_two, hybrid_class, migrated_account, oz_class,
    rollback_class, shake_verifier,
};

fn falcon_slot(i: u32) -> felt252 {
    pedersen(selector!("falcon_public_key"), i.into())
}
fn slot(account: ContractAddress, address: felt252) -> felt252 {
    *load(account, address, 1).at(0)
}

/// The rollback multicall, as the account executes it.
fn rollback(account: ContractAddress) {
    as_self(account);
    IMigratableDispatcher { contract_address: account }.upgrade(rollback_class());
    IClassicalRollbackDispatcher { contract_address: account }.finish_rollback(oz_class());
    end_self(account);
}

#[test]
fn fixtures_are_valid_hybrid_signatures() {
    let account = migrated_account();
    as_tx(account, TX_HASH, tx_sig_a().span());
    let hybrid = IHybridAccountDispatcher { contract_address: account };
    assert(hybrid.__validate__(array![]) == starknet::VALIDATED, 'hybrid sig rejected');
    assert(hybrid.is_valid_signature(TX_HASH, first_two(tx_sig_a())) == 0, 'ecdsa-only accepted');
}

#[test]
fn rollback_installs_the_classical_class_and_clears_pq_storage() {
    let account = migrated_account();
    // The slot formula is right if it finds the registered key before the rollback.
    let key = falcon_a();
    let mut i: u32 = 0;
    while i != 29 {
        assert(slot(account, falcon_slot(i)) == *key.at(i), 'slot formula');
        i += 1;
    }
    assert(slot(account, selector!("falcon_public_key")) == 29, 'len before');

    rollback(account);

    assert(get_class_hash(account) == oz_class(), 'not the classical class');
    assert(slot(account, selector!("falcon_public_key")) == 0, 'falcon len not cleared');
    let mut i: u32 = 0;
    while i != 29 {
        assert(slot(account, falcon_slot(i)) == 0, 'falcon felt not cleared');
        i += 1;
    }
    assert(slot(account, selector!("ecdsa_public_key")) == 0, 'mirror not cleared');
    assert(slot(account, selector!("Migratable_verifier_class_hash")) == 0, 'verifier not cleared');

    // Classical now: same key, ECDSA-only signatures work, hybrid ones do not, SRC6 reported.
    let oz = IOzLikeDispatcher { contract_address: account };
    assert(oz.get_public_key() == ECDSA_A, 'ecdsa key changed');
    assert(oz.is_valid_signature(TX_HASH, first_two(tx_sig_a())) == starknet::VALIDATED, 'ecdsa rejected');
    assert(oz.is_valid_signature(TX_HASH, tx_sig_a()) == 0, 'hybrid accepted');
    assert(oz.supports_interface(ISRC6_ID), 'no SRC6');
}

#[test]
fn rollback_registers_src6_for_accounts_that_never_had_it() {
    // An account that started as Argent or Braavos has no OZ SRC5 entry.
    let account = deploy_oz(ECDSA_A, false);
    as_self(account);
    IOzLikeDispatcher { contract_address: account }.upgrade(hybrid_class());
    IMigratableDispatcher { contract_address: account }
        .migrate(ECDSA_A, falcon_a(), shake_verifier(), reg_proof_a());
    end_self(account);
    rollback(account);
    assert(IOzLikeDispatcher { contract_address: account }.supports_interface(ISRC6_ID), 'no SRC6');
}

#[test]
fn after_rollback_the_account_migrates_again_with_any_keys() {
    let account = migrated_account();
    rollback(account);
    as_self(account);
    IOzLikeDispatcher { contract_address: account }.upgrade(hybrid_class());
    let m = IMigratableDispatcher { contract_address: account };
    assert(!m.is_falcon_registered(), 'stale registration');
    m.migrate(ECDSA_B, falcon_b(), shake_verifier(), reg_proof_b());
    end_self(account);
    assert(m.get_ecdsa_public_key() == ECDSA_B, 'ecdsa');
    assert(m.get_falcon_public_key() == falcon_b(), 'falcon');
    assert(slot(account, selector!("ecdsa_public_key")) == ECDSA_B, 'mirror');
}

/// Why the helper exists: replacing the class directly leaves the old keys behind.
#[test]
#[feature("safe_dispatcher")]
fn naive_rollback_leaves_stale_keys() {
    let account = migrated_account();
    as_self(account);
    IMigratableDispatcher { contract_address: account }.upgrade(oz_class());
    IOzLikeDispatcher { contract_address: account }.upgrade(hybrid_class());
    let m = IMigratableSafeDispatcher { contract_address: account };
    assert(m.is_falcon_registered().unwrap(), 'expected stale registration');
    let err = m.migrate(ECDSA_B, falcon_b(), shake_verifier(), reg_proof_b()).unwrap_err();
    end_self(account);
    assert(*err.at(0) == ALREADY_REGISTERED, 'expected already registered');
}

#[test]
#[feature("safe_dispatcher")]
fn finish_rollback_is_self_only() {
    let account = migrated_account();
    as_self(account);
    IMigratableDispatcher { contract_address: account }.upgrade(rollback_class());
    end_self(account);
    let err = IClassicalRollbackSafeDispatcher { contract_address: account }
        .finish_rollback(oz_class())
        .unwrap_err();
    assert(*err.at(0) == ONLY_SELF, 'expected only self');
}

#[test]
#[feature("safe_dispatcher")]
fn finish_rollback_refuses_zero_class_and_missing_key() {
    let account = migrated_account();
    as_self(account);
    IMigratableDispatcher { contract_address: account }.upgrade(rollback_class());
    let r = IClassicalRollbackSafeDispatcher { contract_address: account };
    assert(*r.finish_rollback(0.try_into().unwrap()).unwrap_err().at(0) == INVALID_CLASS, 'zero class');
    store(account, selector!("Account_public_key"), array![0].span());
    assert(*r.finish_rollback(oz_class()).unwrap_err().at(0) == NO_ECDSA_KEY, 'no key');
    end_self(account);
    // Nothing was cleared by the failed attempts.
    assert(slot(account, selector!("falcon_public_key")) == 29, 'cleared on failure');
}

/// A transaction that installs the helper but never finishes leaves a plain ECDSA account on the
/// same key (what the owner asked for), never an open one; finishing later still works.
#[test]
#[feature("safe_dispatcher")]
fn unfinished_rollback_is_an_ecdsa_account_on_the_same_key() {
    let account = migrated_account();
    as_self(account);
    IMigratableDispatcher { contract_address: account }.upgrade(rollback_class());
    end_self(account);
    let acc = IHybridAccountDispatcher { contract_address: account };
    assert(acc.is_valid_signature(TX_HASH, first_two(tx_sig_a())) == starknet::VALIDATED, 'ecdsa');
    assert(acc.is_valid_signature(TX_HASH + 1, first_two(tx_sig_a())) == 0, 'other hash');
    assert(acc.is_valid_signature(TX_HASH, array![]) == 0, 'empty');
    assert(acc.is_valid_signature(TX_HASH, tx_sig_a()) == 0, 'long');
    as_tx(account, TX_HASH, array![1, 2].span());
    let safe = pq_hybrid::utils::interface::IHybridAccountSafeDispatcher { contract_address: account };
    assert(pq_hybrid::utils::interface::IHybridAccountSafeDispatcherTrait::__validate__(safe, array![]).is_err(), 'bad sig validated');
    as_self(account);
    IClassicalRollbackDispatcher { contract_address: account }.finish_rollback(oz_class());
    end_self(account);
    assert(get_class_hash(account) == oz_class(), 'not finished');
}
