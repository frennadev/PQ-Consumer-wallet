//! Return to a classical account (gate 7, decision D10). EXPERIMENTAL AND UNAUDITED.
//!
//! A hybrid account rolls back with ONE hybrid-signed transaction, built only by the wallet:
//!
//!   [ account.upgrade(ClassicalRollback), account.finish_rollback(classical_class) ]
//!
//! `upgrade` (HybridMigratableAccount, self-only) installs this class; the second call already
//! runs it. `finish_rollback` clears everything the hybrid class stored, then installs
//! `classical_class` (the pinned OpenZeppelin account class), which keeps the address, funds and
//! the ECDSA key in `Account_public_key`. If anything fails, the whole transaction reverts and the
//! account stays hybrid.
//!
//! Why clear: left behind, the old Falcon key makes a later re-upgrade come up already
//! "registered" with that key (so `migrate` reverts and the mirror of the ECDSA key may be stale),
//! and wallets that inspect storage refuse the account. See docs/contracts-walkthrough.md s7.
//!
//! Safety if this class is ever left installed (a transaction with `upgrade` but no
//! `finish_rollback`; the wallet never builds one): it behaves as a plain ECDSA account on
//! `Account_public_key`, which is what the owner asked for, and `finish_rollback` can still be
//! sent later. It never accepts a transaction without a valid signature by that key.
//!
//! What rollback cannot do: rescue an account whose verifier rejects every signature. Rollback is
//! itself a transaction the current verifier must accept.

use starknet::ClassHash;

#[starknet::interface]
pub trait IClassicalRollback<TState> {
    fn finish_rollback(ref self: TState, classical_class_hash: ClassHash);
}

/// SNIP-6 account interface id (SRC6), as registered by OpenZeppelin's account constructor.
pub const ISRC6_ID: felt252 = 0x2ceccef7f994940b3962a6c67e0ba4fcd37df7d131417c604f91e03caecc1cd;
pub const ISRC5_ID: felt252 = 0x3f918d17e5ee77373b56385708f855659a07f75997f365cf87748628532a055;

#[starknet::contract(account)]
pub mod ClassicalRollback {
    use core::ecdsa::check_ecdsa_signature;
    use core::num::traits::Zero;
    use starknet::account::Call;
    use starknet::storage::{
        Map, MutableVecTrait, StorageMapWriteAccess, StoragePointerReadAccess,
        StoragePointerWriteAccess, Vec,
    };
    use starknet::{ClassHash, SyscallResultTrait, get_caller_address, get_contract_address};
    use super::{ISRC5_ID, ISRC6_ID};

    pub const ONLY_SELF: felt252 = 'Rollback: only self';
    pub const NO_ECDSA_KEY: felt252 = 'Rollback: no ecdsa key';
    pub const INVALID_CLASS: felt252 = 'Rollback: invalid class';
    pub const INVALID_CALLER: felt252 = 'Account: invalid caller';
    pub const INVALID_SIGNATURE: felt252 = 'Account: invalid signature';
    pub const INVALID_TX_VERSION: felt252 = 'Account: invalid tx version';

    /// Same storage names (and types) as HybridMigratableAccount and OpenZeppelin's account and
    /// SRC5 components, so this class reads and clears what they wrote.
    #[storage]
    struct Storage {
        Account_public_key: felt252,
        ecdsa_public_key: felt252,
        falcon_public_key: Vec<felt252>,
        Migratable_verifier_class_hash: ClassHash,
        SRC5_supported_interfaces: Map<felt252, bool>,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    enum Event {
        RolledBack: RolledBack,
    }

    #[derive(Drop, starknet::Event)]
    struct RolledBack {
        classical_class_hash: ClassHash,
    }

    #[abi(embed_v0)]
    impl RollbackImpl of super::IClassicalRollback<ContractState> {
        fn finish_rollback(ref self: ContractState, classical_class_hash: ClassHash) {
            assert(get_caller_address() == get_contract_address(), ONLY_SELF);
            assert(classical_class_hash.is_non_zero(), INVALID_CLASS);
            // The classical class signs with this key alone; without one the account is lost.
            assert(self.Account_public_key.read() != 0, NO_ECDSA_KEY);

            // Clear the Falcon key (values and length), the ECDSA mirror and the verifier.
            while let Some(_) = self.falcon_public_key.pop() {}
            self.ecdsa_public_key.write(0);
            self.Migratable_verifier_class_hash.write(Zero::zero());
            // Accounts that started as Argent or Braavos never registered SRC6 in OpenZeppelin's
            // SRC5 storage; without it, `supports_interface(SRC6)` on the OZ class is false.
            self.SRC5_supported_interfaces.write(ISRC6_ID, true);

            starknet::syscalls::replace_class_syscall(classical_class_hash).unwrap_syscall();
            self.emit(RolledBack { classical_class_hash });
        }
    }

    // ---- plain ECDSA account behaviour, only for the case described in the module docs

    #[starknet::interface]
    trait IAccount<TState> {
        fn __execute__(self: @TState, calls: Array<Call>);
        fn __validate__(self: @TState, calls: Array<Call>) -> felt252;
        fn is_valid_signature(self: @TState, hash: felt252, signature: Array<felt252>) -> felt252;
        fn supports_interface(self: @TState, interface_id: felt252) -> bool;
    }

    #[abi(embed_v0)]
    impl AccountImpl of IAccount<ContractState> {
        fn __execute__(self: @ContractState, calls: Array<Call>) {
            assert(get_caller_address().is_zero(), INVALID_CALLER);
            let version: u256 = starknet::get_tx_info().unbox().version.into();
            let query_offset: u256 = 0x100000000000000000000000000000000;
            assert(version >= 1 && version != query_offset, INVALID_TX_VERSION);
            for call in calls.span() {
                let Call { to, selector, calldata } = *call;
                starknet::syscalls::call_contract_syscall(to, selector, calldata).unwrap_syscall();
            }
        }

        fn __validate__(self: @ContractState, calls: Array<Call>) -> felt252 {
            let _ = calls;
            let tx = starknet::get_tx_info().unbox();
            assert(self._valid(tx.transaction_hash, tx.signature), INVALID_SIGNATURE);
            starknet::VALIDATED
        }

        fn is_valid_signature(self: @ContractState, hash: felt252, signature: Array<felt252>) -> felt252 {
            if self._valid(hash, signature.span()) {
                starknet::VALIDATED
            } else {
                0
            }
        }

        fn supports_interface(self: @ContractState, interface_id: felt252) -> bool {
            interface_id == ISRC5_ID || interface_id == ISRC6_ID
        }
    }

    #[generate_trait]
    impl InternalImpl of InternalTrait {
        fn _valid(self: @ContractState, hash: felt252, signature: Span<felt252>) -> bool {
            let key = self.Account_public_key.read();
            key != 0 && signature.len() == 2 && check_ecdsa_signature(hash, key, *signature.at(0), *signature.at(1))
        }
    }
}
