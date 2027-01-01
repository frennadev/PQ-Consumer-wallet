use pq_hybrid::migratable::{IMigratableDispatcher, IMigratableDispatcherTrait};
use pq_vault_contracts::mocks::OzLikeAccount::{IOzLikeDispatcher, IOzLikeDispatcherTrait};
use snforge_std::{
    ContractClassTrait, DeclareResultTrait, declare, start_cheat_caller_address,
    start_cheat_signature, start_cheat_transaction_hash, stop_cheat_caller_address,
};
use starknet::{ClassHash, ContractAddress};
use crate::fixtures::{ECDSA_A, falcon_a, reg_proof_a};

pub fn class(name: ByteArray) -> ClassHash {
    *declare(name).unwrap().contract_class().class_hash
}
pub fn hybrid_class() -> ClassHash {
    class("HybridMigratableAccount")
}
pub fn shake_verifier() -> ClassHash {
    class("HybridShakeAccount")
}
pub fn oz_class() -> ClassHash {
    class("OzLikeAccount")
}
pub fn rollback_class() -> ClassHash {
    class("ClassicalRollback")
}
pub fn hybrid_v2_class() -> ClassHash {
    class("HybridMigratableAccountV2")
}

/// A classical OZ-like account holding ECDSA_A.
pub fn deploy_oz(public_key: felt252, register_src6: bool) -> ContractAddress {
    let (address, _) = declare("OzLikeAccount")
        .unwrap()
        .contract_class()
        .deploy(@array![public_key, register_src6.into()])
        .unwrap();
    address
}

pub fn as_self(account: ContractAddress) {
    start_cheat_caller_address(account, account);
}
pub fn end_self(account: ContractAddress) {
    stop_cheat_caller_address(account);
}
pub fn as_tx(account: ContractAddress, hash: felt252, signature: Span<felt252>) {
    start_cheat_transaction_hash(account, hash);
    start_cheat_signature(account, signature);
}

/// Class replaced, keys not registered (the bootstrap state).
pub fn bootstrap_account() -> ContractAddress {
    let account = deploy_oz(ECDSA_A, true);
    as_self(account);
    IOzLikeDispatcher { contract_address: account }.upgrade(hybrid_class());
    end_self(account);
    account
}

/// A migrated hybrid account holding (ECDSA_A, falcon_a) on the SHAKE baseline verifier.
pub fn migrated_account() -> ContractAddress {
    let account = deploy_oz(ECDSA_A, true);
    as_self(account);
    IOzLikeDispatcher { contract_address: account }.upgrade(hybrid_class());
    IMigratableDispatcher { contract_address: account }
        .migrate(ECDSA_A, falcon_a(), shake_verifier(), reg_proof_a());
    end_self(account);
    account
}

/// V1 hybrid upgraded in place to V2 (keys and verifier unchanged).
pub fn upgraded_to_v2(account: ContractAddress) -> ContractAddress {
    as_self(account);
    IMigratableDispatcher { contract_address: account }.upgrade(hybrid_v2_class());
    end_self(account);
    account
}

/// `arr` with `delta` added to the entry at `pos % len`.
pub fn tweak(arr: Array<felt252>, pos: u32, delta: felt252) -> Array<felt252> {
    let at = pos % arr.len();
    let mut out = array![];
    let mut i = 0;
    for x in arr {
        out.append(if i == at {
            x + delta
        } else {
            x
        });
        i += 1;
    }
    out
}

/// `len` pseudo-random felts from `seed`.
pub fn noise(seed: felt252, len: u32) -> Array<felt252> {
    let mut out = array![];
    let mut i: u32 = 0;
    while i != len {
        out.append(core::poseidon::poseidon_hash_span(array![seed, i.into()].span()));
        i += 1;
    }
    out
}

pub fn first_two(arr: Array<felt252>) -> Array<felt252> {
    array![*arr.at(0), *arr.at(1)]
}
