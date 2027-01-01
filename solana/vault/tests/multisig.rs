//! Mollusk tests for vault multisig. Falcon signatures via scripts/sign-falcon.mts.
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Command;

use aether_vault::{
    bind_message, find_msig_pda, find_proposal_pda, find_vault_pda, init_digest, msig_digest, pending_hash,
    CLUSTER_ID, E_APPROVED, E_ED25519, E_EXPIRED, E_MULTISIG, E_PROPOSAL, E_SIGNER, E_THRESHOLD,
    ID_BYTES, INIT_DOMAIN, MAX_EXPIRY_SLOTS, MODE_MULTISIG, MSIG_DOMAIN, MSIG_HEADER, MSIG_LEN,
    OFF_MODE, OFF_RENT_PAYER, PROP_LEN, VAULT_LEN,
};
use ed25519_dalek::{Signer, SigningKey};
use mollusk_svm::result::{InstructionResult, ProgramResult};
use mollusk_svm::Mollusk;
use solana_account::Account;
use solana_instruction::{AccountMeta, Instruction};
use solana_program_error::ProgramError;
use solana_pubkey::Pubkey;
use solana_nostd_sha256::hashv;

const RENT_PER_BYTE: u64 = 6960;
const OFF_NONCE: usize = 12;
const FALCON_WIRE_LEN: usize = 897;
const OFF_PROP_STATUS: usize = 10;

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
    let bundle = std::env::temp_dir().join("aether-sign-falcon-msig.mjs");
    let req_path = std::env::temp_dir().join("aether-sign-req-msig.txt");
    std::fs::write(&req_path, &req).unwrap();
    let status = Command::new(root.join("node_modules/.bin/esbuild"))
        .arg(&script)
        .args(["--bundle", "--platform=node", "--format=esm"])
        .arg(format!("--outfile={}", bundle.display()))
        .status()
        .expect("esbuild");
    assert!(status.success(), "esbuild failed");
    let output = Command::new("node").arg(&bundle).arg(&req_path).output().expect("node");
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

fn sig_of(falcon: &Falcon, id: &str) -> [u8; 666] {
    falcon.sigs[id].as_slice().try_into().unwrap()
}

fn msig_message(
    vault: &[u8; 32],
    tag: u8,
    signer_index: u8,
    id: u64,
    expiry: u64,
    body: &[u8],
) -> Vec<u8> {
    let body_hash = hashv(&[body]);
    msig_message_hash(vault, tag, signer_index, id, expiry, &body_hash)
}

fn msig_message_hash(
    vault: &[u8; 32],
    tag: u8,
    signer_index: u8,
    id: u64,
    expiry: u64,
    body_hash: &[u8; 32],
) -> Vec<u8> {
    let digest = msig_digest(&ID_BYTES, &CLUSTER_ID, vault, tag, signer_index, id, expiry, body_hash);
    let mut out = [0u8; 64];
    let n = bind_message(MSIG_DOMAIN, &digest, &mut out);
    out[..n].to_vec()
}

fn msig_ix(
    tag: u8,
    signer_index: u8,
    id: u64,
    expiry: u64,
    ed_sig: [u8; 64],
    falcon_sig: [u8; 666],
    body: &[u8],
    accounts: Vec<AccountMeta>,
) -> Instruction {
    let mut data = Vec::with_capacity(MSIG_HEADER + body.len());
    data.push(tag);
    data.push(signer_index);
    data.extend_from_slice(&id.to_le_bytes());
    data.extend_from_slice(&expiry.to_le_bytes());
    data.extend_from_slice(&ed_sig);
    data.extend_from_slice(&falcon_sig);
    data.extend_from_slice(body);
    Instruction { program_id: program_id(), accounts, data }
}

fn empty_account(owner: Pubkey, lamports: u64) -> Account {
    Account { lamports, data: vec![], owner, executable: false, rent_epoch: 0 }
}

fn mollusk() -> Mollusk {
    std::env::set_var("SBF_OUT_DIR", concat!(env!("CARGO_MANIFEST_DIR"), "/../target/deploy"));
    let mut vm = Mollusk::new(&program_id(), "aether_vault");
    vm.set_compute_unit_limit(1_400_000);
    vm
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

fn init_vault(vm: &Mollusk, payer: &Pubkey, owner_seed: &[u8; 32], falcon_wire: &[u8], lamports: u64) -> (Pubkey, Account, Account) {
    let owner_pk = ed_pub(owner_seed);
    let (vault_bytes, _) = find_vault_pda(&ID_BYTES, &owner_pk).unwrap();
    let vault = Pubkey::new_from_array(vault_bytes);
    let system = system_id();
    let (system_key, system_account) = mollusk_svm::program::keyed_account_for_system_program();
    assert_eq!(system_key, system);

    let init_digest = init_digest(&ID_BYTES, &owner_pk, falcon_wire, 2, lamports);
    let mut init_msg = [0u8; 64];
    let n = bind_message(INIT_DOMAIN, &init_digest, &mut init_msg);
    let init_sig = ed_sign(owner_seed, &init_msg[..n]);
    let mut init_data = Vec::new();
    init_data.push(0);
    init_data.extend_from_slice(&owner_pk);
    init_data.extend_from_slice(falcon_wire);
    init_data.extend_from_slice(&2u64.to_le_bytes());
    init_data.extend_from_slice(&lamports.to_le_bytes());
    init_data.extend_from_slice(&init_sig);

    let init_accounts = vec![
        AccountMeta::new(*payer, true),
        AccountMeta::new(vault, false),
        AccountMeta::new_readonly(system, false),
    ];
    let base = vec![
        (*payer, empty_account(system, 10_000_000_000)),
        (vault, empty_account(system, 0)),
        (system, system_account.clone()),
    ];
    let created = vm.process_instruction(
        &Instruction { program_id: program_id(), accounts: init_accounts, data: init_data },
        &base,
    );
    assert_ok(&created);
    (vault, account(&created, &vault).clone(), account(&created, payer).clone())
}

#[test]
fn multisig_two_of_three_happy_path_and_guards() {
    let owner_ed = [1u8; 32];
    let member1_ed = [2u8; 32];
    let member2_ed = [3u8; 32];
    let owner_pk = ed_pub(&owner_ed);
    let member1_pk = ed_pub(&member1_ed);
    let member2_pk = ed_pub(&member2_ed);
    let payer = Pubkey::new_from_array([9u8; 32]);
    let dest = Pubkey::new_from_array([4u8; 32]);
    let lamports = rent(VAULT_LEN) + 5_000_000;
    let expiry = 200u64;

    let falcon0: [u8; FALCON_WIRE_LEN] = falcon_sign(&[]).pubs[&0].as_slice().try_into().unwrap();

    let mut vm = mollusk();
    let system = system_id();
    let (_, system_account) = mollusk_svm::program::keyed_account_for_system_program();

    let (vault, mut vault_account, mut payer_account) = init_vault(&vm, &payer, &owner_ed, &falcon0, lamports);
    let vault_bytes: [u8; 32] = *vault.as_array();

    let (msig_bytes, _) = find_msig_pda(&ID_BYTES, &vault_bytes).unwrap();
    let msig = Pubkey::new_from_array(msig_bytes);

    let wire1 = {
        let f = falcon_sign(&[]);
        f.pubs[&1].clone()
    };
    let wire2 = {
        let f = falcon_sign(&[]);
        f.pubs[&2].clone()
    };
    let hash1 = pending_hash(&member1_pk, &wire1);
    let hash2 = pending_hash(&member2_pk, &wire2);

    let enable_body = {
        let mut b = vec![2u8, 2u8];
        b.extend_from_slice(&member1_pk);
        b.extend_from_slice(&hash1);
        b.extend_from_slice(&member2_pk);
        b.extend_from_slice(&hash2);
        b
    };
    let enable_msg = msig_message(&vault_bytes, 8, 0, 0, expiry, &enable_body);
    let enable_sigs = falcon_sign(&[("enable", 0, &enable_msg)]);
    let enable_ix = msig_ix(
        8,
        0,
        0,
        expiry,
        ed_sign(&owner_ed, &enable_msg),
        sig_of(&enable_sigs, "enable"),
        &enable_body,
        vec![
            AccountMeta::new(vault, false),
            AccountMeta::new(msig, false),
            AccountMeta::new(payer, true),
            AccountMeta::new_readonly(system, false),
        ],
    );
    let enabled = vm.process_instruction(
        &enable_ix,
        &[
            (vault, vault_account.clone()),
            (msig, empty_account(system, 0)),
            (payer, payer_account.clone()),
            (system, system_account.clone()),
        ],
    );
    assert_ok(&enabled);
    println!("CU multisig enable {}", enabled.compute_units_consumed);
    vault_account = account(&enabled, &vault).clone();
    payer_account = account(&enabled, &payer).clone();
    assert_eq!(vault_account.data[OFF_MODE], MODE_MULTISIG);
    assert_eq!(nonce_of(&vault_account.data), 1);

    let direct = vm.process_instruction(
        &{
            let mut data = vec![1u8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
            data.extend_from_slice(&[0u8; 64 + 666]);
            data.push(0);
            data.extend_from_slice(dest.as_array());
            data.extend_from_slice(&1_000u64.to_le_bytes());
            Instruction {
                program_id: program_id(),
                accounts: vec![
                    AccountMeta::new(vault, false),
                    AccountMeta::new(dest, false),
                    AccountMeta::new_readonly(system, false),
                ],
                data,
            }
        },
        &[
            (vault, vault_account.clone()),
            (dest, empty_account(system, 0)),
            (system, system_account.clone()),
        ],
    );
    assert_custom(&direct, E_MULTISIG);

    let accept1_body = wire1.clone();
    let accept1_msg = msig_message(&vault_bytes, 9, 1, 0, expiry, &accept1_body);
    let accept1_sigs = falcon_sign(&[("a1", 1, &accept1_msg)]);
    let accept1_ix = msig_ix(
        9,
        1,
        0,
        expiry,
        ed_sign(&member1_ed, &accept1_msg),
        sig_of(&accept1_sigs, "a1"),
        &accept1_body,
        vec![AccountMeta::new(vault, false), AccountMeta::new(msig, false)],
    );
    let msig_account = account(&enabled, &msig).clone();
    let accepted1 = vm.process_instruction(
        &accept1_ix,
        &[(vault, vault_account.clone()), (msig, msig_account.clone())],
    );
    assert_ok(&accepted1);
    let msig_after1 = account(&accepted1, &msig).clone();

    let accept2_body = wire2.clone();
    let accept2_msg = msig_message(&vault_bytes, 9, 2, 0, expiry, &accept2_body);
    let accept2_sigs = falcon_sign(&[("a2", 2, &accept2_msg)]);
    let accept2_ix = msig_ix(
        9,
        2,
        0,
        expiry,
        ed_sign(&member2_ed, &accept2_msg),
        sig_of(&accept2_sigs, "a2"),
        &accept2_body,
        vec![AccountMeta::new(vault, false), AccountMeta::new(msig, false)],
    );
    let accepted2 = vm.process_instruction(
        &accept2_ix,
        &[(vault, vault_account.clone()), (msig, msig_after1)],
    );
    assert_ok(&accepted2);
    let msig_live = account(&accepted2, &msig).clone();

    let sol_action = {
        let mut a = vec![0u8];
        a.extend_from_slice(dest.as_array());
        a.extend_from_slice(&2_000u64.to_le_bytes());
        a
    };
    let (prop_bytes, _) = find_proposal_pda(&ID_BYTES, &vault_bytes, 0).unwrap();
    let proposal = Pubkey::new_from_array(prop_bytes);

    let create_msg = msig_message(&vault_bytes, 10, 0, 0, expiry, &sol_action);
    let create_sigs = falcon_sign(&[("create", 0, &create_msg)]);
    let create_ix = msig_ix(
        10,
        0,
        0,
        expiry,
        ed_sign(&owner_ed, &create_msg),
        sig_of(&create_sigs, "create"),
        &sol_action,
        vec![
            AccountMeta::new(vault, false),
            AccountMeta::new(msig, false),
            AccountMeta::new(proposal, false),
            AccountMeta::new(payer, true),
            AccountMeta::new_readonly(system, false),
        ],
    );
    let created_prop = vm.process_instruction(
        &create_ix,
        &[
            (vault, vault_account.clone()),
            (msig, msig_live.clone()),
            (proposal, empty_account(system, 0)),
            (payer, payer_account.clone()),
            (system, system_account.clone()),
        ],
    );
    assert_ok(&created_prop);
    println!("CU create proposal {}", created_prop.compute_units_consumed);
  vault_account = account(&created_prop, &vault).clone();
    payer_account = account(&created_prop, &payer).clone();
    let proposal_account = account(&created_prop, &proposal).clone();

    let action_hash = hashv(&[sol_action.as_slice()]);
    let approve_msg = msig_message_hash(&vault_bytes, 11, 1, 0, expiry, &action_hash);
    let approve_sigs = falcon_sign(&[("approve", 1, &approve_msg)]);
    let approve_ix = msig_ix(
        11,
        1,
        0,
        expiry,
        ed_sign(&member1_ed, &approve_msg),
        sig_of(&approve_sigs, "approve"),
        &[],
        vec![
            AccountMeta::new(vault, false),
            AccountMeta::new(msig, false),
            AccountMeta::new(proposal, false),
        ],
    );
    let approved = vm.process_instruction(
        &approve_ix,
        &[
            (vault, vault_account.clone()),
            (msig, account(&created_prop, &msig).clone()),
            (proposal, proposal_account.clone()),
        ],
    );
    assert_ok(&approved);
    println!("CU approve proposal {}", approved.compute_units_consumed);

    let dup = vm.process_instruction(
        &approve_ix,
        &[
            (vault, vault_account.clone()),
            (msig, account(&approved, &msig).clone()),
            (proposal, account(&approved, &proposal).clone()),
        ],
    );
    assert_custom(&dup, E_APPROVED);

    let wrong_msg = msig_message(&vault_bytes, 11, 2, 0, expiry, &[]);
    let wrong_ix = msig_ix(
        11,
        2,
        0,
        expiry,
        ed_sign(&member1_ed, &wrong_msg),
        sig_of(&approve_sigs, "approve"),
        &[],
        vec![
            AccountMeta::new(vault, false),
            AccountMeta::new(msig, false),
            AccountMeta::new(proposal, false),
        ],
    );
    let wrong = vm.process_instruction(
        &wrong_ix,
        &[
            (vault, vault_account.clone()),
            (msig, account(&approved, &msig).clone()),
            (proposal, account(&approved, &proposal).clone()),
        ],
    );
    assert_custom(&wrong, E_ED25519);

    let vault_before = account(&approved, &vault).lamports;
    let execute_ix = Instruction {
        program_id: program_id(),
        accounts: vec![
            AccountMeta::new(vault, false),
            AccountMeta::new(dest, false),
            AccountMeta::new_readonly(system, false),
            AccountMeta::new(msig, false),
            AccountMeta::new(proposal, false),
        ],
        data: {
            let mut d = vec![12u8];
            d.extend_from_slice(&0u64.to_le_bytes());
            d
        },
    };
    let executed = vm.process_instruction(
        &execute_ix,
        &[
            (vault, vault_account.clone()),
            (dest, empty_account(system, 1_000)),
            (system, system_account.clone()),
            (msig, account(&approved, &msig).clone()),
            (proposal, account(&approved, &proposal).clone()),
        ],
    );
    assert_ok(&executed);
    println!("CU execute proposal {}", executed.compute_units_consumed);
    assert_eq!(account(&executed, &vault).lamports, vault_before - 2_000);
    assert_eq!(account(&executed, &dest).lamports, 3_000);
    assert_eq!(account(&executed, &proposal).data[OFF_PROP_STATUS], 1);

    let replay = vm.process_instruction(
        &execute_ix,
        &[
            (vault, account(&executed, &vault).clone()),
            (dest, account(&executed, &dest).clone()),
            (system, system_account.clone()),
            (msig, account(&executed, &msig).clone()),
            (proposal, account(&executed, &proposal).clone()),
        ],
    );
    assert_custom(&replay, E_PROPOSAL);
    assert_eq!(account(&created_prop, &proposal).data[11], 2, "proposal snapshots the threshold at creation");

    vault_account = account(&executed, &vault).clone();

    // Cancel and expiry on a fresh proposal.
    let (prop3_bytes, _) = find_proposal_pda(&ID_BYTES, &vault_bytes, 1).unwrap();
    let proposal3 = Pubkey::new_from_array(prop3_bytes);
    let small = {
        let mut a = vec![0u8];
        a.extend_from_slice(dest.as_array());
        a.extend_from_slice(&500u64.to_le_bytes());
        a
    };
    let short_expiry = 5u64;
    let create3_msg = msig_message(&vault_bytes, 10, 0, 1, short_expiry, &small);
    let create3_sigs = falcon_sign(&[("c3", 0, &create3_msg)]);
    let p3 = vm.process_instruction(
        &msig_ix(
            10,
            0,
            1,
            short_expiry,
            ed_sign(&owner_ed, &create3_msg),
            sig_of(&create3_sigs, "c3"),
            &small,
            vec![
                AccountMeta::new(vault, false),
                AccountMeta::new(msig, false),
                AccountMeta::new(proposal3, false),
                AccountMeta::new(payer, true),
                AccountMeta::new_readonly(system, false),
            ],
        ),
        &[
            (vault, vault_account.clone()),
            (msig, account(&executed, &msig).clone()),
            (proposal3, empty_account(system, 0)),
            (payer, payer_account),
            (system, system_account.clone()),
        ],
    );
    assert_ok(&p3);
    vm.warp_to_slot(short_expiry + 1);
    let exec_exp = Instruction {
        program_id: program_id(),
        accounts: vec![
            AccountMeta::new(vault, false),
            AccountMeta::new(dest, false),
            AccountMeta::new_readonly(system, false),
            AccountMeta::new(msig, false),
            AccountMeta::new(proposal3, false),
        ],
        data: { let mut d = vec![12u8]; d.extend_from_slice(&1u64.to_le_bytes()); d },
    };
    let expired_exec = vm.process_instruction(
        &exec_exp,
        &[
            (vault, account(&p3, &vault).clone()),
            (dest, account(&executed, &dest).clone()),
            (system, system_account.clone()),
            (msig, account(&p3, &msig).clone()),
            (proposal3, account(&p3, &proposal3).clone()),
        ],
    );
    assert_custom(&expired_exec, E_EXPIRED);
    let cancel_any = Instruction {
        program_id: program_id(),
        accounts: vec![
            AccountMeta::new(vault, false),
            AccountMeta::new(msig, false),
            AccountMeta::new(proposal3, false),
        ],
        data: { let mut d = vec![13u8]; d.extend_from_slice(&1u64.to_le_bytes()); d },
    };
    let cancelled = vm.process_instruction(
        &cancel_any,
        &[
            (vault, account(&expired_exec, &vault).clone()),
            (msig, account(&expired_exec, &msig).clone()),
            (proposal3, account(&expired_exec, &proposal3).clone()),
        ],
    );
    assert_ok(&cancelled);
    assert_eq!(account(&cancelled, &proposal3).data[OFF_PROP_STATUS], 2);

    let _ = (&owner_pk, member1_pk, member2_pk, rent(MSIG_LEN), rent(PROP_LEN), MAX_EXPIRY_SLOTS, OFF_RENT_PAYER, FALCON_WIRE_LEN, E_SIGNER, E_THRESHOLD);
}