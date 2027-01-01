//! M-of-N multisig — LEGACY Falcon+Ed25519 members, plus pure ML-DSA-44 members.
//!
//! Scheme-2 vaults dispatch tags 9–12 through [`crate::multisig_mldsa`]. Member
//! prepared keys live in `mprep` PDAs (slots hold the 1312-byte public key or
//! invite hash only). Execute / cancel / close stay in this module and branch
//! on the MultisigConfig version.
//!
//! Single-signer Falcon vaults stay on the existing 3300-byte layout with mode byte 0
//! (the byte at offset 11 was unused and is zero on every mainnet vault). A
//! shared vault sets that byte to [`MODE_MULTISIG`] and owns a MultisigConfig
//! PDA. Spends go through propose → approve → execute (instruction tags 9–14;
//! tags 7–8 are pure ML-DSA create/expand).
//!
//! ## Recovery vs M-of-N (shared vaults)
//!
//! The backup key may still **start** recovery (vault tag 2), which only sets
//! `ready` after the configured delay. Members are not bypassed silently: during
//! the delay they can pass a threshold proposal whose action is cancel-recovery
//! (execute action byte 5), which clears `ready`. **Finish** recovery (vault tag
//! 3) runs only after the delay with the backup key, closes `MultisigConfig`, and
//! returns the vault to single-signer mode. That path is intentional break-glass
//! if the delay elapsed **without** a successful cancel proposal. Finish does not
//! skip the delay (`ready` / slot checks unchanged). Wallets should warn members
//! whenever `ready != 0`. Enabling shared mode is refused while `ready != 0`, so a
//! recovery started before the switch cannot finish against the new members.
//!
//! ## Proposal lifetime: generation and epoch
//!
//! - **generation** is the slot at which shared mode was enabled. It is part of
//!   the proposal PDA seeds, so proposal ids may restart at zero after recovery
//!   without landing on a leftover account. It is also in the hash members sign,
//!   so their old signatures do not work on a new proposal. Finish recovery is refused in the
//!   enable slot itself, so two generations of one vault never share a value,
//!   even if the vault is closed and created again in between.
//! - **epoch** counts member removals within a generation. Approvals are bits
//!   indexed by member slot, and the program cannot walk every open proposal to
//!   clear a bit, so a removal retires all of them at once.
//!
//! A proposal must match both to be approved or executed. One that does not, or
//! whose vault is no longer shared, is stale: it can never run, and anyone may
//! close it (tag 14, short form) with its rent going to the stored rent payer.
//!
//! ## Threshold
//!
//! Execute needs the larger of the threshold stored at creation and the current
//! one. Raising the threshold therefore applies to proposals already open;
//! lowering it does not relax them.
//!
//! ## Backup key on a shared vault
//!
//! A key and a signature do not fit in one packet together with the approvals,
//! so the change has two halves. Tag 5 stages the key, signed by the vault's own
//! Ed25519 key as on a single-signer vault; staging alone changes no authority.
//! A threshold proposal ([`ACTION_SET_BACKUP`]) then installs it. The action
//! commits to the hash of the staged key, so members approve that exact key and
//! a different one staged later makes execution fail. Rotate (action 3) is
//! refused on the proposal path, so a staged key can only become the backup.
//!
//! Each member is still Ed25519 + Falcon-512. ML-DSA-44 members are not part of
//! this layout; that lands separately.

use pinocchio::{
    cpi::{Seed, Signer},
    error::ProgramError,
    sysvars::{clock::Clock, Sysvar},
    AccountView, Address, ProgramResult,
};
use solana_falcon512::{Falcon512Pubkey, FALCON_512_PUBKEY_LEN, FALCON_512_SIGNATURE_LEN};
use solana_nostd_sha256::hashv;

use crate::{
    bind_message, commit_backup, execute, expect_disc, pending_hash, prepare_into, require_falcon, verify_ed25519,
    verify_pq, Auth, CLUSTER_ID, MAX_EXPIRY_SLOTS, OFF_BUMP, OFF_ED, OFF_FALCON, OFF_ID, OFF_NONCE,
    OFF_READY, SCHEME_FALCON_512, VAULT_LEN,
};

/// Unused on every existing vault (still zero). Now the authority mode.
pub const OFF_MODE: usize = 11;
pub const MODE_SINGLE: u8 = 0;
pub const MODE_MULTISIG: u8 = 1;

pub const MAX_SIGNERS: usize = 5;
pub const MAX_INVITES: usize = 4;

pub const E_MULTISIG: u32 = 14;
pub const E_PROPOSAL: u32 = 15;
pub const E_THRESHOLD: u32 = 16;
pub const E_SIGNER: u32 = 17;
pub const E_APPROVED: u32 = 18;

pub const MSIG_DOMAIN: &[u8] = b"aetherbase-vault-msig-v1";
pub const MSIG_DISC: &[u8; 8] = b"AETHRMS1";
pub const PROP_DISC: &[u8; 8] = b"AETHRPR1";

pub const SLOT_EMPTY: u8 = 0;
pub const SLOT_INVITED: u8 = 1;
pub const SLOT_ACTIVE: u8 = 2;

pub const PROP_ACTIVE: u8 = 0;
pub const PROP_EXECUTED: u8 = 1;
pub const PROP_CANCELLED: u8 = 2;

/// Instruction tags (7–8 reserved for ML-DSA).
pub const TAG_ENABLE_MULTISIG: u8 = 9;
pub const TAG_ACCEPT_INVITE: u8 = 10;
pub const TAG_CREATE_PROPOSAL: u8 = 11;
pub const TAG_APPROVE_PROPOSAL: u8 = 12;
pub const TAG_EXECUTE_PROPOSAL: u8 = 13;
pub const TAG_CANCEL_PROPOSAL: u8 = 14;

/// Propose / approve / cancel use this header: tag, signer index, nonce-or-id,
/// expiry, ed25519 sig, falcon sig, then the body.
pub const MSIG_HEADER: usize = 1 + 1 + 8 + 8 + 64 + FALCON_512_SIGNATURE_LEN;

const SLOT_LEN: usize = 32 + 1 + 7 + 1024;
const MSIG_HEAD: usize = 88;
/// Generation and epoch follow the slots, so earlier offsets do not move.
pub const OFF_MSIG_GENERATION: usize = MSIG_HEAD + MAX_SIGNERS * SLOT_LEN;
pub const OFF_MSIG_EPOCH: usize = OFF_MSIG_GENERATION + 8;
pub const MSIG_LEN: usize = OFF_MSIG_EPOCH + 8;
pub const OFF_MSIG_RENT_PAYER: usize = 56;

const PROP_HEAD: usize = 98;
pub const MAX_PROP_ACTION: usize = 1200;
/// Copied from the config at creation. They follow the action area.
pub const OFF_PROP_GENERATION: usize = PROP_HEAD + MAX_PROP_ACTION;
pub const OFF_PROP_EPOCH: usize = OFF_PROP_GENERATION + 8;
pub const PROP_LEN: usize = OFF_PROP_EPOCH + 8;
pub const OFF_PROP_RENT_PAYER: usize = 64;
pub const OFF_PROP_ACTION_LEN: usize = 96;
pub const OFF_PROP_ACTION: usize = 98;

pub(crate) const OFF_MSIG_VERSION: usize = 8;
pub(crate) const OFF_MSIG_BUMP: usize = 9;
pub(crate) const OFF_MSIG_THRESHOLD: usize = 10;
pub(crate) const OFF_MSIG_ACTIVE: usize = 11;
pub(crate) const OFF_MSIG_INVITES: usize = 12;
pub(crate) const OFF_MSIG_VAULT: usize = 16;
pub(crate) const OFF_MSIG_NEXT: usize = 48;
pub(crate) const OFF_MSIG_SLOTS: usize = 88;

pub(crate) const OFF_PROP_VERSION: usize = 8;
pub(crate) const OFF_PROP_BUMP: usize = 9;
pub(crate) const OFF_PROP_STATUS: usize = 10;
pub(crate) const OFF_PROP_THRESHOLD: usize = 11;
pub(crate) const OFF_PROP_MASK: usize = 12;
pub(crate) const OFF_PROP_PROPOSER: usize = 13;
pub(crate) const OFF_PROP_ID: usize = 16;
pub(crate) const OFF_PROP_EXPIRY: usize = 24;
pub(crate) const OFF_PROP_HASH: usize = 32;

/// Execute-action kinds that only exist on the proposal path.
pub const ACTION_SET_THRESHOLD: u8 = 9;
pub const ACTION_ADD_SIGNER: u8 = 10;
pub const ACTION_REMOVE_SIGNER: u8 = 11;
pub const ACTION_SET_INVITE: u8 = 12;
/// 13 || delay u64 || hash[32]. Same body as set-recovery (action 4).
pub const ACTION_SET_BACKUP: u8 = 13;
const ACTION_ROTATE: u8 = 3;

pub fn find_msig_pda(program_id: &[u8; 32], vault: &[u8; 32]) -> Option<([u8; 32], u8)> {
    find_bump_pda(&[b"msig", vault], program_id)
}

pub fn find_proposal_pda(
    program_id: &[u8; 32],
    vault: &[u8; 32],
    generation: u64,
    proposal_id: u64,
) -> Option<([u8; 32], u8)> {
    let generation = generation.to_le_bytes();
    let id = proposal_id.to_le_bytes();
    find_bump_pda(&[b"proposal", vault, &generation, &id], program_id)
}

fn find_bump_pda(seeds: &[&[u8]], program_id: &[u8; 32]) -> Option<([u8; 32], u8)> {
    let mut bump = 255u8;
    loop {
        let bump_seed = [bump];
        let mut bufs: [&[u8]; 8] = [&[]; 8];
        let mut n = 0;
        for seed in seeds {
            bufs[n] = *seed;
            n += 1;
        }
        bufs[n] = &bump_seed;
        n += 1;
        bufs[n] = program_id;
        n += 1;
        bufs[n] = b"ProgramDerivedAddress";
        n += 1;
        let hash = hashv(&bufs[..n]);
        if !Address::new_from_array(hash).is_on_curve() {
            return Some((hash, bump));
        }
        bump = bump.checked_sub(1)?;
    }
}

/// What members sign when they open, approve or cancel a proposal, and what the
/// proposal stores. Without the generation, signatures from before a recovery could
/// be sent again after shared mode is re-enabled and rebuild the old proposal.
pub fn proposal_action_hash(generation: u64, action: &[u8]) -> [u8; 32] {
    hashv(&[&generation.to_le_bytes(), action])
}

pub fn msig_digest(
    program_id: &[u8; 32],
    cluster: &[u8; 32],
    vault: &[u8; 32],
    tag: u8,
    signer_index: u8,
    id: u64,
    expiry: u64,
    body_hash: &[u8; 32],
) -> [u8; 32] {
    hashv(&[
        program_id,
        cluster,
        vault,
        &[tag],
        &[signer_index],
        &id.to_le_bytes(),
        &expiry.to_le_bytes(),
        body_hash,
    ])
}

pub(crate) fn read_u64(body: &[u8], at: usize) -> u64 {
    u64::from_le_bytes(body[at..at + 8].try_into().unwrap())
}

pub(crate) fn write_u64(body: &mut [u8], at: usize, value: u64) {
    body[at..at + 8].copy_from_slice(&value.to_le_bytes());
}

pub(crate) fn write_u16(body: &mut [u8], at: usize, value: u16) {
    body[at..at + 2].copy_from_slice(&value.to_le_bytes());
}

fn slot_off(i: usize) -> usize {
    OFF_MSIG_SLOTS + i * SLOT_LEN
}

pub(crate) fn read_mode(vault: &AccountView) -> Result<u8, ProgramError> {
    let body = vault.try_borrow()?;
    expect_disc(&body)?;
    if body.len() < VAULT_LEN {
        return Err(ProgramError::InvalidAccountData);
    }
    Ok(body[OFF_MODE])
}

pub(crate) fn require_mode(vault: &AccountView, mode: u8) -> ProgramResult {
    if read_mode(vault)? != mode {
        Err(ProgramError::Custom(E_MULTISIG))
    } else {
        Ok(())
    }
}

/// Tag [`TAG_ENABLE_MULTISIG`]. Scheme 2 dispatches to pure ML-DSA enable.
/// LEGACY Falcon: Body threshold | n | (ed[32]||hash[32])*n. Accounts: vault, msig, payer, system.
#[inline(never)]
pub fn enable_multisig(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    {
        let scheme = accounts
            .first()
            .ok_or(ProgramError::NotEnoughAccountKeys)?
            .try_borrow()?
            .get(crate::OFF_SCHEME)
            .copied()
            .unwrap_or(0);
        if scheme == crate::SCHEME_ML_DSA_44 {
            return crate::multisig_mldsa::enable_multisig_mldsa(program_id, accounts, data);
        }
    }
    if data.len() < MSIG_HEADER + 2 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let signer_index = data[1];
    if signer_index != 0 {
        return Err(ProgramError::Custom(E_SIGNER));
    }
    let nonce = u64::from_le_bytes(data[2..10].try_into().unwrap());
    let expiry = u64::from_le_bytes(data[10..18].try_into().unwrap());
    let ed_sig: [u8; 64] = data[18..82].try_into().unwrap();
    let pq_sig = &data[82..82 + FALCON_512_SIGNATURE_LEN];
    let body = &data[MSIG_HEADER..];
    let threshold = body[0];
    let n_invites = body[1] as usize;
    if n_invites > MAX_INVITES || body.len() != 2 + n_invites * 64 {
        return Err(ProgramError::InvalidInstructionData);
    }
    if threshold < 1 || threshold as usize > 1 + n_invites {
        return Err(ProgramError::Custom(E_THRESHOLD));
    }

    if accounts.len() < 4 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let vault_key = *accounts[0].address().as_array();
    // LEGACY only — pure ML-DSA shared vaults are not in this layout yet.
    require_falcon(&accounts[0])?;
    require_mode(&accounts[0], MODE_SINGLE)?;
    if !accounts[0].is_writable() || !accounts[0].owned_by(program_id) {
        return Err(ProgramError::InvalidAccountData);
    }

    let (stored_nonce, ready) = {
        let v = accounts[0].try_borrow()?;
        (read_u64(&v, OFF_NONCE), read_u64(&v, OFF_READY))
    };
    if ready != 0 {
        return Err(ProgramError::Custom(crate::E_RECOVERY));
    }
    if stored_nonce != nonce {
        return Err(ProgramError::Custom(crate::E_NONCE));
    }
    let slot = Clock::get()?.slot;
    if expiry == 0 || slot > expiry || expiry.saturating_sub(slot) > MAX_EXPIRY_SLOTS {
        return Err(ProgramError::Custom(crate::E_EXPIRED));
    }

    let body_hash = hashv(&[body]);
    let digest = msig_digest(
        program_id.as_array(),
        &CLUSTER_ID,
        &vault_key,
        TAG_ENABLE_MULTISIG,
        0,
        nonce,
        expiry,
        &body_hash,
    );
    let mut msg = [0u8; 64];
    let n = bind_message(MSIG_DOMAIN, &digest, &mut msg);
    {
        let v = accounts[0].try_borrow()?;
        let mut ed = [0u8; 32];
        ed.copy_from_slice(&v[OFF_ED..OFF_ED + 32]);
        verify_ed25519(&ed, &ed_sig, &msg[..n])?;
        verify_pq(SCHEME_FALCON_512, &v[OFF_FALCON..OFF_FALCON + 1024], pq_sig, &msg[..n])?;
    }

    let (msig_pda, msig_bump) =
        find_msig_pda(program_id.as_array(), &vault_key).ok_or(ProgramError::Custom(crate::E_PDA))?;
    if accounts[1].address().as_array() != &msig_pda {
        return Err(ProgramError::Custom(crate::E_PDA));
    }
    if accounts[1].owned_by(program_id) {
        return Err(ProgramError::AccountAlreadyInitialized);
    }
    if !accounts[2].is_signer() || !accounts[2].is_writable() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    let system = Address::new_from_array([0u8; 32]);
    if accounts[3].address() != &system {
        return Err(ProgramError::InvalidInstructionData);
    }

    let bump_seed = [msig_bump];
    let seeds = [
        Seed::from(b"msig".as_slice()),
        Seed::from(vault_key.as_slice()),
        Seed::from(bump_seed.as_slice()),
    ];
    let signer = Signer::from(&seeds);
    // Prefunded PDAs must still open: CreateAccount alone fails if anyone sent
    // lamports to the address first. AllowPrefund tops up rent and assigns.
    pinocchio_system::instructions::CreateAccountAllowPrefund::with_minimum_balance(
        &accounts[2],
        &accounts[1],
        MSIG_LEN as u64,
        program_id,
        None,
    )?
    .invoke_signed(&[signer])?;

    let rent_payer = *accounts[2].address().as_array();
    let (signer0_ed, signer0_falcon) = {
        let v = accounts[0].try_borrow()?;
        let mut ed = [0u8; 32];
        ed.copy_from_slice(&v[OFF_ED..OFF_ED + 32]);
        let mut falcon = [0u8; 1024];
        falcon.copy_from_slice(&v[OFF_FALCON..OFF_FALCON + 1024]);
        (ed, falcon)
    };
    {
        let mut cfg = accounts[1].try_borrow_mut()?;
        cfg[..8].copy_from_slice(MSIG_DISC);
        cfg[OFF_MSIG_VERSION] = 1;
        cfg[OFF_MSIG_BUMP] = msig_bump;
        cfg[OFF_MSIG_THRESHOLD] = threshold;
        cfg[OFF_MSIG_ACTIVE] = 1;
        cfg[OFF_MSIG_INVITES] = n_invites as u8;
        cfg[OFF_MSIG_VAULT..OFF_MSIG_VAULT + 32].copy_from_slice(&vault_key);
        cfg[OFF_MSIG_NEXT..OFF_MSIG_NEXT + 8].copy_from_slice(&0u64.to_le_bytes());
        cfg[OFF_MSIG_RENT_PAYER..OFF_MSIG_RENT_PAYER + 32].copy_from_slice(&rent_payer);
        cfg[OFF_MSIG_GENERATION..OFF_MSIG_GENERATION + 8].copy_from_slice(&slot.to_le_bytes());

        let slot0 = slot_off(0);
        cfg[slot0..slot0 + 32].copy_from_slice(&signer0_ed);
        cfg[slot0 + 32] = SLOT_ACTIVE;
        cfg[slot0 + 40..slot0 + 40 + 1024].copy_from_slice(&signer0_falcon);

        for i in 0..n_invites {
            let src = 2 + i * 64;
            let ed: [u8; 32] = body[src..src + 32].try_into().unwrap();
            let hash: [u8; 32] = body[src + 32..src + 64].try_into().unwrap();
            if ed == [0u8; 32] || hash == [0u8; 32] {
                return Err(ProgramError::Custom(E_SIGNER));
            }
            for j in 0..i + 1 {
                let prev = slot_off(j);
                if cfg[prev..prev + 32] == ed {
                    return Err(ProgramError::Custom(E_SIGNER));
                }
            }
            let at = slot_off(i + 1);
            cfg[at..at + 32].copy_from_slice(&ed);
            cfg[at + 32] = SLOT_INVITED;
            cfg[at + 40..at + 72].copy_from_slice(&hash);
        }
    }

    {
        let mut v = accounts[0].try_borrow_mut()?;
        v[OFF_MODE] = MODE_MULTISIG;
        let next = nonce.checked_add(1).ok_or(ProgramError::ArithmeticOverflow)?;
        v[OFF_NONCE..OFF_NONCE + 8].copy_from_slice(&next.to_le_bytes());
    }
    Ok(())
}

/// Tag [`TAG_ACCEPT_INVITE`]. An invited key proves both signatures and joins.
/// Body: falcon wire [897].
/// Accounts: vault, msig.
#[inline(never)]
pub fn accept_invite(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    {
        let scheme = accounts
            .first()
            .ok_or(ProgramError::NotEnoughAccountKeys)?
            .try_borrow()?
            .get(crate::OFF_SCHEME)
            .copied()
            .unwrap_or(0);
        if scheme == crate::SCHEME_ML_DSA_44 {
            return crate::multisig_mldsa::accept_invite_mldsa(program_id, accounts, data);
        }
    }
    if data.len() != MSIG_HEADER + FALCON_512_PUBKEY_LEN {
        return Err(ProgramError::InvalidInstructionData);
    }
    let signer_index = data[1] as usize;
    let id = u64::from_le_bytes(data[2..10].try_into().unwrap());
    let expiry = u64::from_le_bytes(data[10..18].try_into().unwrap());
    let ed_sig: [u8; 64] = data[18..82].try_into().unwrap();
    let pq_sig = &data[82..82 + FALCON_512_SIGNATURE_LEN];
    let wire = &data[MSIG_HEADER..];
    if signer_index == 0 || signer_index >= MAX_SIGNERS {
        return Err(ProgramError::Custom(E_SIGNER));
    }
    if accounts.len() < 2 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    require_falcon(&accounts[0])?;
    require_mode(&accounts[0], MODE_MULTISIG)?;
    let vault_key = *accounts[0].address().as_array();
    check_msig_account(program_id, &accounts[1], &vault_key)?;

    let slot = Clock::get()?.slot;
    if expiry == 0 || slot > expiry || expiry.saturating_sub(slot) > MAX_EXPIRY_SLOTS {
        return Err(ProgramError::Custom(crate::E_EXPIRED));
    }

    let body_hash = hashv(&[wire]);
    let digest = msig_digest(
        program_id.as_array(),
        &CLUSTER_ID,
        &vault_key,
        TAG_ACCEPT_INVITE,
        signer_index as u8,
        id,
        expiry,
        &body_hash,
    );
    let mut msg = [0u8; 64];
    let n = bind_message(MSIG_DOMAIN, &digest, &mut msg);

    {
        let mut cfg = accounts[1].try_borrow_mut()?;
        let at = slot_off(signer_index);
        if cfg[at + 32] != SLOT_INVITED {
            return Err(ProgramError::Custom(E_SIGNER));
        }
        let mut ed = [0u8; 32];
        ed.copy_from_slice(&cfg[at..at + 32]);
        let mut expect = [0u8; 32];
        expect.copy_from_slice(&cfg[at + 40..at + 72]);
        if pending_hash(&ed, wire) != expect {
            return Err(ProgramError::Custom(E_SIGNER));
        }
        // Temporary prepare into a stack buffer via account pending area of vault? Use prepare_into on slot.
        let _ = Falcon512Pubkey::<false>::try_from(wire)?;
        verify_ed25519(&ed, &ed_sig, &msg[..n])?;
        // Verify against the wire by preparing into the slot, then verify.
        prepare_into(wire, &mut cfg[at + 40..at + 40 + 1024])?;
        verify_pq(
            SCHEME_FALCON_512,
            &cfg[at + 40..at + 40 + 1024],
            pq_sig,
            &msg[..n],
        )?;
        cfg[at + 32] = SLOT_ACTIVE;
        let active = cfg[OFF_MSIG_ACTIVE].saturating_add(1);
        let invites = cfg[OFF_MSIG_INVITES].saturating_sub(1);
        cfg[OFF_MSIG_ACTIVE] = active;
        cfg[OFF_MSIG_INVITES] = invites;
    }
    let _ = id;
    Ok(())
}

/// Tag [`TAG_CREATE_PROPOSAL`]. An active member opens a proposal. Auto-approves the proposer.
/// Body: action bytes (stored on the proposal account).
/// Accounts: vault, msig, proposal PDA, payer, system.
#[inline(never)]
pub fn create_proposal(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    {
        let scheme = accounts
            .first()
            .ok_or(ProgramError::NotEnoughAccountKeys)?
            .try_borrow()?
            .get(crate::OFF_SCHEME)
            .copied()
            .unwrap_or(0);
        if scheme == crate::SCHEME_ML_DSA_44 {
            return crate::multisig_mldsa::create_proposal_mldsa(program_id, accounts, data);
        }
    }
    if data.len() < MSIG_HEADER + 1 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let signer_index = data[1];
    let expiry = u64::from_le_bytes(data[10..18].try_into().unwrap());
    let ed_sig: [u8; 64] = data[18..82].try_into().unwrap();
    let pq_sig = &data[82..82 + FALCON_512_SIGNATURE_LEN];
    let action = &data[MSIG_HEADER..];
    if action.is_empty() || action.len() > MAX_PROP_ACTION {
        return Err(ProgramError::InvalidInstructionData);
    }
    if accounts.len() < 5 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    require_falcon(&accounts[0])?;
    require_mode(&accounts[0], MODE_MULTISIG)?;
    let vault_key = *accounts[0].address().as_array();
    check_msig_account(program_id, &accounts[1], &vault_key)?;
    if !accounts[1].is_writable() {
        return Err(ProgramError::InvalidAccountData);
    }

    let slot = Clock::get()?.slot;
    if expiry == 0 || slot > expiry || expiry.saturating_sub(slot) > MAX_EXPIRY_SLOTS {
        return Err(ProgramError::Custom(crate::E_EXPIRED));
    }

    let (proposal_id, threshold, generation, epoch) = {
        let cfg = accounts[1].try_borrow()?;
        let generation = read_u64(&cfg, OFF_MSIG_GENERATION);
        verify_active_signer(&cfg, signer_index, &ed_sig, pq_sig, |ed, ed_sig, pq, prepared| {
            let action_hash = proposal_action_hash(generation, action);
            // id in the signed message is the next proposal id
            let next = u64::from_le_bytes(cfg[OFF_MSIG_NEXT..OFF_MSIG_NEXT + 8].try_into().unwrap());
            let digest = msig_digest(
                program_id.as_array(),
                &CLUSTER_ID,
                &vault_key,
                TAG_CREATE_PROPOSAL,
                signer_index,
                next,
                expiry,
                &action_hash,
            );
            let mut msg = [0u8; 64];
            let n = bind_message(MSIG_DOMAIN, &digest, &mut msg);
            verify_ed25519(ed, ed_sig, &msg[..n])?;
            verify_pq(SCHEME_FALCON_512, prepared, pq, &msg[..n])?;
            Ok(())
        })?;
        let next = u64::from_le_bytes(cfg[OFF_MSIG_NEXT..OFF_MSIG_NEXT + 8].try_into().unwrap());
        (
            next,
            cfg[OFF_MSIG_THRESHOLD],
            generation,
            read_u64(&cfg, OFF_MSIG_EPOCH),
        )
    };

    let (prop_pda, prop_bump) = find_proposal_pda(program_id.as_array(), &vault_key, generation, proposal_id)
        .ok_or(ProgramError::Custom(crate::E_PDA))?;
    if accounts[2].address().as_array() != &prop_pda {
        return Err(ProgramError::Custom(crate::E_PDA));
    }
    if accounts[2].owned_by(program_id) {
        return Err(ProgramError::AccountAlreadyInitialized);
    }
    if !accounts[3].is_signer() || !accounts[3].is_writable() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    let system = Address::new_from_array([0u8; 32]);
    if accounts[4].address() != &system {
        return Err(ProgramError::InvalidInstructionData);
    }

    let generation_bytes = generation.to_le_bytes();
    let id_bytes = proposal_id.to_le_bytes();
    let bump_seed = [prop_bump];
    let seeds = [
        Seed::from(b"proposal".as_slice()),
        Seed::from(vault_key.as_slice()),
        Seed::from(generation_bytes.as_slice()),
        Seed::from(id_bytes.as_slice()),
        Seed::from(bump_seed.as_slice()),
    ];
    let signer = Signer::from(&seeds);
    // Same as MultisigConfig: a dust transfer to the next proposal address must
    // not permanently block create_proposal (shared spending would freeze).
    pinocchio_system::instructions::CreateAccountAllowPrefund::with_minimum_balance(
        &accounts[3],
        &accounts[2],
        PROP_LEN as u64,
        program_id,
        None,
    )?
    .invoke_signed(&[signer])?;

    let prop_rent_payer = *accounts[3].address().as_array();
    {
        let mut prop = accounts[2].try_borrow_mut()?;
        prop[..8].copy_from_slice(PROP_DISC);
        prop[OFF_PROP_VERSION] = 1;
        prop[OFF_PROP_BUMP] = prop_bump;
        prop[OFF_PROP_STATUS] = PROP_ACTIVE;
        prop[OFF_PROP_THRESHOLD] = threshold;
        prop[OFF_PROP_MASK] = 1u8 << signer_index;
        prop[OFF_PROP_PROPOSER] = signer_index;
        prop[OFF_PROP_ID..OFF_PROP_ID + 8].copy_from_slice(&proposal_id.to_le_bytes());
        prop[OFF_PROP_EXPIRY..OFF_PROP_EXPIRY + 8].copy_from_slice(&expiry.to_le_bytes());
        let action_hash = proposal_action_hash(generation, action);
        prop[OFF_PROP_HASH..OFF_PROP_HASH + 32].copy_from_slice(&action_hash);
        prop[OFF_PROP_RENT_PAYER..OFF_PROP_RENT_PAYER + 32].copy_from_slice(&prop_rent_payer);
        prop[OFF_PROP_ACTION_LEN..OFF_PROP_ACTION_LEN + 2]
            .copy_from_slice(&(action.len() as u16).to_le_bytes());
        prop[OFF_PROP_ACTION..OFF_PROP_ACTION + action.len()].copy_from_slice(action);
        prop[OFF_PROP_GENERATION..OFF_PROP_GENERATION + 8].copy_from_slice(&generation_bytes);
        prop[OFF_PROP_EPOCH..OFF_PROP_EPOCH + 8].copy_from_slice(&epoch.to_le_bytes());
    }
    {
        let mut cfg = accounts[1].try_borrow_mut()?;
        let next = proposal_id
            .checked_add(1)
            .ok_or(ProgramError::ArithmeticOverflow)?;
        cfg[OFF_MSIG_NEXT..OFF_MSIG_NEXT + 8].copy_from_slice(&next.to_le_bytes());
    }
    Ok(())
}

/// Tag [`TAG_APPROVE_PROPOSAL`]. Another active member approves. Body empty.
/// Accounts: vault, msig, proposal.
#[inline(never)]
pub fn approve_proposal(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    {
        let scheme = accounts
            .first()
            .ok_or(ProgramError::NotEnoughAccountKeys)?
            .try_borrow()?
            .get(crate::OFF_SCHEME)
            .copied()
            .unwrap_or(0);
        if scheme == crate::SCHEME_ML_DSA_44 {
            return crate::multisig_mldsa::approve_proposal_mldsa(program_id, accounts, data);
        }
    }
    if data.len() != MSIG_HEADER {
        return Err(ProgramError::InvalidInstructionData);
    }
    let signer_index = data[1];
    let proposal_id = u64::from_le_bytes(data[2..10].try_into().unwrap());
    let expiry = u64::from_le_bytes(data[10..18].try_into().unwrap());
    let ed_sig: [u8; 64] = data[18..82].try_into().unwrap();
    let pq_sig = &data[82..82 + FALCON_512_SIGNATURE_LEN];
    if accounts.len() < 3 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    require_falcon(&accounts[0])?;
    require_mode(&accounts[0], MODE_MULTISIG)?;
    let vault_key = *accounts[0].address().as_array();
    check_msig_account(program_id, &accounts[1], &vault_key)?;
    check_proposal_account(program_id, &accounts[2], &vault_key, proposal_id)?;
    if !accounts[2].is_writable() {
        return Err(ProgramError::InvalidAccountData);
    }

    let slot = Clock::get()?.slot;
    if expiry == 0 || slot > expiry || expiry.saturating_sub(slot) > MAX_EXPIRY_SLOTS {
        return Err(ProgramError::Custom(crate::E_EXPIRED));
    }

    let action_hash = {
        let prop = accounts[2].try_borrow()?;
        if prop[OFF_PROP_STATUS] != PROP_ACTIVE {
            return Err(ProgramError::Custom(E_PROPOSAL));
        }
        require_current(&accounts[1].try_borrow()?, &prop)?;
        let prop_expiry = u64::from_le_bytes(prop[OFF_PROP_EXPIRY..OFF_PROP_EXPIRY + 8].try_into().unwrap());
        if slot > prop_expiry {
            return Err(ProgramError::Custom(crate::E_EXPIRED));
        }
        let bit = 1u8 << signer_index;
        if prop[OFF_PROP_MASK] & bit != 0 {
            return Err(ProgramError::Custom(E_APPROVED));
        }
        let mut hash = [0u8; 32];
        hash.copy_from_slice(&prop[OFF_PROP_HASH..OFF_PROP_HASH + 32]);
        hash
    };

    {
        let cfg = accounts[1].try_borrow()?;
        verify_active_signer(&cfg, signer_index, &ed_sig, pq_sig, |ed, ed_sig, pq, prepared| {
            let digest = msig_digest(
                program_id.as_array(),
                &CLUSTER_ID,
                &vault_key,
                TAG_APPROVE_PROPOSAL,
                signer_index,
                proposal_id,
                expiry,
                &action_hash,
            );
            let mut msg = [0u8; 64];
            let n = bind_message(MSIG_DOMAIN, &digest, &mut msg);
            verify_ed25519(ed, ed_sig, &msg[..n])?;
            verify_pq(SCHEME_FALCON_512, prepared, pq, &msg[..n])?;
            Ok(())
        })?;
    }

    {
        let mut prop = accounts[2].try_borrow_mut()?;
        prop[OFF_PROP_MASK] |= 1u8 << signer_index;
    }
    Ok(())
}

/// Tag [`TAG_EXECUTE_PROPOSAL`]. Anyone may submit once active approvals meet the
/// stricter of the proposal's threshold and the vault's current one.
/// Accounts: vault, then the same accounts a normal execute needs, then msig,
/// proposal, and the proposal's stored rent_payer (receives the closed proposal rent).
#[inline(never)]
pub fn execute_proposal(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    if data.len() < 1 + 8 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let proposal_id = u64::from_le_bytes(data[1..9].try_into().unwrap());
    if accounts.len() < 4 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let n_acc = accounts.len();
    let msig_i = n_acc - 3;
    let prop_i = n_acc - 2;
    let rent_i = n_acc - 1;

    require_mode(&accounts[0], MODE_MULTISIG)?;
    let vault_key = *accounts[0].address().as_array();
    let mldsa = {
        let body = accounts[0].try_borrow()?;
        body.get(crate::OFF_SCHEME).copied() == Some(crate::SCHEME_ML_DSA_44)
    };
    if mldsa {
        crate::multisig_mldsa::check_msig_ml_pub(program_id, &accounts[msig_i], &vault_key)?;
    } else {
        require_falcon(&accounts[0])?;
        check_msig_account(program_id, &accounts[msig_i], &vault_key)?;
    }
    check_proposal_account(program_id, &accounts[prop_i], &vault_key, proposal_id)?;
    if !accounts[0].is_writable()
        || !accounts[msig_i].is_writable()
        || !accounts[prop_i].is_writable()
        || !accounts[rent_i].is_writable()
    {
        return Err(ProgramError::InvalidAccountData);
    }

    let slot = Clock::get()?.slot;
    let (action_buf, action_len, id, bump, stored_rent_payer) = {
        let cfg = accounts[msig_i].try_borrow()?;
        let prop = accounts[prop_i].try_borrow()?;
        if prop[OFF_PROP_STATUS] != PROP_ACTIVE {
            return Err(ProgramError::Custom(E_PROPOSAL));
        }
        require_current(&cfg, &prop)?;
        let prop_expiry =
            u64::from_le_bytes(prop[OFF_PROP_EXPIRY..OFF_PROP_EXPIRY + 8].try_into().unwrap());
        if slot > prop_expiry {
            return Err(ProgramError::Custom(crate::E_EXPIRED));
        }
        let threshold = prop[OFF_PROP_THRESHOLD].max(cfg[OFF_MSIG_THRESHOLD]);
        let mask = prop[OFF_PROP_MASK];
        let approvals = if mldsa {
            count_active_approvals_ml(&cfg, mask)
        } else {
            count_active_approvals(&cfg, mask)
        };
        if approvals < threshold as u32 {
            return Err(ProgramError::Custom(E_THRESHOLD));
        }
        let action_len = u16::from_le_bytes(prop[OFF_PROP_ACTION_LEN..OFF_PROP_ACTION_LEN + 2].try_into().unwrap())
            as usize;
        if action_len == 0 || action_len > MAX_PROP_ACTION {
            return Err(ProgramError::Custom(E_PROPOSAL));
        }
        let mut action = [0u8; MAX_PROP_ACTION];
        action[..action_len].copy_from_slice(&prop[OFF_PROP_ACTION..OFF_PROP_ACTION + action_len]);
        let mut rent_payer = [0u8; 32];
        rent_payer.copy_from_slice(&prop[OFF_PROP_RENT_PAYER..OFF_PROP_RENT_PAYER + 32]);
        if accounts[rent_i].address().as_array() != &rent_payer {
            return Err(ProgramError::InvalidAccountData);
        }
        let v = accounts[0].try_borrow()?;
        let mut id = [0u8; 32];
        id.copy_from_slice(&v[OFF_ID..OFF_ID + 32]);
        (action, action_len, id, v[OFF_BUMP], rent_payer)
    };
    let action = &action_buf[..action_len];
    let _ = stored_rent_payer;

    // Mark executed before side effects so a re-enter cannot replay.
    {
        let mut prop = accounts[prop_i].try_borrow_mut()?;
        prop[OFF_PROP_STATUS] = PROP_EXECUTED;
    }
    {
        let mut v = accounts[0].try_borrow_mut()?;
        let nonce = u64::from_le_bytes(v[OFF_NONCE..OFF_NONCE + 8].try_into().unwrap());
        let next = nonce.checked_add(1).ok_or(ProgramError::ArithmeticOverflow)?;
        v[OFF_NONCE..OFF_NONCE + 8].copy_from_slice(&next.to_le_bytes());
    }

    let auth = Auth { id, bump, action };
    match *action.first().unwrap_or(&0xff) {
        ACTION_SET_THRESHOLD => set_threshold(accounts, action)?,
        ACTION_ADD_SIGNER => {
            if mldsa {
                // ML-DSA pk is 1312 bytes, larger than MAX_PROP_ACTION. Members join
                // via set_invite, then accept park / expand / confirm.
                return Err(ProgramError::Custom(E_MULTISIG));
            }
            add_signer(accounts, action)?;
        }
        ACTION_REMOVE_SIGNER => {
            if mldsa {
                crate::multisig_mldsa::remove_signer_ml(accounts, action)?;
            } else {
                remove_signer(accounts, action)?;
            }
        }
        ACTION_SET_INVITE => {
            if mldsa {
                crate::multisig_mldsa::set_invite_ml(accounts, action)?;
            } else {
                set_invite(accounts, action)?;
            }
        }
        ACTION_SET_BACKUP => set_backup(accounts, action)?,
        ACTION_ROTATE => return Err(ProgramError::Custom(E_MULTISIG)),
        _ => execute(&mut accounts[..msig_i], &auth)?,
    }
    let (before_rent, rent_tail) = accounts.split_at_mut(rent_i);
    refund_proposal_account(&mut before_rent[prop_i], &mut rent_tail[0])
}

/// Tag [`TAG_CANCEL_PROPOSAL`]. Two forms:
/// - full multisig header: an active member cancels a proposal before it expires.
/// - tag || proposal id: anyone closes a proposal that is expired or stale.
///
/// The short form works after recovery returned the vault to one signer, and after
/// the vault itself was closed. The config account is not read in those cases.
/// Accounts: vault, msig, proposal, rent_payer (stored on the proposal).
/// ML-DSA signed cancel: owner uses those four accounts and the vault prepared
/// key. Other members pass `mprep` as a fifth account.
#[inline(never)]
pub fn cancel_proposal(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    if accounts.len() < 4 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let mldsa = accounts[0]
        .try_borrow()
        .ok()
        .and_then(|b| b.get(crate::OFF_SCHEME).copied())
        == Some(crate::SCHEME_ML_DSA_44);
    let signed = match data.len() {
        MSIG_HEADER if !mldsa => true,
        n if mldsa && n == crate::MSIG_HEADER_MLDSA => true,
        9 => false,
        _ => return Err(ProgramError::InvalidInstructionData),
    };
    let proposal_id = read_u64(data, if signed { 2 } else { 1 });
    let vault_key = *accounts[0].address().as_array();
    if !accounts[2].is_writable() || !accounts[3].is_writable() {
        return Err(ProgramError::InvalidAccountData);
    }
    check_proposal_account(program_id, &accounts[2], &vault_key, proposal_id)?;
    let shared = accounts[0].owned_by(program_id) && read_mode(&accounts[0])? == MODE_MULTISIG;
    if shared {
        if mldsa {
            crate::multisig_mldsa::check_msig_ml_pub(program_id, &accounts[1], &vault_key)?;
        } else {
            check_msig_account(program_id, &accounts[1], &vault_key)?;
        }
    }

    let slot = Clock::get()?.slot;
    let (expired, stale) = {
        let prop = accounts[2].try_borrow()?;
        if prop[OFF_PROP_STATUS] != PROP_ACTIVE {
            return Err(ProgramError::Custom(E_PROPOSAL));
        }
        if accounts[3].address().as_array() != &prop[OFF_PROP_RENT_PAYER..OFF_PROP_RENT_PAYER + 32] {
            return Err(ProgramError::InvalidAccountData);
        }
        (
            slot > read_u64(&prop, OFF_PROP_EXPIRY),
            !shared || require_current(&accounts[1].try_borrow()?, &prop).is_err(),
        )
    };

    if signed {
        if expired || !shared {
            return Err(ProgramError::InvalidInstructionData);
        }
        let signer_index = data[1];
        let expiry = u64::from_le_bytes(data[10..18].try_into().unwrap());
        if expiry == 0 || slot > expiry || expiry.saturating_sub(slot) > MAX_EXPIRY_SLOTS {
            return Err(ProgramError::Custom(crate::E_EXPIRED));
        }
        let action_hash = {
            let prop = accounts[2].try_borrow()?;
            let mut hash = [0u8; 32];
            hash.copy_from_slice(&prop[OFF_PROP_HASH..OFF_PROP_HASH + 32]);
            hash
        };
        if mldsa {
            let mprep = if signer_index == 0 {
                None
            } else {
                if accounts.len() < 5 {
                    return Err(ProgramError::NotEnoughAccountKeys);
                }
                Some(&accounts[4])
            };
            crate::multisig_mldsa::verify_cancel_mldsa(
                program_id,
                &accounts[0],
                &vault_key,
                signer_index,
                proposal_id,
                expiry,
                &action_hash,
                &data[18..18 + crate::MLDSA_SIG_LEN],
                &accounts[1],
                mprep,
            )?;
        } else {
            let ed_sig: [u8; 64] = data[18..82].try_into().unwrap();
            let pq_sig = &data[82..82 + FALCON_512_SIGNATURE_LEN];
            let cfg = accounts[1].try_borrow()?;
            verify_active_signer(&cfg, signer_index, &ed_sig, pq_sig, |ed, ed_sig, pq, prepared| {
                let digest = msig_digest(
                    program_id.as_array(),
                    &CLUSTER_ID,
                    &vault_key,
                    TAG_CANCEL_PROPOSAL,
                    signer_index,
                    proposal_id,
                    expiry,
                    &action_hash,
                );
                let mut msg = [0u8; 64];
                let n = bind_message(MSIG_DOMAIN, &digest, &mut msg);
                verify_ed25519(ed, ed_sig, &msg[..n])?;
                verify_pq(SCHEME_FALCON_512, prepared, pq, &msg[..n])?;
                Ok(())
            })?;
        }
    } else if !expired && !stale {
        return Err(ProgramError::InvalidInstructionData);
    }

    {
        let mut prop = accounts[2].try_borrow_mut()?;
        prop[OFF_PROP_STATUS] = PROP_CANCELLED;
    }
    let (left, right) = accounts.split_at_mut(3);
    refund_proposal_account(&mut left[2], &mut right[0])
}

/// The proposal was opened under this config, with no member removed since.
fn require_current(cfg: &[u8], prop: &[u8]) -> ProgramResult {
    let (gen_off, epoch_off) = if cfg.get(OFF_MSIG_VERSION) == Some(&crate::MSIG_VERSION_MLDSA) {
        (
            crate::multisig_mldsa::OFF_MSIG_GENERATION_ML,
            crate::multisig_mldsa::OFF_MSIG_EPOCH_ML,
        )
    } else {
        (OFF_MSIG_GENERATION, OFF_MSIG_EPOCH)
    };
    if read_u64(prop, OFF_PROP_GENERATION) != read_u64(cfg, gen_off)
        || read_u64(prop, OFF_PROP_EPOCH) != read_u64(cfg, epoch_off)
    {
        return Err(ProgramError::Custom(E_PROPOSAL));
    }
    Ok(())
}

fn count_active_approvals_ml(cfg: &[u8], mask: u8) -> u32 {
    let mut count = 0u32;
    for i in 0..MAX_SIGNERS {
        let bit = 1u8 << i;
        if mask & bit == 0 {
            continue;
        }
        let at = crate::multisig_mldsa::OFF_MSIG_SLOTS_ML + i * crate::multisig_mldsa::SLOT_LEN_ML;
        if cfg.get(at) == Some(&SLOT_ACTIVE) {
            count += 1;
        }
    }
    count
}

fn count_active_approvals(cfg: &[u8], mask: u8) -> u32 {
    let mut count = 0u32;
    for i in 0..MAX_SIGNERS {
        let bit = 1u8 << i;
        if mask & bit == 0 {
            continue;
        }
        if cfg[slot_off(i) + 32] == SLOT_ACTIVE {
            count += 1;
        }
    }
    count
}

fn refund_proposal_account(proposal: &mut AccountView, rent_payer: &mut AccountView) -> ProgramResult {
    let lamports = proposal.lamports();
    let next = rent_payer
        .lamports()
        .checked_add(lamports)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    rent_payer.set_lamports(next);
    proposal.set_lamports(0);
    proposal.close()
}

fn msig_mut(accounts: &mut [AccountView]) -> Result<usize, ProgramError> {
    if accounts.len() < 4 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    Ok(accounts.len() - 3)
}

fn set_threshold(accounts: &mut [AccountView], action: &[u8]) -> ProgramResult {
    if action.len() != 2 || action[0] != ACTION_SET_THRESHOLD {
        return Err(ProgramError::InvalidInstructionData);
    }
    let threshold = action[1];
    let at = msig_mut(accounts)?;
    let mut cfg = accounts[at].try_borrow_mut()?;
    let active = cfg[OFF_MSIG_ACTIVE];
    if threshold < 1 || threshold > active {
        return Err(ProgramError::Custom(E_THRESHOLD));
    }
    cfg[OFF_MSIG_THRESHOLD] = threshold;
    Ok(())
}

fn refuse_mldsa_config(cfg: &[u8]) -> ProgramResult {
    if cfg.get(OFF_MSIG_VERSION) == Some(&crate::MSIG_VERSION_MLDSA) {
        Err(ProgramError::Custom(E_MULTISIG))
    } else {
        Ok(())
    }
}

fn add_signer(accounts: &mut [AccountView], action: &[u8]) -> ProgramResult {
    // action: 10 || ed[32] || wire[897]
    if action.len() != 1 + 32 + FALCON_512_PUBKEY_LEN || action[0] != ACTION_ADD_SIGNER {
        return Err(ProgramError::InvalidInstructionData);
    }
    let ed: [u8; 32] = action[1..33].try_into().unwrap();
    let wire = &action[33..];
    if ed == [0u8; 32] {
        return Err(ProgramError::Custom(E_SIGNER));
    }
    let _ = Falcon512Pubkey::<false>::try_from(wire)?;
    let msig_at = msig_mut(accounts)?;
    let mut cfg = accounts[msig_at].try_borrow_mut()?;
    refuse_mldsa_config(&cfg)?;
    let active = cfg[OFF_MSIG_ACTIVE] as usize;
    let invites = cfg[OFF_MSIG_INVITES] as usize;
    if active + invites >= MAX_SIGNERS {
        return Err(ProgramError::Custom(E_SIGNER));
    }
    for i in 0..MAX_SIGNERS {
        let slot_at = slot_off(i);
        if cfg[slot_at + 32] != SLOT_EMPTY && cfg[slot_at..slot_at + 32] == ed {
            return Err(ProgramError::Custom(E_SIGNER));
        }
    }
    let mut slot = None;
    for i in 0..MAX_SIGNERS {
        if cfg[slot_off(i) + 32] == SLOT_EMPTY {
            slot = Some(i);
            break;
        }
    }
    let i = slot.ok_or(ProgramError::Custom(E_SIGNER))?;
    let slot_at = slot_off(i);
    cfg[slot_at..slot_at + 32].copy_from_slice(&ed);
    cfg[slot_at + 32] = SLOT_ACTIVE;
    prepare_into(wire, &mut cfg[slot_at + 40..slot_at + 40 + 1024])?;
    cfg[OFF_MSIG_ACTIVE] = (active as u8).saturating_add(1);
    Ok(())
}

fn remove_signer(accounts: &mut [AccountView], action: &[u8]) -> ProgramResult {
    if action.len() != 1 + 32 || action[0] != ACTION_REMOVE_SIGNER {
        return Err(ProgramError::InvalidInstructionData);
    }
    let ed: [u8; 32] = action[1..33].try_into().unwrap();
    let msig_at = msig_mut(accounts)?;
    let mut cfg = accounts[msig_at].try_borrow_mut()?;
    refuse_mldsa_config(&cfg)?;
    let mut found = None;
    for i in 0..MAX_SIGNERS {
        let at = slot_off(i);
        if cfg[at + 32] == SLOT_ACTIVE && cfg[at..at + 32] == ed {
            found = Some(i);
            break;
        }
    }
    let i = found.ok_or(ProgramError::Custom(E_SIGNER))?;
    let active = cfg[OFF_MSIG_ACTIVE];
    let threshold = cfg[OFF_MSIG_THRESHOLD];
    if active <= 1 || active - 1 < threshold {
        return Err(ProgramError::Custom(E_THRESHOLD));
    }
    let at = slot_off(i);
    cfg[at..at + SLOT_LEN].fill(0);
    cfg[OFF_MSIG_ACTIVE] = active - 1;
    // The slot can be given to someone else, and open proposals may carry its bit.
    let epoch = read_u64(&cfg, OFF_MSIG_EPOCH)
        .checked_add(1)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    cfg[OFF_MSIG_EPOCH..OFF_MSIG_EPOCH + 8].copy_from_slice(&epoch.to_le_bytes());
    Ok(())
}

fn set_backup(accounts: &mut [AccountView], action: &[u8]) -> ProgramResult {
    if action.len() != 1 + 8 + 32 || action[0] != ACTION_SET_BACKUP {
        return Err(ProgramError::InvalidInstructionData);
    }
    commit_backup(&mut accounts[0], read_u64(action, 1), &action[9..41])
}

fn set_invite(accounts: &mut [AccountView], action: &[u8]) -> ProgramResult {
    // action: 12 || ed[32] || hash[32]
    if action.len() != 1 + 64 || action[0] != ACTION_SET_INVITE {
        return Err(ProgramError::InvalidInstructionData);
    }
    let ed: [u8; 32] = action[1..33].try_into().unwrap();
    let hash: [u8; 32] = action[33..65].try_into().unwrap();
    if ed == [0u8; 32] || hash == [0u8; 32] {
        return Err(ProgramError::Custom(E_SIGNER));
    }
    let msig_at = msig_mut(accounts)?;
    let mut cfg = accounts[msig_at].try_borrow_mut()?;
    refuse_mldsa_config(&cfg)?;
    let active = cfg[OFF_MSIG_ACTIVE] as usize;
    let invites = cfg[OFF_MSIG_INVITES] as usize;
    if active + invites >= MAX_SIGNERS {
        return Err(ProgramError::Custom(E_SIGNER));
    }
    for i in 0..MAX_SIGNERS {
        let at = slot_off(i);
        if cfg[at + 32] != SLOT_EMPTY && cfg[at..at + 32] == ed {
            return Err(ProgramError::Custom(E_SIGNER));
        }
    }
    let mut slot = None;
    for i in 0..MAX_SIGNERS {
        if cfg[slot_off(i) + 32] == SLOT_EMPTY {
            slot = Some(i);
            break;
        }
    }
    let i = slot.ok_or(ProgramError::Custom(E_SIGNER))?;
    let at = slot_off(i);
    cfg[at..at + 32].copy_from_slice(&ed);
    cfg[at + 32] = SLOT_INVITED;
    cfg[at + 40..at + 72].copy_from_slice(&hash);
    cfg[OFF_MSIG_INVITES] = (invites as u8).saturating_add(1);
    Ok(())
}

fn check_msig_account(
    program_id: &Address,
    msig: &AccountView,
    vault: &[u8; 32],
) -> ProgramResult {
    if !msig.owned_by(program_id) {
        return Err(ProgramError::InvalidAccountData);
    }
    let (pda, _) = find_msig_pda(program_id.as_array(), vault).ok_or(ProgramError::Custom(crate::E_PDA))?;
    if msig.address().as_array() != &pda {
        return Err(ProgramError::Custom(crate::E_PDA));
    }
    let body = msig.try_borrow()?;
    if body.len() < MSIG_LEN || &body[..8] != MSIG_DISC {
        return Err(ProgramError::InvalidAccountData);
    }
    if &body[OFF_MSIG_VAULT..OFF_MSIG_VAULT + 32] != vault {
        return Err(ProgramError::Custom(crate::E_PDA));
    }
    Ok(())
}

fn check_proposal_account(
    program_id: &Address,
    prop: &AccountView,
    vault: &[u8; 32],
    proposal_id: u64,
) -> ProgramResult {
    if !prop.owned_by(program_id) {
        return Err(ProgramError::InvalidAccountData);
    }
    let body = prop.try_borrow()?;
    if body.len() < PROP_LEN || &body[..8] != PROP_DISC {
        return Err(ProgramError::InvalidAccountData);
    }
    let generation = read_u64(&body, OFF_PROP_GENERATION);
    let (pda, _) = find_proposal_pda(program_id.as_array(), vault, generation, proposal_id)
        .ok_or(ProgramError::Custom(crate::E_PDA))?;
    if prop.address().as_array() != &pda {
        return Err(ProgramError::Custom(crate::E_PDA));
    }
    let stored = u64::from_le_bytes(body[OFF_PROP_ID..OFF_PROP_ID + 8].try_into().unwrap());
    if stored != proposal_id {
        return Err(ProgramError::Custom(E_PROPOSAL));
    }
    Ok(())
}

fn verify_active_signer(
    cfg: &[u8],
    signer_index: u8,
    ed_sig: &[u8; 64],
    pq_sig: &[u8],
    check: impl FnOnce(&[u8; 32], &[u8; 64], &[u8], &[u8]) -> ProgramResult,
) -> ProgramResult {
    let i = signer_index as usize;
    if i >= MAX_SIGNERS {
        return Err(ProgramError::Custom(E_SIGNER));
    }
    let at = slot_off(i);
    if cfg[at + 32] != SLOT_ACTIVE {
        return Err(ProgramError::Custom(E_SIGNER));
    }
    let mut ed = [0u8; 32];
    ed.copy_from_slice(&cfg[at..at + 32]);
    check(&ed, ed_sig, pq_sig, &cfg[at + 40..at + 40 + 1024])
}

/// Close the MultisigConfig and return its rent to `to`. Used by finish recovery.
/// Open proposals are left behind as stale accounts for anyone to close.
pub fn close_msig_for_recovery(
    program_id: &Address,
    vault: &AccountView,
    msig: &mut AccountView,
    to: &mut AccountView,
) -> ProgramResult {
    let mode = {
        let body = vault.try_borrow()?;
        body[OFF_MODE]
    };
    if mode != MODE_MULTISIG {
        return Ok(());
    }
    let vault_key = *vault.address().as_array();
    check_msig_account(program_id, msig, &vault_key)?;
    if !msig.is_writable() || !to.is_writable() {
        return Err(ProgramError::InvalidAccountData);
    }
    let stored = {
        let body = msig.try_borrow()?;
        let gen_off = if body.get(OFF_MSIG_VERSION) == Some(&crate::MSIG_VERSION_MLDSA) {
            crate::multisig_mldsa::OFF_MSIG_GENERATION_ML
        } else {
            OFF_MSIG_GENERATION
        };
        // Re-enabling in this same slot would reuse the generation.
        if Clock::get()?.slot <= read_u64(&body, gen_off) {
            return Err(ProgramError::Custom(crate::E_RECOVERY));
        }
        let mut key = [0u8; 32];
        key.copy_from_slice(&body[OFF_MSIG_RENT_PAYER..OFF_MSIG_RENT_PAYER + 32]);
        key
    };
    if to.address().as_array() != &stored {
        return Err(ProgramError::InvalidAccountData);
    }
    let lamports = msig.lamports();
    let next = to
        .lamports()
        .checked_add(lamports)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    to.set_lamports(next);
    msig.set_lamports(0);
    msig.close()?;
    Ok(())
}

pub fn clear_mode(vault: &mut AccountView) -> ProgramResult {
    let mut body = vault.try_borrow_mut()?;
    body[OFF_MODE] = MODE_SINGLE;
    Ok(())
}

/// Direct hybrid spends are refused while the vault is shared.
pub fn refuse_direct_spend_if_multisig(vault: &AccountView) -> ProgramResult {
    if read_mode(vault)? == MODE_MULTISIG {
        Err(ProgramError::Custom(E_MULTISIG))
    } else {
        Ok(())
    }
}


#[cfg(test)]
mod host_tests {
    use super::*;

    #[test]
    fn proposal_pda_depends_on_the_generation() {
        let (vault, _) = crate::find_vault_pda(&crate::ID_BYTES, &[3u8; 32]).unwrap();
        let (first, _) = find_proposal_pda(&crate::ID_BYTES, &vault, 1, 0).unwrap();
        let (second, _) = find_proposal_pda(&crate::ID_BYTES, &vault, 2, 0).unwrap();
        assert_ne!(first, second);
        // Shared with packages/extension/test/solana-vault.test.ts.
        assert_eq!(
            first,
            [
                89, 0, 15, 247, 161, 50, 69, 186, 16, 4, 208, 166, 145, 189, 157, 130,
                242, 152, 128, 124, 140, 14, 185, 98, 51, 133, 154, 48, 210, 83, 221, 58,
            ]
        );
    }
}
