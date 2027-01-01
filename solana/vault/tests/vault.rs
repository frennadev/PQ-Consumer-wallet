//! Mollusk tests for the hybrid vault. Falcon signatures come from the extension's
//! WASM signer (scripts/sign-falcon.mts), padded to 666 bytes. Ed25519 signatures
//! are dalek, checked on chain by brine. Nothing here talks to mainnet or devnet.
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Command;

use aether_vault::{
    bind_message, cpi_binding, find_mprep_pda, find_msig_pda, find_proposal_pda, find_purse_pda, find_vault_pda, ix_binding, mldsa_pending_hash, mldsa_vault_id, msig_digest, pending_hash, proposal_action_hash, spend_digest, spend_digest_v2, stage_digest, stage_digest_mldsa, ACTION_REMOVE_SIGNER, ACTION_SET_INVITE, ACTION_SET_THRESHOLD, CLUSTER_ID, E_BIND,
    E_CLOSE, E_ED25519, E_EXPIRED, E_FALCON, E_MLDSA, E_MULTISIG, E_NONCE, E_PROPOSAL, E_RECOVERY, E_RENT, E_SCHEME, E_THRESHOLD, ID_BYTES, MLDSA_PK_LEN,
    MLDSA_SIG_LEN, ML_OFF_PREPARED_READY, ML_OFF_RENT_PAYER, MODE_MULTISIG, MSIG_DOMAIN, MSIG_HEADER_MLDSA, MSIG_LEN_ML, OFF_MODE, OFF_MSIG_EPOCH_ML, OFF_MSIG_GENERATION_ML, OFF_RENT_PAYER, SIGN_DOMAIN, SIGN_DOMAIN_V2, SLOT_ACTIVE, SLOT_INVITED, SLOT_LEN_ML, STAGE_DOMAIN, TAG_ACCEPT_INVITE, TAG_APPROVE_PROPOSAL, TAG_CANCEL_PROPOSAL, TAG_CREATE_PROPOSAL, TAG_ENABLE_MULTISIG, TAG_EXECUTE_PROPOSAL, VAULT_LEN, VAULT_LEN_MLDSA, VAULT_LEN_MLDSA_FULL,
};
use ed25519_dalek::{Signer, SigningKey};
use mollusk_svm::result::{InstructionResult, ProgramResult};
use mollusk_svm::Mollusk;
use solana_account::Account;
use solana_instruction::{AccountMeta, Instruction};
use solana_program_error::ProgramError;
use solana_program_option::COption;
use solana_program_pack::Pack;
use solana_nostd_sha256::hashv;
use solana_pubkey::Pubkey;
use spl_token_interface::state::{Account as TokenAccount, AccountState};

const RENT_PER_BYTE: u64 = 6960;
const OFF_SCHEME: usize = 9;
const OFF_NONCE: usize = 12;
const OFF_ED: usize = 52;
const OFF_READY: usize = 1116;

fn rent(len: usize) -> u64 {
    (128 + len as u64) * RENT_PER_BYTE
}

fn program_id() -> Pubkey {
    Pubkey::new_from_array(ID_BYTES)
}

fn system_id() -> Pubkey {
    Pubkey::new_from_array([0u8; 32])
}

fn ed_pub(seed: &[u8; 32]) -> [u8; 32] {
    SigningKey::from_bytes(seed).verifying_key().to_bytes()
}

fn ed_sign(seed: &[u8; 32], message: &[u8]) -> [u8; 64] {
    SigningKey::from_bytes(seed).sign(message).to_bytes()
}

fn message(vault: &[u8; 32], tag: u8, nonce: u64, expiry: u64, action: &[u8]) -> Vec<u8> {
    let digest = spend_digest(vault, tag, nonce, expiry, action);
    let mut out = [0u8; 64];
    let n = bind_message(SIGN_DOMAIN, &digest, &mut out);
    out[..n].to_vec()
}

fn message_v2(vault: &[u8; 32], cluster: &[u8; 32], tag: u8, nonce: u64, expiry: u64, action: &[u8]) -> Vec<u8> {
    let digest = spend_digest_v2(&ID_BYTES, cluster, vault, tag, nonce, expiry, action);
    let mut out = [0u8; 64];
    let n = bind_message(SIGN_DOMAIN_V2, &digest, &mut out);
    out[..n].to_vec()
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
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}

struct Falcon {
    pubs: HashMap<u8, Vec<u8>>,
    sigs: HashMap<String, Vec<u8>>,
}

fn falcon_sign(items: &[(&str, u8, &[u8])]) -> Falcon {
    let mut req = String::new();
    let mut keys = vec![0u8, 1, 2];
    keys.sort();
    for k in keys {
        req.push_str(&format!("KEY {k}\n"));
    }
    for (id, key, msg) in items {
        req.push_str(&format!("MSG {id} {key} {}\n", hex(msg)));
    }
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let root = dir.join("../..");
    let script = dir.join("scripts/sign-falcon.mts");
    // Unique paths: parallel cargo test workers must not share one /tmp bundle.
    let tag = format!("{}-{}", std::process::id(), unique_temp_tag());
    let bundle = std::env::temp_dir().join(format!("aether-sign-falcon-{tag}.mjs"));
    let req_path = std::env::temp_dir().join(format!("aether-sign-req-{tag}.txt"));
    std::fs::write(&req_path, &req).unwrap();
    let status = Command::new(root.join("node_modules/.bin/esbuild"))
        .arg(&script)
        .args(["--bundle", "--platform=node", "--format=esm"])
        .arg(format!("--outfile={}", bundle.display()))
        .status()
        .expect("esbuild");
    assert!(status.success(), "esbuild failed");
    let output = Command::new("node").arg(&bundle).arg(&req_path).output().expect("node");
    let _ = std::fs::remove_file(&bundle);
    let _ = std::fs::remove_file(&req_path);
    assert!(output.status.success(), "falcon signer failed: {}", String::from_utf8_lossy(&output.stderr));
    let mut falcon = Falcon { pubs: HashMap::new(), sigs: HashMap::new() };
    for line in String::from_utf8(output.stdout).unwrap().lines() {
        let mut parts = line.splitn(3, ' ');
        let kind = parts.next().unwrap();
        let id = parts.next().unwrap();
        let data = unhex(parts.next().unwrap());
        if kind == "PUB" {
            falcon.pubs.insert(id.parse().unwrap(), data);
        } else if kind == "SIG" {
            assert_eq!(data.len(), 666);
            falcon.sigs.insert(id.to_string(), data);
        }
    }
    falcon
}

fn unique_temp_tag() -> u64 {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    NEXT.fetch_add(1, Ordering::Relaxed).wrapping_mul(1_000_003).wrapping_add(nanos)
}

fn sig_of(falcon: &Falcon, id: &str) -> [u8; 666] {
    falcon.sigs[id].as_slice().try_into().unwrap()
}

fn empty_account(owner: Pubkey, lamports: u64) -> Account {
    Account { lamports, data: vec![], owner, executable: false, rent_epoch: 0 }
}

fn mollusk() -> Mollusk {
    std::env::set_var("SBF_OUT_DIR", concat!(env!("CARGO_MANIFEST_DIR"), "/../target/deploy"));
    let mut vm = Mollusk::new(&program_id(), "aether_vault");
    vm.set_compute_unit_limit(1_400_000);
    mollusk_svm_programs_token::token::add_program(&mut vm);
    vm.add_program_with_loader(
        &Pubkey::new_from_array([7u8; 32]),
        "aether_cpi_probe",
        &mollusk_svm::program::loader_keys::LOADER_V2,
    );
    vm
}

fn probe_account() -> Account {
    let elf = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../target/deploy/aether_cpi_probe.so")).unwrap();
    mollusk_svm::program::create_program_account_loader_v2(&elf)
}

fn assert_ok(result: &InstructionResult) {
    assert!(result.program_result.is_ok(), "{:?} raw {:?}", result.program_result, result.raw_result);
}

fn assert_custom(result: &InstructionResult, code: u32) {
    match &result.program_result {
        ProgramResult::Failure(ProgramError::Custom(c)) => assert_eq!(*c, code, "{result:?}"),
        other => panic!("expected custom {code}, got {other:?} raw {:?}", result.raw_result),
    }
}

fn account<'a>(result: &'a InstructionResult, key: &Pubkey) -> &'a Account {
    &result.resulting_accounts.iter().find(|(k, _)| k == key).expect("account").1
}

fn nonce_of(data: &[u8]) -> u64 {
    u64::from_le_bytes(data[OFF_NONCE..OFF_NONCE + 8].try_into().unwrap())
}

fn stage_ix(vault: &Pubkey, vault_bytes: &[u8; 32], current_ed: &[u8; 32], current_secret: &[u8; 32], new_ed: &[u8; 32], wire: &[u8]) -> Instruction {
    let digest = stage_digest(vault_bytes, current_ed, new_ed, wire);
    let mut msg = [0u8; 64];
    let n = bind_message(STAGE_DOMAIN, &digest, &mut msg);
    let mut data = vec![5u8];
    data.extend_from_slice(new_ed);
    data.extend_from_slice(wire);
    data.extend_from_slice(&ed_sign(current_secret, &msg[..n]));
    Instruction { program_id: program_id(), accounts: vec![meta_vault(*vault)], data }
}

fn spend_ix(tag: u8, nonce: u64, expiry: u64, ed_sig: [u8; 64], falcon_sig: [u8; 666], action: &[u8], accounts: Vec<AccountMeta>) -> Instruction {
    let mut data = Vec::with_capacity(1 + 8 + 8 + 64 + 666 + action.len());
    data.push(tag);
    data.extend_from_slice(&nonce.to_le_bytes());
    data.extend_from_slice(&expiry.to_le_bytes());
    data.extend_from_slice(&ed_sig);
    data.extend_from_slice(&falcon_sig);
    data.extend_from_slice(action);
    Instruction { program_id: program_id(), accounts, data }
}

fn meta_vault(vault: Pubkey) -> AccountMeta {
    AccountMeta::new(vault, false)
}

#[test]
fn hybrid_vault_on_local_svm() {
    let owner_ed = [1u8; 32];
    let backup_ed = [2u8; 32];
    let next_ed = [3u8; 32];
    let relayer_ed = [4u8; 32];
    let owner_pk = ed_pub(&owner_ed);
    let backup_pk = ed_pub(&backup_ed);
    let next_pk = ed_pub(&next_ed);
    let (vault_bytes, bump) = find_vault_pda(&ID_BYTES, &owner_pk).expect("pda");
    let vault = Pubkey::new_from_array(vault_bytes);
    let _ = bump;

    let payer = Pubkey::new_from_array([9u8; 32]);
    let dest = Pubkey::new_from_array([4u8; 32]);
    let relayer = Pubkey::new_from_array(ed_pub(&relayer_ed));
    let lamports = rent(VAULT_LEN) + 2_000_000;

    // Messages that need a Falcon signature. Init is Ed25519-only.
    let sol_action = {
        let mut a = vec![0u8];
        a.extend_from_slice(dest.as_array());
        a.extend_from_slice(&1_000u64.to_le_bytes());
        a
    };
    let sweep_action = {
        let mut a = vec![0u8];
        a.extend_from_slice(dest.as_array());
        a.extend_from_slice(&0u64.to_le_bytes());
        a
    };
    let redirect = {
        let mut a = vec![0u8];
        a.extend_from_slice(relayer.as_array());
        a.extend_from_slice(&1_000u64.to_le_bytes());
        a
    };
    let token_program = mollusk_svm_programs_token::token::ID;
    let mint = Pubkey::new_from_array([5u8; 32]);
    let source_ta = Pubkey::new_from_array([6u8; 32]);
    let dest_ta = Pubkey::new_from_array([8u8; 32]);
    let spl_action = {
        let mut a = vec![1u8];
        a.extend_from_slice(token_program.as_array());
        a.extend_from_slice(source_ta.as_array());
        a.extend_from_slice(dest_ta.as_array());
        a.extend_from_slice(&400u64.to_le_bytes());
        a
    };
    let probe = Pubkey::new_from_array([7u8; 32]);
    let marker = Pubkey::new_from_array([11u8; 32]);
    // Account list for this CPI: 0 vault, 1 marker, 2 probe.
    // The tail is the hash of the probe program, the marker (writable) and the vault (signer).
    let cpi_bind = {
        let ix = ix_binding(probe.as_array(), &[(*marker.as_array(), 2), (vault_bytes, 1)], &[]);
        cpi_binding(&[ix], 1)
    };
    let cpi_action = {
        let mut a = vec![2u8, 1, 2, 2, 1, 2, 0, 1];
        a.extend_from_slice(&0u16.to_le_bytes());
        a.extend_from_slice(&cpi_bind);
        a
    };
    let cpi_open = {
        let mut a = vec![2u8, 1, 2, 2, 1, 2, 0, 1];
        a.extend_from_slice(&0u16.to_le_bytes());
        a
    };
    // Recovery material is filled after Falcon pubkeys come back. Placeholder messages
    // that don't include the wire key are signed here; set/finish are signed in a second pass.
    let sol_msg = message(&vault_bytes, 1, 0, 0, &sol_action);
    let sweep_msg = message(&vault_bytes, 1, 0, 0, &sweep_action);
    let redirect_msg = message(&vault_bytes, 1, 0, 0, &redirect);
    let spl_msg = message(&vault_bytes, 1, 1, 0, &spl_action);
    let cpi_msg = message(&vault_bytes, 1, 2, 0, &cpi_action);
    let cpi_open_msg = message(&vault_bytes, 1, 2, 0, &cpi_open);
    // v2 spends at nonce 0. They are executed only on paths that revert, so the v1 SOL spend still uses nonce 0.
    let expired_msg = message_v2(&vault_bytes, &CLUSTER_ID, 1, 0, 1, &sol_action);
    let wide_msg = message_v2(&vault_bytes, &CLUSTER_ID, 1, 0, 303, &sol_action);
    let wrong_cluster = [0xabu8; 32];
    let foreign_msg = message_v2(&vault_bytes, &wrong_cluster, 1, 0, 302, &sol_action);
    let measure_msg = b"cu".to_vec();

    let first = falcon_sign(&[
        ("sol", 0, &sol_msg),
        ("sweep", 0, &sweep_msg),
        ("redirect", 0, &redirect_msg),
        ("spl", 0, &spl_msg),
        ("cpi", 0, &cpi_msg),
        ("cpi-open", 0, &cpi_open_msg),
        ("expired", 0, &expired_msg),
        ("wide", 0, &wide_msg),
        ("foreign", 0, &foreign_msg),
        ("measure", 0, &measure_msg),
        ("unused1", 1, b"backup"),
        ("unused2", 2, b"next"),
    ]);
    let falcon0 = first.pubs[&0].clone();
    let falcon1 = first.pubs[&1].clone();
    let falcon2 = first.pubs[&2].clone();

    let backup_hash = pending_hash(&backup_pk, &falcon1);
    let next_hash = pending_hash(&next_pk, &falcon2);
    let set_action = {
        let mut a = vec![4u8];
        a.extend_from_slice(&2u64.to_le_bytes());
        a.extend_from_slice(&backup_hash);
        a
    };
    let finish_action = vec![7u8];
    let rotate_action = {
        let mut a = vec![3u8];
        a.extend_from_slice(&next_hash);
        a
    };
    let bad_rotate = {
        let mut a = vec![3u8];
        a.extend_from_slice(&[9u8; 32]);
        a
    };
    let cancel_action = vec![5u8];
    let start_action = vec![6u8];
    let after_action = {
        let mut a = vec![0u8];
        a.extend_from_slice(dest.as_array());
        a.extend_from_slice(&500u64.to_le_bytes());
        a
    };
    // Nonces: sol 0, spl 1, cpi 2, set 3, start 4, cancel 5, start 6, finish 7,
    // after 8 (backup is now current), rotate 9, post 10.
    let set_msg = message(&vault_bytes, 1, 3, 0, &set_action);
    let start_a = message(&vault_bytes, 2, 4, 0, &start_action);
    let cancel_msg = message(&vault_bytes, 1, 5, 0, &cancel_action);
    let start_b = message(&vault_bytes, 2, 6, 0, &start_action);
    let finish_msg = message(&vault_bytes, 3, 7, 0, &finish_action);
    let after_msg = message(&vault_bytes, 1, 8, 0, &after_action);
    let rotate_bad_msg = message(&vault_bytes, 1, 9, 0, &bad_rotate);
    let rotate_msg = message(&vault_bytes, 1, 9, 0, &rotate_action);
    let post_msg = message(&vault_bytes, 1, 10, 0, &after_action);
    // 1000 + 500 + 500 left the vault. Close needs the rest withdrawn first.
    let extra = 2_000_000u64 - 1_000 - 500 - 500;
    let drain_action = {
        let mut a = vec![0u8];
        a.extend_from_slice(dest.as_array());
        a.extend_from_slice(&extra.to_le_bytes());
        a
    };
    let close_action = vec![8u8];
    let drain_msg = message(&vault_bytes, 1, 11, 0, &drain_action);
    let close_early_msg = message(&vault_bytes, 6, 11, 0, &close_action);
    let close_msg = message(&vault_bytes, 6, 12, 0, &close_action);
    let second = falcon_sign(&[
        ("set", 0, &set_msg),
        ("start-a", 1, &start_a),
        ("cancel", 0, &cancel_msg),
        ("start-b", 1, &start_b),
        ("finish", 1, &finish_msg),
        ("after", 1, &after_msg),
        ("rotate-bad", 1, &rotate_bad_msg),
        ("rotate", 1, &rotate_msg),
        ("post", 2, &post_msg),
        ("drain", 2, &drain_msg),
        ("close-early", 2, &close_early_msg),
        ("close", 2, &close_msg),
    ]);
    // Pubkeys are deterministic; the second call only adds signatures.
    let mut sigs = first.sigs;
    sigs.extend(second.sigs);
    let falcon = Falcon { pubs: first.pubs, sigs };

    let mut vm = mollusk();
    let system = system_id();
    let (system_key, system_account) = mollusk_svm::program::keyed_account_for_system_program();
    assert_eq!(system_key, system);

    // Tag 0 create is refused — LEGACY Falcon vaults are seeded for spend/close tests only.
    let mut refused_init = vec![0u8];
    refused_init.extend_from_slice(&owner_pk);
    refused_init.extend_from_slice(&falcon0);
    refused_init.extend_from_slice(&2u64.to_le_bytes());
    refused_init.extend_from_slice(&lamports.to_le_bytes());
    refused_init.extend_from_slice(&[0u8; 64]);
    let init_accounts = vec![
        AccountMeta::new(payer, true),
        AccountMeta::new(vault, false),
        AccountMeta::new_readonly(system, false),
    ];
    let base_accounts = vec![
        (payer, empty_account(system, 10_000_000_000)),
        (vault, empty_account(system, 0)),
        (system, system_account.clone()),
    ];
    let refused = vm.process_instruction(
        &Instruction { program_id: program_id(), accounts: init_accounts, data: refused_init },
        &base_accounts,
    );
    assert_custom(&refused, E_SCHEME);

    let (_, bump) = find_vault_pda(&ID_BYTES, &owner_pk).unwrap();
    let mut prepared = [0u8; 1024];
    aether_vault::prepare_into(&falcon0, &mut prepared).unwrap();
    let mut vault_data = vec![0u8; VAULT_LEN];
    vault_data[..8].copy_from_slice(b"AETHRVT1");
    vault_data[8] = 1;
    vault_data[OFF_SCHEME] = 1;
    vault_data[10] = bump;
    vault_data[20..52].copy_from_slice(&owner_pk);
    vault_data[OFF_ED..OFF_ED + 32].copy_from_slice(&owner_pk);
    vault_data[84..84 + 1024].copy_from_slice(&prepared);
    vault_data[1108..1116].copy_from_slice(&2u64.to_le_bytes());
    vault_data[OFF_RENT_PAYER..OFF_RENT_PAYER + 32].copy_from_slice(payer.as_array());
    let vault_account = Account {
        lamports,
        data: vault_data,
        owner: program_id(),
        executable: false,
        rent_epoch: 0,
    };
    let payer_account = empty_account(system, 10_000_000_000);
    let payer_after_init = payer_account.lamports; // seeded; no rent was debited by tag 0

    let measure = vm.process_instruction(
        &{
            let mut data = vec![4u8];
            data.extend_from_slice(&sig_of(&falcon, "measure"));
            data.extend_from_slice(b"cu");
            Instruction { program_id: program_id(), accounts: vec![AccountMeta::new_readonly(vault, false)], data }
        },
        &[(vault, vault_account.clone())],
    );
    assert_ok(&measure);
    println!("CU falcon verify (measure) {}", measure.compute_units_consumed);

    let sol_accounts_meta = vec![
        meta_vault(vault),
        AccountMeta::new(dest, false),
        AccountMeta::new_readonly(system, false),
        AccountMeta::new(payer, true),
    ];
    let sol_accounts = vec![
        (vault, vault_account.clone()),
        (dest, empty_account(system, 1_000_000)),
        (system, system_account.clone()),
        (payer, payer_account.clone()),
    ];

    let mut flipped = sig_of(&falcon, "sol");
    flipped[665] ^= 0xff;
    let bad_falcon = vm.process_instruction(
        &spend_ix(1, 0, 0, ed_sign(&owner_ed, &sol_msg), flipped, &sol_action, sol_accounts_meta.clone()),
        &sol_accounts,
    );
    assert_custom(&bad_falcon, E_FALCON);
    assert_eq!(account(&bad_falcon, &vault).lamports, lamports);

    let redirected = vm.process_instruction(
        &spend_ix(1, 0, 0, ed_sign(&relayer_ed, &redirect_msg), sig_of(&falcon, "redirect"), &redirect, sol_accounts_meta.clone()),
        &sol_accounts,
    );
    assert_custom(&redirected, E_ED25519);
    assert_eq!(account(&redirected, &payer).lamports, payer_after_init);

    vm.warp_to_slot(2);
    let expired = vm.process_instruction(
        &spend_ix(1, 0, 1, ed_sign(&owner_ed, &expired_msg), sig_of(&falcon, "expired"), &sol_action, sol_accounts_meta.clone()),
        &sol_accounts,
    );
    assert_custom(&expired, E_EXPIRED);
    assert_eq!(nonce_of(&account(&expired, &vault).data), 0);
    let wide = vm.process_instruction(
        &spend_ix(1, 0, 303, ed_sign(&owner_ed, &wide_msg), sig_of(&falcon, "wide"), &sol_action, sol_accounts_meta.clone()),
        &sol_accounts,
    );
    assert_custom(&wide, E_EXPIRED);
    let foreign = vm.process_instruction(
        &spend_ix(1, 0, 302, ed_sign(&owner_ed, &foreign_msg), sig_of(&falcon, "foreign"), &sol_action, sol_accounts_meta.clone()),
        &sol_accounts,
    );
    assert_custom(&foreign, E_ED25519);
    assert_eq!(account(&foreign, &vault).lamports, lamports);

    let sent = vm.process_instruction(
        &spend_ix(1, 0, 0, ed_sign(&owner_ed, &sol_msg), sig_of(&falcon, "sol"), &sol_action, sol_accounts_meta.clone()),
        &sol_accounts,
    );
    assert_ok(&sent);
    println!("CU vault SOL spend {}", sent.compute_units_consumed);
    assert_eq!(account(&sent, &vault).lamports, lamports - 1_000);
    assert_eq!(account(&sent, &dest).lamports, 1_001_000);
    assert_eq!(account(&sent, &payer).lamports, payer_after_init, "fee payer cannot move vault funds, and this spend does not charge it");
    assert_eq!(nonce_of(&account(&sent, &vault).data), 1);

    // Same signature, from a vault already swept. The purse holds the SOL and a
    // System transfer moves it. Leftover lamports on the data account are swept after.
    let (purse_bytes, _) = find_purse_pda(&ID_BYTES, vault.as_array()).unwrap();
    let purse = Pubkey::new_from_array(purse_bytes);
    let mut at_rent = vault_account.clone();
    at_rent.lamports = rent(VAULT_LEN) + 400;
    let via_purse = vm.process_instruction(
        &spend_ix(1, 0, 0, ed_sign(&owner_ed, &sol_msg), sig_of(&falcon, "sol"), &sol_action, vec![
            meta_vault(vault),
            AccountMeta::new(dest, false),
            AccountMeta::new_readonly(system, false),
            AccountMeta::new(purse, false),
        ]),
        &[
            (vault, at_rent),
            (dest, empty_account(system, 1_000_000)),
            (system, system_account.clone()),
            (purse, empty_account(system, 2_000_000)),
        ],
    );
    assert_ok(&via_purse);
    assert_eq!(account(&via_purse, &vault).lamports, rent(VAULT_LEN), "the data account keeps only its rent");
    assert_eq!(account(&via_purse, &purse).lamports, 2_000_000 - 1_000 + 400);
    assert_eq!(account(&via_purse, &dest).lamports, 1_001_000);

    // The same 1,000-lamport signature. A purse that would fall under rent is refused
    // and not debited. A purse left at exactly its rent is allowed, then the sweep runs.
    let purse_rent = rent(0);
    let purse_ix = spend_ix(1, 0, 0, ed_sign(&owner_ed, &sol_msg), sig_of(&falcon, "sol"), &sol_action, vec![
        meta_vault(vault),
        AccountMeta::new(dest, false),
        AccountMeta::new_readonly(system, false),
        AccountMeta::new(purse, false),
    ]);
    let mut rent_vault = vault_account.clone();
    rent_vault.lamports = rent(VAULT_LEN) + 400;
    let kept = vm.process_instruction(
        &purse_ix,
        &[
            (vault, rent_vault.clone()),
            (dest, empty_account(system, 1_000_000)),
            (system, system_account.clone()),
            (purse, empty_account(system, purse_rent + 500)),
        ],
    );
    assert_custom(&kept, E_RENT);
    assert_eq!(account(&kept, &purse).lamports, purse_rent + 500);
    assert_eq!(nonce_of(&account(&kept, &vault).data), 0, "a failed spend rolls the nonce back");
    let exact = vm.process_instruction(
        &purse_ix,
        &[
            (vault, rent_vault),
            (dest, empty_account(system, 1_000_000)),
            (system, system_account.clone()),
            (purse, empty_account(system, purse_rent + 1_000)),
        ],
    );
    assert_ok(&exact);
    assert_eq!(account(&exact, &purse).lamports, purse_rent + 400);

    // A zero transfer only sweeps. The purse is at its rent and the SOL sits on
    // the data account. Nothing is sent, and the purse can pay a later instruction.
    let mut only_vault = vault_account.clone();
    only_vault.lamports = rent(VAULT_LEN) + 1_000;
    let swept = vm.process_instruction(
        &spend_ix(1, 0, 0, ed_sign(&owner_ed, &sweep_msg), sig_of(&falcon, "sweep"), &sweep_action, vec![
            meta_vault(vault),
            AccountMeta::new(dest, false),
            AccountMeta::new_readonly(system, false),
            AccountMeta::new(purse, false),
        ]),
        &[
            (vault, only_vault),
            (dest, empty_account(system, 1_000_000)),
            (system, system_account.clone()),
            (purse, empty_account(system, purse_rent)),
        ],
    );
    assert_ok(&swept);
    assert_eq!(account(&swept, &vault).lamports, rent(VAULT_LEN));
    assert_eq!(account(&swept, &purse).lamports, purse_rent + 1_000);
    assert_eq!(account(&swept, &dest).lamports, 1_000_000);

    let replay = vm.process_instruction(
        &spend_ix(1, 0, 0, ed_sign(&owner_ed, &sol_msg), sig_of(&falcon, "sol"), &sol_action, sol_accounts_meta),
        &[
            (vault, account(&sent, &vault).clone()),
            (dest, account(&sent, &dest).clone()),
            (system, system_account.clone()),
            (payer, account(&sent, &payer).clone()),
        ],
    );
    assert_custom(&replay, E_NONCE);

    let mut vault_account = account(&sent, &vault).clone();
    let source_account = mollusk_svm_programs_token::token::create_account_for_token_account(TokenAccount {
        mint,
        owner: vault,
        amount: 1_000,
        delegate: COption::None,
        state: AccountState::Initialized,
        is_native: COption::None,
        delegated_amount: 0,
        close_authority: COption::None,
    });
    let dest_token_account = mollusk_svm_programs_token::token::create_account_for_token_account(TokenAccount {
        mint,
        owner: dest,
        amount: 0,
        delegate: COption::None,
        state: AccountState::Initialized,
        is_native: COption::None,
        delegated_amount: 0,
        close_authority: COption::None,
    });
    let spl = vm.process_instruction(
        &spend_ix(
            1,
            1,
            0,
            ed_sign(&owner_ed, &spl_msg),
            sig_of(&falcon, "spl"),
            &spl_action,
            vec![
                meta_vault(vault),
                AccountMeta::new(source_ta, false),
                AccountMeta::new(dest_ta, false),
                AccountMeta::new_readonly(token_program, false),
            ],
        ),
        &[
            (vault, vault_account.clone()),
            (source_ta, source_account),
            (dest_ta, dest_token_account),
            (token_program, mollusk_svm_programs_token::token::account()),
        ],
    );
    assert_ok(&spl);
    println!("CU vault SPL spend {}", spl.compute_units_consumed);
    let source_after = TokenAccount::unpack(&account(&spl, &source_ta).data).unwrap();
    let dest_after = TokenAccount::unpack(&account(&spl, &dest_ta).data).unwrap();
    assert_eq!(source_after.amount, 600);
    assert_eq!(dest_after.amount, 400);
    vault_account = account(&spl, &vault).clone();
    assert_eq!(nonce_of(&vault_account.data), 2);

    let mut marker_account = empty_account(probe, rent(4));
    marker_account.data = vec![0, 0, 0, 0];
    let cpi_accounts = vec![meta_vault(vault), AccountMeta::new(marker, false), AccountMeta::new_readonly(probe, false)];
    let cpi_state = vec![(vault, vault_account.clone()), (marker, marker_account.clone()), (probe, probe_account())];
    let unbound = vm.process_instruction(
        &spend_ix(1, 2, 0, ed_sign(&owner_ed, &cpi_open_msg), sig_of(&falcon, "cpi-open"), &cpi_open, cpi_accounts.clone()),
        &cpi_state,
    );
    assert_custom(&unbound, E_BIND);
    assert_eq!(nonce_of(&account(&unbound, &vault).data), 2, "a rejected CPI does not consume the nonce");
    // Same signature, the marker and the probe swapped into each other's slots.
    let swapped = vm.process_instruction(
        &spend_ix(
            1,
            2,
            0,
            ed_sign(&owner_ed, &cpi_msg),
            sig_of(&falcon, "cpi"),
            &cpi_action,
            vec![meta_vault(vault), AccountMeta::new_readonly(probe, false), AccountMeta::new(marker, false)],
        ),
        &[(vault, vault_account.clone()), (probe, probe_account()), (marker, marker_account.clone())],
    );
    assert_custom(&swapped, E_BIND);
    // Same signature, the program slot holds a different program.
    let other_program = Pubkey::new_from_array([12u8; 32]);
    let wrong_program = vm.process_instruction(
        &spend_ix(
            1,
            2,
            0,
            ed_sign(&owner_ed, &cpi_msg),
            sig_of(&falcon, "cpi"),
            &cpi_action,
            vec![meta_vault(vault), AccountMeta::new(marker, false), AccountMeta::new_readonly(other_program, false)],
        ),
        &[
            (vault, vault_account.clone()),
            (marker, marker_account.clone()),
            (other_program, empty_account(system, 1)),
        ],
    );
    assert_custom(&wrong_program, E_BIND);
    let cpi = vm.process_instruction(
        &spend_ix(
            1,
            2,
            0,
            ed_sign(&owner_ed, &cpi_msg),
            sig_of(&falcon, "cpi"),
            &cpi_action,
            vec![meta_vault(vault), AccountMeta::new(marker, false), AccountMeta::new_readonly(probe, false)],
        ),
        &[(vault, vault_account.clone()), (marker, marker_account), (probe, probe_account())],
    );
    assert_ok(&cpi);
    println!("CU vault CPI spend {}", cpi.compute_units_consumed);
    assert_eq!(account(&cpi, &marker).data[0], 1);
    vault_account = account(&cpi, &vault).clone();
    assert_eq!(nonce_of(&vault_account.data), 3);

    let stage_backup = stage_ix(&vault, &vault_bytes, &owner_pk, &owner_ed, &backup_pk, &falcon1);
    let staged = vm.process_instruction(&stage_backup, &[(vault, vault_account.clone())]);
    assert_ok(&staged);
    vault_account = account(&staged, &vault).clone();
    assert_eq!(&vault_account.data[OFF_ED..OFF_ED + 32], &owner_pk, "staging does not change the current key");
    assert_eq!(nonce_of(&vault_account.data), 3);

    let set = vm.process_instruction(
        &spend_ix(1, 3, 0, ed_sign(&owner_ed, &set_msg), sig_of(&falcon, "set"), &set_action, vec![meta_vault(vault)]),
        &[(vault, vault_account.clone())],
    );
    assert_ok(&set);
    vault_account = account(&set, &vault).clone();
    assert_eq!(nonce_of(&vault_account.data), 4);

    vm.warp_to_slot(3);
    let early_expiry = vm.process_instruction(
        &spend_ix(1, 4, 2, [0u8; 64], [0u8; 666], &[5], vec![meta_vault(vault)]),
        &[(vault, vault_account.clone())],
    );
    assert_custom(&early_expiry, E_EXPIRED);
    assert_eq!(nonce_of(&account(&early_expiry, &vault).data), 4);

    let start = vm.process_instruction(
        &spend_ix(2, 4, 0, ed_sign(&backup_ed, &start_a), sig_of(&falcon, "start-a"), &start_action, vec![meta_vault(vault)]),
        &[(vault, vault_account.clone())],
    );
    assert_ok(&start);
    vault_account = account(&start, &vault).clone();
    let ready = u64::from_le_bytes(vault_account.data[OFF_READY..OFF_READY + 8].try_into().unwrap());
    assert_eq!(ready, 5, "slot 3 plus delay 2");

    let too_soon = vm.process_instruction(
        &spend_ix(3, 5, 0, ed_sign(&backup_ed, &finish_msg), sig_of(&falcon, "finish"), &finish_action, vec![meta_vault(vault)]),
        &[(vault, vault_account.clone())],
    );
    // Nonce 5 is the cancel nonce, not the finish nonce, so this is a bad signature or nonce.
    // The finish message was signed for nonce 7. At nonce 5 the signature does not match.
    assert!(too_soon.program_result.is_err());

    let cancel = vm.process_instruction(
        &spend_ix(1, 5, 0, ed_sign(&owner_ed, &cancel_msg), sig_of(&falcon, "cancel"), &cancel_action, vec![meta_vault(vault)]),
        &[(vault, vault_account.clone())],
    );
    assert_ok(&cancel);
    vault_account = account(&cancel, &vault).clone();
    assert_eq!(&vault_account.data[OFF_READY..OFF_READY + 8], &[0u8; 8]);

    let start2 = vm.process_instruction(
        &spend_ix(2, 6, 0, ed_sign(&backup_ed, &start_b), sig_of(&falcon, "start-b"), &start_action, vec![meta_vault(vault)]),
        &[(vault, vault_account.clone())],
    );
    assert_ok(&start2);
    vault_account = account(&start2, &vault).clone();

    let not_yet = vm.process_instruction(
        &spend_ix(3, 7, 0, ed_sign(&backup_ed, &finish_msg), sig_of(&falcon, "finish"), &finish_action, vec![meta_vault(vault)]),
        &[(vault, vault_account.clone())],
    );
    assert_custom(&not_yet, E_RECOVERY);

    vm.warp_to_slot(5);
    let finished = vm.process_instruction(
        &spend_ix(3, 7, 0, ed_sign(&backup_ed, &finish_msg), sig_of(&falcon, "finish"), &finish_action, vec![meta_vault(vault)]),
        &[(vault, vault_account.clone())],
    );
    assert_ok(&finished);
    vault_account = account(&finished, &vault).clone();
    assert_eq!(&vault_account.data[OFF_ED..OFF_ED + 32], &backup_pk);
    assert_eq!(vault_account.data[OFF_SCHEME], 1);

    let after = vm.process_instruction(
        &spend_ix(
            1,
            8,
            0,
            ed_sign(&backup_ed, &after_msg),
            sig_of(&falcon, "after"),
            &after_action,
            vec![meta_vault(vault), AccountMeta::new(dest, false), AccountMeta::new_readonly(system, false)],
        ),
        &[
            (vault, vault_account.clone()),
            (dest, account(&sent, &dest).clone()),
            (system, system_account.clone()),
        ],
    );
    assert_ok(&after);
    assert_eq!(account(&after, &vault).lamports, vault_account.lamports - 500);
    vault_account = account(&after, &vault).clone();

    let stage_next = stage_ix(&vault, &vault_bytes, &backup_pk, &backup_ed, &next_pk, &falcon2);
    let staged_next = vm.process_instruction(&stage_next, &[(vault, vault_account.clone())]);
    assert_ok(&staged_next);
    vault_account = account(&staged_next, &vault).clone();

    let wrong = vm.process_instruction(
        &spend_ix(1, 9, 0, ed_sign(&backup_ed, &rotate_bad_msg), sig_of(&falcon, "rotate-bad"), &bad_rotate, vec![meta_vault(vault)]),
        &[(vault, vault_account.clone())],
    );
    assert_custom(&wrong, E_RECOVERY);
    assert_eq!(nonce_of(&account(&wrong, &vault).data), 9, "a rejected rotate does not stick");

    let rotated = vm.process_instruction(
        &spend_ix(1, 9, 0, ed_sign(&backup_ed, &rotate_msg), sig_of(&falcon, "rotate"), &rotate_action, vec![meta_vault(vault)]),
        &[(vault, vault_account.clone())],
    );
    assert_ok(&rotated);
    vault_account = account(&rotated, &vault).clone();
    assert_eq!(&vault_account.data[OFF_ED..OFF_ED + 32], &next_pk);

    let post = vm.process_instruction(
        &spend_ix(
            1,
            10,
            0,
            ed_sign(&next_ed, &post_msg),
            sig_of(&falcon, "post"),
            &after_action,
            vec![meta_vault(vault), AccountMeta::new(dest, false), AccountMeta::new_readonly(system, false)],
        ),
        &[
            (vault, vault_account.clone()),
            (dest, account(&after, &dest).clone()),
            (system, system_account.clone()),
        ],
    );
    assert_ok(&post);
    assert_eq!(account(&post, &vault).lamports, vault_account.lamports - 500);
    let mut scheme2 = vault_account.clone();
    vault_account = account(&post, &vault).clone();
    assert_eq!(vault_account.lamports, rent(VAULT_LEN) + extra);

    let close_accounts = vec![meta_vault(vault), AccountMeta::new(payer, false)];
    let redirected_close = vm.process_instruction(
        &spend_ix(6, 11, 0, ed_sign(&next_ed, &close_early_msg), sig_of(&falcon, "close-early"), &close_action, vec![meta_vault(vault), AccountMeta::new(dest, false)]),
        &[(vault, vault_account.clone()), (dest, account(&post, &dest).clone())],
    );
    match &redirected_close.program_result {
        ProgramResult::Failure(ProgramError::InvalidInstructionData) => {}
        other => panic!("close to the wrong account should fail, got {other:?}"),
    }
    assert_eq!(nonce_of(&account(&redirected_close, &vault).data), 11);

    let too_much = vm.process_instruction(
        &spend_ix(6, 11, 0, ed_sign(&next_ed, &close_early_msg), sig_of(&falcon, "close-early"), &close_action, close_accounts.clone()),
        &[(vault, vault_account.clone()), (payer, payer_account.clone())],
    );
    assert_custom(&too_much, E_RENT);
    assert_eq!(account(&too_much, &vault).lamports, rent(VAULT_LEN) + extra);

    let drained = vm.process_instruction(
        &spend_ix(
            1,
            11,
            0,
            ed_sign(&next_ed, &drain_msg),
            sig_of(&falcon, "drain"),
            &drain_action,
            vec![meta_vault(vault), AccountMeta::new(dest, false), AccountMeta::new_readonly(system, false)],
        ),
        &[
            (vault, vault_account.clone()),
            (dest, account(&post, &dest).clone()),
            (system, system_account.clone()),
        ],
    );
    assert_ok(&drained);
    vault_account = account(&drained, &vault).clone();
    assert_eq!(vault_account.lamports, rent(VAULT_LEN));

    let dusty = mollusk_svm_programs_token::token::create_account_for_token_account(TokenAccount {
        mint,
        owner: vault,
        amount: 1,
        delegate: COption::None,
        state: AccountState::Initialized,
        is_native: COption::None,
        delegated_amount: 0,
        close_authority: COption::None,
    });
    let empty_ta = Pubkey::new_from_array([13u8; 32]);
    let empty_token = mollusk_svm_programs_token::token::create_account_for_token_account(TokenAccount {
        mint,
        owner: vault,
        amount: 0,
        delegate: COption::None,
        state: AccountState::Initialized,
        is_native: COption::None,
        delegated_amount: 0,
        close_authority: COption::None,
    });
    let dusty_key = Pubkey::new_from_array([12u8; 32]);
    let token_program_account = mollusk_svm_programs_token::token::account();
    let still_open = vm.process_instruction(
        &spend_ix(
            6,
            12,
            0,
            ed_sign(&next_ed, &close_msg),
            sig_of(&falcon, "close"),
            &close_action,
            vec![
                meta_vault(vault),
                AccountMeta::new(payer, false),
                AccountMeta::new_readonly(token_program, false),
                AccountMeta::new(dusty_key, false),
            ],
        ),
        &[
            (vault, vault_account.clone()),
            (payer, payer_account.clone()),
            (token_program, token_program_account.clone()),
            (dusty_key, dusty),
        ],
    );
    assert_custom(&still_open, E_CLOSE);
    assert_eq!(account(&still_open, &vault).lamports, rent(VAULT_LEN));

    let payer_before_close = payer_account.lamports;
    let token_rent = empty_token.lamports;
    let closed = vm.process_instruction(
        &spend_ix(
            6,
            12,
            0,
            ed_sign(&next_ed, &close_msg),
            sig_of(&falcon, "close"),
            &close_action,
            vec![
                meta_vault(vault),
                AccountMeta::new(payer, false),
                AccountMeta::new_readonly(token_program, false),
                AccountMeta::new(empty_ta, false),
            ],
        ),
        &[
            (vault, vault_account.clone()),
            (payer, payer_account.clone()),
            (token_program, token_program_account),
            (empty_ta, empty_token),
        ],
    );
    assert_ok(&closed);
    let closed_vault = account(&closed, &vault);
    assert_eq!(closed_vault.lamports, 0);
    assert_eq!(closed_vault.data.len(), 0);
    assert_eq!(closed_vault.owner, system);
    assert_eq!(account(&closed, &empty_ta).lamports, 0);
    assert_eq!(account(&closed, &payer).lamports, payer_before_close + rent(VAULT_LEN) + token_rent);

    scheme2.data[OFF_SCHEME] = 2;
    let rejected = vm.process_instruction(
        &spend_ix(1, 10, 0, [0u8; 64], [0u8; 666], &after_action, vec![meta_vault(vault)]),
        &[(vault, scheme2)],
    );
    assert_custom(&rejected, E_SCHEME);
}

fn mldsa_sign(seed: &[u8; 32], message: &[u8]) -> (Vec<u8>, Vec<u8>) {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let root = dir.join("../..");
    let script = dir.join("scripts/sign-mldsa.mts");
    // Unique path so parallel `cargo test` workers do not clobber one shared bundle.
    let tag = format!("{}-{}", std::process::id(), unique_temp_tag());
    let bundle = std::env::temp_dir().join(format!("aether-sign-mldsa-{tag}.mjs"));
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
    let _ = std::fs::remove_file(&bundle);
    assert!(output.status.success(), "mldsa signer failed: {}", String::from_utf8_lossy(&output.stderr));
    let text = String::from_utf8(output.stdout).unwrap();
    let mut pk = Vec::new();
    let mut sig = Vec::new();
    for line in text.lines() {
        let mut parts = line.splitn(2, ' ');
        let kind = parts.next().unwrap();
        let data = unhex(parts.next().unwrap());
        if kind == "PUB" { pk = data; }
        else if kind == "SIG" { sig = data; }
    }
    assert_eq!(pk.len(), MLDSA_PK_LEN);
    assert_eq!(sig.len(), MLDSA_SIG_LEN);
    (pk, sig)
}

/// Pure ML-DSA spend: no Ed25519 vault signature in the header.
fn mldsa_spend_ix(tag: u8, nonce: u64, expiry: u64, pq_sig: &[u8], action: &[u8], accounts: Vec<AccountMeta>) -> Instruction {
    assert_eq!(pq_sig.len(), MLDSA_SIG_LEN);
    let mut data = Vec::with_capacity(1 + 8 + 8 + MLDSA_SIG_LEN + action.len());
    data.push(tag);
    data.extend_from_slice(&nonce.to_le_bytes());
    data.extend_from_slice(&expiry.to_le_bytes());
    data.extend_from_slice(pq_sig);
    data.extend_from_slice(action);
    Instruction { program_id: program_id(), accounts, data }
}

/// LEGACY hybrid-shaped header (Ed25519 + ML-DSA). Pure vaults must reject this.
fn mldsa_hybrid_header_ix(tag: u8, nonce: u64, expiry: u64, ed_sig: [u8; 64], pq_sig: &[u8], action: &[u8], accounts: Vec<AccountMeta>) -> Instruction {
    let mut data = Vec::with_capacity(1 + 8 + 8 + 64 + MLDSA_SIG_LEN + action.len());
    data.push(tag);
    data.extend_from_slice(&nonce.to_le_bytes());
    data.extend_from_slice(&expiry.to_le_bytes());
    data.extend_from_slice(&ed_sig);
    data.extend_from_slice(pq_sig);
    data.extend_from_slice(action);
    Instruction { program_id: program_id(), accounts, data }
}

#[test]
fn pure_mldsa_vault_spends_on_local_svm() {
    let payer = Pubkey::new_from_array([9u8; 32]);
    let dest = Pubkey::new_from_array([4u8; 32]);
    let lamports = rent(VAULT_LEN_MLDSA_FULL) + 2_000_000;
    let seed = [9u8; 32];
    let (pk, _) = mldsa_sign(&seed, b"init-placeholder");
    let id = mldsa_vault_id(&pk);
    let (vault_bytes, _bump) = find_vault_pda(&ID_BYTES, &id).unwrap();
    let vault = Pubkey::new_from_array(vault_bytes);
    let mut init_data = vec![7u8];
    init_data.extend_from_slice(&pk);
    init_data.extend_from_slice(&0u64.to_le_bytes());
    init_data.extend_from_slice(&lamports.to_le_bytes());

    let mut vm = mollusk();
    vm.set_compute_unit_limit(1_400_000);
    let system = system_id();
    let (system_key, system_account) = mollusk_svm::program::keyed_account_for_system_program();
    assert_eq!(system_key, system);
    let init_accounts = vec![
        AccountMeta::new(payer, true),
        AccountMeta::new(vault, false),
        AccountMeta::new_readonly(system, false),
    ];
    let created = vm.process_instruction(
        &Instruction { program_id: program_id(), accounts: init_accounts, data: init_data },
        &[
            (payer, empty_account(system, 10_000_000_000)),
            (vault, empty_account(system, 0)),
            (system, system_account.clone()),
        ],
    );
    assert!(
        matches!(created.program_result, ProgramResult::Success),
        "init pure ML-DSA: {:?} cu={}",
        created.program_result,
        created.compute_units_consumed
    );
    println!("pure ML-DSA-44 init (compact create) CU: {}", created.compute_units_consumed);
    let mut state = created.resulting_accounts.clone();
    let mut expand_cu = 0u64;
    for step in 0..3 {
        let expand = vm.process_instruction(
            &Instruction {
                program_id: program_id(),
                accounts: vec![AccountMeta::new(vault, false)],
                data: vec![8u8],
            },
            &state,
        );
        assert!(
            matches!(expand.program_result, ProgramResult::Success),
            "expand step {step}: {:?} cu={}",
            expand.program_result,
            expand.compute_units_consumed
        );
        expand_cu += expand.compute_units_consumed;
        println!(
            "pure ML-DSA-44 expand step {step} CU: {} (len={})",
            expand.compute_units_consumed,
            account(&expand, &vault).data.len()
        );
        state = expand.resulting_accounts.clone();
        if account(&expand, &vault).data.get(ML_OFF_PREPARED_READY) == Some(&1)
            && account(&expand, &vault).data.len() >= VAULT_LEN_MLDSA
        {
            break;
        }
    }
    println!("pure ML-DSA-44 expand total CU: {expand_cu}");
    let vault_account = state.iter().find(|(k, _)| k == &vault).unwrap().1.clone();
    assert_eq!(vault_account.data.len(), VAULT_LEN_MLDSA);
    assert_eq!(vault_account.data[9], 2);
    assert_eq!(vault_account.data[ML_OFF_PREPARED_READY], 1);
    assert_eq!(&vault_account.data[ML_OFF_RENT_PAYER..ML_OFF_RENT_PAYER + 32], payer.as_array());
    // Pure vault has no Ed25519 vault key.
    assert_eq!(&vault_account.data[52..84], &[0u8; 32]);

    let sol_action = {
        let mut a = vec![0u8];
        a.extend_from_slice(dest.as_array());
        a.extend_from_slice(&1_000u64.to_le_bytes());
        a
    };
    // Pure path is v2-only and needs a real expiry inside the program window.
    let expiry = 150u64;
    let sol_msg = message_v2(&vault_bytes, &CLUSTER_ID, 1, 0, expiry, &sol_action);
    let (_, pq_sig) = mldsa_sign(&seed, &sol_msg);
    let sol_accounts_meta = vec![
        meta_vault(vault),
        AccountMeta::new(dest, false),
        AccountMeta::new_readonly(system, false),
        AccountMeta::new(payer, true),
    ];
    let sol_accounts = vec![
        (vault, vault_account.clone()),
        (dest, empty_account(system, 1_000_000)),
        (system, system_account.clone()),
        (payer, account(&created, &payer).clone()),
    ];
    let spent = vm.process_instruction(
        &mldsa_spend_ix(1, 0, expiry, &pq_sig, &sol_action, sol_accounts_meta.clone()),
        &sol_accounts,
    );
    assert!(
        matches!(spent.program_result, ProgramResult::Success),
        "pure ML-DSA spend: {:?} cu={}",
        spent.program_result,
        spent.compute_units_consumed
    );
    println!("pure ML-DSA-44 SOL move CU: {}", spent.compute_units_consumed);
    assert!(
        spent.compute_units_consumed <= 289_000,
        "pure SOL move must stay <= ~289k CU, got {}",
        spent.compute_units_consumed
    );
    assert_eq!(account(&spent, &vault).lamports, lamports - 1_000);
    assert_eq!(account(&spent, &dest).lamports, 1_001_000);

    let measure_msg = b"cu-mldsa";
    let (_, measure_sig) = mldsa_sign(&seed, measure_msg);
    let measure = vm.process_instruction(
        &{
            let mut data = vec![4u8];
            data.extend_from_slice(&measure_sig);
            data.extend_from_slice(measure_msg);
            Instruction {
                program_id: program_id(),
                accounts: vec![AccountMeta::new_readonly(vault, false)],
                data,
            }
        },
        &[(vault, vault_account.clone())],
    );
    assert_ok(&measure);
    println!("pure ML-DSA-44 prepared verify (measure) CU: {}", measure.compute_units_consumed);
    assert!(measure.compute_units_consumed < 400_000);

    // Invalid ML-DSA signature must fail.
    let mut bad_sig = pq_sig.clone();
    bad_sig[100] ^= 0xff;
    let rejected = vm.process_instruction(
        &mldsa_spend_ix(1, 0, expiry, &bad_sig, &sol_action, sol_accounts_meta.clone()),
        &sol_accounts,
    );
    assert_custom(&rejected, E_MLDSA);

    // A legacy hybrid header (Ed25519 + ML-DSA) must not authorize a pure vault.
    let ed_only = ed_sign(&[8u8; 32], &sol_msg);
    let hybrid_attempt = vm.process_instruction(
        &mldsa_hybrid_header_ix(1, 0, expiry, ed_only, &pq_sig, &sol_action, sol_accounts_meta.clone()),
        &sol_accounts,
    );
    assert!(
        !matches!(hybrid_attempt.program_result, ProgramResult::Success),
        "hybrid Ed25519+ML-DSA header must not spend a pure vault: {:?}",
        hybrid_attempt.program_result
    );

    // Missing / truncated ML-DSA signature must not authorize.
    let mut short = mldsa_spend_ix(1, 0, expiry, &pq_sig, &sol_action, sol_accounts_meta.clone()).data;
    short.truncate(1 + 8 + 8 + 100);
    let missing = vm.process_instruction(
        &Instruction { program_id: program_id(), accounts: sol_accounts_meta.clone(), data: short },
        &sol_accounts,
    );
    match &missing.program_result {
        ProgramResult::Failure(ProgramError::InvalidInstructionData) => {}
        other => panic!("truncated pure header must fail, got {other:?}"),
    }

    // Ed25519-only shaped header (64-byte "sig" where ML-DSA belongs) must fail.
    let mut ed_only_data = vec![1u8];
    ed_only_data.extend_from_slice(&0u64.to_le_bytes());
    ed_only_data.extend_from_slice(&expiry.to_le_bytes());
    ed_only_data.extend_from_slice(&ed_only);
    ed_only_data.extend_from_slice(&sol_action);
    let ed_only_attempt = vm.process_instruction(
        &Instruction { program_id: program_id(), accounts: sol_accounts_meta, data: ed_only_data },
        &sol_accounts,
    );
    match &ed_only_attempt.program_result {
        ProgramResult::Failure(ProgramError::InvalidInstructionData) => {}
        other => panic!("Ed25519-only header must fail on pure vault, got {other:?}"),
    }
}

fn expand_until(vm: &Mollusk, vault: &Pubkey, mut state: Vec<(Pubkey, Account)>, ready_at: usize, ready_flag: usize) -> Vec<(Pubkey, Account)> {
    for step in 0..8 {
        let expand = vm.process_instruction(
            &Instruction {
                program_id: program_id(),
                accounts: vec![AccountMeta::new(*vault, false)],
                data: vec![8u8],
            },
            &state,
        );
        assert_ok(&expand);
        println!(
            "expand step {step} CU={} len={}",
            expand.compute_units_consumed,
            account(&expand, vault).data.len()
        );
        state = expand.resulting_accounts.clone();
        let v = account(&expand, vault);
        if v.data.len() >= ready_at && v.data.get(ready_flag) == Some(&1) {
            break;
        }
    }
    state
}

fn mldsa_msig_message(vault: &[u8; 32], tag: u8, signer: u8, id: u64, expiry: u64, body: &[u8]) -> Vec<u8> {
    let body_hash = hashv(&[body]);
    let digest = msig_digest(&ID_BYTES, &CLUSTER_ID, vault, tag, signer, id, expiry, &body_hash);
    let mut out = [0u8; 64];
    let n = bind_message(MSIG_DOMAIN, &digest, &mut out);
    out[..n].to_vec()
}

fn mldsa_msig_ix(tag: u8, signer: u8, id: u64, expiry: u64, pq_sig: &[u8], body: &[u8], accounts: Vec<AccountMeta>) -> Instruction {
    assert_eq!(pq_sig.len(), MLDSA_SIG_LEN);
    let mut data = Vec::with_capacity(MSIG_HEADER_MLDSA + body.len());
    data.push(tag);
    data.push(signer);
    data.extend_from_slice(&id.to_le_bytes());
    data.extend_from_slice(&expiry.to_le_bytes());
    data.extend_from_slice(pq_sig);
    data.extend_from_slice(body);
    Instruction { program_id: program_id(), accounts, data }
}

#[test]
fn pure_mldsa_spl_and_full_recovery_shrink_cu() {
    let payer = Pubkey::new_from_array([9u8; 32]);
    let dest = Pubkey::new_from_array([4u8; 32]);
    let owner_seed = [21u8; 32];
    let backup_seed = [22u8; 32];
    let (owner_pk, _) = mldsa_sign(&owner_seed, b"init");
    let (backup_pk, _) = mldsa_sign(&backup_seed, b"backup-init");
    let id = mldsa_vault_id(&owner_pk);
    let (vault_bytes, _) = find_vault_pda(&ID_BYTES, &id).unwrap();
    let vault = Pubkey::new_from_array(vault_bytes);
    let mint = Pubkey::new_from_array([5u8; 32]);
    let source_ta = Pubkey::new_from_array([6u8; 32]);
    let dest_ta = Pubkey::new_from_array([7u8; 32]);
    let token_program = mollusk_svm_programs_token::token::ID;

    let lamports = rent(VAULT_LEN_MLDSA_FULL) + 3_000_000;
    let mut init_data = vec![7u8];
    init_data.extend_from_slice(&owner_pk);
    init_data.extend_from_slice(&0u64.to_le_bytes());
    init_data.extend_from_slice(&lamports.to_le_bytes());

    let mut vm = mollusk();
    let system = system_id();
    let (_, system_account) = mollusk_svm::program::keyed_account_for_system_program();
    let created = vm.process_instruction(
        &Instruction {
            program_id: program_id(),
            accounts: vec![
                AccountMeta::new(payer, true),
                AccountMeta::new(vault, false),
                AccountMeta::new_readonly(system, false),
            ],
            data: init_data,
        },
        &[
            (payer, empty_account(system, 10_000_000_000)),
            (vault, empty_account(system, 0)),
            (system, system_account.clone()),
        ],
    );
    assert_ok(&created);
    let mut state = expand_until(&vm, &vault, created.resulting_accounts.clone(), VAULT_LEN_MLDSA, ML_OFF_PREPARED_READY);
    let mut vault_account = state.iter().find(|(k, _)| k == &vault).unwrap().1.clone();
    assert_eq!(vault_account.data.len(), VAULT_LEN_MLDSA);

    // SPL transfer.
    let expiry = 150u64;
    let spl_action = {
        let mut a = vec![1u8];
        a.extend_from_slice(token_program.as_array());
        a.extend_from_slice(source_ta.as_array());
        a.extend_from_slice(dest_ta.as_array());
        a.extend_from_slice(&400u64.to_le_bytes());
        a
    };
    let spl_msg = message_v2(&vault_bytes, &CLUSTER_ID, 1, 0, expiry, &spl_action);
    let (_, spl_sig) = mldsa_sign(&owner_seed, &spl_msg);
    let source_account = mollusk_svm_programs_token::token::create_account_for_token_account(TokenAccount {
        mint,
        owner: vault,
        amount: 1_000,
        delegate: COption::None,
        state: AccountState::Initialized,
        is_native: COption::None,
        delegated_amount: 0,
        close_authority: COption::None,
    });
    let dest_token_account = mollusk_svm_programs_token::token::create_account_for_token_account(TokenAccount {
        mint,
        owner: dest,
        amount: 0,
        delegate: COption::None,
        state: AccountState::Initialized,
        is_native: COption::None,
        delegated_amount: 0,
        close_authority: COption::None,
    });
    let spl = vm.process_instruction(
        &mldsa_spend_ix(
            1,
            0,
            expiry,
            &spl_sig,
            &spl_action,
            vec![
                meta_vault(vault),
                AccountMeta::new(source_ta, false),
                AccountMeta::new(dest_ta, false),
                AccountMeta::new_readonly(token_program, false),
            ],
        ),
        &[
            (vault, vault_account.clone()),
            (source_ta, source_account),
            (dest_ta, dest_token_account),
            (token_program, mollusk_svm_programs_token::token::account()),
        ],
    );
    assert_ok(&spl);
    println!("pure ML-DSA-44 SPL move CU: {}", spl.compute_units_consumed);
    assert!(
        spl.compute_units_consumed <= 290_000,
        "pure SPL move must stay <= ~290k CU, got {}",
        spl.compute_units_consumed
    );
    assert_eq!(TokenAccount::unpack(&account(&spl, &source_ta).data).unwrap().amount, 600);
    assert_eq!(TokenAccount::unpack(&account(&spl, &dest_ta).data).unwrap().amount, 400);
    vault_account = account(&spl, &vault).clone();
    assert_eq!(nonce_of(&vault_account.data), 1);

    // Stage backup key, then set_recovery (delay 2).
    let stage_digest = stage_digest_mldsa(&vault_bytes, &owner_pk, &backup_pk);
    let mut stage_msg = [0u8; 64];
    let sn = bind_message(STAGE_DOMAIN, &stage_digest, &mut stage_msg);
    let (_, stage_sig) = mldsa_sign(&owner_seed, &stage_msg[..sn]);
    let mut stage_data = vec![5u8];
    stage_data.extend_from_slice(&backup_pk);
    stage_data.extend_from_slice(&stage_sig);
    let staged = vm.process_instruction(
        &Instruction { program_id: program_id(), accounts: vec![meta_vault(vault)], data: stage_data },
        &[(vault, vault_account.clone())],
    );
    assert_ok(&staged);
    vault_account = account(&staged, &vault).clone();

    let backup_hash = mldsa_pending_hash(&backup_pk);
    let set_action = {
        let mut a = vec![4u8];
        a.extend_from_slice(&2u64.to_le_bytes());
        a.extend_from_slice(&backup_hash);
        a
    };
    let set_msg = message_v2(&vault_bytes, &CLUSTER_ID, 1, 1, expiry, &set_action);
    let (_, set_sig) = mldsa_sign(&owner_seed, &set_msg);
    let set = vm.process_instruction(
        &mldsa_spend_ix(1, 1, expiry, &set_sig, &set_action, vec![meta_vault(vault)]),
        &[(vault, vault_account.clone())],
    );
    assert_ok(&set);
    vault_account = account(&set, &vault).clone();

    // Top up rent for FULL size before arming expand (apps must fund this).
    let need = rent(VAULT_LEN_MLDSA_FULL);
    if vault_account.lamports < need {
        vault_account.lamports = need + 2_000_000;
    }
    state = vec![(vault, vault_account.clone())];
    state = expand_until(&vm, &vault, state, VAULT_LEN_MLDSA_FULL, VAULT_LEN_MLDSA);
    vault_account = state.iter().find(|(k, _)| k == &vault).unwrap().1.clone();
    assert_eq!(vault_account.data.len(), VAULT_LEN_MLDSA_FULL);
    assert_eq!(vault_account.data[VAULT_LEN_MLDSA], 1, "backup prepared");

    // Start recovery with backup key (tag 2).
    let start_action = vec![6u8];
    let start_msg = message_v2(&vault_bytes, &CLUSTER_ID, 2, 2, expiry, &start_action);
    let (_, start_sig) = mldsa_sign(&backup_seed, &start_msg);
    let started = vm.process_instruction(
        &mldsa_spend_ix(2, 2, expiry, &start_sig, &start_action, vec![meta_vault(vault)]),
        &[(vault, vault_account.clone())],
    );
    assert_ok(&started);
    vault_account = account(&started, &vault).clone();

    // Finish after delay.
    vm.warp_to_slot(4);
    let finish_action = vec![7u8];
    let finish_msg = message_v2(&vault_bytes, &CLUSTER_ID, 3, 3, expiry, &finish_action);
    let (_, finish_sig) = mldsa_sign(&backup_seed, &finish_msg);
    let finished = vm.process_instruction(
        &mldsa_spend_ix(3, 3, expiry, &finish_sig, &finish_action, vec![meta_vault(vault)]),
        &[(vault, vault_account.clone())],
    );
    assert_ok(&finished);
    vault_account = account(&finished, &vault).clone();
    assert_eq!(
        vault_account.data.len(),
        VAULT_LEN_MLDSA,
        "finish_recovery must shrink back from FULL"
    );
    assert_eq!(&vault_account.data[84..84 + MLDSA_PK_LEN], backup_pk.as_slice());
    println!("pure ML-DSA finish_recovery CU: {}", finished.compute_units_consumed);

    // Post-recovery SOL move must stay within budget on the shrunk account.
    let after_action = {
        let mut a = vec![0u8];
        a.extend_from_slice(dest.as_array());
        a.extend_from_slice(&500u64.to_le_bytes());
        a
    };
    let after_msg = message_v2(&vault_bytes, &CLUSTER_ID, 1, 4, expiry, &after_action);
    let (_, after_sig) = mldsa_sign(&backup_seed, &after_msg);
    let after = vm.process_instruction(
        &mldsa_spend_ix(
            1,
            4,
            expiry,
            &after_sig,
            &after_action,
            vec![
                meta_vault(vault),
                AccountMeta::new(dest, false),
                AccountMeta::new_readonly(system, false),
                AccountMeta::new(payer, true),
            ],
        ),
        &[
            (vault, vault_account.clone()),
            (dest, empty_account(system, 1_000_000)),
            (system, system_account.clone()),
            (payer, empty_account(system, 1_000_000_000)),
        ],
    );
    assert_ok(&after);
    println!("pure ML-DSA SOL move after recovery CU: {}", after.compute_units_consumed);
    assert!(
        after.compute_units_consumed <= 289_000,
        "post-recovery SOL move must stay <= ~289k CU, got {}",
        after.compute_units_consumed
    );
}

#[test]
fn pure_mldsa_multisig_two_of_three() {
    let owner_seed = [31u8; 32];
    let m1_seed = [32u8; 32];
    let m2_seed = [33u8; 32];
    let (owner_pk, _) = mldsa_sign(&owner_seed, b"msig-owner");
    let (m1_pk, _) = mldsa_sign(&m1_seed, b"msig-m1");
    let (m2_pk, _) = mldsa_sign(&m2_seed, b"msig-m2");
    let id = mldsa_vault_id(&owner_pk);
    let (vault_bytes, _) = find_vault_pda(&ID_BYTES, &id).unwrap();
    let vault = Pubkey::new_from_array(vault_bytes);
    let payer = Pubkey::new_from_array([9u8; 32]);
    let dest = Pubkey::new_from_array([4u8; 32]);
    let lamports = rent(VAULT_LEN_MLDSA_FULL) + 5_000_000;
    let expiry = 200u64;

    let mut init_data = vec![7u8];
    init_data.extend_from_slice(&owner_pk);
    init_data.extend_from_slice(&0u64.to_le_bytes());
    init_data.extend_from_slice(&lamports.to_le_bytes());

    let mut vm = mollusk();
    let system = system_id();
    let (_, system_account) = mollusk_svm::program::keyed_account_for_system_program();
    let created = vm.process_instruction(
        &Instruction {
            program_id: program_id(),
            accounts: vec![
                AccountMeta::new(payer, true),
                AccountMeta::new(vault, false),
                AccountMeta::new_readonly(system, false),
            ],
            data: init_data,
        },
        &[
            (payer, empty_account(system, 20_000_000_000)),
            (vault, empty_account(system, 0)),
            (system, system_account.clone()),
        ],
    );
    assert_ok(&created);
    let state = expand_until(&vm, &vault, created.resulting_accounts.clone(), VAULT_LEN_MLDSA, ML_OFF_PREPARED_READY);
    let mut vault_account = state.iter().find(|(k, _)| k == &vault).unwrap().1.clone();
    let mut payer_account = state.iter().find(|(k, _)| k == &payer).unwrap().1.clone();

    let (msig_bytes, _) = find_msig_pda(&ID_BYTES, &vault_bytes).unwrap();
    let msig = Pubkey::new_from_array(msig_bytes);
    let hash1 = mldsa_pending_hash(&m1_pk);
    let hash2 = mldsa_pending_hash(&m2_pk);
    let enable_body = {
        let mut b = vec![2u8, 2u8];
        b.extend_from_slice(&hash1);
        b.extend_from_slice(&hash2);
        b
    };
    let enable_msg = mldsa_msig_message(&vault_bytes, TAG_ENABLE_MULTISIG, 0, 0, expiry, &enable_body);
    let (_, enable_sig) = mldsa_sign(&owner_seed, &enable_msg);
    let enabled = vm.process_instruction(
        &mldsa_msig_ix(
            TAG_ENABLE_MULTISIG,
            0,
            0,
            expiry,
            &enable_sig,
            &enable_body,
            vec![
                AccountMeta::new(vault, false),
                AccountMeta::new(msig, false),
                AccountMeta::new(payer, true),
                AccountMeta::new_readonly(system, false),
            ],
        ),
        &[
            (vault, vault_account.clone()),
            (msig, empty_account(system, 0)),
            (payer, payer_account.clone()),
            (system, system_account.clone()),
        ],
    );
    assert_ok(&enabled);
    println!("pure ML-DSA multisig enable CU: {}", enabled.compute_units_consumed);
    vault_account = account(&enabled, &vault).clone();
    payer_account = account(&enabled, &payer).clone();
    assert_eq!(vault_account.data[OFF_MODE], MODE_MULTISIG);
    let mut msig_account = account(&enabled, &msig).clone();

    // Direct spend refused while shared.
    let sol_action = {
        let mut a = vec![0u8];
        a.extend_from_slice(dest.as_array());
        a.extend_from_slice(&1_000u64.to_le_bytes());
        a
    };
    let direct_msg = message_v2(&vault_bytes, &CLUSTER_ID, 1, 1, expiry, &sol_action);
    let (_, direct_sig) = mldsa_sign(&owner_seed, &direct_msg);
    let direct = vm.process_instruction(
        &mldsa_spend_ix(
            1,
            1,
            expiry,
            &direct_sig,
            &sol_action,
            vec![
                meta_vault(vault),
                AccountMeta::new(dest, false),
                AccountMeta::new_readonly(system, false),
            ],
        ),
        &[
            (vault, vault_account.clone()),
            (dest, empty_account(system, 0)),
            (system, system_account.clone()),
        ],
    );
    assert_custom(&direct, E_MULTISIG);

    // Accept member 1: create compact mprep → expand → confirm.
    let (mprep1_bytes, _) = find_mprep_pda(&ID_BYTES, &vault_bytes, 1).unwrap();
    let mprep1 = Pubkey::new_from_array(mprep1_bytes);
    let accept1_msg = mldsa_msig_message(&vault_bytes, TAG_ACCEPT_INVITE, 1, 0, expiry, &m1_pk);
    let (_, a1_sig) = mldsa_sign(&m1_seed, &accept1_msg);
    let accept1_accounts = vec![
        AccountMeta::new(vault, false),
        AccountMeta::new(msig, false),
        AccountMeta::new(mprep1, false),
        AccountMeta::new(payer, true),
        AccountMeta::new_readonly(system, false),
    ];
    let parked1 = vm.process_instruction(
        &mldsa_msig_ix(TAG_ACCEPT_INVITE, 1, 0, expiry, &a1_sig, &m1_pk, accept1_accounts.clone()),
        &[
            (vault, vault_account.clone()),
            (msig, msig_account.clone()),
            (mprep1, empty_account(system, 0)),
            (payer, payer_account.clone()),
            (system, system_account.clone()),
        ],
    );
    assert_ok(&parked1);
    println!("pure ML-DSA accept park CU: {}", parked1.compute_units_consumed);
    payer_account = account(&parked1, &payer).clone();
    let mut mprep1_acc = account(&parked1, &mprep1).clone();
    let mprep_rent = rent(aether_vault::MPREP_LEN);
    if mprep1_acc.lamports < mprep_rent {
        mprep1_acc.lamports = mprep_rent;
    }
    let mut mprep1_state = vec![(mprep1, mprep1_acc)];
    mprep1_state = expand_until(&vm, &mprep1, mprep1_state, aether_vault::MPREP_LEN, 0);
    let mprep1_account = mprep1_state.iter().find(|(k, _)| k == &mprep1).unwrap().1.clone();
    assert_eq!(mprep1_account.data[0], 1);
    let accepted1 = vm.process_instruction(
        &mldsa_msig_ix(TAG_ACCEPT_INVITE, 1, 0, expiry, &a1_sig, &m1_pk, accept1_accounts),
        &[
            (vault, vault_account.clone()),
            (msig, msig_account.clone()),
            (mprep1, mprep1_account.clone()),
            (payer, payer_account.clone()),
            (system, system_account.clone()),
        ],
    );
    assert_ok(&accepted1);
    println!("pure ML-DSA accept confirm CU: {}", accepted1.compute_units_consumed);
    msig_account = account(&accepted1, &msig).clone();

    // Accept member 2.
    let (mprep2_bytes, _) = find_mprep_pda(&ID_BYTES, &vault_bytes, 2).unwrap();
    let mprep2 = Pubkey::new_from_array(mprep2_bytes);
    let accept2_msg = mldsa_msig_message(&vault_bytes, TAG_ACCEPT_INVITE, 2, 0, expiry, &m2_pk);
    let (_, a2_sig) = mldsa_sign(&m2_seed, &accept2_msg);
    let accept2_accounts = vec![
        AccountMeta::new(vault, false),
        AccountMeta::new(msig, false),
        AccountMeta::new(mprep2, false),
        AccountMeta::new(payer, true),
        AccountMeta::new_readonly(system, false),
    ];
    let parked2 = vm.process_instruction(
        &mldsa_msig_ix(TAG_ACCEPT_INVITE, 2, 0, expiry, &a2_sig, &m2_pk, accept2_accounts.clone()),
        &[
            (vault, vault_account.clone()),
            (msig, msig_account.clone()),
            (mprep2, empty_account(system, 0)),
            (payer, payer_account.clone()),
            (system, system_account.clone()),
        ],
    );
    assert_ok(&parked2);
    payer_account = account(&parked2, &payer).clone();
    let mut mprep2_acc = account(&parked2, &mprep2).clone();
    if mprep2_acc.lamports < mprep_rent {
        mprep2_acc.lamports = mprep_rent;
    }
    let mut mprep2_state = vec![(mprep2, mprep2_acc)];
    mprep2_state = expand_until(&vm, &mprep2, mprep2_state, aether_vault::MPREP_LEN, 0);
    let mprep2_account = mprep2_state.iter().find(|(k, _)| k == &mprep2).unwrap().1.clone();
    let accepted2 = vm.process_instruction(
        &mldsa_msig_ix(TAG_ACCEPT_INVITE, 2, 0, expiry, &a2_sig, &m2_pk, accept2_accounts),
        &[
            (vault, vault_account.clone()),
            (msig, msig_account.clone()),
            (mprep2, mprep2_account),
            (payer, payer_account.clone()),
            (system, system_account.clone()),
        ],
    );
    assert_ok(&accepted2);
    msig_account = account(&accepted2, &msig).clone();

    // Create proposal (owner) + approve (member 1) + execute.
    let (prop_bytes, _) = find_proposal_pda(&ID_BYTES, &vault_bytes, 1, 0).unwrap();
    let proposal = Pubkey::new_from_array(prop_bytes);
    let create_msg = {
        let action_hash = proposal_action_hash(1, &sol_action);
        let digest = msig_digest(&ID_BYTES, &CLUSTER_ID, &vault_bytes, TAG_CREATE_PROPOSAL, 0, 0, expiry, &action_hash);
        let mut out = [0u8; 64];
        let n = bind_message(MSIG_DOMAIN, &digest, &mut out);
        out[..n].to_vec()
    };
    let (_, create_sig) = mldsa_sign(&owner_seed, &create_msg);
    let created_prop = vm.process_instruction(
        &mldsa_msig_ix(
            TAG_CREATE_PROPOSAL,
            0,
            0,
            expiry,
            &create_sig,
            &sol_action,
            vec![
                AccountMeta::new(vault, false),
                AccountMeta::new(msig, false),
                AccountMeta::new(proposal, false),
                AccountMeta::new(payer, true),
                AccountMeta::new_readonly(system, false),
            ],
        ),
        &[
            (vault, vault_account.clone()),
            (msig, msig_account.clone()),
            (proposal, empty_account(system, 0)),
            (payer, payer_account.clone()),
            (system, system_account.clone()),
        ],
    );
    assert_ok(&created_prop);
    println!("pure ML-DSA create proposal CU: {}", created_prop.compute_units_consumed);
    msig_account = account(&created_prop, &msig).clone();
    payer_account = account(&created_prop, &payer).clone();
    let mut prop_account = account(&created_prop, &proposal).clone();

    let approve_msg = {
        let action_hash = proposal_action_hash(1, &sol_action);
        // approve signs the stored action hash from the proposal — same as create's action_hash
        let digest = msig_digest(&ID_BYTES, &CLUSTER_ID, &vault_bytes, TAG_APPROVE_PROPOSAL, 1, 0, expiry, &action_hash);
        let mut out = [0u8; 64];
        let n = bind_message(MSIG_DOMAIN, &digest, &mut out);
        out[..n].to_vec()
    };
    let (_, approve_sig) = mldsa_sign(&m1_seed, &approve_msg);
    let approved = vm.process_instruction(
        &mldsa_msig_ix(
            TAG_APPROVE_PROPOSAL,
            1,
            0,
            expiry,
            &approve_sig,
            &[],
            vec![
                AccountMeta::new(vault, false),
                AccountMeta::new_readonly(msig, false),
                AccountMeta::new(proposal, false),
                AccountMeta::new_readonly(mprep1, false),
            ],
        ),
        &[
            (vault, vault_account.clone()),
            (msig, msig_account.clone()),
            (proposal, prop_account.clone()),
            (mprep1, mprep1_account),
        ],
    );
    assert_ok(&approved);
    println!("pure ML-DSA approve CU: {}", approved.compute_units_consumed);
    prop_account = account(&approved, &proposal).clone();

    let executed = vm.process_instruction(
        &Instruction {
            program_id: program_id(),
            accounts: vec![
                AccountMeta::new(vault, false),
                AccountMeta::new(dest, false),
                AccountMeta::new_readonly(system, false),
                AccountMeta::new(msig, false),
                AccountMeta::new(proposal, false),
                AccountMeta::new(payer, false),
            ],
            data: {
                let mut d = vec![TAG_EXECUTE_PROPOSAL];
                d.extend_from_slice(&0u64.to_le_bytes());
                d
            },
        },
        &[
            (vault, vault_account.clone()),
            (dest, empty_account(system, 1_000_000)),
            (system, system_account.clone()),
            (msig, msig_account.clone()),
            (proposal, prop_account),
            (payer, payer_account.clone()),
        ],
    );
    assert_ok(&executed);
    println!("pure ML-DSA execute proposal CU: {}", executed.compute_units_consumed);
    assert_eq!(account(&executed, &dest).lamports, 1_001_000);
    let _ = payer_account;
}

const ML_OFF_MSIG_THRESHOLD: usize = 10;
const ML_OFF_MSIG_ACTIVE: usize = 11;
const ML_OFF_MSIG_INVITES: usize = 12;

fn ml_u64(data: &[u8], off: usize) -> u64 {
    u64::from_le_bytes(data[off..off + 8].try_into().unwrap())
}

fn ml_sol_action(dest: &Pubkey, lamports: u64) -> Vec<u8> {
    let mut a = vec![0u8];
    a.extend_from_slice(dest.as_array());
    a.extend_from_slice(&lamports.to_le_bytes());
    a
}

fn ml_prop_message(vault: &[u8; 32], tag: u8, signer: u8, id: u64, expiry: u64, generation: u64, action: &[u8]) -> Vec<u8> {
    let action_hash = proposal_action_hash(generation, action);
    let digest = msig_digest(&ID_BYTES, &CLUSTER_ID, vault, tag, signer, id, expiry, &action_hash);
    let mut out = [0u8; 64];
    let n = bind_message(MSIG_DOMAIN, &digest, &mut out);
    out[..n].to_vec()
}

struct PureMlShared {
    vm: Mollusk,
    vault: Pubkey,
    vault_bytes: [u8; 32],
    msig: Pubkey,
    payer: Pubkey,
    dest: Pubkey,
    system: Pubkey,
    system_account: Account,
    vault_account: Account,
    msig_account: Account,
    payer_account: Account,
    owner_seed: [u8; 32],
    expiry: u64,
}

impl PureMlShared {
    fn generation(&self) -> u64 {
        ml_u64(&self.msig_account.data, OFF_MSIG_GENERATION_ML)
    }

    fn create_and_expand(owner_seed: [u8; 32], payer_byte: u8, dest_byte: u8) -> Self {
        let (owner_pk, _) = mldsa_sign(&owner_seed, b"msig-owner");
        let id = mldsa_vault_id(&owner_pk);
        let (vault_bytes, _) = find_vault_pda(&ID_BYTES, &id).unwrap();
        let vault = Pubkey::new_from_array(vault_bytes);
        let payer = Pubkey::new_from_array([payer_byte; 32]);
        let dest = Pubkey::new_from_array([dest_byte; 32]);
        let lamports = rent(VAULT_LEN_MLDSA_FULL) + 5_000_000;
        let mut init_data = vec![7u8];
        init_data.extend_from_slice(&owner_pk);
        init_data.extend_from_slice(&0u64.to_le_bytes());
        init_data.extend_from_slice(&lamports.to_le_bytes());
        let vm = mollusk();
        let system = system_id();
        let (_, system_account) = mollusk_svm::program::keyed_account_for_system_program();
        let created = vm.process_instruction(
            &Instruction {
                program_id: program_id(),
                accounts: vec![
                    AccountMeta::new(payer, true),
                    AccountMeta::new(vault, false),
                    AccountMeta::new_readonly(system, false),
                ],
                data: init_data,
            },
            &[
                (payer, empty_account(system, 20_000_000_000)),
                (vault, empty_account(system, 0)),
                (system, system_account.clone()),
            ],
        );
        assert_ok(&created);
        let state = expand_until(&vm, &vault, created.resulting_accounts.clone(), VAULT_LEN_MLDSA, ML_OFF_PREPARED_READY);
        let vault_account = state.iter().find(|(k, _)| k == &vault).unwrap().1.clone();
        let payer_account = state.iter().find(|(k, _)| k == &payer).unwrap().1.clone();
        let (msig_bytes, _) = find_msig_pda(&ID_BYTES, &vault_bytes).unwrap();
        Self {
            vm,
            vault,
            vault_bytes,
            msig: Pubkey::new_from_array(msig_bytes),
            payer,
            dest,
            system,
            system_account,
            vault_account,
            msig_account: empty_account(system, 0),
            payer_account,
            owner_seed,
            expiry: 200,
        }
    }

    fn enable(&mut self, threshold: u8, invite_hashes: &[[u8; 32]]) {
        let mut enable_body = vec![threshold, invite_hashes.len() as u8];
        for hash in invite_hashes {
            enable_body.extend_from_slice(hash);
        }
        let enable_msg = mldsa_msig_message(&self.vault_bytes, TAG_ENABLE_MULTISIG, 0, 0, self.expiry, &enable_body);
        let (_, enable_sig) = mldsa_sign(&self.owner_seed, &enable_msg);
        let enabled = self.vm.process_instruction(
            &mldsa_msig_ix(
                TAG_ENABLE_MULTISIG,
                0,
                0,
                self.expiry,
                &enable_sig,
                &enable_body,
                vec![
                    AccountMeta::new(self.vault, false),
                    AccountMeta::new(self.msig, false),
                    AccountMeta::new(self.payer, true),
                    AccountMeta::new_readonly(self.system, false),
                ],
            ),
            &[
                (self.vault, self.vault_account.clone()),
                (self.msig, empty_account(self.system, 0)),
                (self.payer, self.payer_account.clone()),
                (self.system, self.system_account.clone()),
            ],
        );
        assert_ok(&enabled);
        self.vault_account = account(&enabled, &self.vault).clone();
        self.payer_account = account(&enabled, &self.payer).clone();
        self.msig_account = account(&enabled, &self.msig).clone();
        assert_eq!(self.vault_account.data[OFF_MODE], MODE_MULTISIG);
        assert_eq!(self.msig_account.data.len(), MSIG_LEN_ML);
    }

    fn accept_member(&mut self, index: u8, seed: &[u8; 32], pk: &[u8]) -> (Pubkey, Account) {
        let (mprep_bytes, _) = find_mprep_pda(&ID_BYTES, &self.vault_bytes, index).unwrap();
        let mprep = Pubkey::new_from_array(mprep_bytes);
        let accept_msg = mldsa_msig_message(&self.vault_bytes, TAG_ACCEPT_INVITE, index, 0, self.expiry, pk);
        let (_, sig) = mldsa_sign(seed, &accept_msg);
        let accounts = vec![
            AccountMeta::new(self.vault, false),
            AccountMeta::new(self.msig, false),
            AccountMeta::new(mprep, false),
            AccountMeta::new(self.payer, true),
            AccountMeta::new_readonly(self.system, false),
        ];
        let parked = self.vm.process_instruction(
            &mldsa_msig_ix(TAG_ACCEPT_INVITE, index, 0, self.expiry, &sig, pk, accounts.clone()),
            &[
                (self.vault, self.vault_account.clone()),
                (self.msig, self.msig_account.clone()),
                (mprep, empty_account(self.system, 0)),
                (self.payer, self.payer_account.clone()),
                (self.system, self.system_account.clone()),
            ],
        );
        assert_ok(&parked);
        self.payer_account = account(&parked, &self.payer).clone();
        let mut mprep_acc = account(&parked, &mprep).clone();
        let mprep_rent = rent(aether_vault::MPREP_LEN);
        if mprep_acc.lamports < mprep_rent {
            mprep_acc.lamports = mprep_rent;
        }
        let expanded = expand_until(&self.vm, &mprep, vec![(mprep, mprep_acc)], aether_vault::MPREP_LEN, 0);
        let mprep_account = expanded.iter().find(|(k, _)| k == &mprep).unwrap().1.clone();
        assert_eq!(mprep_account.data[0], 1);
        let accepted = self.vm.process_instruction(
            &mldsa_msig_ix(TAG_ACCEPT_INVITE, index, 0, self.expiry, &sig, pk, accounts),
            &[
                (self.vault, self.vault_account.clone()),
                (self.msig, self.msig_account.clone()),
                (mprep, mprep_account.clone()),
                (self.payer, self.payer_account.clone()),
                (self.system, self.system_account.clone()),
            ],
        );
        assert_ok(&accepted);
        self.msig_account = account(&accepted, &self.msig).clone();
        (mprep, mprep_account)
    }

    fn create_proposal(&mut self, signer: u8, seed: &[u8; 32], proposal_id: u64, action: &[u8], mprep: Option<(Pubkey, Account)>) -> (Pubkey, Account) {
        let generation = self.generation();
        let (prop_bytes, _) = find_proposal_pda(&ID_BYTES, &self.vault_bytes, generation, proposal_id).unwrap();
        let proposal = Pubkey::new_from_array(prop_bytes);
        let msg = ml_prop_message(&self.vault_bytes, TAG_CREATE_PROPOSAL, signer, proposal_id, self.expiry, generation, action);
        let (_, sig) = mldsa_sign(seed, &msg);
        let mut metas = vec![
            AccountMeta::new(self.vault, false),
            AccountMeta::new(self.msig, false),
            AccountMeta::new(proposal, false),
            AccountMeta::new(self.payer, true),
            AccountMeta::new_readonly(self.system, false),
        ];
        let mut accs = vec![
            (self.vault, self.vault_account.clone()),
            (self.msig, self.msig_account.clone()),
            (proposal, empty_account(self.system, 0)),
            (self.payer, self.payer_account.clone()),
            (self.system, self.system_account.clone()),
        ];
        if let Some((mprep_key, mprep_acc)) = mprep {
            metas.push(AccountMeta::new_readonly(mprep_key, false));
            accs.push((mprep_key, mprep_acc));
        }
        let created = self.vm.process_instruction(
            &mldsa_msig_ix(TAG_CREATE_PROPOSAL, signer, proposal_id, self.expiry, &sig, action, metas),
            &accs,
        );
        assert_ok(&created);
        self.msig_account = account(&created, &self.msig).clone();
        self.payer_account = account(&created, &self.payer).clone();
        (proposal, account(&created, &proposal).clone())
    }

    fn approve(&mut self, signer: u8, seed: &[u8; 32], proposal_id: u64, proposal: Pubkey, prop_account: &Account, action: &[u8], mprep: Option<(Pubkey, Account)>) -> Account {
        let generation = self.generation();
        let msg = ml_prop_message(&self.vault_bytes, TAG_APPROVE_PROPOSAL, signer, proposal_id, self.expiry, generation, action);
        let (_, sig) = mldsa_sign(seed, &msg);
        let mut metas = vec![
            AccountMeta::new(self.vault, false),
            AccountMeta::new_readonly(self.msig, false),
            AccountMeta::new(proposal, false),
        ];
        let mut accs = vec![
            (self.vault, self.vault_account.clone()),
            (self.msig, self.msig_account.clone()),
            (proposal, prop_account.clone()),
        ];
        if signer != 0 {
            let (mprep_key, mprep_acc) = mprep.expect("member approve needs mprep");
            metas.push(AccountMeta::new_readonly(mprep_key, false));
            accs.push((mprep_key, mprep_acc));
        }
        let approved = self.vm.process_instruction(
            &mldsa_msig_ix(TAG_APPROVE_PROPOSAL, signer, proposal_id, self.expiry, &sig, &[], metas),
            &accs,
        );
        assert_ok(&approved);
        account(&approved, &proposal).clone()
    }

    fn execute_spend(&mut self, proposal_id: u64, proposal: Pubkey, prop_account: Account) {
        let executed = self.vm.process_instruction(
            &Instruction {
                program_id: program_id(),
                accounts: vec![
                    AccountMeta::new(self.vault, false),
                    AccountMeta::new(self.dest, false),
                    AccountMeta::new_readonly(self.system, false),
                    AccountMeta::new(self.msig, false),
                    AccountMeta::new(proposal, false),
                    AccountMeta::new(self.payer, false),
                ],
                data: {
                    let mut d = vec![TAG_EXECUTE_PROPOSAL];
                    d.extend_from_slice(&proposal_id.to_le_bytes());
                    d
                },
            },
            &[
                (self.vault, self.vault_account.clone()),
                (self.dest, empty_account(self.system, 1_000_000)),
                (self.system, self.system_account.clone()),
                (self.msig, self.msig_account.clone()),
                (proposal, prop_account),
                (self.payer, self.payer_account.clone()),
            ],
        );
        assert_ok(&executed);
        self.vault_account = account(&executed, &self.vault).clone();
        self.msig_account = account(&executed, &self.msig).clone();
        self.payer_account = account(&executed, &self.payer).clone();
        assert_eq!(account(&executed, &self.dest).lamports, 1_001_000);
    }

    fn execute_config(&mut self, proposal_id: u64, proposal: Pubkey, prop_account: Account) {
        let executed = self.vm.process_instruction(
            &Instruction {
                program_id: program_id(),
                accounts: vec![
                    AccountMeta::new(self.vault, false),
                    AccountMeta::new(self.msig, false),
                    AccountMeta::new(proposal, false),
                    AccountMeta::new(self.payer, false),
                ],
                data: {
                    let mut d = vec![TAG_EXECUTE_PROPOSAL];
                    d.extend_from_slice(&proposal_id.to_le_bytes());
                    d
                },
            },
            &[
                (self.vault, self.vault_account.clone()),
                (self.msig, self.msig_account.clone()),
                (proposal, prop_account),
                (self.payer, self.payer_account.clone()),
            ],
        );
        assert_ok(&executed);
        self.vault_account = account(&executed, &self.vault).clone();
        self.msig_account = account(&executed, &self.msig).clone();
        self.payer_account = account(&executed, &self.payer).clone();
    }
}

#[test]
fn pure_mldsa_init_refuses_lamports_below_full_rent() {
    let payer = Pubkey::new_from_array([9u8; 32]);
    let seed = [41u8; 32];
    let (pk, _) = mldsa_sign(&seed, b"init-placeholder");
    let id = mldsa_vault_id(&pk);
    let (vault_bytes, _) = find_vault_pda(&ID_BYTES, &id).unwrap();
    let vault = Pubkey::new_from_array(vault_bytes);
    let vm = mollusk();
    let system = system_id();
    let (_, system_account) = mollusk_svm::program::keyed_account_for_system_program();

    let try_init = |lamports: u64| {
        let mut init_data = vec![7u8];
        init_data.extend_from_slice(&pk);
        init_data.extend_from_slice(&0u64.to_le_bytes());
        init_data.extend_from_slice(&lamports.to_le_bytes());
        vm.process_instruction(
            &Instruction {
                program_id: program_id(),
                accounts: vec![
                    AccountMeta::new(payer, true),
                    AccountMeta::new(vault, false),
                    AccountMeta::new_readonly(system, false),
                ],
                data: init_data,
            },
            &[
                (payer, empty_account(system, 10_000_000_000)),
                (vault, empty_account(system, 0)),
                (system, system_account.clone()),
            ],
        )
    };

    assert_custom(&try_init(rent(VAULT_LEN_MLDSA)), E_RENT);
    assert_custom(&try_init(rent(VAULT_LEN_MLDSA_FULL) - 1), E_RENT);
    assert_ok(&try_init(rent(VAULT_LEN_MLDSA_FULL)));
}

#[test]
fn pure_mldsa_owner_approves_member_proposal_two_of_two() {
    let owner_seed = [51u8; 32];
    let m1_seed = [52u8; 32];
    let (m1_pk, _) = mldsa_sign(&m1_seed, b"msig-m1");
    let mut s = PureMlShared::create_and_expand(owner_seed, 9, 4);
    s.enable(2, &[mldsa_pending_hash(&m1_pk)]);
    let (mprep1, mprep1_acc) = s.accept_member(1, &m1_seed, &m1_pk);
    let action = ml_sol_action(&s.dest, 1_000);
    let (proposal, prop) = s.create_proposal(1, &m1_seed, 0, &action, Some((mprep1, mprep1_acc)));
    let approved = s.approve(0, &owner_seed, 0, proposal, &prop, &action, None);
    s.execute_spend(0, proposal, approved);
}

#[test]
fn pure_mldsa_owner_approves_member_proposal_two_of_three() {
    let owner_seed = [61u8; 32];
    let m1_seed = [62u8; 32];
    let m2_seed = [63u8; 32];
    let (m1_pk, _) = mldsa_sign(&m1_seed, b"msig-m1");
    let (m2_pk, _) = mldsa_sign(&m2_seed, b"msig-m2");
    let mut s = PureMlShared::create_and_expand(owner_seed, 9, 4);
    s.enable(2, &[mldsa_pending_hash(&m1_pk), mldsa_pending_hash(&m2_pk)]);
    let (mprep1, mprep1_acc) = s.accept_member(1, &m1_seed, &m1_pk);
    let _ = s.accept_member(2, &m2_seed, &m2_pk);
    let action = ml_sol_action(&s.dest, 1_000);
    let (proposal, prop) = s.create_proposal(1, &m1_seed, 0, &action, Some((mprep1, mprep1_acc)));
    let approved = s.approve(0, &owner_seed, 0, proposal, &prop, &action, None);
    s.execute_spend(0, proposal, approved);
}

#[test]
fn pure_mldsa_set_threshold_on_shared_vault() {
    let owner_seed = [71u8; 32];
    let m1_seed = [72u8; 32];
    let m2_seed = [73u8; 32];
    let (m1_pk, _) = mldsa_sign(&m1_seed, b"msig-m1");
    let (m2_pk, _) = mldsa_sign(&m2_seed, b"msig-m2");
    let mut s = PureMlShared::create_and_expand(owner_seed, 9, 4);
    s.enable(2, &[mldsa_pending_hash(&m1_pk), mldsa_pending_hash(&m2_pk)]);
    let (mprep1, mprep1_acc) = s.accept_member(1, &m1_seed, &m1_pk);
    let _ = s.accept_member(2, &m2_seed, &m2_pk);
    assert_eq!(s.msig_account.data[ML_OFF_MSIG_THRESHOLD], 2);
    let action = vec![ACTION_SET_THRESHOLD, 3];
    let (proposal, prop) = s.create_proposal(0, &owner_seed, 0, &action, None);
    let approved = s.approve(1, &m1_seed, 0, proposal, &prop, &action, Some((mprep1, mprep1_acc.clone())));
    s.execute_config(0, proposal, approved);
    assert_eq!(s.msig_account.data[ML_OFF_MSIG_THRESHOLD], 3);

    let spend = ml_sol_action(&s.dest, 1_000);
    let (spend_prop, spend_acc) = s.create_proposal(0, &owner_seed, 1, &spend, None);
    let one = s.approve(1, &m1_seed, 1, spend_prop, &spend_acc, &spend, Some((mprep1, mprep1_acc.clone())));
    let under = s.vm.process_instruction(
        &Instruction {
            program_id: program_id(),
            accounts: vec![
                AccountMeta::new(s.vault, false),
                AccountMeta::new(s.dest, false),
                AccountMeta::new_readonly(s.system, false),
                AccountMeta::new(s.msig, false),
                AccountMeta::new(spend_prop, false),
                AccountMeta::new(s.payer, false),
            ],
            data: {
                let mut d = vec![TAG_EXECUTE_PROPOSAL];
                d.extend_from_slice(&1u64.to_le_bytes());
                d
            },
        },
        &[
            (s.vault, s.vault_account.clone()),
            (s.dest, empty_account(s.system, 1_000_000)),
            (s.system, s.system_account.clone()),
            (s.msig, s.msig_account.clone()),
            (spend_prop, one),
            (s.payer, s.payer_account.clone()),
        ],
    );
    assert_custom(&under, E_THRESHOLD);
}

#[test]
fn pure_mldsa_set_invite_and_accept_new_member() {
    let owner_seed = [81u8; 32];
    let m1_seed = [82u8; 32];
    let (m1_pk, _) = mldsa_sign(&m1_seed, b"msig-m1");
    let mut s = PureMlShared::create_and_expand(owner_seed, 9, 4);
    s.enable(1, &[]);
    assert_eq!(s.msig_account.data[ML_OFF_MSIG_ACTIVE], 1);
    assert_eq!(s.msig_account.data[ML_OFF_MSIG_INVITES], 0);
    let hash = mldsa_pending_hash(&m1_pk);
    let mut action = vec![ACTION_SET_INVITE];
    action.extend_from_slice(&hash);
    let (proposal, prop) = s.create_proposal(0, &owner_seed, 0, &action, None);
    s.execute_config(0, proposal, prop);
    assert_eq!(s.msig_account.data[ML_OFF_MSIG_INVITES], 1);
    let slot1 = 88 + SLOT_LEN_ML;
    assert_eq!(s.msig_account.data[slot1], SLOT_INVITED);
    assert_eq!(&s.msig_account.data[slot1 + 8..slot1 + 40], &hash);
    let _ = s.accept_member(1, &m1_seed, &m1_pk);
    assert_eq!(s.msig_account.data[ML_OFF_MSIG_ACTIVE], 2);
    assert_eq!(s.msig_account.data[ML_OFF_MSIG_INVITES], 0);
    assert_eq!(s.msig_account.data[slot1], SLOT_ACTIVE);
}

#[test]
fn pure_mldsa_remove_signer_bumps_epoch_and_stales_proposal() {
    let owner_seed = [91u8; 32];
    let m1_seed = [92u8; 32];
    let m2_seed = [93u8; 32];
    let (m1_pk, _) = mldsa_sign(&m1_seed, b"msig-m1");
    let (m2_pk, _) = mldsa_sign(&m2_seed, b"msig-m2");
    let mut s = PureMlShared::create_and_expand(owner_seed, 9, 4);
    s.enable(2, &[mldsa_pending_hash(&m1_pk), mldsa_pending_hash(&m2_pk)]);
    let (mprep1, mprep1_acc) = s.accept_member(1, &m1_seed, &m1_pk);
    let _ = s.accept_member(2, &m2_seed, &m2_pk);
    assert_eq!(ml_u64(&s.msig_account.data, OFF_MSIG_EPOCH_ML), 0);

    let spend = ml_sol_action(&s.dest, 1_000);
    let (spend_prop, spend_acc) = s.create_proposal(1, &m1_seed, 0, &spend, Some((mprep1, mprep1_acc.clone())));

    let mut remove = vec![ACTION_REMOVE_SIGNER];
    remove.extend_from_slice(&mldsa_pending_hash(&m2_pk));
    let (rm_prop, rm_acc) = s.create_proposal(0, &owner_seed, 1, &remove, None);
    let rm_approved = s.approve(1, &m1_seed, 1, rm_prop, &rm_acc, &remove, Some((mprep1, mprep1_acc)));
    s.execute_config(1, rm_prop, rm_approved);
    assert_eq!(s.msig_account.data[ML_OFF_MSIG_ACTIVE], 2);
    assert_eq!(ml_u64(&s.msig_account.data, OFF_MSIG_EPOCH_ML), 1);

    let stale_exec = s.vm.process_instruction(
        &Instruction {
            program_id: program_id(),
            accounts: vec![
                AccountMeta::new(s.vault, false),
                AccountMeta::new(s.dest, false),
                AccountMeta::new_readonly(s.system, false),
                AccountMeta::new(s.msig, false),
                AccountMeta::new(spend_prop, false),
                AccountMeta::new(s.payer, false),
            ],
            data: {
                let mut d = vec![TAG_EXECUTE_PROPOSAL];
                d.extend_from_slice(&0u64.to_le_bytes());
                d
            },
        },
        &[
            (s.vault, s.vault_account.clone()),
            (s.dest, empty_account(s.system, 1_000_000)),
            (s.system, s.system_account.clone()),
            (s.msig, s.msig_account.clone()),
            (spend_prop, spend_acc.clone()),
            (s.payer, s.payer_account.clone()),
        ],
    );
    assert_custom(&stale_exec, E_PROPOSAL);

    let cancelled = s.vm.process_instruction(
        &Instruction {
            program_id: program_id(),
            accounts: vec![
                AccountMeta::new(s.vault, false),
                AccountMeta::new(s.msig, false),
                AccountMeta::new(spend_prop, false),
                AccountMeta::new(s.payer, false),
            ],
            data: {
                let mut d = vec![TAG_CANCEL_PROPOSAL];
                d.extend_from_slice(&0u64.to_le_bytes());
                d
            },
        },
        &[
            (s.vault, s.vault_account.clone()),
            (s.msig, s.msig_account.clone()),
            (spend_prop, spend_acc),
            (s.payer, s.payer_account.clone()),
        ],
    );
    assert_ok(&cancelled);
    assert_eq!(account(&cancelled, &spend_prop).lamports, 0);
}

#[test]
fn pure_mldsa_owner_cancels_member_proposal() {
    let owner_seed = [101u8; 32];
    let m1_seed = [102u8; 32];
    let (m1_pk, _) = mldsa_sign(&m1_seed, b"msig-m1");
    let mut s = PureMlShared::create_and_expand(owner_seed, 9, 4);
    s.enable(2, &[mldsa_pending_hash(&m1_pk)]);
    let (mprep1, mprep1_acc) = s.accept_member(1, &m1_seed, &m1_pk);
    let action = ml_sol_action(&s.dest, 1_000);
    let (proposal, prop) = s.create_proposal(1, &m1_seed, 0, &action, Some((mprep1, mprep1_acc)));
    let generation = s.generation();
    let msg = ml_prop_message(&s.vault_bytes, TAG_CANCEL_PROPOSAL, 0, 0, s.expiry, generation, &action);
    let (_, sig) = mldsa_sign(&owner_seed, &msg);
    let cancelled = s.vm.process_instruction(
        &mldsa_msig_ix(
            TAG_CANCEL_PROPOSAL,
            0,
            0,
            s.expiry,
            &sig,
            &[],
            vec![
                AccountMeta::new(s.vault, false),
                AccountMeta::new(s.msig, false),
                AccountMeta::new(proposal, false),
                AccountMeta::new(s.payer, false),
            ],
        ),
        &[
            (s.vault, s.vault_account.clone()),
            (s.msig, s.msig_account.clone()),
            (proposal, prop),
            (s.payer, s.payer_account.clone()),
        ],
    );
    assert_ok(&cancelled);
    assert_eq!(account(&cancelled, &proposal).lamports, 0);
}
