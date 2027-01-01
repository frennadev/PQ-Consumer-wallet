//! Mollusk CU probe for the standalone ML-DSA-44 verifier. Uses a Noble-signed
//! empty-context message so the numbers match the vault spend path.

use std::path::PathBuf;
use std::process::Command;

use aether_mldsa44_verifier::{
    IDENTITY_LEN, ID_BYTES, PREPARED_LEN, PUBLIC_KEY_LEN, SIGNATURE_LEN,
};
use mollusk_svm::result::{InstructionResult, ProgramResult};
use mollusk_svm::Mollusk;
use solana_account::Account;
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;

fn program_id() -> Pubkey {
    Pubkey::new_from_array(ID_BYTES)
}

fn mollusk() -> Mollusk {
    std::env::set_var(
        "SBF_OUT_DIR",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../target/deploy"),
    );
    let mut vm = Mollusk::new(&program_id(), "aether_mldsa44_verifier");
    vm.set_compute_unit_limit(1_400_000);
    vm
}

fn hex(bytes: &[u8]) -> String {
    const H: &[u8] = b"0123456789abcdef";
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push(H[(b >> 4) as usize] as char);
        s.push(H[(b & 0xf) as usize] as char);
    }
    s
}

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect()
}

fn mldsa_sign(seed: &[u8; 32], message: &[u8]) -> (Vec<u8>, Vec<u8>) {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let root = dir.join("../..");
    let script = dir.join("../vault/scripts/sign-mldsa.mts");
    let bundle = std::env::temp_dir().join("aether-sign-mldsa-verifier.mjs");
    let status = Command::new(root.join("node_modules/.bin/esbuild"))
        .arg(&script)
        .args(["--bundle", "--platform=node", "--format=esm"])
        .arg(format!("--outfile={}", bundle.display()))
        .status()
        .expect("esbuild");
    assert!(status.success(), "esbuild failed");
    let output = Command::new("node")
        .arg(&bundle)
        .arg(hex(seed))
        .arg(hex(message))
        .output()
        .expect("node");
    assert!(
        output.status.success(),
        "mldsa signer failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let text = String::from_utf8(output.stdout).unwrap();
    let mut pk = Vec::new();
    let mut sig = Vec::new();
    for line in text.lines() {
        let mut parts = line.splitn(2, ' ');
        let kind = parts.next().unwrap();
        let data = unhex(parts.next().unwrap());
        if kind == "PUB" {
            pk = data;
        } else if kind == "SIG" {
            sig = data;
        }
    }
    assert_eq!(pk.len(), PUBLIC_KEY_LEN);
    assert_eq!(sig.len(), SIGNATURE_LEN);
    (pk, sig)
}

fn assert_ok(result: &InstructionResult) {
    assert!(
        matches!(result.program_result, ProgramResult::Success),
        "{:?} raw {:?}",
        result.program_result,
        result.raw_result
    );
}

#[test]
fn prepared_verify_under_compute_budget() {
    let seed = [42u8; 32];
    let message = b"aetherbase-mldsa44-verifier-cu";
    let (pk, sig) = mldsa_sign(&seed, message);
    let key = Pubkey::new_from_array([3u8; 32]);
    let vm = mollusk();

    let mut prepare_data = vec![0u8];
    prepare_data.extend_from_slice(&pk);
    let prepared = vm.process_instruction(
        &Instruction {
            program_id: program_id(),
            accounts: vec![AccountMeta::new(key, false)],
            data: prepare_data,
        },
        &[(
            key,
            Account {
                lamports: 1_000_000_000,
                data: vec![0u8; IDENTITY_LEN],
                owner: program_id(),
                executable: false,
                rent_epoch: 0,
            },
        )],
    );
    assert_ok(&prepared);
    println!(
        "standalone prepare CU: {} (prepared len {})",
        prepared.compute_units_consumed, PREPARED_LEN
    );
    assert!(prepared.compute_units_consumed < 1_400_000);

    let key_account = prepared
        .resulting_accounts
        .iter()
        .find(|(k, _)| k == &key)
        .unwrap()
        .1
        .clone();
    assert_eq!(key_account.data.len(), IDENTITY_LEN);

    let mut verify_data = vec![2u8];
    verify_data.extend_from_slice(&sig);
    verify_data.extend_from_slice(message);
    let verified = vm.process_instruction(
        &Instruction {
            program_id: program_id(),
            accounts: vec![AccountMeta::new_readonly(key, false)],
            data: verify_data.clone(),
        },
        &[(key, key_account.clone())],
    );
    assert_ok(&verified);
    println!(
        "standalone prepared verify CU: {}",
        verified.compute_units_consumed
    );
    assert!(
        verified.compute_units_consumed < 400_000,
        "prepared verify must stay under 400k CU, got {}",
        verified.compute_units_consumed
    );

    let mut bad = verify_data;
    bad[50] ^= 0xff;
    let rejected = vm.process_instruction(
        &Instruction {
            program_id: program_id(),
            accounts: vec![AccountMeta::new_readonly(key, false)],
            data: bad,
        },
        &[(key, key_account)],
    );
    assert!(matches!(
        rejected.program_result,
        ProgramResult::Failure(_)
    ));
}
