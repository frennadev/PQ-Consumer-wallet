//! PQ Vault contracts. EXPERIMENTAL AND UNAUDITED. Testnet only.
//!
//! - `rollback::ClassicalRollback`: one-transaction return from the hybrid account to a classical
//!   OpenZeppelin account, clearing the post-quantum storage first (gate 7, decision D10).
//! - `mocks`: test-only stand-ins. Never declare or pin them.

pub mod mocks;
pub mod rollback;
