//! HybridMigratableAccount V2: SNIP-9 V2 outside execution + v1→v2 upgrade path.
use pq_hybrid::migratable::{IMigratableDispatcher, IMigratableDispatcherTrait};
use pq_hybrid::utils::interface::{
    ISRC5_ID, ISRC6_ID, IHybridAccountDispatcher, IHybridAccountDispatcherTrait,
};
use pq_vault_contracts::migratable_v2::HybridMigratableAccountV2::{
    DUPLICATED_NONCE, INVALID_AFTER, INVALID_BEFORE, INVALID_CALLER, INVALID_SIGNATURE,
    NOT_REGISTERED, REENTRANT, SELF_CALL,
};
use pq_vault_contracts::migratable_v2::{IMigratableV2Dispatcher, IMigratableV2DispatcherTrait};
use pq_vault_contracts::mocks::OzLikeAccount::{IOzLikeDispatcher, IOzLikeDispatcherTrait};
use pq_vault_contracts::outside_execution::{
    ISRC9_V2_ID, ISRC9_V2Dispatcher, ISRC9_V2DispatcherTrait, ISRC9_V2SafeDispatcher,
    ISRC9_V2SafeDispatcherTrait, OutsideExecution,
};
use pq_vault_contracts::rollback::{
    IClassicalRollbackDispatcher, IClassicalRollbackDispatcherTrait,
};
use snforge_std::{
    ContractClassTrait, DeclareResultTrait, declare, get_class_hash, start_cheat_block_timestamp,
    start_cheat_caller_address, start_cheat_chain_id_global, stop_cheat_caller_address, store,
};
use starknet::account::Call;
use starknet::ContractAddress;
use crate::fixtures::{
    ECDSA_A, OE_ACCOUNT, OE_AFTER, OE_BEFORE, OE_CALLER, OE_NONCE, OE_NOW, OE_SELF_NONCE, OE_TARGET,
    OE_V2_CLASS, TX_HASH, falcon_a, oe_self_sig_a, oe_sig_a, reg_proof_a, tx_sig_a,
};
use crate::helpers::{
    as_self, as_tx, end_self, first_two, hybrid_v2_class, migrated_account, oz_class, rollback_class,
    shake_verifier, upgraded_to_v2,
};

fn felt_addr(v: felt252) -> ContractAddress {
    v.try_into().unwrap()
}

fn deploy_ping_at(address: ContractAddress) {
    let class = declare("ReentrantOutsideCaller").unwrap().contract_class();
    class.deploy_at(@array![], address).unwrap();
}

fn migrated_v2_at(address: ContractAddress) -> ContractAddress {
    let class = declare("OzLikeAccount").unwrap().contract_class();
    class.deploy_at(@array![ECDSA_A, true.into()], address).unwrap();
    as_self(address);
    IOzLikeDispatcher { contract_address: address }.upgrade(hybrid_v2_class());
    IMigratableV2Dispatcher { contract_address: address }
        .migrate(ECDSA_A, falcon_a(), shake_verifier(), reg_proof_a());
    end_self(address);
    address
}

fn oe_call() -> Call {
    Call { to: felt_addr(OE_TARGET), selector: selector!("ping"), calldata: array![].span() }
}

fn oe(caller: ContractAddress, nonce: felt252) -> OutsideExecution {
    OutsideExecution {
        caller,
        nonce,
        execute_after: OE_AFTER,
        execute_before: OE_BEFORE,
        calls: array![oe_call()].span(),
    }
}

fn prepare_oe_world() -> ContractAddress {
    start_cheat_chain_id_global('SN_SEPOLIA');
    deploy_ping_at(felt_addr(OE_TARGET));
    let account = migrated_v2_at(felt_addr(OE_ACCOUNT));
    start_cheat_block_timestamp(account, OE_NOW);
    account
}

#[test]
fn v2_reports_snip9_v2_interface() {
    let account = upgraded_to_v2(migrated_account());
    let hybrid = IHybridAccountDispatcher { contract_address: account };
    assert(hybrid.supports_interface(ISRC5_ID), 'no SRC5');
    assert(hybrid.supports_interface(ISRC6_ID), 'no SRC6');
    assert(hybrid.supports_interface(ISRC9_V2_ID), 'no SRC9 V2');
}

#[test]
fn upgrade_from_v1_keeps_keys_and_verifier() {
    let account = migrated_account();
    let before = IMigratableDispatcher { contract_address: account };
    let ecdsa = before.get_ecdsa_public_key();
    let falcon = before.get_falcon_public_key();
    let verifier = before.get_verifier_class_hash();
    upgraded_to_v2(account);
    assert(get_class_hash(account) == hybrid_v2_class(), 'not v2');
    let after = IMigratableV2Dispatcher { contract_address: account };
    assert(after.get_ecdsa_public_key() == ecdsa, 'ecdsa');
    assert(after.get_falcon_public_key() == falcon, 'falcon');
    assert(after.get_verifier_class_hash() == verifier, 'verifier');
    assert(after.is_falcon_registered(), 'registered');
}

#[test]
fn outside_execution_accepts_hybrid_signature() {
    let account = prepare_oe_world();
    start_cheat_caller_address(account, felt_addr(OE_CALLER));
    let src9 = ISRC9_V2Dispatcher { contract_address: account };
    assert(src9.is_valid_outside_execution_nonce(OE_NONCE), 'nonce free');
    let results = src9
        .execute_from_outside_v2(oe(felt_addr(OE_CALLER), OE_NONCE), oe_sig_a().span());
    stop_cheat_caller_address(account);
    assert(results.len() == 1, 'one result');
    assert(*results.at(0).at(0) == 1, 'ping');
    assert(!src9.is_valid_outside_execution_nonce(OE_NONCE), 'nonce used');
}

#[test]
#[feature("safe_dispatcher")]
fn outside_execution_rejects_replay() {
    let account = prepare_oe_world();
    start_cheat_caller_address(account, felt_addr(OE_CALLER));
    let src9 = ISRC9_V2SafeDispatcher { contract_address: account };
    let execution = oe(felt_addr(OE_CALLER), OE_NONCE);
    src9.execute_from_outside_v2(execution, oe_sig_a().span()).unwrap();
    let err = src9.execute_from_outside_v2(execution, oe_sig_a().span()).unwrap_err();
    stop_cheat_caller_address(account);
    assert(*err.at(0) == DUPLICATED_NONCE, 'expected replay');
}

#[test]
#[feature("safe_dispatcher")]
fn outside_execution_rejects_wrong_caller() {
    let account = prepare_oe_world();
    start_cheat_caller_address(account, felt_addr(0xdead));
    let err = ISRC9_V2SafeDispatcher { contract_address: account }
        .execute_from_outside_v2(oe(felt_addr(OE_CALLER), OE_NONCE), oe_sig_a().span())
        .unwrap_err();
    stop_cheat_caller_address(account);
    assert(*err.at(0) == INVALID_CALLER, 'expected caller');
}

#[test]
#[feature("safe_dispatcher")]
fn outside_execution_rejects_expired_and_early_window() {
    let account = prepare_oe_world();
    start_cheat_caller_address(account, felt_addr(OE_CALLER));
    let src9 = ISRC9_V2SafeDispatcher { contract_address: account };
    let execution = oe(felt_addr(OE_CALLER), OE_NONCE);

    start_cheat_block_timestamp(account, OE_AFTER);
    let early = src9.execute_from_outside_v2(execution, oe_sig_a().span()).unwrap_err();
    assert(*early.at(0) == INVALID_AFTER, 'expected early');

    start_cheat_block_timestamp(account, OE_BEFORE);
    let late = src9.execute_from_outside_v2(execution, oe_sig_a().span()).unwrap_err();
    assert(*late.at(0) == INVALID_BEFORE, 'expected late');
    stop_cheat_caller_address(account);
}

#[test]
#[feature("safe_dispatcher")]
fn outside_execution_rejects_ecdsa_only_and_bad_signature() {
    let account = prepare_oe_world();
    start_cheat_caller_address(account, felt_addr(OE_CALLER));
    let src9 = ISRC9_V2SafeDispatcher { contract_address: account };
    let execution = oe(felt_addr(OE_CALLER), OE_NONCE);
    let ecdsa_only = first_two(oe_sig_a());
    assert(
        *src9.execute_from_outside_v2(execution, ecdsa_only.span()).unwrap_err().at(0)
            == INVALID_SIGNATURE,
        'ecdsa-only',
    );
    let bad = oe_sig_a();
    let mut tweaked = array![*bad.at(0) + 1];
    let mut i = 1;
    while i != bad.len() {
        tweaked.append(*bad.at(i));
        i += 1;
    }
    assert(
        *src9.execute_from_outside_v2(execution, tweaked.span()).unwrap_err().at(0)
            == INVALID_SIGNATURE,
        'bad sig',
    );
    stop_cheat_caller_address(account);
}

#[test]
#[feature("safe_dispatcher")]
fn outside_execution_refuses_self_call() {
    let account = prepare_oe_world();
    start_cheat_caller_address(account, felt_addr(OE_CALLER));
    let self_call = OutsideExecution {
        caller: felt_addr(OE_CALLER),
        nonce: OE_SELF_NONCE,
        execute_after: OE_AFTER,
        execute_before: OE_BEFORE,
        calls: array![
            Call {
                to: account,
                selector: selector!("upgrade"),
                calldata: array![OE_V2_CLASS].span(),
            },
        ]
            .span(),
    };
    let err = ISRC9_V2SafeDispatcher { contract_address: account }
        .execute_from_outside_v2(self_call, oe_self_sig_a().span())
        .unwrap_err();
    stop_cheat_caller_address(account);
    assert(*err.at(0) == SELF_CALL, 'expected self call');
}

/// Rotation self-calls are allowlisted: they must not hit SELF_CALL (bad signature instead).
#[test]
#[feature("safe_dispatcher")]
fn outside_execution_allows_rotation_self_call_past_guard() {
    let account = prepare_oe_world();
    start_cheat_caller_address(account, felt_addr(OE_CALLER));
    let rotate = OutsideExecution {
        caller: felt_addr(OE_CALLER),
        nonce: OE_SELF_NONCE,
        execute_after: OE_AFTER,
        execute_before: OE_BEFORE,
        calls: array![
            Call {
                to: account,
                selector: selector!("rotate_falcon_public_key"),
                calldata: array![].span(),
            },
        ]
            .span(),
    };
    // Reuse the upgrade-shaped fixture signature: wrong for this message, so INVALID_SIGNATURE —
    // proving we passed the self-call guard.
    let err = ISRC9_V2SafeDispatcher { contract_address: account }
        .execute_from_outside_v2(rotate, oe_self_sig_a().span())
        .unwrap_err();
    stop_cheat_caller_address(account);
    assert(*err.at(0) == INVALID_SIGNATURE, 'expected bad sig not self');
}

#[test]
#[feature("safe_dispatcher")]
fn outside_execution_refuses_bootstrap() {
    start_cheat_chain_id_global('SN_SEPOLIA');
    let class = declare("OzLikeAccount").unwrap().contract_class();
    let address = felt_addr(OE_ACCOUNT);
    class.deploy_at(@array![ECDSA_A, true.into()], address).unwrap();
    as_self(address);
    IOzLikeDispatcher { contract_address: address }.upgrade(hybrid_v2_class());
    end_self(address);
    start_cheat_block_timestamp(address, OE_NOW);
    start_cheat_caller_address(address, felt_addr(OE_CALLER));
    deploy_ping_at(felt_addr(OE_TARGET));
    let err = ISRC9_V2SafeDispatcher { contract_address: address }
        .execute_from_outside_v2(oe(felt_addr(OE_CALLER), OE_NONCE), oe_sig_a().span())
        .unwrap_err();
    stop_cheat_caller_address(address);
    assert(*err.at(0) == NOT_REGISTERED, 'bootstrap');
}

#[test]
#[feature("safe_dispatcher")]
fn outside_execution_reentrancy_guard() {
    let account = prepare_oe_world();
    store(account, selector!("SRC9_reentrancy_guard"), array![true.into()].span());
    start_cheat_caller_address(account, felt_addr(OE_CALLER));
    let err = ISRC9_V2SafeDispatcher { contract_address: account }
        .execute_from_outside_v2(oe(felt_addr(OE_CALLER), OE_NONCE), oe_sig_a().span())
        .unwrap_err();
    stop_cheat_caller_address(account);
    assert(*err.at(0) == REENTRANT, 'expected reentrant');
}

#[test]
fn rollback_still_works_from_v2() {
    let account = upgraded_to_v2(migrated_account());
    as_self(account);
    IMigratableV2Dispatcher { contract_address: account }.upgrade(rollback_class());
    IClassicalRollbackDispatcher { contract_address: account }.finish_rollback(oz_class());
    end_self(account);
    assert(get_class_hash(account) == oz_class(), 'not classical');
    assert(IOzLikeDispatcher { contract_address: account }.get_public_key() == ECDSA_A, 'key');
}

#[test]
fn v2_still_validates_hybrid_txs() {
    let account = upgraded_to_v2(migrated_account());
    as_tx(account, TX_HASH, tx_sig_a().span());
    let hybrid = IHybridAccountDispatcher { contract_address: account };
    assert(hybrid.__validate__(array![]) == starknet::VALIDATED, 'hybrid sig');
    assert(hybrid.is_valid_signature(TX_HASH, first_two(tx_sig_a())) == 0, 'ecdsa');
}
