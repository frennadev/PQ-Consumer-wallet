//! PQ Vault contracts. EXPERIMENTAL AND UNAUDITED. Testnet only.
//!
//! - `rollback::ClassicalRollback`: one-transaction return from the hybrid account to a classical
//!   OpenZeppelin account, clearing the post-quantum storage first (gate 7, decision D10).
//! - `migratable_v2::HybridMigratableAccountV2`: v1 + SNIP-9 V2 outside execution (gasless /
//!   sponsored txs after the hybrid upgrade). Storage-compatible with v1 for in-place upgrade.
//! - `outside_execution`: SNIP-9 V2 types and SNIP-12 revision 1 hashing.
//! - `mocks`: test-only stand-ins. Never declare or pin them.

pub mod migratable_v2;
pub mod mocks;
pub mod outside_execution;
pub mod rollback;
