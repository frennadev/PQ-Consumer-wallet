//! SNIP-9 V2 outside execution types and SNIP-12 revision 1 hashing.
//!
//! Hashing matches OpenZeppelin's SRC9Component (cairo-contracts v0.20) / SNIP-9 V2:
//! domain name `Account.execute_from_outside`, version felt `2`, revision `1`, Poseidon.

use core::hash::{HashStateExTrait, HashStateTrait};
use core::poseidon::{PoseidonTrait, poseidon_hash_span};
use starknet::ContractAddress;
use starknet::account::Call;

/// SNIP-9 V2 / SRC-9 V2 interface id.
pub const ISRC9_V2_ID: felt252 = 0x1d1144bb2138366ff28d8e9ab57456b1d332ac42196230c3a602003c89872;

/// Short string used for an unrestricted caller.
pub const ANY_CALLER: felt252 = 'ANY_CALLER';

pub const OUTSIDE_EXECUTION_TYPE_HASH: felt252 =
    0x312b56c05a7965066ddbda31c016d8d05afc305071c0ca3cdc2192c3c2f1f0f;

pub const CALL_TYPE_HASH: felt252 =
    0x3635c7f2a7ba93844c0d064e18e487f35ab90f7c39d00f186a781fc3f0c2ca9;

pub const STARKNET_DOMAIN_TYPE_HASH: felt252 =
    0x1ff2f602e42168014d405a94f75e8a93d640751d71d16311266e140d8b0a210;

#[derive(Copy, Drop, Serde)]
pub struct OutsideExecution {
    pub caller: ContractAddress,
    pub nonce: felt252,
    pub execute_after: u64,
    pub execute_before: u64,
    pub calls: Span<Call>,
}

#[derive(Copy, Drop, Hash)]
struct StarknetDomain {
    name: felt252,
    version: felt252,
    chain_id: felt252,
    revision: felt252,
}

#[starknet::interface]
pub trait ISRC9_V2<TState> {
    fn execute_from_outside_v2(
        ref self: TState, outside_execution: OutsideExecution, signature: Span<felt252>,
    ) -> Array<Span<felt252>>;
    fn is_valid_outside_execution_nonce(self: @TState, nonce: felt252) -> bool;
}

fn hash_call(call: @Call) -> felt252 {
    PoseidonTrait::new()
        .update_with(CALL_TYPE_HASH)
        .update_with(*call.to)
        .update_with(*call.selector)
        .update_with(poseidon_hash_span(*call.calldata))
        .finalize()
}

fn hash_outside_execution(execution: @OutsideExecution) -> felt252 {
    let mut hashed_calls = array![];
    for call in *execution.calls {
        hashed_calls.append(hash_call(call));
    }
    PoseidonTrait::new()
        .update_with(OUTSIDE_EXECUTION_TYPE_HASH)
        .update_with(*execution.caller)
        .update_with(*execution.nonce)
        .update_with(*execution.execute_after)
        .update_with(*execution.execute_before)
        .update_with(poseidon_hash_span(hashed_calls.span()))
        .finalize()
}

fn hash_domain(chain_id: felt252) -> felt252 {
    let domain = StarknetDomain {
        name: 'Account.execute_from_outside',
        version: 2,
        chain_id,
        revision: 1,
    };
    PoseidonTrait::new().update_with(STARKNET_DOMAIN_TYPE_HASH).update_with(domain).finalize()
}

/// SNIP-12 revision 1 message hash for an OutsideExecution signed by `account`.
pub fn outside_execution_message_hash(
    execution: @OutsideExecution, account: ContractAddress,
) -> felt252 {
    let chain_id = starknet::get_tx_info().unbox().chain_id;
    PoseidonTrait::new()
        .update_with('StarkNet Message')
        .update_with(hash_domain(chain_id))
        .update_with(account)
        .update_with(hash_outside_execution(execution))
        .finalize()
}

/// Executes calls and collects their return data (SNIP-9 return shape).
pub fn execute_calls(mut calls: Span<Call>) -> Array<Span<felt252>> {
    let mut results = array![];
    for call in calls {
        let Call { to, selector, calldata } = *call;
        let result = starknet::syscalls::call_contract_syscall(to, selector, calldata)
            .expect('SRC9: call failed');
        results.append(result);
    }
    results
}
