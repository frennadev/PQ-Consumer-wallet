//! Solana vault. New vaults are **pure ML-DSA-44** (FIPS 204, scheme byte 2):
//! every spend, stage, rotate and recovery step is authorized by one ML-DSA
//! signature over a prepared key stored on the vault (empty FIPS 204 context,
//! `solana-ml-dsa`). There is no vault Ed25519 key on scheme 2. The fee payer /
//! relayer Ed25519 signature is a Solana transaction signature, not vault
//! authority.
//!
//! **LEGACY — mainnet hybrid vaults only.** Scheme byte 1 is Falcon-512 +
//! Ed25519. Those 3300-byte accounts keep the original instruction layout so
//! existing mainnet vaults can still spend, recover, rotate and share. New
//! vaults must not be created with tag 0. The Falcon check is Blueshift's
//! `solana-falcon512`; the Ed25519 check is `brine-ed25519`. A Falcon account
//! cannot be switched to ML-DSA in place.
//!
//! ML-DSA-44 vaults are a larger account: the 1,312-byte public key plus a
//! 20,544-byte prepared key. Tag 7 creates the compact account; tag 8 grows it
//! (Solana allows +10,240 bytes per instruction) and writes the prepared key
//! (~1.09M CU once). A spend then verifies the prepared key (~261k CU). After
//! `set_recovery`, tag 8 also grows a second prepared region for the backup
//! key so start/finish recovery can verify without expanding the compact pk
//! on the spend path.
//!
//! Vault id for scheme 2 is [`mldsa_vault_id`]: `sha256("aetherbase-vault-mldsa-id-v1" || pk)`.
//! The PDA is `find_vault_pda(program, id)`, not an Ed25519 pubkey.
//!
//! ## Instruction data
//!
//! ```text
//! LEGACY init (tag 0), Falcon+Ed25519:
//!   tag u8 | ed25519 [32] | falcon wire [897] | delay u64 | lamports u64 | ed25519 sig [64]
//! init_mldsa (tag 7), pure ML-DSA-44:
//!   tag u8 | mldsa pk [1312] | delay u64 | lamports u64
//! LEGACY execute / start / finish (scheme 1):
//!   tag u8 | nonce u64 | expiry u64 | ed25519 sig [64] | falcon sig [666] | action
//! execute / start / finish (scheme 2):
//!   tag u8 | nonce u64 | expiry u64 | mldsa sig [2420] | action
//! LEGACY stage (tag 5, scheme 1):
//!   tag u8 | new ed25519 [32] | falcon wire [897] | ed25519 sig [64]
//! stage (tag 5, scheme 2):
//!   tag u8 | new mldsa pk [1312] | mldsa sig [2420]
//! ```
//!
//! Tags: 0 LEGACY init, 1 execute, 2 start recovery, 3 finish recovery, 4
//! pq-only measure (no fund movement), 5 stage a key, 6 close the vault,
//! 7 init ML-DSA-44, 8 grow and prepare ML-DSA-44 (primary, then backup).
//! Close returns the rent to the account that paid it at init.
//!
//! M-of-N multisig: 9 enable, 10 accept invite, 11 create proposal, 12 approve,
//! 13 execute proposal, 14 cancel. LEGACY Falcon vaults keep Ed25519+Falcon
//! members. Pure ML-DSA-44 vaults use ML-DSA member keys with prepared-key PDAs
//! (`mprep || vault || index`); see [`multisig_mldsa`]. Byte 11 was unused on
//! every existing 3300-byte vault (always zero); it is now [`multisig::OFF_MODE`]
//! (`MODE_SINGLE` = 0, `MODE_MULTISIG` = 1).
//!
//! On shared Falcon vaults the backup key may still start recovery (tag 2).
//! Members veto during the delay with a threshold proposal whose action is
//! cancel-recovery (5). Finish recovery (tag 3) only after the delay closes
//! multisig and is break-glass if no cancel proposal succeeded.
//!
//! Falcon rotation stages the new key first (tag 5) because a Falcon signature
//! and public key do not fit in one packet. ML-DSA does the same so a rotate
//! commit stays a 32-byte hash: [`mldsa_pending_hash`] is `sha256(pk)`.
//!
//! Execute actions: 0 transfer SOL, 1 transfer SPL, 2 arbitrary CPI (account
//! indexes, at most 8 instructions), 3 rotate, 4 set recovery, 5 cancel recovery.
//! Finish recovery (tag 3) promotes the backup key. Its action is the byte 7.
//! Close (tag 6) uses action byte 8. The vault must hold exactly its rent, and
//! every token account passed in must already be empty.
//!
//! Scheme 2 signed bytes are `SIGN_DOMAIN_V2 || spend_digest_v2(...)`. v1 is
//! refused. Expiry must be a real slot within [`MAX_EXPIRY_SLOTS`]. LEGACY
//! Falcon spends still accept v1 so vaults created before the v2 upgrade can
//! move.

#![cfg_attr(target_os = "solana", no_std)]

use core::mem::MaybeUninit;
use pinocchio::{
    cpi::{invoke_signed_with_bounds, Seed, Signer},
    error::ProgramError,
    instruction::{InstructionAccount, InstructionView},
    sysvars::{clock::Clock, rent::Rent, Sysvar},
    AccountView, Address, ProgramResult, Resize,
};
use solana_falcon512::{
    Falcon512PreparedPubkey, Falcon512Pubkey, Falcon512Signature, FALCON_512_PUBKEY_LEN,
    FALCON_512_SIGNATURE_LEN,
};
use solana_ml_dsa::ml_dsa_44::{PreparedVerifyingKey, Signature as MlDsaSignature, VerifyingKey};
use solana_nostd_sha256::hashv;

mod multisig;
mod multisig_mldsa;

pub use multisig::{
    accept_invite, approve_proposal, cancel_proposal, close_msig_for_recovery, clear_mode,
    create_proposal, enable_multisig, execute_proposal, find_msig_pda, find_proposal_pda,
    msig_digest, proposal_action_hash, refuse_direct_spend_if_multisig, ACTION_ADD_SIGNER, ACTION_REMOVE_SIGNER,
    ACTION_SET_BACKUP, ACTION_SET_INVITE, ACTION_SET_THRESHOLD, E_APPROVED, E_MULTISIG, E_PROPOSAL, E_SIGNER,
    E_THRESHOLD, MAX_INVITES, MAX_PROP_ACTION, MAX_SIGNERS, MODE_MULTISIG, MODE_SINGLE,
    MSIG_DISC, MSIG_DOMAIN, MSIG_HEADER, MSIG_LEN, OFF_MODE, OFF_MSIG_EPOCH,
    OFF_MSIG_GENERATION, OFF_MSIG_RENT_PAYER, OFF_PROP_EPOCH, OFF_PROP_GENERATION,
    OFF_PROP_ACTION, OFF_PROP_ACTION_LEN, OFF_PROP_RENT_PAYER, PROP_DISC, PROP_LEN, PROP_ACTIVE,
    PROP_CANCELLED, PROP_EXECUTED, SLOT_ACTIVE, SLOT_EMPTY, SLOT_INVITED, TAG_ACCEPT_INVITE,
    TAG_APPROVE_PROPOSAL, TAG_CANCEL_PROPOSAL, TAG_CREATE_PROPOSAL, TAG_ENABLE_MULTISIG,
    TAG_EXECUTE_PROPOSAL,
};
pub use multisig_mldsa::{
    find_mprep_pda, MSIG_HEADER_MLDSA, MSIG_LEN_ML, MSIG_VERSION_MLDSA, MPREP_COMPACT_LEN, MPREP_LEN,
    MPREP_PREPARED_OFF, OFF_MSIG_EPOCH_ML, OFF_MSIG_GENERATION_ML, SLOT_LEN_ML,
};

#[cfg(target_os = "solana")]
pinocchio::program_entrypoint!(process_instruction);
#[cfg(target_os = "solana")]
pinocchio::no_allocator!();
#[cfg(target_os = "solana")]
pinocchio::nostd_panic_handler!();

pub const ID_BYTES: [u8; 32] = [
    215, 1, 246, 213, 215, 243, 171, 251, 231, 221, 182, 127, 137, 229, 104, 196, 144, 15, 60, 77,
    153, 241, 28, 149, 96, 33, 95, 5, 225, 139, 161, 216,
];
/// `FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK`
pub const ID_BASE58: &str = "FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK";

/// LEGACY. Mainnet hybrid Falcon-512 + Ed25519 vaults only. New vaults use scheme 2.
pub const SCHEME_FALCON_512: u8 = 1;
/// FIPS 204 ML-DSA-44. New vaults only. Pure ML-DSA authorization (no vault Ed25519).
/// After the primary prepared key is written the account is [`VAULT_LEN_MLDSA`] bytes;
/// backup prepare grows it to [`VAULT_LEN_MLDSA_FULL`].
pub const SCHEME_ML_DSA_44: u8 = 2;
pub const MLDSA_PK_LEN: usize = 1312;
pub const MLDSA_SIG_LEN: usize = 2420;
/// Prepared ML-DSA-44 key (`solana-ml-dsa` 0.2.0): 20 polynomials + 64-byte hash.
pub const MLDSA_PREPARED_LEN: usize = 20_544;

pub const E_FALCON: u32 = 1;
pub const E_ED25519: u32 = 2;
pub const E_NONCE: u32 = 3;
pub const E_EXPIRED: u32 = 4;
pub const E_SCHEME: u32 = 5;
pub const E_RECOVERY: u32 = 6;
pub const E_CPI: u32 = 7;
pub const E_TAMPER: u32 = 8;
pub const E_PDA: u32 = 9;
pub const E_RENT: u32 = 10;
/// A token account still holds tokens, so the vault cannot be closed.
pub const E_CLOSE: u32 = 11;
/// The signed CPI commitment does not match the accounts in the transaction.
pub const E_BIND: u32 = 12;
/// ML-DSA prepared key is missing or the public key is forgeable.
pub const E_MLDSA: u32 = 13;

pub const SIGN_DOMAIN: &[u8] = b"aetherbase-vault-v1";
/// Binds the program id, the cluster genesis, and a real expiry. v1 signatures
/// still verify on LEGACY Falcon vaults created before this upgrade. Pure
/// ML-DSA vaults accept v2 only.
pub const SIGN_DOMAIN_V2: &[u8] = b"aetherbase-vault-v2";
pub const INIT_DOMAIN: &[u8] = b"aetherbase-vault-init-v1";
pub const STAGE_DOMAIN: &[u8] = b"aetherbase-vault-stage-v1";
/// Domain hashed with the ML-DSA public key to form the scheme-2 vault id.
pub const MLDSA_ID_DOMAIN: &[u8] = b"aetherbase-vault-mldsa-id-v1";
/// About two minutes. Solana slots are ~400 ms.
pub const MAX_EXPIRY_SLOTS: u64 = 300;
/// Cluster genesis bound into spend and multisig messages. Default is
/// mainnet-beta `5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`. Build with
/// `--features devnet` for `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`.
/// A signature for any other genesis does not verify.
#[cfg(not(feature = "devnet"))]
pub const CLUSTER_ID: [u8; 32] = [
    69, 41, 105, 152, 166, 248, 226, 167, 132, 219, 93, 159, 149, 225, 143, 194, 63, 112, 68, 26,
    16, 57, 68, 104, 1, 8, 152, 121, 176, 140, 126, 240,
];
/// Devnet genesis `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`.
#[cfg(feature = "devnet")]
pub const CLUSTER_ID: [u8; 32] = [
    206, 89, 219, 80, 128, 252, 44, 109, 59, 207, 124, 169, 7, 18, 211, 194, 229, 230, 194, 143,
    39, 240, 223, 187, 153, 83, 189, 176, 137, 76, 3, 171,
];
pub const START_ACTION: &[u8] = &[6];

const DISC: &[u8; 8] = b"AETHRVT1";
const OFF_VERSION: usize = 8;
const OFF_SCHEME: usize = 9;
const OFF_BUMP: usize = 10;
const OFF_NONCE: usize = 12;
const OFF_ID: usize = 20;
const OFF_ED: usize = 52;
const OFF_FALCON: usize = 84;
const OFF_DELAY: usize = 1108;
const OFF_READY: usize = 1116;
const OFF_BACKUP_ED: usize = 1124;
const OFF_BACKUP_FALCON: usize = 1156;
/// Staged key. Written by tag 5. Rotate and set-recovery commit it, then clear the hash.
const OFF_PENDING_ED: usize = 2180;
const OFF_PENDING_FALCON: usize = 2212;
const OFF_PENDING_HASH: usize = 3236;
/// Account that paid the vault's rent at init. Close refunds here and nowhere else.
pub const OFF_RENT_PAYER: usize = 3268;
pub const VAULT_LEN: usize = 3300;
/// ML-DSA layout. Header through offset 84 matches Falcon (disc, scheme, bump,
/// mode, nonce, id). `OFF_ED` (52..84) is unused and stays zero on pure vaults.
/// Compact fields (pk, delay, recovery, pending, rent payer) occupy 84..4164.
/// The prepared key is appended after that: Solana allows only +10,240 bytes of
/// growth per instruction, so tag 7 creates the compact account and tag 8 grows
/// it and writes the prepared key. After set_recovery, tag 8 grows a second
/// prepared region for the backup key. Falcon offsets after byte 84 are not
/// valid on this account. `ML_OFF_BACKUP_ED` and `ML_OFF_PENDING_ED` stay zero.
pub const ML_OFF_PK: usize = 84;
pub const ML_OFF_DELAY: usize = 1396;
pub const ML_OFF_READY: usize = 1404;
/// Unused on pure ML-DSA vaults. Left zero.
pub const ML_OFF_BACKUP_ED: usize = 1412;
pub const ML_OFF_BACKUP_PK: usize = 1444;
/// Unused on pure ML-DSA vaults. Left zero.
pub const ML_OFF_PENDING_ED: usize = 2756;
pub const ML_OFF_PENDING_PK: usize = 2788;
pub const ML_OFF_PENDING_HASH: usize = 4100;
pub const ML_OFF_RENT_PAYER: usize = 4132;
/// Compact ML-DSA account before the prepared-key extension.
pub const VAULT_LEN_MLDSA_COMPACT: usize = 4164;
pub const ML_OFF_PREPARED_READY: usize = 4164;
/// 4-byte aligned start of the prepared key (pads one byte after the ready flag).
pub const ML_OFF_PREPARED: usize = 4168;
pub const VAULT_LEN_MLDSA: usize = ML_OFF_PREPARED + MLDSA_PREPARED_LEN; // 24712
/// Backup prepared-ready flag. Same numeric value as [`VAULT_LEN_MLDSA`].
pub const ML_OFF_BACKUP_PREPARED_READY: usize = VAULT_LEN_MLDSA; // 24712
/// 4-byte aligned start of the backup prepared key.
pub const ML_OFF_BACKUP_PREPARED: usize = 24716;
/// Full ML-DSA account with primary and backup prepared keys.
pub const VAULT_LEN_MLDSA_FULL: usize = ML_OFF_BACKUP_PREPARED + MLDSA_PREPARED_LEN; // 45260
/// Solana's per-instruction account data growth cap.
pub const MAX_PERMITTED_DATA_INCREASE: usize = 10_240;

const _: () = assert!(ML_OFF_RENT_PAYER + 32 == VAULT_LEN_MLDSA_COMPACT);
const _: () = assert!(ML_OFF_PREPARED % 4 == 0);
const _: () = assert!(VAULT_LEN_MLDSA == 24_712);
const _: () = assert!(ML_OFF_BACKUP_PREPARED_READY == 24_712);
const _: () = assert!(ML_OFF_BACKUP_PREPARED % 4 == 0);
const _: () = assert!(VAULT_LEN_MLDSA_FULL == 45_260);
const _: () = assert!(MLDSA_PREPARED_LEN == PreparedVerifyingKey::<false>::BYTE_LEN);
const _: () = assert!(MLDSA_PK_LEN == VerifyingKey::<false>::BYTE_LEN);
const _: () = assert!(MLDSA_SIG_LEN == MlDsaSignature::BYTE_LEN);

const SYSTEM: Address = Address::new_from_array([0u8; 32]);
const TOKEN: Address = Address::new_from_array([
    6, 221, 246, 225, 215, 101, 161, 147, 217, 203, 225, 70, 206, 235, 121, 172, 28, 180, 133, 237,
    95, 91, 55, 145, 58, 140, 245, 133, 126, 255, 0, 169,
]);
const TOKEN_2022: Address = Address::new_from_array([
    6, 221, 246, 225, 238, 117, 143, 222, 24, 66, 93, 188, 228, 108, 205, 218, 182, 26, 252, 77,
    131, 185, 13, 39, 254, 189, 249, 40, 216, 161, 139, 252,
]);

#[allow(dead_code)]
const HEADER: usize = 1 + 8 + 8 + 64 + FALCON_512_SIGNATURE_LEN;
const MAX_CPI_IX: usize = 8;
const MAX_CPI_ACCOUNTS: usize = 64;

pub fn pq_scheme_supported(scheme: u8) -> bool {
    match scheme {
        SCHEME_FALCON_512 | SCHEME_ML_DSA_44 => true,
        _ => false,
    }
}

pub fn pq_sig_len(scheme: u8) -> Option<usize> {
    match scheme {
        SCHEME_FALCON_512 => Some(FALCON_512_SIGNATURE_LEN),
        SCHEME_ML_DSA_44 => Some(MLDSA_SIG_LEN),
        _ => None,
    }
}

/// Spendable SOL. System-owned and empty, so a System transfer can debit it.
/// Seeds: "purse" || vault address || bump. The program signs for it.
pub fn find_purse_pda(program_id: &[u8; 32], vault: &[u8; 32]) -> Option<([u8; 32], u8)> {
    let mut bump = 255u8;
    loop {
        let bump_seed = [bump];
        let hash = hashv(&[
            b"purse",
            vault,
            &bump_seed,
            program_id,
            b"ProgramDerivedAddress",
        ]);
        if !Address::new_from_array(hash).is_on_curve() {
            return Some((hash, bump));
        }
        bump = bump.checked_sub(1)?;
    }
}

pub fn find_vault_pda(program_id: &[u8; 32], vault_id: &[u8; 32]) -> Option<([u8; 32], u8)> {
    let mut bump = 255u8;
    loop {
        let bump_seed = [bump];
        let hash = hashv(&[
            b"vault",
            vault_id,
            &bump_seed,
            program_id,
            b"ProgramDerivedAddress",
        ]);
        if !Address::new_from_array(hash).is_on_curve() {
            return Some((hash, bump));
        }
        bump = bump.checked_sub(1)?;
    }
}

/// `domain || digest`, at most 64 bytes. Returns the used length.
pub fn bind_message(domain: &[u8], digest: &[u8; 32], out: &mut [u8; 64]) -> usize {
    let n = domain.len() + 32;
    out[..domain.len()].copy_from_slice(domain);
    out[domain.len()..n].copy_from_slice(digest);
    n
}

pub fn spend_digest(vault: &[u8; 32], tag: u8, nonce: u64, expiry: u64, action: &[u8]) -> [u8; 32] {
    hashv(&[vault, &[tag], &nonce.to_le_bytes(), &expiry.to_le_bytes(), action])
}

/// v2 preimage. Program id and cluster sit in front of the v1 fields so a
/// signature cannot move to another deployment or another cluster.
pub fn spend_digest_v2(
    program_id: &[u8; 32],
    cluster: &[u8; 32],
    vault: &[u8; 32],
    tag: u8,
    nonce: u64,
    expiry: u64,
    action: &[u8],
) -> [u8; 32] {
    hashv(&[
        program_id,
        cluster,
        vault,
        &[tag],
        &nonce.to_le_bytes(),
        &expiry.to_le_bytes(),
        action,
    ])
}

/// One inner instruction, as the signer committed it: program, then each
/// account pubkey with its flags, then the instruction data.
#[inline(never)]
pub fn ix_binding(program: &[u8; 32], keys: &[([u8; 32], u8)], data: &[u8]) -> [u8; 32] {
    let n_acc = [keys.len() as u8];
    let len = (data.len() as u16).to_le_bytes();
    let mut flags = [0u8; MAX_CPI_ACCOUNTS];
    for (i, (_, flag)) in keys.iter().enumerate() {
        flags[i] = *flag;
    }
    let mut bufs: [&[u8]; 136] = [&[]; 136];
    let mut n = 0;
    bufs[n] = program;
    n += 1;
    bufs[n] = &n_acc;
    n += 1;
    for i in 0..keys.len() {
        bufs[n] = &keys[i].0;
        n += 1;
        bufs[n] = &flags[i..i + 1];
        n += 1;
    }
    bufs[n] = &len;
    n += 1;
    bufs[n] = data;
    n += 1;
    hashv(&bufs[..n])
}

/// Hash of every inner instruction. The CPI action ends with these 32 bytes.
pub fn cpi_binding(ix_hashes: &[[u8; 32]], count: usize) -> [u8; 32] {
    let n_ix = [count as u8];
    let mut bufs: [&[u8]; 9] = [&[]; 9];
    bufs[0] = &n_ix;
    for i in 0..count {
        bufs[i + 1] = &ix_hashes[i];
    }
    hashv(&bufs[..count + 1])
}

/// LEGACY. sha256(new ed25519 || falcon wire). The both-signature step commits this, not the key bytes.
pub fn pending_hash(ed: &[u8; 32], wire: &[u8]) -> [u8; 32] {
    hashv(&[ed, wire])
}

/// sha256(pk). Scheme-2 rotate and set-recovery commit this hash of the staged ML-DSA key.
pub fn mldsa_pending_hash(pk: &[u8]) -> [u8; 32] {
    hashv(&[pk])
}

/// sha256("aetherbase-vault-mldsa-id-v1" || pk). Stored at [`OFF_ID`]; the PDA is derived from this, not from an Ed25519 key.
pub fn mldsa_vault_id(pk: &[u8]) -> [u8; 32] {
    hashv(&[MLDSA_ID_DOMAIN, pk])
}

/// LEGACY. sha256(vault || current ed25519 || new ed25519 || falcon wire), then [`STAGE_DOMAIN`].
pub fn stage_digest(vault: &[u8; 32], current_ed: &[u8; 32], new_ed: &[u8; 32], wire: &[u8]) -> [u8; 32] {
    hashv(&[vault, current_ed, new_ed, wire])
}

/// sha256(vault || current mldsa pk || new mldsa pk), then [`STAGE_DOMAIN`].
pub fn stage_digest_mldsa(vault: &[u8; 32], current_pk: &[u8], new_pk: &[u8]) -> [u8; 32] {
    hashv(&[vault, current_pk, new_pk])
}

pub fn init_digest(
    program_id: &[u8; 32],
    ed25519: &[u8; 32],
    falcon_wire: &[u8],
    delay: u64,
    lamports: u64,
) -> [u8; 32] {
    hashv(&[
        program_id,
        ed25519,
        falcon_wire,
        &delay.to_le_bytes(),
        &lamports.to_le_bytes(),
    ])
}

/// Falcon and prepared ML-DSA verify are stack-only (`no_allocator`). Compact-key
/// ML-DSA expansion used to need the 256 KB heap; prepared keys do not.
pub fn process_instruction(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    let tag = *data.first().ok_or(ProgramError::InvalidInstructionData)?;
    match tag {
        0 => init(program_id, accounts, data),
        1 | 2 | 3 | 6 => spend(program_id, accounts, data, tag),
        4 => measure(accounts, data),
        5 => stage(program_id, accounts, data),
        7 => init_mldsa(program_id, accounts, data),
        8 => expand_mldsa(program_id, accounts, data),
        9 => enable_multisig(program_id, accounts, data),
        10 => accept_invite(program_id, accounts, data),
        11 => create_proposal(program_id, accounts, data),
        12 => approve_proposal(program_id, accounts, data),
        13 => execute_proposal(program_id, accounts, data),
        14 => cancel_proposal(program_id, accounts, data),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

/// LEGACY Falcon create — **refused**. Existing scheme-1 vaults keep working for
/// spend/close/recovery; new vaults must use [`init_mldsa`] (tag 7).
#[inline(never)]
fn init(_program_id: &Address, _accounts: &mut [AccountView], _data: &[u8]) -> ProgramResult {
    Err(ProgramError::Custom(E_SCHEME))
}

#[allow(dead_code)] // Kept as reference for the LEGACY layout / tests that build Falcon accounts off-chain.
fn init_falcon_legacy(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    if data.len() != 1 + 32 + FALCON_512_PUBKEY_LEN + 8 + 8 + 64 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let ed: [u8; 32] = data[1..33].try_into().unwrap();
    let wire = &data[33..33 + FALCON_512_PUBKEY_LEN];
    let delay = u64::from_le_bytes(data[930..938].try_into().unwrap());
    let lamports = u64::from_le_bytes(data[938..946].try_into().unwrap());
    let sig: [u8; 64] = data[946..1010].try_into().unwrap();

    // Parsed only to reject a malformed key before the signature check. The
    // prepared bytes are written later, in their own frame.
    let _ = Falcon512Pubkey::<false>::try_from(wire)?;

    let digest = init_digest(program_id.as_array(), &ed, wire, delay, lamports);
    let mut msg = [0u8; 64];
    let n = bind_message(INIT_DOMAIN, &digest, &mut msg);
    verify_ed25519(&ed, &sig, &msg[..n])?;

    let min = Rent::get()?.try_minimum_balance(VAULT_LEN).map_err(|_| ProgramError::InvalidArgument)?;
    if lamports < min {
        return Err(ProgramError::Custom(E_RENT));
    }
    let (pda, bump) = find_vault_pda(program_id.as_array(), &ed).ok_or(ProgramError::Custom(E_PDA))?;
    let [payer, vault, system] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !payer.is_signer() || !payer.is_writable() || !vault.is_writable() {
        return Err(ProgramError::InvalidAccountData);
    }
    if vault.address() != &Address::new_from_array(pda) || system.address() != &SYSTEM {
        return Err(ProgramError::Custom(E_PDA));
    }
    if vault.owned_by(program_id) {
        return Err(ProgramError::AccountAlreadyInitialized);
    }

    let payer_key = *payer.address().as_array();
    let bump_seed = [bump];
    let seeds = [
        Seed::from(b"vault".as_slice()),
        Seed::from(ed.as_slice()),
        Seed::from(bump_seed.as_slice()),
    ];
    let signer = Signer::from(&seeds);
    pinocchio_system::instructions::CreateAccount {
        from: payer,
        to: vault,
        lamports,
        space: VAULT_LEN as u64,
        owner: program_id,
    }
    .invoke_signed(&[signer])?;

    {
        let mut body = vault.try_borrow_mut()?;
        body[..8].copy_from_slice(DISC);
        body[OFF_VERSION] = 1;
        body[OFF_SCHEME] = SCHEME_FALCON_512;
        body[OFF_BUMP] = bump;
        body[OFF_ID..OFF_ID + 32].copy_from_slice(&ed);
        body[OFF_ED..OFF_ED + 32].copy_from_slice(&ed);
        body[OFF_DELAY..OFF_DELAY + 8].copy_from_slice(&delay.to_le_bytes());
        body[OFF_RENT_PAYER..OFF_RENT_PAYER + 32].copy_from_slice(&payer_key);
        prepare_into(wire, &mut body[OFF_FALCON..OFF_FALCON + 1024])?;
    }
    Ok(())
}

/// Prepares a Falcon wire key into `dest` (1024 bytes). Own frame: the prepared
/// key is too large to share a stack frame with the caller.
#[inline(never)]
pub fn prepare_into(wire: &[u8], dest: &mut [u8]) -> ProgramResult {
    let prepared = Falcon512Pubkey::<false>::try_from(wire)?.try_prepare_pubkey()?;
    dest.copy_from_slice(prepared.as_bytes());
    Ok(())
}

/// Tag 7. Pure ML-DSA create: compact account under the +10,240 growth cap.
/// PDA is bound to [`mldsa_vault_id`](pk), so a fee payer cannot swap the key
/// without missing the account the client put in the transaction. No Ed25519
/// vault signature. Tag 8 must run before the first spend.
#[inline(never)]
fn init_mldsa(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    const BODY: usize = 1 + MLDSA_PK_LEN + 8 + 8;
    if data.len() != BODY {
        return Err(ProgramError::InvalidInstructionData);
    }
    let pk_bytes: [u8; MLDSA_PK_LEN] = data[1..1 + MLDSA_PK_LEN].try_into().unwrap();
    let delay = u64::from_le_bytes(data[1 + MLDSA_PK_LEN..1 + MLDSA_PK_LEN + 8].try_into().unwrap());
    let lamports = u64::from_le_bytes(data[1 + MLDSA_PK_LEN + 8..BODY].try_into().unwrap());

    if mldsa_forgeable(&pk_bytes) {
        return Err(ProgramError::Custom(E_MLDSA));
    }
    let _ = VerifyingKey::<false>::ref_from_bytes(&pk_bytes).map_err(|_| ProgramError::Custom(E_MLDSA))?;

    let id = mldsa_vault_id(&pk_bytes);
    // Rent for the FULL prepared size (primary + backup) so recovery can arm
    // without a later top-up. Compact create still allocates only ML_OFF_PREPARED.
    let min = Rent::get()?
        .try_minimum_balance(VAULT_LEN_MLDSA_FULL)
        .map_err(|_| ProgramError::InvalidArgument)?;
    if lamports < min {
        return Err(ProgramError::Custom(E_RENT));
    }
    let (pda, bump) = find_vault_pda(program_id.as_array(), &id).ok_or(ProgramError::Custom(E_PDA))?;
    let [payer, vault, system] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !payer.is_signer() || !payer.is_writable() || !vault.is_writable() {
        return Err(ProgramError::InvalidAccountData);
    }
    if vault.address() != &Address::new_from_array(pda) || system.address() != &SYSTEM {
        return Err(ProgramError::Custom(E_PDA));
    }
    if vault.owned_by(program_id) {
        return Err(ProgramError::AccountAlreadyInitialized);
    }

    let payer_key = *payer.address().as_array();
    let bump_seed = [bump];
    let seeds = [
        Seed::from(b"vault".as_slice()),
        Seed::from(id.as_slice()),
        Seed::from(bump_seed.as_slice()),
    ];
    let signer = Signer::from(&seeds);
    // Compact size only: creating 24,712 bytes in one instruction hits InvalidRealloc.
    pinocchio_system::instructions::CreateAccount {
        from: payer,
        to: vault,
        lamports,
        space: ML_OFF_PREPARED as u64,
        owner: program_id,
    }
    .invoke_signed(&[signer])?;

    {
        let mut body = vault.try_borrow_mut()?;
        body[..8].copy_from_slice(DISC);
        body[OFF_VERSION] = 1;
        body[OFF_SCHEME] = SCHEME_ML_DSA_44;
        body[OFF_BUMP] = bump;
        body[OFF_ID..OFF_ID + 32].copy_from_slice(&id);
        // OFF_ED left zero: pure ML-DSA has no vault Ed25519 key.
        body[ML_OFF_PK..ML_OFF_PK + MLDSA_PK_LEN].copy_from_slice(&pk_bytes);
        body[ML_OFF_DELAY..ML_OFF_DELAY + 8].copy_from_slice(&delay.to_le_bytes());
        body[ML_OFF_RENT_PAYER..ML_OFF_RENT_PAYER + 32].copy_from_slice(&payer_key);
        body[ML_OFF_PREPARED_READY] = 0;
    }
    Ok(())
}

/// Tag 8. Anyone may call. Grows and prepares the primary ML-DSA key, then (after
/// set_recovery) grows to [`VAULT_LEN_MLDSA_FULL`] and prepares the backup key.
/// Also grows member `mprep` PDAs created by [`multisig_mldsa::accept_invite_mldsa`].
#[inline(never)]
fn expand_mldsa(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    if data != [8] {
        return Err(ProgramError::InvalidInstructionData);
    }
    let vault = accounts.first_mut().ok_or(ProgramError::NotEnoughAccountKeys)?;
    if !vault.is_writable() || !vault.owned_by(program_id) {
        return Err(ProgramError::InvalidAccountData);
    }
    let is_vault = {
        let body = vault.try_borrow()?;
        body.len() >= 8 && &body[..8] == DISC
    };
    if !is_vault {
        return multisig_mldsa::expand_mprep(program_id, accounts);
    }
    {
        let body = vault.try_borrow()?;
        if body[OFF_SCHEME] != SCHEME_ML_DSA_44 {
            return Err(ProgramError::Custom(E_SCHEME));
        }
    }

    // Phase 1: grow to primary size and prepare the owner key.
    let len = vault.try_borrow()?.len();
    if len < VAULT_LEN_MLDSA {
        let next = (len + MAX_PERMITTED_DATA_INCREASE).min(VAULT_LEN_MLDSA);
        vault.resize(next)?;
        let len = vault.try_borrow()?.len();
        if len < VAULT_LEN_MLDSA {
            return Ok(());
        }
        let mut body = vault.try_borrow_mut()?;
        if body[ML_OFF_PREPARED_READY] != 1 {
            let pk_bytes: [u8; MLDSA_PK_LEN] = body[ML_OFF_PK..ML_OFF_PK + MLDSA_PK_LEN].try_into().unwrap();
            prepare_mldsa_into(&pk_bytes, &mut body[ML_OFF_PREPARED..ML_OFF_PREPARED + MLDSA_PREPARED_LEN])?;
            body[ML_OFF_PREPARED_READY] = 1;
        }
        return Ok(());
    }

    // Primary ready. Phase 2: if a backup compact pk is set, grow and prepare it.
    let need_backup = {
        let body = vault.try_borrow()?;
        let backup_pk = &body[ML_OFF_BACKUP_PK..ML_OFF_BACKUP_PK + MLDSA_PK_LEN];
        let has_backup = backup_pk.iter().any(|b| *b != 0);
        let ready = body.len() >= VAULT_LEN_MLDSA_FULL && body[ML_OFF_BACKUP_PREPARED_READY] == 1;
        has_backup && !ready
    };
    if !need_backup {
        return Ok(());
    }
    let len = vault.try_borrow()?.len();
    if len < VAULT_LEN_MLDSA_FULL {
        let next = (len + MAX_PERMITTED_DATA_INCREASE).min(VAULT_LEN_MLDSA_FULL);
        vault.resize(next)?;
        if vault.try_borrow()?.len() < VAULT_LEN_MLDSA_FULL {
            return Ok(());
        }
    }
    let mut body = vault.try_borrow_mut()?;
    if body[ML_OFF_BACKUP_PREPARED_READY] == 1 {
        return Ok(());
    }
    let pk_bytes: [u8; MLDSA_PK_LEN] = body[ML_OFF_BACKUP_PK..ML_OFF_BACKUP_PK + MLDSA_PK_LEN]
        .try_into()
        .unwrap();
    prepare_mldsa_into(
        &pk_bytes,
        &mut body[ML_OFF_BACKUP_PREPARED..ML_OFF_BACKUP_PREPARED + MLDSA_PREPARED_LEN],
    )?;
    body[ML_OFF_BACKUP_PREPARED_READY] = 1;
    Ok(())
}

#[inline(never)]
fn measure(accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let vault = accounts.first_mut().ok_or(ProgramError::NotEnoughAccountKeys)?;
    let body = vault.try_borrow()?;
    expect_disc(&body)?;
    let scheme = body[OFF_SCHEME];
    let sig_len = pq_sig_len(scheme).ok_or(ProgramError::Custom(E_SCHEME))?;
    if data.len() < 1 + sig_len {
        return Err(ProgramError::InvalidInstructionData);
    }
    let sig = &data[1..1 + sig_len];
    let msg = &data[1 + sig_len..];
    match scheme {
        SCHEME_FALCON_512 => verify_pq(scheme, &body[OFF_FALCON..OFF_FALCON + 1024], sig, msg),
        SCHEME_ML_DSA_44 => {
            if body[ML_OFF_PREPARED_READY] != 1 {
                return Err(ProgramError::Custom(E_MLDSA));
            }
            verify_pq(
                scheme,
                &body[ML_OFF_PREPARED..ML_OFF_PREPARED + MLDSA_PREPARED_LEN],
                sig,
                msg,
            )
        }
        _ => Err(ProgramError::Custom(E_SCHEME)),
    }
}

pub(crate) struct Auth<'a> {
    id: [u8; 32],
    bump: u8,
    action: &'a [u8],
}

#[inline(never)]
fn spend(program_id: &Address, accounts: &mut [AccountView], data: &[u8], tag: u8) -> ProgramResult {
    let vault = accounts.first_mut().ok_or(ProgramError::NotEnoughAccountKeys)?;
    let scheme = {
        let body = vault.try_borrow()?;
        expect_disc(&body)?;
        body[OFF_SCHEME]
    };
    let sig_len = pq_sig_len(scheme).ok_or(ProgramError::Custom(E_SCHEME))?;
    // Pure ML-DSA: no Ed25519 vault signature in the header.
    // LEGACY Falcon: tag | nonce | expiry | ed_sig[64] | falcon_sig | action.
    let pure = scheme == SCHEME_ML_DSA_44;
    let header = if pure {
        1 + 8 + 8 + sig_len
    } else {
        1 + 8 + 8 + 64 + sig_len
    };
    if data.len() < header {
        return Err(ProgramError::InvalidInstructionData);
    }
    let nonce = u64::from_le_bytes(data[1..9].try_into().unwrap());
    let expiry = u64::from_le_bytes(data[9..17].try_into().unwrap());
    let (ed_sig, pq_sig, action) = if pure {
        (None, &data[17..17 + sig_len], &data[header..])
    } else {
        let ed: [u8; 64] = data[17..81].try_into().unwrap();
        (Some(ed), &data[81..81 + sig_len], &data[header..])
    };

    let vault = accounts.first_mut().ok_or(ProgramError::NotEnoughAccountKeys)?;
    if tag == 1 || tag == 6 {
        refuse_direct_spend_if_multisig(vault)?;
    }
    if !vault.is_writable() || !vault.owned_by(program_id) {
        return Err(ProgramError::InvalidAccountData);
    }
    let (id, bump, stored_nonce, scheme) = {
        let body = vault.try_borrow()?;
        expect_disc(&body)?;
        let mut id = [0u8; 32];
        id.copy_from_slice(&body[OFF_ID..OFF_ID + 32]);
        (
            id,
            body[OFF_BUMP],
            u64::from_le_bytes(body[OFF_NONCE..OFF_NONCE + 8].try_into().unwrap()),
            body[OFF_SCHEME],
        )
    };
    let bump_seed = [bump];
    let pda = hashv(&[b"vault", &id, &bump_seed, program_id.as_array(), b"ProgramDerivedAddress"]);
    if vault.address().as_array() != &pda || Address::new_from_array(pda).is_on_curve() {
        return Err(ProgramError::Custom(E_PDA));
    }
    if stored_nonce != nonce {
        return Err(ProgramError::Custom(E_NONCE));
    }
    if !pq_scheme_supported(scheme) {
        return Err(ProgramError::Custom(E_SCHEME));
    }
    let slot = Clock::get()?.slot;
    // A deadline already in the past fails before the post-quantum verify.
    if expiry != 0 && slot > expiry {
        return Err(ProgramError::Custom(E_EXPIRED));
    }

    let backup = tag == 2 || tag == 3;
    let version = {
        let body = vault.try_borrow()?;
        let digest_v2 = spend_digest_v2(
            program_id.as_array(),
            &CLUSTER_ID,
            vault.address().as_array(),
            tag,
            nonce,
            expiry,
            action,
        );
        let mut msg = [0u8; 64];
        let n2 = bind_message(SIGN_DOMAIN_V2, &digest_v2, &mut msg);
        if pure {
            // Pure ML-DSA: only the prepared key authorizes. v2 only; real expiry required.
            verify_pq_key(scheme, &body, backup, pq_sig, &msg[..n2])?;
            2u8
        } else {
            // LEGACY Falcon hybrid: Ed25519 AND Falcon over the same message.
            let ed = if backup {
                &body[OFF_BACKUP_ED..OFF_BACKUP_ED + 32]
            } else {
                &body[OFF_ED..OFF_ED + 32]
            };
            let mut ed_key = [0u8; 32];
            ed_key.copy_from_slice(ed);
            if ed_key == [0u8; 32] {
                return Err(ProgramError::Custom(E_RECOVERY));
            }
            let ed_sig = ed_sig.ok_or(ProgramError::InvalidInstructionData)?;
            if verify_ed25519(&ed_key, &ed_sig, &msg[..n2]).is_ok() {
                verify_pq_key(scheme, &body, backup, pq_sig, &msg[..n2])?;
                2u8
            } else {
                let digest_v1 = spend_digest(vault.address().as_array(), tag, nonce, expiry, action);
                let n1 = bind_message(SIGN_DOMAIN, &digest_v1, &mut msg);
                verify_ed25519(&ed_key, &ed_sig, &msg[..n1])?;
                verify_pq_key(scheme, &body, backup, pq_sig, &msg[..n1])?;
                1u8
            }
        }
    };
    if version == 2 && (expiry == 0 || expiry - slot > MAX_EXPIRY_SLOTS) {
        // expiry 0 is the old "never" value. v2 refuses it, and refuses a deadline
        // further out than the short window.
        return Err(ProgramError::Custom(E_EXPIRED));
    }

    // Nonce moves before any CPI so a re-entered spend cannot replay this signature.
    {
        let mut body = vault.try_borrow_mut()?;
        let next = nonce.checked_add(1).ok_or(ProgramError::ArithmeticOverflow)?;
        body[OFF_NONCE..OFF_NONCE + 8].copy_from_slice(&next.to_le_bytes());
    }

    let auth = Auth { id, bump, action };
    match tag {
        1 => execute(accounts, &auth),
        2 => start_recovery(accounts, &auth),
        3 => finish_recovery(program_id, accounts, &auth),
        6 => close_vault(accounts, &auth),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

#[inline(never)]
pub(crate) fn execute(accounts: &mut [AccountView], auth: &Auth) -> ProgramResult {
    let kind = *auth.action.first().ok_or(ProgramError::InvalidInstructionData)?;
    match kind {
        0 => transfer_sol(accounts, auth),
        1 => transfer_spl(accounts, auth),
        2 => transfer_cpi(accounts, auth),
        3 => rotate(accounts, auth),
        4 => set_recovery(accounts, auth),
        5 => cancel_recovery(accounts, auth),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

/// Tag 6. Both signatures. The vault must hold exactly its rent, and every
/// token account in the remaining pairs must be empty. Rent goes to the
/// account stored at init, which is whoever paid it (the relayer, when the
/// relayer paid).
#[inline(never)]
fn close_vault(accounts: &mut [AccountView], auth: &Auth) -> ProgramResult {
    if auth.action != [8] {
        return Err(ProgramError::InvalidInstructionData);
    }
    if accounts.len() < 2 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let (rent_payer, space) = {
        let body = accounts[0].try_borrow()?;
        expect_disc(&body)?;
        let off = if body[OFF_SCHEME] == SCHEME_ML_DSA_44 { ML_OFF_RENT_PAYER } else { OFF_RENT_PAYER };
        let mut key = [0u8; 32];
        key.copy_from_slice(&body[off..off + 32]);
        (key, body.len())
    };
    if !accounts[0].is_writable()
        || !accounts[1].is_writable()
        || accounts[1].address().as_array() != &rent_payer
    {
        return Err(ProgramError::InvalidInstructionData);
    }
    let min = Rent::get()?.try_minimum_balance(space).map_err(|_| ProgramError::InvalidArgument)?;
    if accounts[0].lamports() != min {
        return Err(ProgramError::Custom(E_RENT));
    }
    let (purse_key, purse_bump) = find_purse_pda(accounts[0].owner().as_array(), accounts[0].address().as_array())
        .ok_or(ProgramError::Custom(E_PDA))?;
    let pair_at = if accounts.len() >= 3 && accounts[2].address().as_array() == &purse_key { 3 } else { 2 };
    if (accounts.len() - pair_at) % 2 != 0 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    if pair_at == 3 {
        let body = accounts[2].try_borrow()?;
        if !body.is_empty() || !accounts[2].owned_by(&SYSTEM) {
            return Err(ProgramError::Custom(E_CPI));
        }
        drop(body);
        let reserve = Rent::get()?.try_minimum_balance(0).map_err(|_| ProgramError::InvalidArgument)?;
        let held = accounts[2].lamports();
        if held > reserve {
            return Err(ProgramError::Custom(E_RENT));
        }
        if held > 0 {
            let vault_key = *accounts[0].address().as_array();
            system_transfer(&accounts[2], &accounts[1], held, &auth.id, auth.bump, &vault_key, purse_bump)?;
        }
    }
    let pairs = (accounts.len() - pair_at) / 2;
    for i in 0..pairs {
        close_empty_token(accounts, auth, pair_at + i * 2)?;
    }
    let refund = accounts[0].lamports();
    let next = accounts[1].lamports().checked_add(refund).ok_or(ProgramError::ArithmeticOverflow)?;
    accounts[1].set_lamports(next);
    accounts[0].set_lamports(0);
    accounts[0].close()
}

/// One pair: token program, then the token account. Amount must be zero.
/// CloseAccount (opcode 9) sends that account's rent to the stored payer.
#[inline(never)]
fn close_empty_token(accounts: &mut [AccountView], auth: &Auth, at: usize) -> ProgramResult {
    let program = Address::new_from_array(*accounts[at].address().as_array());
    if program != TOKEN && program != TOKEN_2022 {
        return Err(ProgramError::Custom(E_CPI));
    }
    let vault_key = *accounts[0].address().as_array();
    let payer_key = *accounts[1].address().as_array();
    let token_key = *accounts[at + 1].address().as_array();
    if token_key == vault_key || token_key == payer_key || !accounts[at + 1].is_writable() || !accounts[at + 1].owned_by(&program) {
        return Err(ProgramError::InvalidAccountData);
    }
    {
        let data = accounts[at + 1].try_borrow()?;
        if data.len() < 72 || data[32..64] != vault_key {
            return Err(ProgramError::InvalidAccountData);
        }
        let amount = u64::from_le_bytes(data[64..72].try_into().unwrap());
        if amount != 0 {
            return Err(ProgramError::Custom(E_CLOSE));
        }
    }
    let ix_data = [9u8];
    let metas = [
        InstructionAccount::writable(accounts[at + 1].address()),
        InstructionAccount::writable(accounts[1].address()),
        InstructionAccount::readonly_signer(accounts[0].address()),
    ];
    let ix = InstructionView { program_id: &program, data: &ix_data, accounts: &metas };
    let views: [&AccountView; 3] = [&accounts[at + 1], &accounts[1], &accounts[0]];
    with_signer(&auth.id, auth.bump, |signers| {
        invoke_signed_with_bounds::<3, &AccountView>(&ix, &views, signers)
    })
}

fn transfer_sol(accounts: &mut [AccountView], auth: &Auth) -> ProgramResult {
    if auth.action.len() != 1 + 32 + 8 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let dest_key: [u8; 32] = auth.action[1..33].try_into().unwrap();
    let lamports = u64::from_le_bytes(auth.action[33..41].try_into().unwrap());
    if accounts.len() < 3 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    if accounts[1].address().as_array() != &dest_key || accounts[2].address() != &SYSTEM || !accounts[1].is_writable() {
        return Err(ProgramError::InvalidInstructionData);
    }
    let before = snapshot(&accounts[0])?;
    // The purse is optional. A fourth account is the purse only when it is that PDA.
    // Older clients pass the fee payer there, and that send still debits the data account.
    if accounts.len() >= 4 {
        if let Some((purse_key, purse_bump)) =
            find_purse_pda(accounts[0].owner().as_array(), accounts[0].address().as_array())
        {
            if accounts[3].address().as_array() == &purse_key {
                let vault_key = *accounts[0].address().as_array();
                // A System transfer after a direct lamport edit does not balance, so
                // the payment runs first. A zero amount is only the sweep: SOL above
                // the data account's rent moves onto the purse, and nothing is sent.
                // The rent floor comes from the rent sysvar.
                if lamports == 0 {
                    let (head, tail) = accounts.split_at_mut(3);
                    sweep_excess(&mut head[0], &mut tail[0])?;
                    return ensure_unchanged(&head[0], &before);
                }
                let reserve = Rent::get()?.try_minimum_balance(0).map_err(|_| ProgramError::InvalidArgument)?;
                let have = accounts[3].lamports();
                let left = have.checked_sub(lamports).ok_or(ProgramError::InsufficientFunds)?;
                if left < reserve {
                    return Err(ProgramError::Custom(E_RENT));
                }
                system_transfer(&accounts[3], &accounts[1], lamports, &auth.id, auth.bump, &vault_key, purse_bump)?;
                let (left_acc, right_acc) = accounts.split_at_mut(3);
                sweep_excess(&mut left_acc[0], &mut right_acc[0])?;
                return ensure_unchanged(&left_acc[0], &before);
            }
        }
    }
    // Older clients debit the data account directly. That still cannot be a System transfer.
    let from_bal = accounts[0].lamports();
    let next = from_bal.checked_sub(lamports).ok_or(ProgramError::InsufficientFunds)?;
    let space = accounts[0].try_borrow()?.len();
    let min = Rent::get()?.try_minimum_balance(space).map_err(|_| ProgramError::InvalidArgument)?;
    if next < min {
        return Err(ProgramError::Custom(E_RENT));
    }
    let dest_next = accounts[1].lamports().checked_add(lamports).ok_or(ProgramError::ArithmeticOverflow)?;
    accounts[0].set_lamports(next);
    accounts[1].set_lamports(dest_next);
    ensure_unchanged(&accounts[0], &before)
}

fn transfer_spl(accounts: &mut [AccountView], auth: &Auth) -> ProgramResult {
    if auth.action.len() != 1 + 32 + 32 + 32 + 8 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let token_program = Address::new_from_array(auth.action[1..33].try_into().unwrap());
    if token_program != TOKEN && token_program != TOKEN_2022 {
        return Err(ProgramError::Custom(E_CPI));
    }
    let source_key: [u8; 32] = auth.action[33..65].try_into().unwrap();
    let dest_key: [u8; 32] = auth.action[65..97].try_into().unwrap();
    let amount = u64::from_le_bytes(auth.action[97..105].try_into().unwrap());
    let [vault, source, dest, program, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if source.address().as_array() != &source_key
        || dest.address().as_array() != &dest_key
        || program.address() != &token_program
        || !source.is_writable()
        || !dest.is_writable()
    {
        return Err(ProgramError::InvalidInstructionData);
    }
    let mut ix_data = [0u8; 9];
    ix_data[0] = 3; // spl-token Transfer
    ix_data[1..9].copy_from_slice(&amount.to_le_bytes());
    let metas = [
        InstructionAccount::writable(source.address()),
        InstructionAccount::writable(dest.address()),
        InstructionAccount::readonly_signer(vault.address()),
    ];
    let ix = InstructionView { program_id: &token_program, data: &ix_data, accounts: &metas };
    let before = snapshot(vault)?;
    let views: [&AccountView; 3] = [source, dest, vault];
    with_signer(&auth.id, auth.bump, |signers| {
        invoke_signed_with_bounds::<3, &AccountView>(&ix, &views, signers)
    })?;
    ensure_unchanged(vault, &before)
}

fn transfer_cpi(accounts: &mut [AccountView], auth: &Auth) -> ProgramResult {
    if auth.action.first() != Some(&2) {
        return Err(ProgramError::InvalidInstructionData);
    }
    let mut rest = &auth.action[1..];
    let n_ix = take(&mut rest, 1)?[0] as usize;
    if n_ix == 0 || n_ix > MAX_CPI_IX {
        return Err(ProgramError::InvalidInstructionData);
    }
    let before = snapshot(&accounts[0])?;
    let vault_key = *accounts[0].address().as_array();
    let owner = *accounts[0].owner().as_array();
    let mut ix_hashes = [[0u8; 32]; MAX_CPI_IX];
    // Commit to the resolved pubkeys before any inner program runs.
    {
        let mut scan = rest;
        for i in 0..n_ix {
            ix_hashes[i] = one_cpi(&mut scan, accounts, auth, &vault_key, &owner, false)?;
        }
        if scan.len() != 32 {
            return Err(ProgramError::Custom(E_BIND));
        }
        let signed_bind: [u8; 32] = scan.try_into().unwrap();
        if signed_bind != cpi_binding(&ix_hashes, n_ix) {
            return Err(ProgramError::Custom(E_BIND));
        }
    }
    for _ in 0..n_ix {
        one_cpi(&mut rest, accounts, auth, &vault_key, &owner, true)?;
    }
    if rest.len() != 32 {
        return Err(ProgramError::Custom(E_BIND));
    }
    // After the inner calls, so a sweep cannot make the runtime reject the CPI.
    sweep_if_present(accounts)?;
    ensure_unchanged(&accounts[0], &before)
}

/// One inner instruction. `invoke` is false for the commitment pass.
/// Up to 32 accounts stay on the stack. A wider instruction uses the heap so
/// the 64-account CPI buffer is not a stack frame.
fn one_cpi(
    rest: &mut &[u8],
    accounts: &mut [AccountView],
    auth: &Auth,
    vault_key: &[u8; 32],
    owner: &[u8; 32],
    invoke: bool,
) -> Result<[u8; 32], ProgramError> {
    let program_index = take(rest, 1)?[0] as usize;
    let program_account = accounts.get(program_index).ok_or(ProgramError::NotEnoughAccountKeys)?;
    let program = Address::new_from_array(*program_account.address().as_array());
    if program.as_array() == owner || program.as_array() == vault_key {
        return Err(ProgramError::Custom(E_CPI));
    }
    let n_acc = take(rest, 1)?[0] as usize;
    if n_acc == 0 || n_acc > MAX_CPI_ACCOUNTS {
        return Err(ProgramError::InvalidInstructionData);
    }
    let (purse_key, purse_bump) = find_purse_pda(owner, vault_key).ok_or(ProgramError::Custom(E_PDA))?;
    if n_acc <= 32 {
        cpi_small(rest, accounts, auth, vault_key, &purse_key, purse_bump, program, n_acc, invoke)
    } else {
        cpi_wide(rest, accounts, auth, vault_key, &purse_key, purse_bump, program, n_acc, invoke)
    }
}

#[inline(never)]
fn cpi_small(
    rest: &mut &[u8],
    accounts: &mut [AccountView],
    auth: &Auth,
    vault_key: &[u8; 32],
    purse_key: &[u8; 32],
    purse_bump: u8,
    program: Address,
    n_acc: usize,
    invoke: bool,
) -> Result<[u8; 32], ProgramError> {
    const N: usize = 32;
    let mut metas: [MaybeUninit<InstructionAccount>; N] = [const { MaybeUninit::uninit() }; N];
    let mut idxs = [0usize; N];
    let mut flag_bytes = [0u8; N];
    let vault_writable = read_cpi_slots(rest, accounts, vault_key, purse_key, n_acc, &mut idxs, &mut flag_bytes, &mut metas)?;
    let len = u16::from_le_bytes(take(rest, 2)?.try_into().unwrap()) as usize;
    let ix_data = take(rest, len)?;
    check_system_cpi(&program, ix_data, accounts, &idxs[..n_acc], vault_key, purse_key, vault_writable)?;
    let hash = hash_accounts(program.as_array(), accounts, &idxs[..n_acc], &flag_bytes[..n_acc], ix_data);
    if invoke {
        // SAFETY: the first n_acc slots were written.
        let metas = unsafe { core::slice::from_raw_parts(metas.as_ptr() as *const InstructionAccount, n_acc) };
        let mut refs: [&AccountView; N] = [&accounts[0]; N];
        for i in 0..n_acc {
            refs[i] = &accounts[idxs[i]];
        }
        let ix = InstructionView { program_id: &program, data: ix_data, accounts: metas };
        with_spenders(&auth.id, auth.bump, vault_key, purse_bump, |signers| {
            invoke_signed_with_bounds::<N, &AccountView>(&ix, &refs[..n_acc], signers)
        })?;
    }
    Ok(hash)
}

/// Wider than 32 accounts. The account lists live in the heap so this frame
/// does not also hold the 64-account CPI buffer.
#[inline(never)]
fn cpi_wide(
    rest: &mut &[u8],
    accounts: &mut [AccountView],
    auth: &Auth,
    vault_key: &[u8; 32],
    purse_key: &[u8; 32],
    purse_bump: u8,
    program: Address,
    n_acc: usize,
    invoke: bool,
) -> Result<[u8; 32], ProgramError> {
    let idxs = heap_array::<usize, 64>();
    let flag_bytes = heap_array::<u8, 64>();
    let metas = heap_array::<MaybeUninit<InstructionAccount>, 64>();
    let mut vault_writable = false;
    for i in 0..n_acc {
        let idx = take(rest, 1)?[0] as usize;
        let flags = take(rest, 1)?[0];
        let acc = accounts.get(idx).ok_or(ProgramError::NotEnoughAccountKeys)?;
        let key = *acc.address().as_array();
        let is_signer = flags & 1 == 1;
        let is_writable = flags & 2 == 2;
        if is_signer && key != *vault_key && key != *purse_key && !acc.is_signer() {
            return Err(ProgramError::MissingRequiredSignature);
        }
        if key == *vault_key && is_writable {
            vault_writable = true;
        }
        idxs[i].write(idx);
        flag_bytes[i].write(flags);
        // The heap slot outlives this borrow: it is used only before the next
        // wide CPI, and the accounts stay alive through the invoke below.
        let meta = InstructionAccount::new(acc.address(), is_writable, is_signer);
        metas[i].write(unsafe { core::mem::transmute(meta) });
    }
    let idxs = unsafe { core::slice::from_raw_parts(idxs.as_ptr() as *const usize, n_acc) };
    let flag_bytes = unsafe { core::slice::from_raw_parts(flag_bytes.as_ptr() as *const u8, n_acc) };
    let len = u16::from_le_bytes(take(rest, 2)?.try_into().unwrap()) as usize;
    let ix_data = take(rest, len)?;
    check_system_cpi(&program, ix_data, accounts, idxs, vault_key, purse_key, vault_writable)?;
    let hash = hash_accounts(program.as_array(), accounts, idxs, flag_bytes, ix_data);
    if invoke {
        let refs = heap_array::<MaybeUninit<&AccountView>, 64>();
        for i in 0..n_acc {
            let view: &AccountView = &accounts[idxs[i]];
            refs[i].write(unsafe { core::mem::transmute(view) });
        }
        let metas = unsafe { core::slice::from_raw_parts(metas.as_ptr() as *const InstructionAccount, n_acc) };
        let refs = unsafe { core::slice::from_raw_parts(refs.as_ptr() as *const &AccountView, n_acc) };
        let ix = InstructionView { program_id: &program, data: ix_data, accounts: metas };
        with_spenders(&auth.id, auth.bump, vault_key, purse_bump, |signers| invoke64(&ix, refs, signers))?;
    }
    Ok(hash)
}

/// The 64-account syscall buffer is about 3.5 KB, so it is the only large
/// object in this frame.
#[inline(never)]
fn invoke64(ix: &InstructionView, refs: &[&AccountView], signers: &[Signer]) -> ProgramResult {
    invoke_signed_with_bounds::<64, &AccountView>(ix, refs, signers)
}

#[cfg(target_os = "solana")]
fn heap_array<T, const N: usize>() -> &'static mut [MaybeUninit<T>; N] {
    unsafe {
        // The runtime zeros the heap. The first word is the bump, so a
        // re-entered call does not reuse a buffer that is still live.
        let bump = pinocchio::entrypoint::HEAP_START_ADDRESS as *mut usize;
        let mut off = *bump;
        if off == 0 {
            off = core::mem::size_of::<usize>();
        }
        let align = core::mem::align_of::<[MaybeUninit<T>; N]>();
        let size = core::mem::size_of::<[MaybeUninit<T>; N]>();
        let start = (off + align - 1) & !(align - 1);
        *bump = start + size;
        allocate_unchecked(start)
    }
}

#[cfg(not(target_os = "solana"))]
fn heap_array<T, const N: usize>() -> &'static mut [MaybeUninit<T>; N] {
    let mut items = Vec::with_capacity(N);
    for _ in 0..N {
        items.push(MaybeUninit::uninit());
    }
    let boxed: Box<[MaybeUninit<T>; N]> = items.into_boxed_slice().try_into().ok().unwrap();
    Box::leak(boxed)
}

fn read_cpi_slots<'a>(
    rest: &mut &[u8],
    accounts: &'a [AccountView],
    vault_key: &[u8; 32],
    purse_key: &[u8; 32],
    n_acc: usize,
    idxs: &mut [usize],
    flag_bytes: &mut [u8],
    metas: &mut [MaybeUninit<InstructionAccount<'a>>],
) -> Result<bool, ProgramError> {
    let mut vault_writable = false;
    for i in 0..n_acc {
        let idx = take(rest, 1)?[0] as usize;
        let flags = take(rest, 1)?[0];
        flag_bytes[i] = flags;
        let acc = accounts.get(idx).ok_or(ProgramError::NotEnoughAccountKeys)?;
        let key = *acc.address().as_array();
        let is_signer = flags & 1 == 1;
        let is_writable = flags & 2 == 2;
        if is_signer && key != *vault_key && key != *purse_key && !acc.is_signer() {
            return Err(ProgramError::MissingRequiredSignature);
        }
        if key == *vault_key && is_writable {
            vault_writable = true;
        }
        metas[i].write(InstructionAccount::new(acc.address(), is_writable, is_signer));
        idxs[i] = idx;
    }
    Ok(vault_writable)
}

fn check_system_cpi(
    program: &Address,
    ix_data: &[u8],
    accounts: &[AccountView],
    idxs: &[usize],
    vault_key: &[u8; 32],
    purse_key: &[u8; 32],
    vault_writable: bool,
) -> ProgramResult {
    if *program != SYSTEM {
        return Ok(());
    }
    // Assign or allocate would hand an account to another program. A transfer
    // or create may be funded only by the purse: the vault account has data.
    let op = if ix_data.len() < 4 { u32::MAX } else { u32::from_le_bytes(ix_data[..4].try_into().unwrap()) };
    let source = *accounts.get(idxs[0]).ok_or(ProgramError::NotEnoughAccountKeys)?.address().as_array();
    let funded_by_purse = source == *purse_key && (op == 0 || op == 2);
    if source == *vault_key || vault_writable || !funded_by_purse {
        Err(ProgramError::Custom(E_CPI))
    } else {
        Ok(())
    }
}

/// Same bytes as [`ix_binding`], without a second copy of every pubkey.
#[inline(never)]
fn hash_accounts(program: &[u8; 32], accounts: &[AccountView], idxs: &[usize], flags: &[u8], data: &[u8]) -> [u8; 32] {
    let n_acc = [idxs.len() as u8];
    let len = (data.len() as u16).to_le_bytes();
    let mut bufs: [&[u8]; 136] = [&[]; 136];
    let mut n = 0;
    bufs[n] = program;
    n += 1;
    bufs[n] = &n_acc;
    n += 1;
    for i in 0..idxs.len() {
        bufs[n] = accounts[idxs[i]].address().as_array();
        n += 1;
        bufs[n] = &flags[i..i + 1];
        n += 1;
    }
    bufs[n] = &len;
    n += 1;
    bufs[n] = data;
    n += 1;
    hashv(&bufs[..n])
}

fn verify_pq_key(scheme: u8, body: &[u8], backup: bool, sig: &[u8], message: &[u8]) -> ProgramResult {
    if scheme == SCHEME_ML_DSA_44 {
        if backup {
            if body.len() < VAULT_LEN_MLDSA_FULL || body[ML_OFF_BACKUP_PREPARED_READY] != 1 {
                return Err(ProgramError::Custom(E_MLDSA));
            }
            return verify_pq(
                scheme,
                &body[ML_OFF_BACKUP_PREPARED..ML_OFF_BACKUP_PREPARED + MLDSA_PREPARED_LEN],
                sig,
                message,
            );
        }
        if body[ML_OFF_PREPARED_READY] != 1 {
            return Err(ProgramError::Custom(E_MLDSA));
        }
        verify_pq(
            scheme,
            &body[ML_OFF_PREPARED..ML_OFF_PREPARED + MLDSA_PREPARED_LEN],
            sig,
            message,
        )
    } else {
        // LEGACY Falcon prepared key.
        let off = if backup { OFF_BACKUP_FALCON } else { OFF_FALCON };
        verify_pq(scheme, &body[off..off + 1024], sig, message)
    }
}

/// Tag 5. Stages a new key into the pending slots.
/// LEGACY Falcon: Ed25519 signs; Falcon commits later over [`pending_hash`].
/// Pure ML-DSA: current prepared key signs `new_pk`; hash is [`mldsa_pending_hash`].
#[inline(never)]
fn stage(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let vault = accounts.first_mut().ok_or(ProgramError::NotEnoughAccountKeys)?;
    if !vault.is_writable() || !vault.owned_by(program_id) {
        return Err(ProgramError::InvalidAccountData);
    }
    let scheme = {
        let body = vault.try_borrow()?;
        expect_disc(&body)?;
        body[OFF_SCHEME]
    };
    if scheme == SCHEME_ML_DSA_44 {
        const NEED: usize = 1 + MLDSA_PK_LEN + MLDSA_SIG_LEN;
        if data.len() != NEED {
            return Err(ProgramError::InvalidInstructionData);
        }
        let new_pk: [u8; MLDSA_PK_LEN] = data[1..1 + MLDSA_PK_LEN].try_into().unwrap();
        let sig = &data[1 + MLDSA_PK_LEN..NEED];
        if mldsa_forgeable(&new_pk) {
            return Err(ProgramError::Custom(E_MLDSA));
        }
        let _ = VerifyingKey::<false>::ref_from_bytes(&new_pk).map_err(|_| ProgramError::Custom(E_MLDSA))?;
        let vault_key = *vault.address().as_array();
        let (current_pk, prepared_ok) = {
            let body = vault.try_borrow()?;
            let mut pk = [0u8; MLDSA_PK_LEN];
            pk.copy_from_slice(&body[ML_OFF_PK..ML_OFF_PK + MLDSA_PK_LEN]);
            (pk, body[ML_OFF_PREPARED_READY] == 1)
        };
        if !prepared_ok || current_pk == [0u8; MLDSA_PK_LEN] {
            return Err(ProgramError::Custom(E_MLDSA));
        }
        let digest = stage_digest_mldsa(&vault_key, &current_pk, &new_pk);
        let mut msg = [0u8; 64];
        let n = bind_message(STAGE_DOMAIN, &digest, &mut msg);
        {
            let body = vault.try_borrow()?;
            verify_pq(
                SCHEME_ML_DSA_44,
                &body[ML_OFF_PREPARED..ML_OFF_PREPARED + MLDSA_PREPARED_LEN],
                sig,
                &msg[..n],
            )?;
        }
        let mut body = vault.try_borrow_mut()?;
        body[ML_OFF_PENDING_PK..ML_OFF_PENDING_PK + MLDSA_PK_LEN].copy_from_slice(&new_pk);
        let hash = mldsa_pending_hash(&new_pk);
        body[ML_OFF_PENDING_HASH..ML_OFF_PENDING_HASH + 32].copy_from_slice(&hash);
        return Ok(());
    }

    // LEGACY Falcon stage.
    require_falcon(vault)?;
    if data.len() != 1 + 32 + FALCON_512_PUBKEY_LEN + 64 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let new_ed: [u8; 32] = data[1..33].try_into().unwrap();
    let wire = &data[33..33 + FALCON_512_PUBKEY_LEN];
    let sig: [u8; 64] = data[930..994].try_into().unwrap();
    if new_ed == [0u8; 32] {
        return Err(ProgramError::Custom(E_RECOVERY));
    }
    let _ = Falcon512Pubkey::<false>::try_from(wire)?;
    let vault_key = *vault.address().as_array();
    let current_ed = {
        let body = vault.try_borrow()?;
        expect_disc(&body)?;
        let mut ed = [0u8; 32];
        ed.copy_from_slice(&body[OFF_ED..OFF_ED + 32]);
        ed
    };
    let digest = stage_digest(&vault_key, &current_ed, &new_ed, wire);
    let mut msg = [0u8; 64];
    let n = bind_message(STAGE_DOMAIN, &digest, &mut msg);
    verify_ed25519(&current_ed, &sig, &msg[..n])?;
    let mut body = vault.try_borrow_mut()?;
    body[OFF_PENDING_ED..OFF_PENDING_ED + 32].copy_from_slice(&new_ed);
    prepare_into(wire, &mut body[OFF_PENDING_FALCON..OFF_PENDING_FALCON + 1024])?;
    let hash = pending_hash(&new_ed, wire);
    body[OFF_PENDING_HASH..OFF_PENDING_HASH + 32].copy_from_slice(&hash);
    Ok(())
}

#[inline(never)]
fn rotate(accounts: &mut [AccountView], auth: &Auth) -> ProgramResult {
    if auth.action.len() != 1 + 32 || auth.action[0] != 3 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let scheme = {
        let body = accounts[0].try_borrow()?;
        expect_disc(&body)?;
        body[OFF_SCHEME]
    };
    if scheme == SCHEME_ML_DSA_44 {
        let mut body = accounts[0].try_borrow_mut()?;
        require_pending_mldsa(&body, &auth.action[1..33])?;
        copy_bytes(&mut body, ML_OFF_PENDING_PK, ML_OFF_PK, MLDSA_PK_LEN);
        body[ML_OFF_PREPARED_READY] = 0;
        if body.len() > ML_OFF_BACKUP_PREPARED_READY {
            // Primary prepared bytes are stale after rotate; re-run tag 8.
            body[ML_OFF_PREPARED..ML_OFF_PREPARED + MLDSA_PREPARED_LEN].fill(0);
        }
        body[ML_OFF_PENDING_HASH..ML_OFF_PENDING_HASH + 32].fill(0);
        body[ML_OFF_PENDING_PK..ML_OFF_PENDING_PK + MLDSA_PK_LEN].fill(0);
        body[ML_OFF_READY..ML_OFF_READY + 8].fill(0);
        return Ok(());
    }
    require_falcon(&accounts[0])?;
    let mut body = accounts[0].try_borrow_mut()?;
    require_pending(&body, &auth.action[1..33])?;
    copy_bytes(&mut body, OFF_PENDING_ED, OFF_ED, 32);
    copy_bytes(&mut body, OFF_PENDING_FALCON, OFF_FALCON, 1024);
    body[OFF_PENDING_HASH..OFF_PENDING_HASH + 32].fill(0);
    body[OFF_READY..OFF_READY + 8].fill(0);
    Ok(())
}

#[inline(never)]
fn set_recovery(accounts: &mut [AccountView], auth: &Auth) -> ProgramResult {
    if auth.action.len() != 1 + 8 + 32 || auth.action[0] != 4 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let delay = u64::from_le_bytes(auth.action[1..9].try_into().unwrap());
    commit_backup(&mut accounts[0], delay, &auth.action[9..41])
}

/// Staged key becomes the backup key. Clears the staged hash and any pending recovery.
pub(crate) fn commit_backup(vault: &mut AccountView, delay: u64, hash: &[u8]) -> ProgramResult {
    let scheme = {
        let body = vault.try_borrow()?;
        expect_disc(&body)?;
        body[OFF_SCHEME]
    };
    if scheme == SCHEME_ML_DSA_44 {
        let mut body = vault.try_borrow_mut()?;
        require_pending_mldsa(&body, hash)?;
        let pending = {
            let mut pk = [0u8; MLDSA_PK_LEN];
            pk.copy_from_slice(&body[ML_OFF_PENDING_PK..ML_OFF_PENDING_PK + MLDSA_PK_LEN]);
            pk
        };
        if pending == [0u8; MLDSA_PK_LEN] {
            return Err(ProgramError::Custom(E_RECOVERY));
        }
        body[ML_OFF_BACKUP_PK..ML_OFF_BACKUP_PK + MLDSA_PK_LEN].copy_from_slice(&pending);
        body[ML_OFF_DELAY..ML_OFF_DELAY + 8].copy_from_slice(&delay.to_le_bytes());
        body[ML_OFF_READY..ML_OFF_READY + 8].fill(0);
        body[ML_OFF_PENDING_HASH..ML_OFF_PENDING_HASH + 32].fill(0);
        body[ML_OFF_PENDING_PK..ML_OFF_PENDING_PK + MLDSA_PK_LEN].fill(0);
        if body.len() > ML_OFF_BACKUP_PREPARED_READY {
            body[ML_OFF_BACKUP_PREPARED_READY] = 0;
        }
        return Ok(());
    }
    // LEGACY Falcon.
    let mut body = vault.try_borrow_mut()?;
    require_pending(&body, hash)?;
    let pending_ed = {
        let mut ed = [0u8; 32];
        ed.copy_from_slice(&body[OFF_PENDING_ED..OFF_PENDING_ED + 32]);
        ed
    };
    if pending_ed == [0u8; 32] {
        return Err(ProgramError::Custom(E_RECOVERY));
    }
    copy_bytes(&mut body, OFF_PENDING_ED, OFF_BACKUP_ED, 32);
    copy_bytes(&mut body, OFF_PENDING_FALCON, OFF_BACKUP_FALCON, 1024);
    body[OFF_DELAY..OFF_DELAY + 8].copy_from_slice(&delay.to_le_bytes());
    body[OFF_READY..OFF_READY + 8].fill(0);
    body[OFF_PENDING_HASH..OFF_PENDING_HASH + 32].fill(0);
    Ok(())
}

fn cancel_recovery(accounts: &mut [AccountView], auth: &Auth) -> ProgramResult {
    if auth.action != [5] {
        return Err(ProgramError::InvalidInstructionData);
    }
    let mut body = accounts[0].try_borrow_mut()?;
    expect_disc(&body)?;
    if body[OFF_SCHEME] == SCHEME_ML_DSA_44 {
        body[ML_OFF_READY..ML_OFF_READY + 8].fill(0);
    } else {
        body[OFF_READY..OFF_READY + 8].fill(0);
    }
    Ok(())
}

fn start_recovery(accounts: &mut [AccountView], auth: &Auth) -> ProgramResult {
    if auth.action != START_ACTION {
        return Err(ProgramError::InvalidInstructionData);
    }
    let slot = Clock::get()?.slot;
    let mut body = accounts[0].try_borrow_mut()?;
    expect_disc(&body)?;
    if body[OFF_SCHEME] == SCHEME_ML_DSA_44 {
        let delay = u64::from_le_bytes(body[ML_OFF_DELAY..ML_OFF_DELAY + 8].try_into().unwrap());
        let ready = slot.checked_add(delay).ok_or(ProgramError::ArithmeticOverflow)?;
        body[ML_OFF_READY..ML_OFF_READY + 8].copy_from_slice(&ready.to_le_bytes());
        return Ok(());
    }
    let delay = u64::from_le_bytes(body[OFF_DELAY..OFF_DELAY + 8].try_into().unwrap());
    let ready = slot.checked_add(delay).ok_or(ProgramError::ArithmeticOverflow)?;
    body[OFF_READY..OFF_READY + 8].copy_from_slice(&ready.to_le_bytes());
    Ok(())
}

#[inline(never)]
fn finish_recovery(program_id: &Address, accounts: &mut [AccountView], auth: &Auth) -> ProgramResult {
    if auth.action != [7] {
        return Err(ProgramError::InvalidInstructionData);
    }
    let slot = Clock::get()?.slot;
    let (mode, scheme) = {
        let body = accounts[0].try_borrow()?;
        expect_disc(&body)?;
        (body[OFF_MODE], body[OFF_SCHEME])
    };
    let mut shrink_mldsa = false;
    {
        let mut body = accounts[0].try_borrow_mut()?;
        if scheme == SCHEME_ML_DSA_44 {
            let ready = u64::from_le_bytes(body[ML_OFF_READY..ML_OFF_READY + 8].try_into().unwrap());
            if ready == 0 || slot < ready {
                return Err(ProgramError::Custom(E_RECOVERY));
            }
            let backup = {
                let mut pk = [0u8; MLDSA_PK_LEN];
                pk.copy_from_slice(&body[ML_OFF_BACKUP_PK..ML_OFF_BACKUP_PK + MLDSA_PK_LEN]);
                pk
            };
            if backup == [0u8; MLDSA_PK_LEN] {
                return Err(ProgramError::Custom(E_RECOVERY));
            }
            body[ML_OFF_PK..ML_OFF_PK + MLDSA_PK_LEN].copy_from_slice(&backup);
            if body.len() >= VAULT_LEN_MLDSA_FULL && body[ML_OFF_BACKUP_PREPARED_READY] == 1 {
                copy_bytes(
                    &mut body,
                    ML_OFF_BACKUP_PREPARED,
                    ML_OFF_PREPARED,
                    MLDSA_PREPARED_LEN,
                );
                body[ML_OFF_PREPARED_READY] = 1;
                body[ML_OFF_BACKUP_PREPARED_READY] = 0;
                body[ML_OFF_BACKUP_PREPARED..ML_OFF_BACKUP_PREPARED + MLDSA_PREPARED_LEN].fill(0);
            } else {
                body[ML_OFF_PREPARED_READY] = 0;
            }
            body[ML_OFF_BACKUP_PK..ML_OFF_BACKUP_PK + MLDSA_PK_LEN].fill(0);
            body[ML_OFF_READY..ML_OFF_READY + 8].fill(0);
            // Drop the backup prepared region so later spends stay near ~287k CU
            // (a 45,260-byte account measured ~305k). Excess lamports stay on the
            // vault until the next spend sweeps them to the purse.
            if body.len() > VAULT_LEN_MLDSA {
                body[VAULT_LEN_MLDSA..].fill(0);
                shrink_mldsa = true;
            }
        } else if scheme == SCHEME_FALCON_512 {
            // LEGACY Falcon hybrid finish.
            let ready = u64::from_le_bytes(body[OFF_READY..OFF_READY + 8].try_into().unwrap());
            if ready == 0 || slot < ready {
                return Err(ProgramError::Custom(E_RECOVERY));
            }
            let backup_ed = {
                let mut ed = [0u8; 32];
                ed.copy_from_slice(&body[OFF_BACKUP_ED..OFF_BACKUP_ED + 32]);
                ed
            };
            if backup_ed == [0u8; 32] {
                return Err(ProgramError::Custom(E_RECOVERY));
            }
            copy_bytes(&mut body, OFF_BACKUP_ED, OFF_ED, 32);
            copy_bytes(&mut body, OFF_BACKUP_FALCON, OFF_FALCON, 1024);
            body[OFF_READY..OFF_READY + 8].fill(0);
        } else {
            return Err(ProgramError::Custom(E_SCHEME));
        }
    }
    if shrink_mldsa {
        accounts[0].resize(VAULT_LEN_MLDSA)?;
    }
    if mode == MODE_MULTISIG {
        if accounts.len() < 3 {
            return Err(ProgramError::NotEnoughAccountKeys);
        }
        let (head, tail) = accounts.split_at_mut(1);
        let (msig, rent_to) = tail.split_at_mut(1);
        close_msig_for_recovery(program_id, &head[0], &mut msig[0], &mut rent_to[0])?;
        clear_mode(&mut head[0])?;
    }
    Ok(())
}

fn require_pending(body: &[u8], hash: &[u8]) -> ProgramResult {
    if hash == [0u8; 32] || &body[OFF_PENDING_HASH..OFF_PENDING_HASH + 32] != hash {
        Err(ProgramError::Custom(E_RECOVERY))
    } else {
        Ok(())
    }
}

fn require_pending_mldsa(body: &[u8], hash: &[u8]) -> ProgramResult {
    if hash == [0u8; 32] || &body[ML_OFF_PENDING_HASH..ML_OFF_PENDING_HASH + 32] != hash {
        Err(ProgramError::Custom(E_RECOVERY))
    } else {
        Ok(())
    }
}

fn copy_bytes(body: &mut [u8], src: usize, dst: usize, len: usize) {
    if src == dst {
        return;
    }
    if dst < src {
        for i in 0..len {
            body[dst + i] = body[src + i];
        }
    } else {
        for i in (0..len).rev() {
            body[dst + i] = body[src + i];
        }
    }
}

#[inline(never)]
pub(crate) fn verify_pq(scheme: u8, prepared: &[u8], sig: &[u8], msg: &[u8]) -> ProgramResult {
    match scheme {
        SCHEME_FALCON_512 => {
            if sig.len() != FALCON_512_SIGNATURE_LEN {
                return Err(ProgramError::InvalidInstructionData);
            }
            let key = Falcon512PreparedPubkey::<false>::try_from_slice(prepared)?;
            let signature = Falcon512Signature::from_ref(sig.try_into().unwrap());
            if signature.verify_with_prepared(msg, key) {
                Ok(())
            } else {
                Err(ProgramError::Custom(E_FALCON))
            }
        }
        SCHEME_ML_DSA_44 => verify_mldsa_prepared(prepared, sig, msg),
        _ => Err(ProgramError::Custom(E_SCHEME)),
    }
}

/// Own frame: prepared ML-DSA verify must not share the caller's stack.
#[inline(never)]
fn verify_mldsa_prepared(prepared: &[u8], sig: &[u8], msg: &[u8]) -> ProgramResult {
    if sig.len() != MLDSA_SIG_LEN {
        return Err(ProgramError::InvalidInstructionData);
    }
    let key = PreparedVerifyingKey::<false>::ref_from_bytes(prepared)
        .map_err(|_| ProgramError::Custom(E_MLDSA))?;
    let signature =
        MlDsaSignature::ref_from_bytes(sig).map_err(|_| ProgramError::Custom(E_MLDSA))?;
    key.verify(msg, signature)
        .map_err(|_| ProgramError::Custom(E_MLDSA))
}

/// Writes the prepared key into account memory. Own frame for the expansion work.
#[inline(never)]
pub(crate) fn prepare_mldsa_into(pk: &[u8; MLDSA_PK_LEN], dest: &mut [u8]) -> ProgramResult {
    let key = VerifyingKey::<false>::ref_from_bytes(pk).map_err(|_| ProgramError::Custom(E_MLDSA))?;
    let prepared =
        PreparedVerifyingKey::<false>::mut_from_bytes(dest).map_err(|_| ProgramError::Custom(E_MLDSA))?;
    key.prepare_into(prepared);
    Ok(())
}

/// Refuse a public key anyone can forge with `z = 0` and no hints (FIPS 204 Table 1).
pub(crate) fn mldsa_forgeable(public_key: &[u8; MLDSA_PK_LEN]) -> bool {
    const Q: u32 = 8_380_417;
    const GAMMA2: u32 = (Q - 1) / 88;
    const TAU: usize = 39;
    public_key[32..].as_chunks::<320>().0.iter().any(|row| {
        let mut farthest = [0u32; TAU];
        for group in row.as_chunks::<5>().0 {
            let mut packed = [0u8; 8];
            packed[..5].copy_from_slice(group);
            let packed = u64::from_le_bytes(packed);
            for j in 0..4 {
                let shifted = ((packed >> (10 * j)) as u32 & 0x3ff) << 13;
                let distance = shifted.min(Q - shifted);
                if distance > GAMMA2 {
                    return false;
                }
                if distance > farthest[0] {
                    farthest[0] = distance;
                    let nearest = (1..TAU).fold(0, |min, i| {
                        if farthest[i] < farthest[min] {
                            i
                        } else {
                            min
                        }
                    });
                    farthest.swap(0, nearest);
                }
            }
        }
        farthest.iter().sum::<u32>() <= GAMMA2
    })
}

#[inline(never)]
pub(crate) fn verify_ed25519(pubkey: &[u8; 32], sig: &[u8; 64], message: &[u8]) -> ProgramResult {
    let address = Address::new_from_array(*pubkey);
    brine_ed25519::verify_strict(&address, sig, &[message]).map_err(|_| ProgramError::Custom(E_ED25519))
}

/// Move lamports above rent from the data account onto the purse.
fn sweep_excess(vault: &mut AccountView, purse: &mut AccountView) -> ProgramResult {
    let body = purse.try_borrow()?;
    if !body.is_empty() || !purse.owned_by(&SYSTEM) {
        return Err(ProgramError::Custom(E_CPI));
    }
    drop(body);
    let space = vault.try_borrow()?.len();
    let min = Rent::get()?.try_minimum_balance(space).map_err(|_| ProgramError::InvalidArgument)?;
    let have = vault.lamports();
    if have < min {
        return Err(ProgramError::Custom(E_RENT));
    }
    let excess = have - min;
    if excess == 0 {
        return Ok(());
    }
    let next = purse.lamports().checked_add(excess).ok_or(ProgramError::ArithmeticOverflow)?;
    vault.set_lamports(min);
    purse.set_lamports(next);
    Ok(())
}

fn sweep_if_present(accounts: &mut [AccountView]) -> ProgramResult {
    if accounts.is_empty() {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let (purse_key, _) = find_purse_pda(accounts[0].owner().as_array(), accounts[0].address().as_array())
        .ok_or(ProgramError::Custom(E_PDA))?;
    let mut found = 0usize;
    for (i, account) in accounts.iter().enumerate().skip(1) {
        if account.address().as_array() == &purse_key {
            found = i;
            break;
        }
    }
    if found == 0 {
        return Ok(());
    }
    let (head, tail) = accounts.split_at_mut(found);
    sweep_excess(&mut head[0], &mut tail[0])
}

fn system_transfer(
    from: &AccountView,
    to: &AccountView,
    lamports: u64,
    id: &[u8; 32],
    vault_bump: u8,
    vault_key: &[u8; 32],
    purse_bump: u8,
) -> ProgramResult {
    with_spenders(id, vault_bump, vault_key, purse_bump, |signers| {
        pinocchio_system::instructions::Transfer { from, to, lamports }.invoke_signed(signers)
    })
}

/// Vault signer plus the purse signer. Unused seeds are ignored by the runtime.
fn with_spenders(
    id: &[u8; 32],
    vault_bump: u8,
    vault_key: &[u8; 32],
    purse_bump: u8,
    f: impl FnOnce(&[Signer]) -> ProgramResult,
) -> ProgramResult {
    let vault_bump_seed = [vault_bump];
    let purse_bump_seed = [purse_bump];
    let vault_seeds = [
        Seed::from(b"vault".as_slice()),
        Seed::from(id.as_slice()),
        Seed::from(vault_bump_seed.as_slice()),
    ];
    let purse_seeds = [
        Seed::from(b"purse".as_slice()),
        Seed::from(vault_key.as_slice()),
        Seed::from(purse_bump_seed.as_slice()),
    ];
    let signers = [Signer::from(&vault_seeds), Signer::from(&purse_seeds)];
    f(&signers)
}

/// Builds the vault PDA signer and calls `f` before the bump byte is dropped.
fn with_signer(id: &[u8; 32], bump: u8, f: impl FnOnce(&[Signer]) -> ProgramResult) -> ProgramResult {
    let bump_seed = [bump];
    let seeds = [
        Seed::from(b"vault".as_slice()),
        Seed::from(id.as_slice()),
        Seed::from(bump_seed.as_slice()),
    ];
    let signer = Signer::from(&seeds);
    f(&[signer])
}

fn snapshot(vault: &AccountView) -> Result<[u8; 32], ProgramError> {
    let body = vault.try_borrow()?;
    Ok(hashv(&[&body]))
}

fn ensure_unchanged(vault: &AccountView, before: &[u8; 32]) -> ProgramResult {
    let body = vault.try_borrow()?;
    if hashv(&[&body]) == *before {
        Ok(())
    } else {
        Err(ProgramError::Custom(E_TAMPER))
    }
}

pub(crate) fn expect_disc(body: &[u8]) -> ProgramResult {
    if body.len() < 12 || &body[..8] != DISC {
        return Err(ProgramError::InvalidAccountData);
    }
    match body[OFF_SCHEME] {
        SCHEME_FALCON_512 => {
            if body.len() < VAULT_LEN {
                Err(ProgramError::InvalidAccountData)
            } else {
                Ok(())
            }
        }
        // Compact ML-DSA accounts are valid before tag 8 finishes growing them.
        SCHEME_ML_DSA_44 => {
            if body.len() < ML_OFF_PREPARED {
                Err(ProgramError::Custom(E_SCHEME))
            } else {
                Ok(())
            }
        }
        _ => Err(ProgramError::Custom(E_SCHEME)),
    }
}

pub(crate) fn require_falcon(vault: &AccountView) -> ProgramResult {
    let body = vault.try_borrow()?;
    expect_disc(&body)?;
    if body[OFF_SCHEME] != SCHEME_FALCON_512 {
        return Err(ProgramError::Custom(E_SCHEME));
    }
    Ok(())
}

#[cfg(test)]
mod host_tests {
    use super::*;

    #[test]
    fn pda_matches_a_fixed_identity() {
        let id = [1u8; 32];
        let (pda, bump) = find_vault_pda(&ID_BYTES, &id).unwrap();
        // Shared with the extension. Bump 255 is off-curve for this program id.
        assert_eq!(bump, 255);
        let (purse, _purse_bump) = find_purse_pda(&ID_BYTES, &pda).unwrap();
        assert!(!Address::new_from_array(purse).is_on_curve());
        assert_ne!(purse, pda);
        assert_eq!(
            pda,
            [
                0x04, 0x32, 0xa6, 0x8b, 0x0d, 0x33, 0x98, 0x91, 0x9e, 0xb1, 0xf6, 0x2b, 0x74, 0xf6, 0x80, 0x0d,
                0xbe, 0x12, 0xd2, 0x8d, 0x82, 0x5f, 0x11, 0x3e, 0xf6, 0xb1, 0xac, 0xdd, 0xc8, 0xa0, 0xfb, 0xcf,
            ]
        );
    }

    #[test]
    fn cpi_binding_changes_when_an_account_or_program_changes() {
        let program = [1u8; 32];
        let keys = [([2u8; 32], 3u8), ([4u8; 32], 1u8)];
        let data = [9u8, 8, 7];
        let ix = ix_binding(&program, &keys, &data);
        assert_ne!(ix, ix_binding(&[5u8; 32], &keys, &data));
        let swapped = [([4u8; 32], 1u8), ([2u8; 32], 3u8)];
        assert_ne!(ix, ix_binding(&program, &swapped, &data));
        let flagged = [([2u8; 32], 1u8), ([4u8; 32], 1u8)];
        assert_ne!(ix, ix_binding(&program, &flagged, &data));
        assert_ne!(ix, ix_binding(&program, &keys, &[9, 8, 6]));
        let outer = cpi_binding(&[ix], 1);
        assert_ne!(outer, cpi_binding(&[ix, ix], 2));
        // Shared with packages/extension/test/solana-vault.test.ts.
        assert_eq!(
            outer,
            [
                194, 21, 229, 49, 246, 135, 57, 234, 24, 177, 253, 157, 133, 67, 92, 10, 142, 54, 131, 190, 54, 202,
                213, 145, 54, 83, 38, 167, 149, 35, 63, 153,
            ]
        );
    }

    #[test]
    fn v2_digest_binds_the_cluster() {
        let program = [1u8; 32];
        let vault = [2u8; 32];
        let action = [0u8, 3];
        let here = spend_digest_v2(&program, &CLUSTER_ID, &vault, 1, 4, 300, &action);
        let elsewhere = spend_digest_v2(&program, &[9u8; 32], &vault, 1, 4, 300, &action);
        assert_ne!(here, elsewhere);
        assert_ne!(here, spend_digest(&vault, 1, 4, 300, &action));
    }
}

fn take<'a>(data: &mut &'a [u8], n: usize) -> Result<&'a [u8], ProgramError> {
    if data.len() < n {
        return Err(ProgramError::InvalidInstructionData);
    }
    let (head, tail) = data.split_at(n);
    *data = tail;
    Ok(head)
}
