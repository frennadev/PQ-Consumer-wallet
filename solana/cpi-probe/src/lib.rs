//! Records a successful signed call. Instruction data is ignored.
//! Account 0 is a writable marker (byte 0 becomes 1). Account 1 must be a signer.
#![cfg_attr(target_os = "solana", no_std)]

use pinocchio::{error::ProgramError, AccountView, Address, ProgramResult};

#[cfg(target_os = "solana")]
pinocchio::program_entrypoint!(process_instruction);
#[cfg(target_os = "solana")]
pinocchio::no_allocator!();
#[cfg(target_os = "solana")]
pinocchio::nostd_panic_handler!();

pub fn process_instruction(
    _program_id: &Address,
    accounts: &mut [AccountView],
    _data: &[u8],
) -> ProgramResult {
    let [marker, authority] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !authority.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    let mut data = marker.try_borrow_mut()?;
    if data.is_empty() {
        return Err(ProgramError::InvalidAccountData);
    }
    data[0] = 1;
    Ok(())
}
