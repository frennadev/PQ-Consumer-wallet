//! HybridMigratableAccount V2 = HybridMigratableAccount + SNIP-9 V2 outside execution.
//!
//! Same storage names as v1 (`Account_public_key`, `ecdsa_public_key`, `falcon_public_key`,
//! `Migratable_verifier_class_hash`) so an in-place `upgrade(v2)` keeps keys and verifier.
//! Additive storage: outside-execution nonces and a reentrancy guard.
//!
//! Outside execution (SNIP-9 V2):
//! - `execute_from_outside_v2` / `is_valid_outside_execution_nonce`
//! - SNIP-12 revision 1 hash, domain `Account.execute_from_outside` version 2
//! - Hybrid signature via the same `_verify` as `__validate__` (62 felts)
//! - Refuses bootstrap (no Falcon registered), wrong caller, expired window, replayed nonce
//! - Self-calls allowed only for key rotation (`rotate_falcon_public_key`, `rotate_ecdsa_public_key`);
//!   upgrade / migrate / set_verifier stay blocked through outside execution
//! - Reentrancy guard (Argent-style)
//!
//! EXPERIMENTAL AND UNAUDITED. Do not declare on mainnet without an audit and an explicit go.

use starknet::ClassHash;

pub const REGISTER_DOMAIN: felt252 = 'starknet-pq-register-v1';
pub const ROTATE_DOMAIN: felt252 = 'starknet-pq-rotate-v1';

/// Falcon-512 public key length in felts (SHAKE / Poseidon verifiers).
pub const PUBKEY_FELTS: u32 = 29;

/// `perform_upgrade` payload for Argent-style upgrades (`upgrade(class_hash, data)`).
#[derive(Drop, Serde)]
pub struct MigrationData {
    pub ecdsa_public_key: felt252,
    pub falcon_public_key: Array<felt252>,
    pub verifier_class_hash: ClassHash,
    pub proof: Array<felt252>,
}

pub fn registration_hash(ecdsa_public_key: felt252, falcon_public_key: Span<felt252>) -> felt252 {
    let mut data = array![REGISTER_DOMAIN, ecdsa_public_key];
    for felt in falcon_public_key {
        data.append(*felt);
    }
    core::poseidon::poseidon_hash_span(data.span())
}

pub fn rotation_hash(ecdsa_public_key: felt252, falcon_public_key: Span<felt252>) -> felt252 {
    let mut data = array![ROTATE_DOMAIN, ecdsa_public_key];
    for felt in falcon_public_key {
        data.append(*felt);
    }
    core::poseidon::poseidon_hash_span(data.span())
}

#[starknet::interface]
pub trait IMigratableV2<TState> {
    fn migrate(
        ref self: TState,
        ecdsa_public_key: felt252,
        falcon_public_key: Array<felt252>,
        verifier_class_hash: ClassHash,
        proof: Array<felt252>,
    );
    fn perform_upgrade(ref self: TState, new_implementation: ClassHash, data: Span<felt252>);
    fn execute_after_upgrade(ref self: TState, data: Array<felt252>) -> Array<felt252>;
    fn rotate_falcon_public_key(
        ref self: TState, falcon_public_key: Array<felt252>, proof: Array<felt252>,
    );
    fn rotate_ecdsa_public_key(ref self: TState, ecdsa_public_key: felt252, proof: Array<felt252>);
    fn set_verifier_class_hash(ref self: TState, verifier_class_hash: ClassHash);
    fn upgrade(ref self: TState, new_class_hash: ClassHash);
    fn get_ecdsa_public_key(self: @TState) -> felt252;
    fn get_falcon_public_key(self: @TState) -> Array<felt252>;
    fn get_verifier_class_hash(self: @TState) -> ClassHash;
    fn is_falcon_registered(self: @TState) -> bool;
}

#[starknet::contract(account)]
pub mod HybridMigratableAccountV2 {
    use core::ecdsa::check_ecdsa_signature;
    use core::num::traits::Zero;
    use pq_hybrid::utils::execution;
    use pq_hybrid::utils::interface::{ISRC5_ID, ISRC6_ID, IHybridAccount};
    use starknet::account::Call;
    use starknet::storage::{
        Map, MutableVecTrait, StorageMapReadAccess, StorageMapWriteAccess, StoragePointerReadAccess,
        StoragePointerWriteAccess, Vec, VecTrait,
    };
    use starknet::{
        ClassHash, SyscallResultTrait, get_block_timestamp, get_caller_address, get_contract_address,
    };
    use crate::outside_execution::{
        ANY_CALLER, ISRC9_V2_ID, ISRC9_V2, OutsideExecution, execute_calls,
        outside_execution_message_hash,
    };
    use super::{MigrationData, PUBKEY_FELTS, registration_hash, rotation_hash};

    pub const ONLY_SELF: felt252 = 'Migratable: only self';
    pub const INVALID_PROOF: felt252 = 'Migratable: invalid key proof';
    pub const INVALID_DATA: felt252 = 'Migratable: invalid data';
    pub const ALREADY_REGISTERED: felt252 = 'Migratable: already registered';
    pub const NOT_REGISTERED: felt252 = 'Migratable: not registered';
    pub const INVALID_FALCON_KEY: felt252 = 'Migratable: invalid falcon key';
    pub const INVALID_VERIFIER: felt252 = 'Migratable: invalid verifier';
    pub const INCOMPATIBLE_VERIFIER: felt252 = 'Migratable: verifier rejects';
    pub const STATE_CHANGED: felt252 = 'Migratable: state changed';
    pub const NO_ECDSA_KEY: felt252 = 'Migratable: no ecdsa key';

    pub const INVALID_CALLER: felt252 = 'SRC9: invalid caller';
    pub const INVALID_AFTER: felt252 = 'SRC9: now <= execute_after';
    pub const INVALID_BEFORE: felt252 = 'SRC9: now >= execute_before';
    pub const DUPLICATED_NONCE: felt252 = 'SRC9: duplicated nonce';
    pub const INVALID_SIGNATURE: felt252 = 'SRC9: invalid signature';
    pub const SELF_CALL: felt252 = 'SRC9: no self call';
    pub const REENTRANT: felt252 = 'SRC9: reentrant call';

    #[storage]
    struct Storage {
        // Same names/types as HybridMigratableAccount (v1) so upgrade keeps keys.
        Account_public_key: felt252,
        ecdsa_public_key: felt252,
        falcon_public_key: Vec<felt252>,
        Migratable_verifier_class_hash: ClassHash,
        // Additive: SNIP-9 V2
        SRC9_nonces: Map<felt252, bool>,
        SRC9_reentrancy_guard: bool,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    enum Event {
        FalconKeyRegistered: FalconKeyRegistered,
        FalconKeyRotated: FalconKeyRotated,
        EcdsaKeyRotated: EcdsaKeyRotated,
        VerifierChanged: VerifierChanged,
    }

    #[derive(Drop, starknet::Event)]
    struct FalconKeyRegistered {
        verifier_class_hash: ClassHash,
    }

    #[derive(Drop, starknet::Event)]
    struct FalconKeyRotated {}

    #[derive(Drop, starknet::Event)]
    struct EcdsaKeyRotated {
        ecdsa_public_key: felt252,
    }

    #[derive(Drop, starknet::Event)]
    struct VerifierChanged {
        verifier_class_hash: ClassHash,
    }

    #[constructor]
    fn constructor(
        ref self: ContractState,
        ecdsa_public_key: felt252,
        falcon_public_key: Array<felt252>,
        verifier_class_hash: ClassHash,
    ) {
        self.Account_public_key.write(ecdsa_public_key);
        self._register(falcon_public_key, verifier_class_hash);
    }

    #[abi(embed_v0)]
    impl AccountImpl of IHybridAccount<ContractState> {
        fn __execute__(self: @ContractState, calls: Array<Call>) {
            execution::assert_protocol_caller();
            execution::assert_valid_tx_version();
            execution::execute_calls(calls.span());
        }

        fn __validate__(self: @ContractState, calls: Array<Call>) -> felt252 {
            let tx_info = starknet::get_tx_info().unbox();
            if self._falcon_registered() {
                return execution::assert_valid_signature(
                    self._verify(tx_info.transaction_hash, tx_info.signature),
                );
            }
            assert(calls.len() == 1, NOT_REGISTERED);
            let call = calls.at(0);
            assert(*call.to == get_contract_address(), NOT_REGISTERED);
            assert(*call.selector == selector!("migrate"), NOT_REGISTERED);
            let key = self.Account_public_key.read();
            assert(key != 0, NO_ECDSA_KEY);
            assert(tx_info.signature.len() == 2, INVALID_SIGNATURE);
            execution::assert_valid_signature(
                check_ecdsa_signature(
                    tx_info.transaction_hash, key, *tx_info.signature.at(0), *tx_info.signature.at(1),
                ),
            )
        }

        fn __validate_declare__(self: @ContractState, class_hash: felt252) -> felt252 {
            let _ = class_hash;
            assert(self._falcon_registered(), NOT_REGISTERED);
            let tx_info = starknet::get_tx_info().unbox();
            execution::assert_valid_signature(
                self._verify(tx_info.transaction_hash, tx_info.signature),
            )
        }

        fn is_valid_signature(
            self: @ContractState, hash: felt252, signature: Array<felt252>,
        ) -> felt252 {
            if !self._falcon_registered() {
                return 0;
            }
            execution::signature_result(self._verify(hash, signature.span()))
        }

        fn supports_interface(self: @ContractState, interface_id: felt252) -> bool {
            interface_id == ISRC5_ID
                || interface_id == ISRC6_ID
                || interface_id == ISRC9_V2_ID
        }
    }

    #[abi(embed_v0)]
    impl OutsideExecutionImpl of ISRC9_V2<ContractState> {
        fn execute_from_outside_v2(
            ref self: ContractState,
            outside_execution: OutsideExecution,
            signature: Span<felt252>,
        ) -> Array<Span<felt252>> {
            assert(!self.SRC9_reentrancy_guard.read(), REENTRANT);
            self.SRC9_reentrancy_guard.write(true);

            assert(self._falcon_registered(), NOT_REGISTERED);

            if outside_execution.caller.into() != ANY_CALLER {
                assert(get_caller_address() == outside_execution.caller, INVALID_CALLER);
            }

            let now = get_block_timestamp();
            assert(outside_execution.execute_after < now, INVALID_AFTER);
            assert(now < outside_execution.execute_before, INVALID_BEFORE);

            assert(!self.SRC9_nonces.read(outside_execution.nonce), DUPLICATED_NONCE);
            // Self-calls: only key rotation. Blocks upgrade / migrate / set_verifier (and anything
            // else) via outside execution before the expensive hybrid verify.
            self._assert_allowed_self_calls(outside_execution.calls);

            let this = get_contract_address();
            let message_hash = outside_execution_message_hash(@outside_execution, this);
            assert(self._verify(message_hash, signature), INVALID_SIGNATURE);

            self.SRC9_nonces.write(outside_execution.nonce, true);
            let results = execute_calls(outside_execution.calls);

            self.SRC9_reentrancy_guard.write(false);
            results
        }

        fn is_valid_outside_execution_nonce(self: @ContractState, nonce: felt252) -> bool {
            !self.SRC9_nonces.read(nonce)
        }
    }

    #[abi(embed_v0)]
    impl MigratableImpl of super::IMigratableV2<ContractState> {
        fn migrate(
            ref self: ContractState,
            ecdsa_public_key: felt252,
            falcon_public_key: Array<felt252>,
            verifier_class_hash: ClassHash,
            proof: Array<felt252>,
        ) {
            self._assert_only_self();
            assert(!self._falcon_registered(), ALREADY_REGISTERED);
            self._migrate(ecdsa_public_key, falcon_public_key, verifier_class_hash, proof);
        }

        fn perform_upgrade(
            ref self: ContractState, new_implementation: ClassHash, data: Span<felt252>,
        ) {
            self._assert_only_self();
            assert(!self._falcon_registered(), ALREADY_REGISTERED);
            starknet::syscalls::replace_class_syscall(new_implementation).unwrap_syscall();
            self._migrate_from_data(data);
        }

        fn execute_after_upgrade(ref self: ContractState, data: Array<felt252>) -> Array<felt252> {
            self._assert_only_self();
            assert(!self._falcon_registered(), ALREADY_REGISTERED);
            self._migrate_from_data(data.span());
            array![]
        }

        fn rotate_falcon_public_key(
            ref self: ContractState, falcon_public_key: Array<felt252>, proof: Array<felt252>,
        ) {
            self._assert_only_self();
            assert(self._falcon_registered(), NOT_REGISTERED);
            assert(falcon_public_key.len() == PUBKEY_FELTS, INVALID_FALCON_KEY);
            let message = rotation_hash(self.Account_public_key.read(), falcon_public_key.span());
            let mut i: u64 = 0;
            for felt in falcon_public_key {
                self.falcon_public_key.at(i).write(felt);
                i += 1;
            }
            assert(self._verify(message, proof.span()), INVALID_PROOF);
            self.emit(FalconKeyRotated {});
        }

        fn rotate_ecdsa_public_key(
            ref self: ContractState, ecdsa_public_key: felt252, proof: Array<felt252>,
        ) {
            self._assert_only_self();
            assert(self._falcon_registered(), NOT_REGISTERED);
            assert(ecdsa_public_key != 0, NO_ECDSA_KEY);
            self.Account_public_key.write(ecdsa_public_key);
            self.ecdsa_public_key.write(ecdsa_public_key);
            let message = rotation_hash(ecdsa_public_key, self._read_falcon_public_key().span());
            assert(self._verify(message, proof.span()), INVALID_PROOF);
            self.emit(EcdsaKeyRotated { ecdsa_public_key });
        }

        fn set_verifier_class_hash(ref self: ContractState, verifier_class_hash: ClassHash) {
            self._assert_only_self();
            assert(self._falcon_registered(), NOT_REGISTERED);
            assert(verifier_class_hash.is_non_zero(), INVALID_VERIFIER);
            let account_key = self.Account_public_key.read();
            let mirrored_key = self.ecdsa_public_key.read();
            let falcon_key = self._read_falcon_public_key();
            self.Migratable_verifier_class_hash.write(verifier_class_hash);
            let tx_info = starknet::get_tx_info().unbox();
            assert(self._verify(tx_info.transaction_hash, tx_info.signature), INCOMPATIBLE_VERIFIER);
            assert(self.Migratable_verifier_class_hash.read() == verifier_class_hash, STATE_CHANGED);
            assert(self.Account_public_key.read() == account_key, STATE_CHANGED);
            assert(self.ecdsa_public_key.read() == mirrored_key, STATE_CHANGED);
            assert(self._read_falcon_public_key() == falcon_key, STATE_CHANGED);
            self.emit(VerifierChanged { verifier_class_hash });
        }

        fn upgrade(ref self: ContractState, new_class_hash: ClassHash) {
            self._assert_only_self();
            starknet::syscalls::replace_class_syscall(new_class_hash).unwrap_syscall();
        }

        fn get_ecdsa_public_key(self: @ContractState) -> felt252 {
            self.Account_public_key.read()
        }

        fn get_falcon_public_key(self: @ContractState) -> Array<felt252> {
            self._read_falcon_public_key()
        }

        fn get_verifier_class_hash(self: @ContractState) -> ClassHash {
            self.Migratable_verifier_class_hash.read()
        }

        fn is_falcon_registered(self: @ContractState) -> bool {
            self._falcon_registered()
        }
    }

    #[generate_trait]
    impl InternalImpl of InternalTrait {
        fn _assert_only_self(self: @ContractState) {
            assert(get_caller_address() == get_contract_address(), ONLY_SELF);
        }

        fn _assert_allowed_self_calls(self: @ContractState, mut calls: Span<Call>) {
            let this = get_contract_address();
            for call in calls {
                if *call.to == this {
                    let selector = *call.selector;
                    assert(
                        selector == selector!("rotate_falcon_public_key")
                            || selector == selector!("rotate_ecdsa_public_key"),
                        SELF_CALL,
                    );
                }
            }
        }

        fn _falcon_registered(self: @ContractState) -> bool {
            self.falcon_public_key.len() == PUBKEY_FELTS.into()
        }

        fn _read_falcon_public_key(self: @ContractState) -> Array<felt252> {
            let mut key = array![];
            let len = self.falcon_public_key.len();
            let mut i = 0;
            while i != len {
                key.append(self.falcon_public_key.at(i).read());
                i += 1;
            }
            key
        }

        fn _register(
            ref self: ContractState,
            falcon_public_key: Array<felt252>,
            verifier_class_hash: ClassHash,
        ) {
            let ecdsa_key = self.Account_public_key.read();
            assert(ecdsa_key != 0, NO_ECDSA_KEY);
            assert(falcon_public_key.len() == PUBKEY_FELTS, INVALID_FALCON_KEY);
            assert(verifier_class_hash.is_non_zero(), INVALID_VERIFIER);
            self.ecdsa_public_key.write(ecdsa_key);
            for felt in falcon_public_key {
                self.falcon_public_key.push(felt);
            }
            self.Migratable_verifier_class_hash.write(verifier_class_hash);
            self.emit(FalconKeyRegistered { verifier_class_hash });
        }

        fn _migrate_from_data(ref self: ContractState, data: Span<felt252>) {
            let mut data = data;
            let m: MigrationData = Serde::deserialize(ref data).expect(INVALID_DATA);
            assert(data.is_empty(), INVALID_DATA);
            self._migrate(m.ecdsa_public_key, m.falcon_public_key, m.verifier_class_hash, m.proof);
        }

        fn _migrate(
            ref self: ContractState,
            ecdsa_public_key: felt252,
            falcon_public_key: Array<felt252>,
            verifier_class_hash: ClassHash,
            proof: Array<felt252>,
        ) {
            assert(ecdsa_public_key != 0, NO_ECDSA_KEY);
            let message = registration_hash(ecdsa_public_key, falcon_public_key.span());
            self.Account_public_key.write(ecdsa_public_key);
            self._register(falcon_public_key, verifier_class_hash);
            assert(self._verify(message, proof.span()), INVALID_PROOF);
        }

        fn _verify(self: @ContractState, hash: felt252, signature: Span<felt252>) -> bool {
            let mut calldata: Array<felt252> = array![hash];
            Serde::serialize(@signature, ref calldata);
            let result = starknet::syscalls::library_call_syscall(
                self.Migratable_verifier_class_hash.read(),
                selector!("is_valid_signature"),
                calldata.span(),
            )
                .unwrap_syscall();
            result.len() == 1 && *result.at(0) == starknet::VALIDATED
        }
    }
}
