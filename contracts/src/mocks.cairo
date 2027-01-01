//! TEST-ONLY stand-ins. Never declare these on a network or pin them.

/// Plain ECDSA account with OpenZeppelin's storage names (`Account_public_key`,
/// `SRC5_supported_interfaces`), a self-only `upgrade`, and SRC6 read from SRC5 storage like OZ.
/// Stands in for the real OpenZeppelin class, which the devnet e2e uses instead.
#[starknet::contract(account)]
pub mod OzLikeAccount {
    use core::ecdsa::check_ecdsa_signature;
    use starknet::account::Call;
    use starknet::storage::{
        Map, StorageMapReadAccess, StorageMapWriteAccess, StoragePointerReadAccess,
        StoragePointerWriteAccess,
    };
    use starknet::{ClassHash, SyscallResultTrait, get_caller_address, get_contract_address};
    use crate::rollback::{ISRC5_ID, ISRC6_ID};

    #[storage]
    struct Storage {
        Account_public_key: felt252,
        SRC5_supported_interfaces: Map<felt252, bool>,
    }

    #[constructor]
    fn constructor(ref self: ContractState, public_key: felt252, register_src6: bool) {
        self.Account_public_key.write(public_key);
        if register_src6 {
            self.SRC5_supported_interfaces.write(ISRC6_ID, true);
        }
    }

    #[starknet::interface]
    pub trait IOzLike<TState> {
        fn __execute__(self: @TState, calls: Array<Call>);
        fn __validate__(self: @TState, calls: Array<Call>) -> felt252;
        fn is_valid_signature(self: @TState, hash: felt252, signature: Array<felt252>) -> felt252;
        fn supports_interface(self: @TState, interface_id: felt252) -> bool;
        fn upgrade(ref self: TState, new_class_hash: ClassHash);
        fn get_public_key(self: @TState) -> felt252;
    }

    #[abi(embed_v0)]
    impl Impl of IOzLike<ContractState> {
        fn __execute__(self: @ContractState, calls: Array<Call>) {
            for call in calls.span() {
                let Call { to, selector, calldata } = *call;
                starknet::syscalls::call_contract_syscall(to, selector, calldata).unwrap_syscall();
            }
        }

        fn __validate__(self: @ContractState, calls: Array<Call>) -> felt252 {
            let _ = calls;
            let tx = starknet::get_tx_info().unbox();
            assert(self.is_valid_signature(tx.transaction_hash, tx.signature.into()) == starknet::VALIDATED, 'Account: invalid signature');
            starknet::VALIDATED
        }

        fn is_valid_signature(self: @ContractState, hash: felt252, signature: Array<felt252>) -> felt252 {
            if signature.len() == 2
                && check_ecdsa_signature(hash, self.Account_public_key.read(), *signature.at(0), *signature.at(1)) {
                starknet::VALIDATED
            } else {
                0
            }
        }

        fn supports_interface(self: @ContractState, interface_id: felt252) -> bool {
            interface_id == ISRC5_ID || self.SRC5_supported_interfaces.read(interface_id)
        }

        fn upgrade(ref self: ContractState, new_class_hash: ClassHash) {
            assert(get_caller_address() == get_contract_address(), 'only self');
            starknet::syscalls::replace_class_syscall(new_class_hash).unwrap_syscall();
        }

        fn get_public_key(self: @ContractState) -> felt252 {
            self.Account_public_key.read()
        }
    }
}

/// Test-only: a contract that calls back into `execute_from_outside_v2` on its target.
#[starknet::contract]
pub mod ReentrantOutsideCaller {
    use starknet::ContractAddress;
    use starknet::SyscallResultTrait;
    use crate::outside_execution::OutsideExecution;

    #[storage]
    struct Storage {}

    #[starknet::interface]
    pub trait IReentrantOutsideCaller<TState> {
        fn attack(
            ref self: TState,
            target: ContractAddress,
            outside_execution: OutsideExecution,
            signature: Span<felt252>,
        );
        fn ping(self: @TState) -> felt252;
    }

    #[abi(embed_v0)]
    impl Impl of IReentrantOutsideCaller<ContractState> {
        fn attack(
            ref self: ContractState,
            target: ContractAddress,
            outside_execution: OutsideExecution,
            signature: Span<felt252>,
        ) {
            let mut calldata = array![];
            Serde::serialize(@outside_execution, ref calldata);
            Serde::serialize(@signature, ref calldata);
            starknet::syscalls::call_contract_syscall(
                target, selector!("execute_from_outside_v2"), calldata.span(),
            )
                .unwrap_syscall();
        }

        fn ping(self: @ContractState) -> felt252 {
            1
        }
    }
}
