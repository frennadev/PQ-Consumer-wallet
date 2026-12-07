//! Gate 11: fuzz tests on the key, verifier and class paths, against the pinned upstream classes.
//! Each run checks that the call is refused AND that nothing changed. Falcon checks are slow in
//! the VM, so runs are set per test (`[tool.snforge] fuzzer_runs` is the default).
use pq_hybrid::migratable::HybridMigratableAccount::ONLY_SELF;
use pq_hybrid::migratable::{
    IMigratableDispatcher, IMigratableDispatcherTrait, IMigratableSafeDispatcher,
    IMigratableSafeDispatcherTrait,
};
use pq_hybrid::utils::interface::{IHybridAccountSafeDispatcher, IHybridAccountSafeDispatcherTrait};
use pq_vault_contracts::rollback::{IClassicalRollbackSafeDispatcher, IClassicalRollbackSafeDispatcherTrait};
use snforge_std::{start_cheat_caller_address, stop_cheat_caller_address};
use starknet::account::Call;
use starknet::{ClassHash, ContractAddress};
use crate::fixtures::{
    ECDSA_A, TX_HASH, falcon_a, falcon_b, reg_proof_a, rot_proof_a_falcon_b, tx_sig_a,
};
use crate::helpers::{
    as_self, as_tx, bootstrap_account, class, end_self, first_two, migrated_account, noise,
    shake_verifier, tweak,
};

fn refused(r: Result<felt252, Array<felt252>>) -> bool {
    match r {
        Ok(v) => v != starknet::VALIDATED,
        Err(_) => true,
    }
}

fn assert_unregistered(account: ContractAddress) {
    let m = IMigratableDispatcher { contract_address: account };
    assert(!m.is_falcon_registered(), 'registered');
    assert(m.get_falcon_public_key().len() == 0, 'key written');
}

fn assert_keys_a(account: ContractAddress) {
    let m = IMigratableDispatcher { contract_address: account };
    assert(m.get_ecdsa_public_key() == ECDSA_A, 'ecdsa changed');
    assert(m.get_falcon_public_key() == falcon_a(), 'falcon changed');
    assert(m.get_verifier_class_hash() == shake_verifier(), 'verifier changed');
}

// ---------------------------------------------------------------- migration (registration)

#[test]
#[fuzzer(runs: 24)]
#[feature("safe_dispatcher")]
fn migrate_refuses_a_tampered_falcon_key(pos: u32, delta: felt252) {
    if delta == 0 {
        return;
    }
    let account = bootstrap_account();
    as_self(account);
    let r = IMigratableSafeDispatcher { contract_address: account }
        .migrate(ECDSA_A, tweak(falcon_a(), pos, delta), shake_verifier(), reg_proof_a());
    end_self(account);
    assert(r.is_err(), 'tampered key accepted');
    assert_unregistered(account);
}

#[test]
#[fuzzer(runs: 24)]
#[feature("safe_dispatcher")]
fn migrate_refuses_a_tampered_proof(pos: u32, delta: felt252) {
    if delta == 0 {
        return;
    }
    let account = bootstrap_account();
    as_self(account);
    let r = IMigratableSafeDispatcher { contract_address: account }
        .migrate(ECDSA_A, falcon_a(), shake_verifier(), tweak(reg_proof_a(), pos, delta));
    end_self(account);
    assert(r.is_err(), 'tampered proof accepted');
    assert_unregistered(account);
}

#[test]
#[fuzzer(runs: 16)]
#[feature("safe_dispatcher")]
fn migrate_refuses_another_ecdsa_key(key: felt252) {
    if key == ECDSA_A {
        return;
    }
    let account = bootstrap_account();
    as_self(account);
    let r = IMigratableSafeDispatcher { contract_address: account }
        .migrate(key, falcon_a(), shake_verifier(), reg_proof_a());
    end_self(account);
    assert(r.is_err(), 'other ecdsa key accepted');
    assert_unregistered(account);
}

#[test]
#[fuzzer(runs: 40)]
#[feature("safe_dispatcher")]
fn migrate_refuses_wrong_length_keys_and_proofs(key_len: u8, proof_len: u8, seed: felt252) {
    let (kl, pl): (u32, u32) = ((key_len % 64).into(), (proof_len % 128).into());
    if kl == 29 && pl == 62 {
        return;
    }
    let account = bootstrap_account();
    as_self(account);
    let key = if kl == 29 { falcon_a() } else { noise(seed, kl) };
    let proof = if pl == 62 { reg_proof_a() } else { noise(seed + 1, pl) };
    let r = IMigratableSafeDispatcher { contract_address: account }
        .migrate(ECDSA_A, key, shake_verifier(), proof);
    end_self(account);
    assert(r.is_err(), 'malformed migrate accepted');
    assert_unregistered(account);
}

// An UNDECLARED class hash as verifier makes the library call fail, which fails the whole
// transaction. snforge cannot catch that, so the devnet e2e checks it on a real sequencer
// (packages/kit/test/devnet.e2e.test.ts, "undeclared verifier").

/// Declared classes that are not SHAKE verifiers: a Poseidon verifier, an ECDSA-only account,
/// the rollback helper. Each must be refused with nothing written.
fn wrong_verifiers() -> Array<ClassHash> {
    array![class("HybridPoseidonAccount"), class("OzLikeAccount"), class("ClassicalRollback")]
}

#[test]
#[feature("safe_dispatcher")]
fn migrate_refuses_classes_that_are_not_shake_verifiers() {
    for v in wrong_verifiers() {
        let account = bootstrap_account();
        as_self(account);
        let r = IMigratableSafeDispatcher { contract_address: account }
            .migrate(ECDSA_A, falcon_a(), v, reg_proof_a());
        end_self(account);
        assert(r.is_err(), 'wrong verifier accepted');
        assert_unregistered(account);
    }
}

// ---------------------------------------------------------------- transaction validation

#[test]
#[fuzzer(runs: 24)]
#[feature("safe_dispatcher")]
fn validate_refuses_a_tampered_signature(pos: u32, delta: felt252) {
    if delta == 0 {
        return;
    }
    let account = migrated_account();
    as_tx(account, TX_HASH, tweak(tx_sig_a(), pos, delta).span());
    let r = IHybridAccountSafeDispatcher { contract_address: account }.__validate__(array![]);
    assert(refused(r), 'tampered signature validated');
}

#[test]
#[fuzzer(runs: 24)]
#[feature("safe_dispatcher")]
fn validate_refuses_the_signature_for_another_hash(hash: felt252) {
    if hash == TX_HASH {
        return;
    }
    let account = migrated_account();
    as_tx(account, hash, tx_sig_a().span());
    let r = IHybridAccountSafeDispatcher { contract_address: account }.__validate__(array![]);
    assert(refused(r), 'signature replayed');
}

#[test]
#[fuzzer(runs: 40)]
#[feature("safe_dispatcher")]
fn validate_and_is_valid_signature_refuse_random_signatures(seed: felt252, len: u8) {
    let account = migrated_account();
    let sig = noise(seed, (len % 128).into());
    let acc = IHybridAccountSafeDispatcher { contract_address: account };
    assert(refused(acc.is_valid_signature(TX_HASH, sig.clone())), 'random sig valid');
    as_tx(account, TX_HASH, sig.span());
    assert(refused(acc.__validate__(array![])), 'random sig validated');
}

/// The quantum attacker's position: a valid ECDSA signature, anything for the Falcon part.
#[test]
#[fuzzer(runs: 24)]
#[feature("safe_dispatcher")]
fn a_valid_ecdsa_signature_with_a_random_falcon_part_is_refused(seed: felt252, len: u8) {
    let account = migrated_account();
    let mut sig = first_two(tx_sig_a());
    for x in noise(seed, (len % 70).into()) {
        sig.append(x);
    }
    let acc = IHybridAccountSafeDispatcher { contract_address: account };
    assert(refused(acc.is_valid_signature(TX_HASH, sig.clone())), 'ecdsa + noise valid');
    as_tx(account, TX_HASH, sig.span());
    assert(refused(acc.__validate__(array![])), 'ecdsa + noise validated');
}

// ---------------------------------------------------------------- bootstrap fallback

/// Before registration only ONE call is allowed with ECDSA alone: `migrate` on the account itself.
#[test]
#[fuzzer(runs: 60)]
#[feature("safe_dispatcher")]
fn bootstrap_accepts_nothing_but_a_single_self_migrate(to: felt252, selector: felt252, extra: bool) {
    let account = bootstrap_account();
    let to: ContractAddress = match to.try_into() {
        Some(a) => a,
        None => { return; },
    };
    let mut calls = array![Call { to, selector, calldata: array![].span() }];
    if extra {
        // a legitimate migrate plus anything else is refused too
        calls = array![
            Call { to: account, selector: selector!("migrate"), calldata: array![].span() },
            Call { to, selector, calldata: array![].span() },
        ];
    } else if to == account && selector == selector!("migrate") {
        return;
    }
    as_tx(account, TX_HASH, first_two(tx_sig_a()).span());
    let r = IHybridAccountSafeDispatcher { contract_address: account }.__validate__(calls);
    assert(refused(r), 'bootstrap accepted other calls');
}

// ---------------------------------------------------------------- rotation

#[test]
#[fuzzer(runs: 20)]
#[feature("safe_dispatcher")]
fn rotation_refuses_a_tampered_proof_or_key(pos: u32, delta: felt252, tamper_key: bool) {
    if delta == 0 {
        return;
    }
    let account = migrated_account();
    let (key, proof) = if tamper_key {
        (tweak(falcon_b(), pos, delta), rot_proof_a_falcon_b())
    } else {
        (falcon_b(), tweak(rot_proof_a_falcon_b(), pos, delta))
    };
    as_self(account);
    let r = IMigratableSafeDispatcher { contract_address: account }.rotate_falcon_public_key(key, proof);
    end_self(account);
    assert(r.is_err(), 'tampered rotation accepted');
    assert_keys_a(account);
}

#[test]
#[fuzzer(runs: 16)]
#[feature("safe_dispatcher")]
fn ecdsa_rotation_refuses_keys_without_a_proof(key: felt252, seed: felt252) {
    let account = migrated_account();
    as_self(account);
    let r = IMigratableSafeDispatcher { contract_address: account }
        .rotate_ecdsa_public_key(key, noise(seed, 62));
    end_self(account);
    assert(r.is_err(), 'ecdsa rotation accepted');
    assert_keys_a(account);
}

#[test]
fn rotation_with_the_kit_proof_still_works() {
    let account = migrated_account();
    as_self(account);
    IMigratableDispatcher { contract_address: account }
        .rotate_falcon_public_key(falcon_b(), rot_proof_a_falcon_b());
    end_self(account);
    assert(IMigratableDispatcher { contract_address: account }.get_falcon_public_key() == falcon_b(), 'not rotated');
}

// ---------------------------------------------------------------- verifier switch

#[test]
#[feature("safe_dispatcher")]
fn verifier_switch_refuses_classes_that_are_not_shake_verifiers() {
    for v in wrong_verifiers() {
        let account = migrated_account();
        as_tx(account, TX_HASH, tx_sig_a().span());
        as_self(account);
        let r = IMigratableSafeDispatcher { contract_address: account }.set_verifier_class_hash(v);
        end_self(account);
        assert(r.is_err(), 'wrong verifier installed');
        assert_keys_a(account);
    }
}

// ---------------------------------------------------------------- self-only entry points

#[test]
#[fuzzer(runs: 100)]
#[feature("safe_dispatcher")]
fn key_and_class_entry_points_are_self_only(caller: felt252) {
    let account = migrated_account();
    let caller: ContractAddress = match caller.try_into() {
        Some(a) => a,
        None => { return; },
    };
    if caller == account {
        return;
    }
    start_cheat_caller_address(account, caller);
    let m = IMigratableSafeDispatcher { contract_address: account };
    let only_self = |r: Result<(), Array<felt252>>| -> bool {
        match r {
            Ok(_) => false,
            Err(e) => *e.at(0) == ONLY_SELF,
        }
    };
    assert(only_self(m.migrate(ECDSA_A, falcon_a(), shake_verifier(), reg_proof_a())), 'migrate');
    assert(only_self(m.rotate_falcon_public_key(falcon_b(), rot_proof_a_falcon_b())), 'rotate falcon');
    assert(only_self(m.rotate_ecdsa_public_key(ECDSA_A, reg_proof_a())), 'rotate ecdsa');
    assert(only_self(m.set_verifier_class_hash(shake_verifier())), 'set verifier');
    assert(only_self(m.upgrade(class("ClassicalRollback"))), 'upgrade');
    stop_cheat_caller_address(account);
    assert_keys_a(account);

    // And the rollback helper's entry point, once installed.
    as_self(account);
    IMigratableDispatcher { contract_address: account }.upgrade(class("ClassicalRollback"));
    end_self(account);
    start_cheat_caller_address(account, caller);
    let r = IClassicalRollbackSafeDispatcher { contract_address: account }
        .finish_rollback(class("OzLikeAccount"));
    stop_cheat_caller_address(account);
    assert(r.is_err(), 'finish_rollback not self-only');
}
