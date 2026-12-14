//! Hybrid vault. Every spend needs an Ed25519 signature and a Falcon-512 signature
//! over the same message. The Falcon check is Blueshift's `solana-falcon512`
//! (standard SHAKE256, prepared pubkey). The Ed25519 check is `brine-ed25519`,
//! the verifier Vector's Ed25519 program uses.
//!
//! Vector itself is one key per account, so the AND rule lives here. The shape
//! matches Vector: the signature covers this vault, this nonce and these exact
//! action bytes; anyone may submit the transaction; the fee payer is never an
//! authority.
//!
//! ML-DSA-44 is scheme byte 2. `verify_pq` rejects it. That match arm is the v2
//! extension point. v1 vaults are created as Falcon-512 only.
//!
//! ## Instruction data
//!
//! ```text
//! init (tag 0):
//!   tag u8 | ed25519 [32] | falcon wire [897] | delay u64 | lamports u64 | ed25519 sig [64]
//! execute / start / finish share a header:
//!   tag u8 | nonce u64 | expiry u64 | ed25519 sig [64] | falcon sig [666] | action
//! ```
//!
//! Tags: 0 init, 1 execute, 2 start recovery, 3 finish recovery, 4 falcon-only
//! measure (no fund movement), 5 stage a key (Ed25519 only, no Falcon signature),
//! 6 close the vault (both signatures). Close returns the rent to the account
//! that paid it at init.
//!
//! A Falcon signature is 666 bytes and a Falcon public key is 897. They do not
//! fit in one 1232-byte packet, so rotation and recovery stage the new key first
//! (tag 5, current Ed25519 only) and the both-signature step only commits a
//! 32-byte hash of that staged key.
//!
//! Execute actions: 0 transfer SOL, 1 transfer SPL, 2 arbitrary CPI (account
//! indexes, at most 8 instructions), 3 rotate, 4 set recovery, 5 cancel recovery.
//! Finish recovery (tag 3) promotes the backup key. Its action is the byte 7.
//! Close (tag 6) uses action byte 8. The vault must hold exactly its rent, and
//! every token account passed in must already be empty. Those token accounts
//! are closed in the same instruction. Their rent goes to the same payer.
//!
//! The signed bytes are `domain || sha256(vault || tag || nonce || expiry || action)`.
//! Init uses a different domain and is signed only by Ed25519, over the Falcon
//! wire key, so a fee payer cannot swap the key. The first spend proves the
//! Falcon key. Signatures are the standard compressed Falcon-512 wire form,
//! zero-padded to 666 bytes.

#![cfg_attr(target_os = "solana", no_std)]

use core::mem::MaybeUninit;
use pinocchio::{
    cpi::{invoke_signed_with_bounds, Seed, Signer},
    error::ProgramError,
    instruction::{InstructionAccount, InstructionView},
    sysvars::{clock::Clock, rent::Rent, Sysvar},
    AccountView, Address, ProgramResult,
};
use solana_falcon512::{
    Falcon512PreparedPubkey, Falcon512Pubkey, Falcon512Signature, FALCON_512_PUBKEY_LEN,
    FALCON_512_SIGNATURE_LEN,
};
use solana_nostd_sha256::hashv;

#[cfg(target_os = "solana")]
pinocchio::program_entrypoint!(process_instruction);
#[cfg(target_os = "solana")]
pinocchio::no_allocator!();
#[cfg(target_os = "solana")]
pinocchio::nostd_panic_handler!();

pub const ID_BYTES: [u8; 32] = [
    129, 217, 161, 66, 20, 211, 68, 1, 7, 25, 167, 160, 188, 123, 72, 217, 186, 155, 139, 242, 53,
    12, 246, 138, 11, 134, 119, 242, 109, 236, 86, 63,
];
/// `9jt4q4X3mqF7tF9sWzDwJh72kX1yQ8Bn39NTycZJ3rhk`
pub const ID_BASE58: &str = "9jt4q4X3mqF7tF9sWzDwJh72kX1yQ8Bn39NTycZJ3rhk";

pub const SCHEME_FALCON_512: u8 = 1;
/// Reserved. `verify_pq` returns [`E_SCHEME`] until a v2 verifier is wired in.
pub const SCHEME_ML_DSA_44: u8 = 2;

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

pub const SIGN_DOMAIN: &[u8] = b"aetherbase-vault-v1";
pub const INIT_DOMAIN: &[u8] = b"aetherbase-vault-init-v1";
pub const STAGE_DOMAIN: &[u8] = b"aetherbase-vault-stage-v1";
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

const SYSTEM: Address = Address::new_from_array([0u8; 32]);
const TOKEN: Address = Address::new_from_array([
    6, 221, 246, 225, 215, 101, 161, 147, 217, 203, 225, 70, 206, 235, 121, 172, 28, 180, 133, 237,
    95, 91, 55, 145, 58, 140, 245, 133, 126, 255, 0, 169,
]);
const TOKEN_2022: Address = Address::new_from_array([
    6, 221, 246, 225, 238, 117, 143, 222, 24, 66, 93, 188, 228, 108, 205, 218, 182, 26, 252, 77,
    131, 185, 13, 39, 254, 189, 249, 40, 216, 161, 139, 252,
]);

const HEADER: usize = 1 + 8 + 8 + 64 + FALCON_512_SIGNATURE_LEN;
const MAX_CPI_IX: usize = 8;
const MAX_CPI_ACCOUNTS: usize = 32;

pub fn pq_scheme_supported(scheme: u8) -> bool {
    match scheme {
        SCHEME_FALCON_512 => true,
        // v2: ML-DSA-44 verifier (vector-mldsa44 / solana-ml-dsa). Not in this build.
        SCHEME_ML_DSA_44 => false,
        _ => false,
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

/// sha256(new ed25519 || falcon wire). The both-signature step commits this, not the key bytes.
pub fn pending_hash(ed: &[u8; 32], wire: &[u8]) -> [u8; 32] {
    hashv(&[ed, wire])
}

/// sha256(vault || current ed25519 || new ed25519 || falcon wire), then [`STAGE_DOMAIN`].
pub fn stage_digest(vault: &[u8; 32], current_ed: &[u8; 32], new_ed: &[u8; 32], wire: &[u8]) -> [u8; 32] {
    hashv(&[vault, current_ed, new_ed, wire])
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
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

#[inline(never)]
fn init(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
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
fn prepare_into(wire: &[u8], dest: &mut [u8]) -> ProgramResult {
    let prepared = Falcon512Pubkey::<false>::try_from(wire)?.try_prepare_pubkey()?;
    dest.copy_from_slice(prepared.as_bytes());
    Ok(())
}

#[inline(never)]
fn measure(accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    if data.len() < 1 + FALCON_512_SIGNATURE_LEN {
        return Err(ProgramError::InvalidInstructionData);
    }
    let vault = accounts.first_mut().ok_or(ProgramError::NotEnoughAccountKeys)?;
    let body = vault.try_borrow()?;
    expect_disc(&body)?;
    if body[OFF_SCHEME] != SCHEME_FALCON_512 {
        return Err(ProgramError::Custom(E_SCHEME));
    }
    let sig: &[u8; FALCON_512_SIGNATURE_LEN] = data[1..1 + FALCON_512_SIGNATURE_LEN].try_into().unwrap();
    let msg = &data[1 + FALCON_512_SIGNATURE_LEN..];
    verify_pq(body[OFF_SCHEME], &body[OFF_FALCON..OFF_FALCON + 1024], sig, msg)
}

struct Auth<'a> {
    id: [u8; 32],
    bump: u8,
    action: &'a [u8],
}

#[inline(never)]
fn spend(program_id: &Address, accounts: &mut [AccountView], data: &[u8], tag: u8) -> ProgramResult {
    if data.len() < HEADER {
        return Err(ProgramError::InvalidInstructionData);
    }
    let nonce = u64::from_le_bytes(data[1..9].try_into().unwrap());
    let expiry = u64::from_le_bytes(data[9..17].try_into().unwrap());
    let ed_sig: [u8; 64] = data[17..81].try_into().unwrap();
    let falcon_sig: &[u8; FALCON_512_SIGNATURE_LEN] = data[81..81 + FALCON_512_SIGNATURE_LEN].try_into().unwrap();
    let action = &data[HEADER..];

    let vault = accounts.first_mut().ok_or(ProgramError::NotEnoughAccountKeys)?;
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
    if expiry != 0 && Clock::get()?.slot > expiry {
        return Err(ProgramError::Custom(E_EXPIRED));
    }
    if !pq_scheme_supported(scheme) {
        return Err(ProgramError::Custom(E_SCHEME));
    }

    let digest = spend_digest(vault.address().as_array(), tag, nonce, expiry, action);
    let mut msg = [0u8; 64];
    let n = bind_message(SIGN_DOMAIN, &digest, &mut msg);
    let message = &msg[..n];

    let backup = tag == 2 || tag == 3;
    {
        let body = vault.try_borrow()?;
        let ed = if backup { &body[OFF_BACKUP_ED..OFF_BACKUP_ED + 32] } else { &body[OFF_ED..OFF_ED + 32] };
        let falcon_off = if backup { OFF_BACKUP_FALCON } else { OFF_FALCON };
        let mut ed_key = [0u8; 32];
        ed_key.copy_from_slice(ed);
        if ed_key == [0u8; 32] {
            return Err(ProgramError::Custom(E_RECOVERY));
        }
        verify_ed25519(&ed_key, &ed_sig, message)?;
        verify_pq(scheme, &body[falcon_off..falcon_off + 1024], falcon_sig, message)?;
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
        3 => finish_recovery(accounts, &auth),
        6 => close_vault(accounts, &auth),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

#[inline(never)]
fn execute(accounts: &mut [AccountView], auth: &Auth) -> ProgramResult {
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
    if accounts.len() < 2 || (accounts.len() - 2) % 2 != 0 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let rent_payer = {
        let body = accounts[0].try_borrow()?;
        expect_disc(&body)?;
        let mut key = [0u8; 32];
        key.copy_from_slice(&body[OFF_RENT_PAYER..OFF_RENT_PAYER + 32]);
        key
    };
    if !accounts[0].is_writable()
        || !accounts[1].is_writable()
        || accounts[1].address().as_array() != &rent_payer
    {
        return Err(ProgramError::InvalidInstructionData);
    }
    let min = Rent::get()?.try_minimum_balance(VAULT_LEN).map_err(|_| ProgramError::InvalidArgument)?;
    if accounts[0].lamports() != min {
        return Err(ProgramError::Custom(E_RENT));
    }
    let pairs = (accounts.len() - 2) / 2;
    for i in 0..pairs {
        close_empty_token(accounts, auth, 2 + i * 2)?;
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
    let [vault, dest, system, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if dest.address().as_array() != &dest_key || system.address() != &SYSTEM || !dest.is_writable() {
        return Err(ProgramError::InvalidInstructionData);
    }
    // The vault is owned by this program, so the System program will not debit it.
    // Debiting an account we own, and crediting any other account, is allowed.
    let from_bal = vault.lamports();
    let next = from_bal.checked_sub(lamports).ok_or(ProgramError::InsufficientFunds)?;
    let min = Rent::get()?.try_minimum_balance(VAULT_LEN).map_err(|_| ProgramError::InvalidArgument)?;
    if next < min {
        return Err(ProgramError::Custom(E_RENT));
    }
    let before = snapshot(vault)?;
    let dest_next = dest.lamports().checked_add(lamports).ok_or(ProgramError::ArithmeticOverflow)?;
    vault.set_lamports(next);
    dest.set_lamports(dest_next);
    ensure_unchanged(vault, &before)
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
    for _ in 0..n_ix {
        // Indexes are positions in this instruction's account list, not raw keys.
        // A Jupiter route's pool accounts then live in an address lookup table.
        let program_index = take(&mut rest, 1)?[0] as usize;
        let program_account = accounts.get(program_index).ok_or(ProgramError::NotEnoughAccountKeys)?;
        let program = Address::new_from_array(*program_account.address().as_array());
        if program.as_array() == &owner || program.as_array() == &vault_key {
            return Err(ProgramError::Custom(E_CPI));
        }
        let n_acc = take(&mut rest, 1)?[0] as usize;
        if n_acc == 0 || n_acc > MAX_CPI_ACCOUNTS {
            return Err(ProgramError::InvalidInstructionData);
        }
        let mut metas: [MaybeUninit<InstructionAccount>; MAX_CPI_ACCOUNTS] =
            [const { MaybeUninit::uninit() }; MAX_CPI_ACCOUNTS];
        let mut idxs = [0usize; MAX_CPI_ACCOUNTS];
        let mut vault_writable = false;
        for i in 0..n_acc {
            let idx = take(&mut rest, 1)?[0] as usize;
            let flags = take(&mut rest, 1)?[0];
            let acc = accounts.get(idx).ok_or(ProgramError::NotEnoughAccountKeys)?;
            let key = *acc.address().as_array();
            let is_signer = flags & 1 == 1;
            let is_writable = flags & 2 == 2;
            if is_signer && key != vault_key && !acc.is_signer() {
                return Err(ProgramError::MissingRequiredSignature);
            }
            if key == vault_key && is_writable {
                vault_writable = true;
            }
            metas[i].write(InstructionAccount::new(acc.address(), is_writable, is_signer));
            idxs[i] = idx;
        }
        // SAFETY: the first n_acc slots were written in the loop above.
        let metas = unsafe { core::slice::from_raw_parts(metas.as_ptr() as *const InstructionAccount, n_acc) };
        let len = u16::from_le_bytes(take(&mut rest, 2)?.try_into().unwrap()) as usize;
        let ix_data = take(&mut rest, len)?;
        if program == SYSTEM {
            // Assign / allocate would let a signed CPI hand the vault to another program.
            let not_transfer = ix_data.len() < 4 || u32::from_le_bytes(ix_data[..4].try_into().unwrap()) != 2;
            let vault_not_source = vault_writable && metas[0].address.as_array() != &vault_key;
            if not_transfer || vault_not_source {
                return Err(ProgramError::Custom(E_CPI));
            }
        }
        let ix = InstructionView { program_id: &program, data: ix_data, accounts: &metas[..n_acc] };
        let mut refs: [&AccountView; MAX_CPI_ACCOUNTS] = [&accounts[0]; MAX_CPI_ACCOUNTS];
        for i in 0..n_acc {
            refs[i] = &accounts[idxs[i]];
        }
        with_signer(&auth.id, auth.bump, |signers| {
            invoke_signed_with_bounds::<MAX_CPI_ACCOUNTS, &AccountView>(&ix, &refs[..n_acc], signers)
        })?;
    }
    if !rest.is_empty() {
        return Err(ProgramError::InvalidInstructionData);
    }
    ensure_unchanged(&accounts[0], &before)
}

/// Tag 5. Current Ed25519 signs the new key into the pending slots. Falcon signs later, on the hash.
#[inline(never)]
fn stage(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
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
    let vault = accounts.first_mut().ok_or(ProgramError::NotEnoughAccountKeys)?;
    if !vault.is_writable() || !vault.owned_by(program_id) {
        return Err(ProgramError::InvalidAccountData);
    }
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
    let mut body = accounts[0].try_borrow_mut()?;
    require_pending(&body, &auth.action[9..41])?;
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
    body[OFF_READY..OFF_READY + 8].fill(0);
    Ok(())
}

fn start_recovery(accounts: &mut [AccountView], auth: &Auth) -> ProgramResult {
    if auth.action != START_ACTION {
        return Err(ProgramError::InvalidInstructionData);
    }
    let slot = Clock::get()?.slot;
    let mut body = accounts[0].try_borrow_mut()?;
    let delay = u64::from_le_bytes(body[OFF_DELAY..OFF_DELAY + 8].try_into().unwrap());
    let ready = slot.checked_add(delay).ok_or(ProgramError::ArithmeticOverflow)?;
    body[OFF_READY..OFF_READY + 8].copy_from_slice(&ready.to_le_bytes());
    Ok(())
}

#[inline(never)]
fn finish_recovery(accounts: &mut [AccountView], auth: &Auth) -> ProgramResult {
    if auth.action != [7] {
        return Err(ProgramError::InvalidInstructionData);
    }
    let slot = Clock::get()?.slot;
    let mut body = accounts[0].try_borrow_mut()?;
    let ready = u64::from_le_bytes(body[OFF_READY..OFF_READY + 8].try_into().unwrap());
    // ready == 0 means recovery was never started. A delay that lands on slot 0
    // (genesis, delay 0) is therefore indistinguishable from "not armed".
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
    Ok(())
}

fn require_pending(body: &[u8], hash: &[u8]) -> ProgramResult {
    if hash == [0u8; 32] || &body[OFF_PENDING_HASH..OFF_PENDING_HASH + 32] != hash {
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
fn verify_pq(scheme: u8, prepared: &[u8], sig: &[u8; FALCON_512_SIGNATURE_LEN], msg: &[u8]) -> ProgramResult {
    match scheme {
        SCHEME_FALCON_512 => {
            let key = Falcon512PreparedPubkey::<false>::try_from_slice(prepared)?;
            let signature = Falcon512Signature::from_ref(sig);
            if signature.verify_with_prepared(msg, key) {
                Ok(())
            } else {
                Err(ProgramError::Custom(E_FALCON))
            }
        }
        // v2 extension point: call the ML-DSA-44 verifier here. Do not accept it early.
        SCHEME_ML_DSA_44 => Err(ProgramError::Custom(E_SCHEME)),
        _ => Err(ProgramError::Custom(E_SCHEME)),
    }
}

#[inline(never)]
fn verify_ed25519(pubkey: &[u8; 32], sig: &[u8; 64], message: &[u8]) -> ProgramResult {
    let address = Address::new_from_array(*pubkey);
    brine_ed25519::verify_strict(&address, sig, &[message]).map_err(|_| ProgramError::Custom(E_ED25519))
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

fn expect_disc(body: &[u8]) -> ProgramResult {
    if body.len() < VAULT_LEN || &body[..8] != DISC {
        Err(ProgramError::InvalidAccountData)
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod host_tests {
    use super::*;

    #[test]
    fn pda_matches_a_fixed_identity() {
        let id = [1u8; 32];
        let (pda, bump) = find_vault_pda(&ID_BYTES, &id).unwrap();
        // Shared with packages/kit and the extension. Bump 254 is off-curve; 255 is on-curve.
        assert_eq!(bump, 254);
        assert_eq!(
            pda,
            [
                0x1e, 0xac, 0x54, 0x77, 0xb3, 0xb9, 0x50, 0x1d, 0x79, 0x99, 0x10, 0x99, 0x38, 0x8d, 0x2d, 0x07,
                0x5c, 0x3b, 0xca, 0xdc, 0x7c, 0x3b, 0x98, 0xe0, 0xb5, 0x66, 0xf1, 0xcf, 0xd5, 0x6d, 0x13, 0x77,
            ]
        );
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
