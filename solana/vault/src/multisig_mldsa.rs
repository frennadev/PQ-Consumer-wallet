//! Pure ML-DSA-44 shared vaults (scheme 2).
//!
//! Member slots store the ML-DSA public key (or an invite hash). Prepared keys
//! for each active member live in a PDA seeded `mprep || vault || index` so the
//! MultisigConfig account stays small. Each signed op verifies one ML-DSA
//! signature (~258k CU).

use pinocchio::{
    cpi::{Seed, Signer},
    error::ProgramError,
    sysvars::{clock::Clock, rent::Rent, Sysvar},
    AccountView, Address, ProgramResult, Resize,
};
use solana_ml_dsa::ml_dsa_44::VerifyingKey;
use solana_nostd_sha256::hashv;

use crate::multisig::{
    find_msig_pda, find_proposal_pda, msig_digest, proposal_action_hash, read_u64, require_mode,
    write_u16, write_u64, ACTION_REMOVE_SIGNER, ACTION_SET_INVITE, E_APPROVED, E_MULTISIG, E_PROPOSAL,
    E_SIGNER, E_THRESHOLD, MAX_INVITES, MAX_PROP_ACTION, MAX_SIGNERS, MODE_MULTISIG, MODE_SINGLE,
    MSIG_DISC, MSIG_DOMAIN, OFF_MSIG_ACTIVE, OFF_MSIG_BUMP, OFF_MSIG_INVITES, OFF_MSIG_NEXT,
    OFF_MSIG_RENT_PAYER, OFF_MSIG_THRESHOLD, OFF_MSIG_VAULT, OFF_MSIG_VERSION, OFF_PROP_ACTION,
    OFF_PROP_ACTION_LEN, OFF_PROP_EPOCH, OFF_PROP_EXPIRY, OFF_PROP_GENERATION, OFF_PROP_ID,
    OFF_PROP_MASK, OFF_PROP_PROPOSER, OFF_PROP_RENT_PAYER, OFF_PROP_STATUS, OFF_PROP_THRESHOLD,
    PROP_ACTIVE, PROP_DISC, PROP_LEN, SLOT_ACTIVE, SLOT_EMPTY, SLOT_INVITED, TAG_ACCEPT_INVITE,
    TAG_APPROVE_PROPOSAL, TAG_CREATE_PROPOSAL, TAG_ENABLE_MULTISIG,
};
use crate::{
    bind_message, expect_disc, mldsa_pending_hash, prepare_mldsa_into, verify_pq, CLUSTER_ID,
    MAX_EXPIRY_SLOTS, MLDSA_PK_LEN, MLDSA_PREPARED_LEN, MLDSA_SIG_LEN, ML_OFF_PK, ML_OFF_PREPARED,
    ML_OFF_PREPARED_READY, ML_OFF_READY, OFF_MODE, OFF_NONCE, SCHEME_ML_DSA_44, VAULT_LEN_MLDSA,
};

/// tag | signer | id | expiry | mldsa_sig[2420]
pub const MSIG_HEADER_MLDSA: usize = 1 + 1 + 8 + 8 + MLDSA_SIG_LEN;

/// MultisigConfig version for pure ML-DSA members.
pub const MSIG_VERSION_MLDSA: u8 = 2;

/// state(1) + pad(7) + pk_or_hash(1312)
pub const SLOT_LEN_ML: usize = 8 + MLDSA_PK_LEN;
const MSIG_HEAD: usize = 88;
pub const OFF_MSIG_SLOTS_ML: usize = MSIG_HEAD;
pub const OFF_MSIG_GENERATION_ML: usize = MSIG_HEAD + MAX_SIGNERS * SLOT_LEN_ML;
pub const OFF_MSIG_EPOCH_ML: usize = OFF_MSIG_GENERATION_ML + 8;
pub const MSIG_LEN_ML: usize = OFF_MSIG_EPOCH_ML + 8;

/// ready(1) + pad(3) + prepared(20544). Prepared bytes start at offset 4 so
/// [`PreparedVerifyingKey::mut_from_bytes`] gets 4-byte alignment.
pub const MPREP_PREPARED_OFF: usize = 4;
pub const MPREP_LEN: usize = MPREP_PREPARED_OFF + MLDSA_PREPARED_LEN;

fn slot_off_ml(i: usize) -> usize {
    OFF_MSIG_SLOTS_ML + i * SLOT_LEN_ML
}

pub fn find_mprep_pda(program_id: &[u8; 32], vault: &[u8; 32], index: u8) -> Option<([u8; 32], u8)> {
    let idx = [index];
    let mut bump = 255u8;
    loop {
        let bump_seed = [bump];
        let hash = hashv(&[b"mprep", vault, &idx, &bump_seed, program_id, b"ProgramDerivedAddress"]);
        if !Address::new_from_array(hash).is_on_curve() {
            return Some((hash, bump));
        }
        bump = bump.checked_sub(1)?;
    }
}

fn require_mldsa_vault(vault: &AccountView) -> ProgramResult {
    let body = vault.try_borrow()?;
    expect_disc(&body)?;
    if body.len() < VAULT_LEN_MLDSA || body[crate::OFF_SCHEME] != SCHEME_ML_DSA_44 {
        return Err(ProgramError::Custom(crate::E_SCHEME));
    }
    if body[ML_OFF_PREPARED_READY] != 1 {
        return Err(ProgramError::Custom(crate::E_MLDSA));
    }
    Ok(())
}

fn parse_header(data: &[u8]) -> Result<(u8, u64, u64, &[u8], &[u8]), ProgramError> {
    if data.len() < MSIG_HEADER_MLDSA {
        return Err(ProgramError::InvalidInstructionData);
    }
    let signer = data[1];
    let id = u64::from_le_bytes(data[2..10].try_into().unwrap());
    let expiry = u64::from_le_bytes(data[10..18].try_into().unwrap());
    let sig = &data[18..18 + MLDSA_SIG_LEN];
    let body = &data[MSIG_HEADER_MLDSA..];
    Ok((signer, id, expiry, sig, body))
}

fn check_expiry(expiry: u64) -> ProgramResult {
    let slot = Clock::get()?.slot;
    if expiry == 0 || slot > expiry || expiry.saturating_sub(slot) > MAX_EXPIRY_SLOTS {
        Err(ProgramError::Custom(crate::E_EXPIRED))
    } else {
        Ok(())
    }
}

fn check_mprep(
    program_id: &Address,
    mprep: &AccountView,
    vault: &[u8; 32],
    index: u8,
) -> ProgramResult {
    if !mprep.owned_by(program_id) {
        return Err(ProgramError::InvalidAccountData);
    }
    let (pda, _) = find_mprep_pda(program_id.as_array(), vault, index).ok_or(ProgramError::Custom(crate::E_PDA))?;
    if mprep.address().as_array() != &pda {
        return Err(ProgramError::Custom(crate::E_PDA));
    }
    let body = mprep.try_borrow()?;
    if body.len() < MPREP_LEN || body[0] != 1 {
        return Err(ProgramError::Custom(crate::E_MLDSA));
    }
    let _ = &body[MPREP_PREPARED_OFF..MPREP_LEN];
    Ok(())
}

fn verify_member_sig(
    program_id: &Address,
    vault_key: &[u8; 32],
    tag: u8,
    signer: u8,
    id: u64,
    expiry: u64,
    body_hash: &[u8; 32],
    sig: &[u8],
    prepared: &[u8],
) -> ProgramResult {
    let digest = msig_digest(
        program_id.as_array(),
        &CLUSTER_ID,
        vault_key,
        tag,
        signer,
        id,
        expiry,
        body_hash,
    );
    let mut msg = [0u8; 64];
    let n = bind_message(MSIG_DOMAIN, &digest, &mut msg);
    verify_pq(SCHEME_ML_DSA_44, prepared, sig, &msg[..n])
}

/// Tag 9 for scheme 2. Body: threshold | n_invites | hash[32]*n.
/// Accounts: vault, msig, payer, system.
///
/// Signer 0 (owner) always verifies against the vault's own prepared key — no
/// `mprep0` account. Invited members get an `mprep` PDA on accept.
#[inline(never)]
pub fn enable_multisig_mldsa(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    let (signer_index, nonce, expiry, sig, body) = parse_header(data)?;
    if signer_index != 0 {
        return Err(ProgramError::Custom(E_SIGNER));
    }
    if body.len() < 2 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let threshold = body[0];
    let n_invites = body[1] as usize;
    if n_invites > MAX_INVITES || body.len() != 2 + n_invites * 32 {
        return Err(ProgramError::InvalidInstructionData);
    }
    if threshold < 1 || threshold as usize > 1 + n_invites {
        return Err(ProgramError::Custom(E_THRESHOLD));
    }
    if accounts.len() < 4 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    require_mldsa_vault(&accounts[0])?;
    require_mode(&accounts[0], MODE_SINGLE)?;
    if !accounts[0].is_writable() || !accounts[0].owned_by(program_id) {
        return Err(ProgramError::InvalidAccountData);
    }
    let vault_key = *accounts[0].address().as_array();
    let (stored_nonce, ready) = {
        let v = accounts[0].try_borrow()?;
        (read_u64(&v, OFF_NONCE), read_u64(&v, ML_OFF_READY))
    };
    if ready != 0 {
        return Err(ProgramError::Custom(crate::E_RECOVERY));
    }
    if stored_nonce != nonce {
        return Err(ProgramError::Custom(crate::E_NONCE));
    }
    check_expiry(expiry)?;

    let body_hash = hashv(&[body]);
    {
        let v = accounts[0].try_borrow()?;
        verify_member_sig(
            program_id,
            &vault_key,
            TAG_ENABLE_MULTISIG,
            0,
            nonce,
            expiry,
            &body_hash,
            sig,
            &v[ML_OFF_PREPARED..ML_OFF_PREPARED + MLDSA_PREPARED_LEN],
        )?;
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
    pinocchio_system::instructions::CreateAccountAllowPrefund::with_minimum_balance(
        &accounts[2],
        &accounts[1],
        MSIG_LEN_ML as u64,
        program_id,
        None,
    )?
    .invoke_signed(&[signer])?;

    let mut owner_pk = [0u8; MLDSA_PK_LEN];
    {
        let v = accounts[0].try_borrow()?;
        owner_pk.copy_from_slice(&v[ML_OFF_PK..ML_OFF_PK + MLDSA_PK_LEN]);
    }

    let rent_payer = *accounts[2].address().as_array();
    let slot = Clock::get()?.slot;
    {
        let mut cfg = accounts[1].try_borrow_mut()?;
        cfg[..8].copy_from_slice(MSIG_DISC);
        cfg[OFF_MSIG_VERSION] = MSIG_VERSION_MLDSA;
        cfg[OFF_MSIG_BUMP] = msig_bump;
        cfg[OFF_MSIG_THRESHOLD] = threshold;
        cfg[OFF_MSIG_ACTIVE] = 1;
        cfg[OFF_MSIG_INVITES] = n_invites as u8;
        cfg[OFF_MSIG_VAULT..OFF_MSIG_VAULT + 32].copy_from_slice(&vault_key);
        cfg[OFF_MSIG_NEXT..OFF_MSIG_NEXT + 8].copy_from_slice(&0u64.to_le_bytes());
        cfg[OFF_MSIG_RENT_PAYER..OFF_MSIG_RENT_PAYER + 32].copy_from_slice(&rent_payer);
        cfg[OFF_MSIG_GENERATION_ML..OFF_MSIG_GENERATION_ML + 8].copy_from_slice(&slot.to_le_bytes());

        let slot0 = slot_off_ml(0);
        cfg[slot0] = SLOT_ACTIVE;
        cfg[slot0 + 8..slot0 + 8 + MLDSA_PK_LEN].copy_from_slice(&owner_pk);

        for i in 0..n_invites {
            let hash: [u8; 32] = body[2 + i * 32..2 + i * 32 + 32].try_into().unwrap();
            if hash == [0u8; 32] {
                return Err(ProgramError::Custom(E_SIGNER));
            }
            for j in 0..i {
                let prev = slot_off_ml(j + 1);
                if cfg[prev + 8..prev + 40] == hash {
                    return Err(ProgramError::Custom(E_SIGNER));
                }
            }
            let at = slot_off_ml(i + 1);
            cfg[at] = SLOT_INVITED;
            cfg[at + 8..at + 40].copy_from_slice(&hash);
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

/// Compact mprep before expand: ready(1) + pad(3) + pk(1312). Tag 8 grows this to [`MPREP_LEN`].
pub const MPREP_COMPACT_LEN: usize = MPREP_PREPARED_OFF + MLDSA_PK_LEN;

/// Tag 10 for scheme 2. Body: mldsa_pk[1312].
/// Accounts: vault, msig, mprep, payer, system.
///
/// Two-phase (20 KB prepared key cannot be created in one realloc):
/// 1. First call creates a compact `mprep` (pk only) and checks the invite hash.
/// 2. Caller runs tag 8 on `mprep` until prepared.
/// 3. Second call verifies the ML-DSA signature and activates the slot.
#[inline(never)]
pub fn accept_invite_mldsa(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    let (signer_index, id, expiry, sig, body) = parse_header(data)?;
    let signer_index = signer_index as usize;
    if signer_index == 0 || signer_index >= MAX_SIGNERS {
        return Err(ProgramError::Custom(E_SIGNER));
    }
    if body.len() != MLDSA_PK_LEN {
        return Err(ProgramError::InvalidInstructionData);
    }
    if accounts.len() < 5 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    require_mldsa_vault(&accounts[0])?;
    require_mode(&accounts[0], MODE_MULTISIG)?;
    let vault_key = *accounts[0].address().as_array();
    check_msig_ml(program_id, &accounts[1], &vault_key)?;
    check_expiry(expiry)?;

    let pk: [u8; MLDSA_PK_LEN] = body.try_into().unwrap();
    if crate::mldsa_forgeable(&pk) {
        return Err(ProgramError::Custom(crate::E_MLDSA));
    }
    let _ = VerifyingKey::<false>::ref_from_bytes(&pk).map_err(|_| ProgramError::Custom(crate::E_MLDSA))?;
    let expect = mldsa_pending_hash(&pk);

    let (mprep_pda, mprep_bump) =
        find_mprep_pda(program_id.as_array(), &vault_key, signer_index as u8)
            .ok_or(ProgramError::Custom(crate::E_PDA))?;
    if accounts[2].address().as_array() != &mprep_pda {
        return Err(ProgramError::Custom(crate::E_PDA));
    }

    if !accounts[2].owned_by(program_id) {
        // Phase 1: create compact mprep and park the pk.
        if !accounts[3].is_signer() || !accounts[3].is_writable() {
            return Err(ProgramError::MissingRequiredSignature);
        }
        let system = Address::new_from_array([0u8; 32]);
        if accounts[4].address() != &system {
            return Err(ProgramError::InvalidInstructionData);
        }
        {
            let cfg = accounts[1].try_borrow()?;
            let at = slot_off_ml(signer_index);
            if cfg[at] != SLOT_INVITED || cfg[at + 8..at + 40] != expect {
                return Err(ProgramError::Custom(E_SIGNER));
            }
        }
        let lamports = Rent::get()?
            .try_minimum_balance(MPREP_COMPACT_LEN)
            .map_err(|_| ProgramError::InvalidArgument)?;
        let bump_seed = [mprep_bump];
        let idx = [signer_index as u8];
        let seeds = [
            Seed::from(b"mprep".as_slice()),
            Seed::from(vault_key.as_slice()),
            Seed::from(idx.as_slice()),
            Seed::from(bump_seed.as_slice()),
        ];
        let signer = Signer::from(&seeds);
        pinocchio_system::instructions::CreateAccount {
            from: &accounts[3],
            to: &accounts[2],
            lamports,
            space: MPREP_COMPACT_LEN as u64,
            owner: program_id,
        }
        .invoke_signed(&[signer])?;
        {
            let mut prep = accounts[2].try_borrow_mut()?;
            prep[0] = 0;
            prep[1..MPREP_PREPARED_OFF].fill(0);
            prep[MPREP_PREPARED_OFF..MPREP_COMPACT_LEN].copy_from_slice(&pk);
        }
        let _ = (id, sig);
        return Ok(());
    }

    // Phase 2: mprep must already be prepared via tag 8.
    check_mprep(program_id, &accounts[2], &vault_key, signer_index as u8)?;
    let body_hash = hashv(&[body]);
    {
        let prep = accounts[2].try_borrow()?;
        verify_member_sig(
            program_id,
            &vault_key,
            TAG_ACCEPT_INVITE,
            signer_index as u8,
            id,
            expiry,
            &body_hash,
            sig,
            &prep[MPREP_PREPARED_OFF..MPREP_LEN],
        )?;
    }

    {
        let mut cfg = accounts[1].try_borrow_mut()?;
        let at = slot_off_ml(signer_index);
        if cfg[at] != SLOT_INVITED {
            return Err(ProgramError::Custom(E_SIGNER));
        }
        if cfg[at + 8..at + 40] != expect {
            return Err(ProgramError::Custom(E_SIGNER));
        }
        cfg[at] = SLOT_ACTIVE;
        cfg[at + 8..at + 8 + MLDSA_PK_LEN].copy_from_slice(&pk);
        cfg[OFF_MSIG_ACTIVE] = cfg[OFF_MSIG_ACTIVE].saturating_add(1);
        cfg[OFF_MSIG_INVITES] = cfg[OFF_MSIG_INVITES].saturating_sub(1);
    }
    Ok(())
}

/// Tag 8 helper: grow a compact member `mprep` and prepare the key.
#[inline(never)]
pub fn expand_mprep(program_id: &Address, accounts: &mut [AccountView]) -> ProgramResult {
    let mprep = accounts.first_mut().ok_or(ProgramError::NotEnoughAccountKeys)?;
    if !mprep.is_writable() || !mprep.owned_by(program_id) {
        return Err(ProgramError::InvalidAccountData);
    }
    let len = mprep.try_borrow()?.len();
    if len < MPREP_COMPACT_LEN {
        return Err(ProgramError::InvalidAccountData);
    }
    if len < MPREP_LEN {
        let next = (len + crate::MAX_PERMITTED_DATA_INCREASE).min(MPREP_LEN);
        mprep.resize(next)?;
        if mprep.try_borrow()?.len() < MPREP_LEN {
            return Ok(());
        }
    }
    {
        let mut body = mprep.try_borrow_mut()?;
        if body[0] == 1 {
            return Ok(());
        }
        let mut pk = [0u8; MLDSA_PK_LEN];
        pk.copy_from_slice(&body[MPREP_PREPARED_OFF..MPREP_COMPACT_LEN]);
        prepare_mldsa_into(&pk, &mut body[MPREP_PREPARED_OFF..MPREP_LEN])?;
        body[0] = 1;
    }
    Ok(())
}

pub(crate) fn check_msig_ml_pub(program_id: &Address, msig: &AccountView, vault: &[u8; 32]) -> ProgramResult {
    check_msig_ml(program_id, msig, vault)
}

fn check_msig_ml(program_id: &Address, msig: &AccountView, vault: &[u8; 32]) -> ProgramResult {
    if !msig.owned_by(program_id) {
        return Err(ProgramError::InvalidAccountData);
    }
    let (pda, _) = find_msig_pda(program_id.as_array(), vault).ok_or(ProgramError::Custom(crate::E_PDA))?;
    if msig.address().as_array() != &pda {
        return Err(ProgramError::Custom(crate::E_PDA));
    }
    let body = msig.try_borrow()?;
    if body.len() < MSIG_LEN_ML || &body[..8] != MSIG_DISC || body[OFF_MSIG_VERSION] != MSIG_VERSION_MLDSA {
        return Err(ProgramError::InvalidAccountData);
    }
    if &body[OFF_MSIG_VAULT..OFF_MSIG_VAULT + 32] != vault {
        return Err(ProgramError::Custom(crate::E_PDA));
    }
    Ok(())
}

/// Tag 11 for scheme 2. Accounts: vault, msig, proposal, payer, system [, mprep].
/// Signer 0 uses the vault prepared key (5 accounts). Other signers pass mprep as account 5.
#[inline(never)]
pub fn create_proposal_mldsa(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    let (signer_index, _id, expiry, sig, action) = parse_header(data)?;
    if action.is_empty() || action.len() > MAX_PROP_ACTION {
        return Err(ProgramError::InvalidInstructionData);
    }
    let need = if signer_index == 0 { 5 } else { 6 };
    if accounts.len() < need {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    require_mldsa_vault(&accounts[0])?;
    require_mode(&accounts[0], MODE_MULTISIG)?;
    let vault_key = *accounts[0].address().as_array();
    check_msig_ml(program_id, &accounts[1], &vault_key)?;
    if signer_index != 0 {
        check_mprep(program_id, &accounts[5], &vault_key, signer_index)?;
    }
    check_expiry(expiry)?;
    if !accounts[3].is_signer() || !accounts[3].is_writable() {
        return Err(ProgramError::MissingRequiredSignature);
    }

    let (proposal_id, threshold, generation, epoch) = {
        let cfg = accounts[1].try_borrow()?;
        if cfg[slot_off_ml(signer_index as usize)] != SLOT_ACTIVE {
            return Err(ProgramError::Custom(E_SIGNER));
        }
        let generation = read_u64(&cfg, OFF_MSIG_GENERATION_ML);
        let epoch = read_u64(&cfg, OFF_MSIG_EPOCH_ML);
        let next = read_u64(&cfg, OFF_MSIG_NEXT);
        let threshold = cfg[OFF_MSIG_THRESHOLD];
        let action_hash = proposal_action_hash(generation, action);
        if signer_index == 0 {
            let v = accounts[0].try_borrow()?;
            verify_member_sig(
                program_id,
                &vault_key,
                TAG_CREATE_PROPOSAL,
                signer_index,
                next,
                expiry,
                &action_hash,
                sig,
                &v[ML_OFF_PREPARED..ML_OFF_PREPARED + MLDSA_PREPARED_LEN],
            )?;
        } else {
            let prep = accounts[5].try_borrow()?;
            verify_member_sig(
                program_id,
                &vault_key,
                TAG_CREATE_PROPOSAL,
                signer_index,
                next,
                expiry,
                &action_hash,
                sig,
                &prep[MPREP_PREPARED_OFF..MPREP_LEN],
            )?;
        }
        (next, threshold, generation, epoch)
    };

    let (prop_pda, prop_bump) =
        find_proposal_pda(program_id.as_array(), &vault_key, generation, proposal_id)
            .ok_or(ProgramError::Custom(crate::E_PDA))?;
    if accounts[2].address().as_array() != &prop_pda {
        return Err(ProgramError::Custom(crate::E_PDA));
    }
    let system = Address::new_from_array([0u8; 32]);
    if accounts[4].address() != &system {
        return Err(ProgramError::InvalidInstructionData);
    }
    let bump_seed = [prop_bump];
    let gen_bytes = generation.to_le_bytes();
    let id_bytes = proposal_id.to_le_bytes();
    let seeds = [
        Seed::from(b"proposal".as_slice()),
        Seed::from(vault_key.as_slice()),
        Seed::from(gen_bytes.as_slice()),
        Seed::from(id_bytes.as_slice()),
        Seed::from(bump_seed.as_slice()),
    ];
    let signer = Signer::from(&seeds);
    pinocchio_system::instructions::CreateAccountAllowPrefund::with_minimum_balance(
        &accounts[3],
        &accounts[2],
        PROP_LEN as u64,
        program_id,
        None,
    )?
    .invoke_signed(&[signer])?;

    let rent_payer = *accounts[3].address().as_array();
    let action_hash = proposal_action_hash(generation, action);
    {
        let mut prop = accounts[2].try_borrow_mut()?;
        prop[..8].copy_from_slice(PROP_DISC);
        prop[8] = 1;
        prop[9] = prop_bump;
        prop[OFF_PROP_STATUS] = PROP_ACTIVE;
        prop[OFF_PROP_THRESHOLD] = threshold;
        prop[OFF_PROP_MASK] = 1u8 << signer_index;
        prop[OFF_PROP_PROPOSER] = signer_index;
        write_u64(&mut prop, OFF_PROP_ID, proposal_id);
        write_u64(&mut prop, OFF_PROP_EXPIRY, expiry);
        prop[32..64].copy_from_slice(&action_hash);
        prop[OFF_PROP_RENT_PAYER..OFF_PROP_RENT_PAYER + 32].copy_from_slice(&rent_payer);
        write_u16(&mut prop, OFF_PROP_ACTION_LEN, action.len() as u16);
        prop[OFF_PROP_ACTION..OFF_PROP_ACTION + action.len()].copy_from_slice(action);
        write_u64(&mut prop, OFF_PROP_GENERATION, generation);
        write_u64(&mut prop, OFF_PROP_EPOCH, epoch);
    }
    {
        let mut cfg = accounts[1].try_borrow_mut()?;
        write_u64(&mut cfg, OFF_MSIG_NEXT, proposal_id.saturating_add(1));
    }
    Ok(())
}

/// Tag 12 for scheme 2. Signer 0 (owner) verifies against the vault prepared
/// key — accounts `[vault, msig, proposal]`. Other members pass `mprep` as the
/// 4th account, same as create.
#[inline(never)]
pub fn approve_proposal_mldsa(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    let (signer_index, proposal_id, expiry, sig, body) = parse_header(data)?;
    if !body.is_empty() {
        return Err(ProgramError::InvalidInstructionData);
    }
    if signer_index as usize >= MAX_SIGNERS {
        return Err(ProgramError::Custom(E_SIGNER));
    }
    let need = if signer_index == 0 { 3 } else { 4 };
    if accounts.len() < need {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    require_mldsa_vault(&accounts[0])?;
    require_mode(&accounts[0], MODE_MULTISIG)?;
    let vault_key = *accounts[0].address().as_array();
    check_msig_ml(program_id, &accounts[1], &vault_key)?;
    if signer_index != 0 {
        check_mprep(program_id, &accounts[3], &vault_key, signer_index)?;
    }
    check_expiry(expiry)?;

    let (generation, epoch, action_hash) = {
        let prop = accounts[2].try_borrow()?;
        if prop.len() < PROP_LEN || &prop[..8] != PROP_DISC || prop[OFF_PROP_STATUS] != PROP_ACTIVE {
            return Err(ProgramError::Custom(E_PROPOSAL));
        }
        let mut hash = [0u8; 32];
        hash.copy_from_slice(&prop[32..64]);
        (
            read_u64(&prop, OFF_PROP_GENERATION),
            read_u64(&prop, OFF_PROP_EPOCH),
            hash,
        )
    };
    {
        let cfg = accounts[1].try_borrow()?;
        if read_u64(&cfg, OFF_MSIG_GENERATION_ML) != generation || read_u64(&cfg, OFF_MSIG_EPOCH_ML) != epoch {
            return Err(ProgramError::Custom(E_PROPOSAL));
        }
        if cfg[slot_off_ml(signer_index as usize)] != SLOT_ACTIVE {
            return Err(ProgramError::Custom(E_SIGNER));
        }
        if signer_index == 0 {
            let v = accounts[0].try_borrow()?;
            verify_member_sig(
                program_id,
                &vault_key,
                TAG_APPROVE_PROPOSAL,
                signer_index,
                proposal_id,
                expiry,
                &action_hash,
                sig,
                &v[ML_OFF_PREPARED..ML_OFF_PREPARED + MLDSA_PREPARED_LEN],
            )?;
        } else {
            let prep = accounts[3].try_borrow()?;
            verify_member_sig(
                program_id,
                &vault_key,
                TAG_APPROVE_PROPOSAL,
                signer_index,
                proposal_id,
                expiry,
                &action_hash,
                sig,
                &prep[MPREP_PREPARED_OFF..MPREP_LEN],
            )?;
        }
    }
    // PDA check
    let (pda, _) = find_proposal_pda(program_id.as_array(), &vault_key, generation, proposal_id)
        .ok_or(ProgramError::Custom(crate::E_PDA))?;
    if accounts[2].address().as_array() != &pda {
        return Err(ProgramError::Custom(crate::E_PDA));
    }
    {
        let mut prop = accounts[2].try_borrow_mut()?;
        let bit = 1u8 << signer_index;
        if prop[OFF_PROP_MASK] & bit != 0 {
            return Err(ProgramError::Custom(E_APPROVED));
        }
        prop[OFF_PROP_MASK] |= bit;
    }
    Ok(())
}

/// Signed cancel for scheme-2 shared vaults.
/// Signer 0 verifies the vault prepared key (`mprep` is unused). Other members
/// must pass their prepared-key PDA.
pub(crate) fn verify_cancel_mldsa(
    program_id: &Address,
    vault: &AccountView,
    vault_key: &[u8; 32],
    signer_index: u8,
    proposal_id: u64,
    expiry: u64,
    action_hash: &[u8; 32],
    sig: &[u8],
    msig: &AccountView,
    mprep: Option<&AccountView>,
) -> ProgramResult {
    if signer_index as usize >= MAX_SIGNERS {
        return Err(ProgramError::Custom(E_SIGNER));
    }
    check_msig_ml(program_id, msig, vault_key)?;
    let cfg = msig.try_borrow()?;
    if cfg[slot_off_ml(signer_index as usize)] != SLOT_ACTIVE {
        return Err(ProgramError::Custom(E_SIGNER));
    }
    drop(cfg);
    if signer_index == 0 {
        require_mldsa_vault(vault)?;
        let v = vault.try_borrow()?;
        verify_member_sig(
            program_id,
            vault_key,
            crate::multisig::TAG_CANCEL_PROPOSAL,
            signer_index,
            proposal_id,
            expiry,
            action_hash,
            sig,
            &v[ML_OFF_PREPARED..ML_OFF_PREPARED + MLDSA_PREPARED_LEN],
        )
    } else {
        let mprep = mprep.ok_or(ProgramError::NotEnoughAccountKeys)?;
        check_mprep(program_id, mprep, vault_key, signer_index)?;
        let prep = mprep.try_borrow()?;
        verify_member_sig(
            program_id,
            vault_key,
            crate::multisig::TAG_CANCEL_PROPOSAL,
            signer_index,
            proposal_id,
            expiry,
            action_hash,
            sig,
            &prep[MPREP_PREPARED_OFF..MPREP_LEN],
        )
    }
}

fn msig_mut_ml(accounts: &mut [AccountView]) -> Result<usize, ProgramError> {
    if accounts.len() < 4 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    Ok(accounts.len() - 3)
}

fn ml_slot_id(cfg: &[u8], i: usize) -> Option<[u8; 32]> {
    let at = slot_off_ml(i);
    match cfg[at] {
        SLOT_ACTIVE => {
            let pk = &cfg[at + 8..at + 8 + MLDSA_PK_LEN];
            Some(mldsa_pending_hash(pk))
        }
        SLOT_INVITED => {
            let mut hash = [0u8; 32];
            hash.copy_from_slice(&cfg[at + 8..at + 40]);
            Some(hash)
        }
        _ => None,
    }
}

/// ML execute: `12 || invite_hash[32]`. Hash is `sha256(pk)`.
pub(crate) fn set_invite_ml(accounts: &mut [AccountView], action: &[u8]) -> ProgramResult {
    if action.len() != 1 + 32 || action[0] != ACTION_SET_INVITE {
        return Err(ProgramError::InvalidInstructionData);
    }
    let hash: [u8; 32] = action[1..33].try_into().unwrap();
    if hash == [0u8; 32] {
        return Err(ProgramError::Custom(E_SIGNER));
    }
    let msig_at = msig_mut_ml(accounts)?;
    let mut cfg = accounts[msig_at].try_borrow_mut()?;
    if cfg.get(OFF_MSIG_VERSION) != Some(&MSIG_VERSION_MLDSA) {
        return Err(ProgramError::Custom(E_MULTISIG));
    }
    let active = cfg[OFF_MSIG_ACTIVE] as usize;
    let invites = cfg[OFF_MSIG_INVITES] as usize;
    if active + invites >= MAX_SIGNERS {
        return Err(ProgramError::Custom(E_SIGNER));
    }
    for i in 0..MAX_SIGNERS {
        if ml_slot_id(&cfg, i) == Some(hash) {
            return Err(ProgramError::Custom(E_SIGNER));
        }
    }
    let mut slot = None;
    for i in 0..MAX_SIGNERS {
        if cfg[slot_off_ml(i)] == SLOT_EMPTY {
            slot = Some(i);
            break;
        }
    }
    let i = slot.ok_or(ProgramError::Custom(E_SIGNER))?;
    let at = slot_off_ml(i);
    cfg[at..at + SLOT_LEN_ML].fill(0);
    cfg[at] = SLOT_INVITED;
    cfg[at + 8..at + 40].copy_from_slice(&hash);
    cfg[OFF_MSIG_INVITES] = (invites as u8).saturating_add(1);
    Ok(())
}

/// ML execute: `11 || id[32]` where `id` is `sha256(active pk)` or the invite hash.
/// Bumps [`OFF_MSIG_EPOCH_ML`] so open proposals cannot reuse a recycled slot.
pub(crate) fn remove_signer_ml(accounts: &mut [AccountView], action: &[u8]) -> ProgramResult {
    if action.len() != 1 + 32 || action[0] != ACTION_REMOVE_SIGNER {
        return Err(ProgramError::InvalidInstructionData);
    }
    let id: [u8; 32] = action[1..33].try_into().unwrap();
    let msig_at = msig_mut_ml(accounts)?;
    let mut cfg = accounts[msig_at].try_borrow_mut()?;
    if cfg.get(OFF_MSIG_VERSION) != Some(&MSIG_VERSION_MLDSA) {
        return Err(ProgramError::Custom(E_MULTISIG));
    }
    let mut found = None;
    for i in 0..MAX_SIGNERS {
        if ml_slot_id(&cfg, i) == Some(id) {
            found = Some(i);
            break;
        }
    }
    let i = found.ok_or(ProgramError::Custom(E_SIGNER))?;
    let at = slot_off_ml(i);
    let was_active = cfg[at] == SLOT_ACTIVE;
    let was_invited = cfg[at] == SLOT_INVITED;
    if was_active {
        let active = cfg[OFF_MSIG_ACTIVE];
        let threshold = cfg[OFF_MSIG_THRESHOLD];
        if active <= 1 || active - 1 < threshold {
            return Err(ProgramError::Custom(E_THRESHOLD));
        }
        cfg[OFF_MSIG_ACTIVE] = active - 1;
    } else if was_invited {
        cfg[OFF_MSIG_INVITES] = cfg[OFF_MSIG_INVITES].saturating_sub(1);
    } else {
        return Err(ProgramError::Custom(E_SIGNER));
    }
    cfg[at..at + SLOT_LEN_ML].fill(0);
    let epoch = read_u64(&cfg, OFF_MSIG_EPOCH_ML)
        .checked_add(1)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    cfg[OFF_MSIG_EPOCH_ML..OFF_MSIG_EPOCH_ML + 8].copy_from_slice(&epoch.to_le_bytes());
    Ok(())
}
