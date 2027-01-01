//! ML-DSA-44 (FIPS 204) verifier with a prepared key.
//!
//! Expanding the 1,312-byte public key every spend costs over a million compute
//! units. This program verifies against the 20,544-byte prepared form instead
//! (~261k CU on SBPF v3), and can also write that prepared form a polynomial
//! at a time.
//!
//! Empty FIPS 204 context. SHAKE128/256. Compatible with Noble `ml_dsa44`.
//! Not Blueshift's Vector verifier: no `"vector:"` prefix, no Vector account
//! header. The Aetherbase vault stores `pk || prepared` and verifies in-process
//! with the same `solana-ml-dsa` crate; this program is the standalone twin for
//! measurement, FIPS vectors, and a future CPI path.
//!
//! ## Instructions
//!
//! ```text
//! prepare (tag 0):
//!   accounts: [writable key account]
//!   data: tag u8 | public_key [1312]
//!   Writes pk at offset 0 and the full prepared key at offset 1312.
//!
//! prepare_poly (tag 1):
//!   accounts: [writable key account that already holds the pk]
//!   data: tag u8 | index u8
//!   Writes one 1,024-byte prepared polynomial (index 0..19), or the 64-byte
//!   public-key hash when index == 20.
//!
//! verify (tag 2):
//!   accounts: [key account with pk || prepared]
//!   data: tag u8 | signature [2420] | message
//! ```

#![cfg_attr(target_os = "solana", no_std)]

use pinocchio::{error::ProgramError, AccountView, Address, ProgramResult};
use solana_ml_dsa::ml_dsa_44::{PreparedPoly, PreparedVerifyingKey, Signature, VerifyingKey};

#[cfg(target_os = "solana")]
pinocchio::program_entrypoint!(process_instruction);
#[cfg(target_os = "solana")]
pinocchio::no_allocator!();
#[cfg(target_os = "solana")]
pinocchio::nostd_panic_handler!();

/// `9VaKDmdDbTSQNwEPhEUoP5X1RE6q1GHx7K1TDUvQZqw8`
pub const ID_BYTES: [u8; 32] = [
    126, 47, 109, 46, 12, 228, 95, 18, 18, 95, 218, 184, 5, 91, 82, 108, 170, 62, 43, 247, 128, 136,
    43, 244, 10, 135, 196, 118, 74, 168, 119, 83,
];
pub const ID_BASE58: &str = "9VaKDmdDbTSQNwEPhEUoP5X1RE6q1GHx7K1TDUvQZqw8";

pub const PUBLIC_KEY_LEN: usize = 1312;
pub const PREPARED_LEN: usize = 20_544;
pub const SIGNATURE_LEN: usize = 2420;
pub const IDENTITY_LEN: usize = PUBLIC_KEY_LEN + PREPARED_LEN;
pub const POLY_LEN: usize = 1024;
pub const HASH_LEN: usize = 64;
pub const POLY_COUNT: usize = 20;

pub const E_KEY: u32 = 1;
pub const E_SIG: u32 = 2;
pub const E_FORGEABLE: u32 = 3;

type PreparedKey = PreparedVerifyingKey<false>;

const _: () = assert!(PUBLIC_KEY_LEN == VerifyingKey::<false>::BYTE_LEN);
const _: () = assert!(PREPARED_LEN == PreparedKey::BYTE_LEN);
const _: () = assert!(SIGNATURE_LEN == Signature::BYTE_LEN);
const _: () = assert!(POLY_LEN == core::mem::size_of::<PreparedPoly>());
const _: () = assert!(PreparedKey::PUBLIC_KEY_HASH_OFFSET == POLY_COUNT * POLY_LEN);

pub fn process_instruction(
    _program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    let tag = *data.first().ok_or(ProgramError::InvalidInstructionData)?;
    match tag {
        0 => prepare(accounts, data),
        1 => prepare_poly(accounts, data),
        2 => verify(accounts, data),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

/// Refuse a public key anyone can forge with `z = 0` and no hints.
/// Same check as Blueshift's public vector-mldsa44 verifier (FIPS 204 Table 1).
pub fn forgeable(public_key: &[u8; PUBLIC_KEY_LEN]) -> bool {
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
fn prepare(accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    if data.len() != 1 + PUBLIC_KEY_LEN {
        return Err(ProgramError::InvalidInstructionData);
    }
    let pk: [u8; PUBLIC_KEY_LEN] = data[1..1 + PUBLIC_KEY_LEN].try_into().unwrap();
    if forgeable(&pk) {
        return Err(ProgramError::Custom(E_FORGEABLE));
    }
    let account = accounts.first_mut().ok_or(ProgramError::NotEnoughAccountKeys)?;
    if !account.is_writable() {
        return Err(ProgramError::InvalidAccountData);
    }
    let mut body = account.try_borrow_mut()?;
    if body.len() < IDENTITY_LEN {
        return Err(ProgramError::Custom(E_KEY));
    }
    body[..PUBLIC_KEY_LEN].copy_from_slice(&pk);
    prepare_into(&pk, &mut body[PUBLIC_KEY_LEN..PUBLIC_KEY_LEN + PREPARED_LEN])
}

#[inline(never)]
fn prepare_poly(accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    if data.len() != 2 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let index = data[1] as usize;
    let account = accounts.first_mut().ok_or(ProgramError::NotEnoughAccountKeys)?;
    if !account.is_writable() {
        return Err(ProgramError::InvalidAccountData);
    }
    let mut body = account.try_borrow_mut()?;
    if body.len() < IDENTITY_LEN {
        return Err(ProgramError::Custom(E_KEY));
    }
    let pk: [u8; PUBLIC_KEY_LEN] = body[..PUBLIC_KEY_LEN].try_into().unwrap();
    let key = VerifyingKey::<false>::ref_from_bytes(&pk).map_err(|_| ProgramError::Custom(E_KEY))?;
    if index == POLY_COUNT {
        let hash = key.public_key_hash();
        let start = PUBLIC_KEY_LEN + PreparedKey::PUBLIC_KEY_HASH_OFFSET;
        body[start..start + HASH_LEN].copy_from_slice(&hash);
        return Ok(());
    }
    if index > POLY_COUNT {
        return Err(ProgramError::InvalidInstructionData);
    }
    if index == 0 && forgeable(&pk) {
        return Err(ProgramError::Custom(E_FORGEABLE));
    }
    let mut polynomial = PreparedPoly::ZERO;
    key.prepare_poly_into(index, &mut polynomial)
        .map_err(|_| ProgramError::Custom(E_KEY))?;
    let start = PUBLIC_KEY_LEN + index * POLY_LEN;
    body[start..start + POLY_LEN].copy_from_slice(polynomial.as_bytes());
    Ok(())
}

#[inline(never)]
fn verify(accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    if data.len() < 1 + SIGNATURE_LEN {
        return Err(ProgramError::InvalidInstructionData);
    }
    let sig = &data[1..1 + SIGNATURE_LEN];
    let message = &data[1 + SIGNATURE_LEN..];
    let account = accounts.first().ok_or(ProgramError::NotEnoughAccountKeys)?;
    let body = account.try_borrow()?;
    if body.len() < IDENTITY_LEN {
        return Err(ProgramError::Custom(E_KEY));
    }
    verify_prepared(&body[PUBLIC_KEY_LEN..PUBLIC_KEY_LEN + PREPARED_LEN], sig, message)
}

#[inline(never)]
fn prepare_into(pk: &[u8; PUBLIC_KEY_LEN], dest: &mut [u8]) -> ProgramResult {
    let key = VerifyingKey::<false>::ref_from_bytes(pk).map_err(|_| ProgramError::Custom(E_KEY))?;
    let prepared = PreparedKey::mut_from_bytes(dest).map_err(|_| ProgramError::Custom(E_KEY))?;
    key.prepare_into(prepared);
    Ok(())
}

#[inline(never)]
pub fn verify_prepared(prepared: &[u8], sig: &[u8], message: &[u8]) -> ProgramResult {
    let key = PreparedKey::ref_from_bytes(prepared).map_err(|_| ProgramError::Custom(E_KEY))?;
    let signature = Signature::ref_from_bytes(sig).map_err(|_| ProgramError::Custom(E_SIG))?;
    key.verify(message, signature)
        .map_err(|_| ProgramError::Custom(E_SIG))
}
