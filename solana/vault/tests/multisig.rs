//! Mollusk tests for vault multisig. Falcon signatures via scripts/sign-falcon.mts.
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use aether_vault::{
    bind_message, find_msig_pda, find_proposal_pda, find_vault_pda, msig_digest, pending_hash,
    proposal_action_hash, spend_digest_v2, stage_digest, ACTION_REMOVE_SIGNER, ACTION_SET_BACKUP, ACTION_SET_INVITE,
    ACTION_SET_THRESHOLD, CLUSTER_ID,
    E_APPROVED, E_ED25519, E_EXPIRED, E_MULTISIG, E_PROPOSAL, E_RECOVERY, E_SCHEME, E_SIGNER, E_THRESHOLD,
    ID_BYTES, MAX_EXPIRY_SLOTS, MODE_MULTISIG, MSIG_DOMAIN, MSIG_HEADER, MSIG_LEN,
    OFF_MODE, OFF_MSIG_EPOCH, OFF_MSIG_GENERATION, OFF_RENT_PAYER, PROP_LEN, SIGN_DOMAIN_V2, STAGE_DOMAIN, TAG_ACCEPT_INVITE,
    TAG_APPROVE_PROPOSAL, TAG_CANCEL_PROPOSAL, TAG_CREATE_PROPOSAL, TAG_ENABLE_MULTISIG,
    TAG_EXECUTE_PROPOSAL, VAULT_LEN,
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
const OFF_SCHEME: usize = 9;
const OFF_NONCE: usize = 12;
const OFF_ED: usize = 52;
const FALCON_WIRE_LEN: usize = 897;
const OFF_PROP_STATUS: usize = 10;
const OFF_READY: usize = 1116;
/// Mollusk's default slot. A vault enabled there has this generation.
const FIRST_SLOT: u64 = 1;
const OFF_BACKUP_ED: usize = 1124;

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
    for k in 0u8..4 {
        req.push_str(&format!("KEY {k}\n"));
    }
    for (id, key, msg) in items {
        req.push_str(&format!("MSG {id} {key} {}\n", hex(msg)));
    }
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let root = dir.join("../..");
    let script = dir.join("scripts/sign-falcon.mts");
    static SIGN_SEQ: AtomicU64 = AtomicU64::new(0);
    let tag = SIGN_SEQ.fetch_add(1, Ordering::Relaxed);
    let bundle = std::env::temp_dir().join(format!("aether-sign-falcon-msig-{tag}.mjs"));
    let req_path = std::env::temp_dir().join(format!("aether-sign-req-msig-{tag}.txt"));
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
    let body_hash = if tag == TAG_CREATE_PROPOSAL { proposal_action_hash(FIRST_SLOT, body) } else { hashv(&[body]) };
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
    let (vault_bytes, bump) = find_vault_pda(&ID_BYTES, &owner_pk).unwrap();
    let vault = Pubkey::new_from_array(vault_bytes);
    let system = system_id();
    let (system_key, system_account) = mollusk_svm::program::keyed_account_for_system_program();
    assert_eq!(system_key, system);

    // Tag 0 create is refused — LEGACY Falcon vaults are seeded for spend/close tests only.
    let mut refused = vec![0u8];
    refused.extend_from_slice(&owner_pk);
    refused.extend_from_slice(falcon_wire);
    refused.extend_from_slice(&2u64.to_le_bytes());
    refused.extend_from_slice(&lamports.to_le_bytes());
    refused.extend_from_slice(&[0u8; 64]);
    let refused_ix = Instruction {
        program_id: program_id(),
        accounts: vec![
            AccountMeta::new(*payer, true),
            AccountMeta::new(vault, false),
            AccountMeta::new_readonly(system, false),
        ],
        data: refused,
    };
    let refused_result = vm.process_instruction(
        &refused_ix,
        &[
            (*payer, empty_account(system, 10_000_000_000)),
            (vault, empty_account(system, 0)),
            (system, system_account.clone()),
        ],
    );
    assert_custom(&refused_result, E_SCHEME);

    let mut prepared = [0u8; 1024];
    aether_vault::prepare_into(falcon_wire, &mut prepared).unwrap();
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
    let _ = vm;
    (vault, vault_account, payer_account)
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
    let enable_msg = msig_message(&vault_bytes, TAG_ENABLE_MULTISIG, 0, 0, expiry, &enable_body);
    let enable_sigs = falcon_sign(&[("enable", 0, &enable_msg)]);
    let enable_ix = msig_ix(
        TAG_ENABLE_MULTISIG,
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
    let accept1_msg = msig_message(&vault_bytes, TAG_ACCEPT_INVITE, 1, 0, expiry, &accept1_body);
    let accept1_sigs = falcon_sign(&[("a1", 1, &accept1_msg)]);
    let accept1_ix = msig_ix(
        TAG_ACCEPT_INVITE,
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
    let accept2_msg = msig_message(&vault_bytes, TAG_ACCEPT_INVITE, 2, 0, expiry, &accept2_body);
    let accept2_sigs = falcon_sign(&[("a2", 2, &accept2_msg)]);
    let accept2_ix = msig_ix(
        TAG_ACCEPT_INVITE,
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
    let (prop_bytes, _) = find_proposal_pda(&ID_BYTES, &vault_bytes, FIRST_SLOT, 0).unwrap();
    let proposal = Pubkey::new_from_array(prop_bytes);

    let create_msg = msig_message(&vault_bytes, TAG_CREATE_PROPOSAL, 0, 0, expiry, &sol_action);
    let create_sigs = falcon_sign(&[("create", 0, &create_msg)]);
    let create_ix = msig_ix(
        TAG_CREATE_PROPOSAL,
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

    let action_hash = proposal_action_hash(FIRST_SLOT, &sol_action);
    let approve_msg = msig_message_hash(&vault_bytes, TAG_APPROVE_PROPOSAL, 1, 0, expiry, &action_hash);
    let approve_sigs = falcon_sign(&[("approve", 1, &approve_msg)]);
    let approve_ix = msig_ix(
        TAG_APPROVE_PROPOSAL,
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

    let wrong_msg = msig_message(&vault_bytes, TAG_APPROVE_PROPOSAL, 2, 0, expiry, &[]);
    let wrong_ix = msig_ix(
        TAG_APPROVE_PROPOSAL,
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
    let payer_before_exec = payer_account.lamports;
    let execute_ix = Instruction {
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
    };
    let executed = vm.process_instruction(
        &execute_ix,
        &[
            (vault, vault_account.clone()),
            (dest, empty_account(system, 1_000)),
            (system, system_account.clone()),
            (msig, account(&approved, &msig).clone()),
            (proposal, account(&approved, &proposal).clone()),
            (payer, payer_account.clone()),
        ],
    );
    assert_ok(&executed);
    println!("CU execute proposal {}", executed.compute_units_consumed);
    assert_eq!(account(&executed, &vault).lamports, vault_before - 2_000);
    assert_eq!(account(&executed, &dest).lamports, 3_000);
    assert_eq!(account(&executed, &proposal).lamports, 0, "proposal account closed");
    assert!(account(&executed, &payer).lamports > payer_before_exec);

    let replay = vm.process_instruction(
        &execute_ix,
        &[
            (vault, account(&executed, &vault).clone()),
            (dest, account(&executed, &dest).clone()),
            (system, system_account.clone()),
            (msig, account(&executed, &msig).clone()),
            (proposal, account(&executed, &proposal).clone()),
            (payer, account(&executed, &payer).clone()),
        ],
    );
    assert!(
        replay.program_result.is_err(),
        "re-executing a closed proposal must fail: {:?}",
        replay.program_result
    );
    assert_eq!(account(&created_prop, &proposal).data[11], 2, "proposal snapshots the threshold at creation");

    vault_account = account(&executed, &vault).clone();

    // Cancel and expiry on a fresh proposal.
    let (prop3_bytes, _) = find_proposal_pda(&ID_BYTES, &vault_bytes, FIRST_SLOT, 1).unwrap();
    let proposal3 = Pubkey::new_from_array(prop3_bytes);
    let small = {
        let mut a = vec![0u8];
        a.extend_from_slice(dest.as_array());
        a.extend_from_slice(&500u64.to_le_bytes());
        a
    };
    let short_expiry = 5u64;
    let create3_msg = msig_message(&vault_bytes, TAG_CREATE_PROPOSAL, 0, 1, short_expiry, &small);
    let create3_sigs = falcon_sign(&[("c3", 0, &create3_msg)]);
    let p3 = vm.process_instruction(
        &msig_ix(
            TAG_CREATE_PROPOSAL,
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
            AccountMeta::new(payer, false),
        ],
        data: { let mut d = vec![TAG_EXECUTE_PROPOSAL]; d.extend_from_slice(&1u64.to_le_bytes()); d },
    };
    let expired_exec = vm.process_instruction(
        &exec_exp,
        &[
            (vault, account(&p3, &vault).clone()),
            (dest, account(&executed, &dest).clone()),
            (system, system_account.clone()),
            (msig, account(&p3, &msig).clone()),
            (proposal3, account(&p3, &proposal3).clone()),
            (payer, account(&p3, &payer).clone()),
        ],
    );
    assert_custom(&expired_exec, E_EXPIRED);
    let cancel_any = Instruction {
        program_id: program_id(),
        accounts: vec![
            AccountMeta::new(vault, false),
            AccountMeta::new(msig, false),
            AccountMeta::new(proposal3, false),
            AccountMeta::new(payer, false),
        ],
        data: { let mut d = vec![TAG_CANCEL_PROPOSAL]; d.extend_from_slice(&1u64.to_le_bytes()); d },
    };
    let cancelled = vm.process_instruction(
        &cancel_any,
        &[
            (vault, account(&expired_exec, &vault).clone()),
            (msig, account(&expired_exec, &msig).clone()),
            (proposal3, account(&expired_exec, &proposal3).clone()),
            (payer, account(&expired_exec, &payer).clone()),
        ],
    );
    assert_ok(&cancelled);
    assert_eq!(account(&cancelled, &proposal3).lamports, 0);

    let _ = (&owner_pk, member1_pk, member2_pk, rent(MSIG_LEN), rent(PROP_LEN), MAX_EXPIRY_SLOTS, OFF_RENT_PAYER, FALCON_WIRE_LEN, E_SIGNER, E_THRESHOLD);
}

fn spend_msg_v2(vault: &[u8; 32], tag: u8, nonce: u64, expiry: u64, action: &[u8]) -> Vec<u8> {
    let digest = spend_digest_v2(&ID_BYTES, &CLUSTER_ID, vault, tag, nonce, expiry, action);
    let mut out = [0u8; 64];
    let n = bind_message(SIGN_DOMAIN_V2, &digest, &mut out);
    out[..n].to_vec()
}

fn approve_member(
    vm: &Mollusk,
    vault: Pubkey,
    vault_bytes: &[u8; 32],
    vault_account: &Account,
    msig: Pubkey,
    msig_account: &Account,
    proposal: Pubkey,
    proposal_account: &Account,
    signer_index: u8,
    member_ed: &[u8; 32],
    proposal_id: u64,
    expiry: u64,
) -> InstructionResult {
    let action_hash = proposal_account.data[32..64].try_into().unwrap();
    let msg = msig_message_hash(vault_bytes, TAG_APPROVE_PROPOSAL, signer_index, proposal_id, expiry, &action_hash);
    let fid = match signer_index {
        1 => "ap1",
        2 => "ap2",
        _ => "ap0",
    };
    let sigs = falcon_sign(&[(fid, signer_index, &msg)]);
    let ix = msig_ix(
        TAG_APPROVE_PROPOSAL,
        signer_index,
        proposal_id,
        expiry,
        ed_sign(member_ed, &msg),
        sig_of(&sigs, fid),
        &[],
        vec![
            AccountMeta::new(vault, false),
            AccountMeta::new(msig, false),
            AccountMeta::new(proposal, false),
        ],
    );
    vm.process_instruction(
        &ix,
        &[
            (vault, vault_account.clone()),
            (msig, msig_account.clone()),
            (proposal, proposal_account.clone()),
        ],
    )
}

#[test]
fn multisig_raised_threshold_applies_to_open_proposals() {
    let owner_ed = [31u8; 32];
    let member1_ed = [32u8; 32];
    let member2_ed = [33u8; 32];
    let owner_pk = ed_pub(&owner_ed);
    let member1_pk = ed_pub(&member1_ed);
    let member2_pk = ed_pub(&member2_ed);
    let payer = Pubkey::new_from_array([39u8; 32]);
    let dest = Pubkey::new_from_array([34u8; 32]);
    let dest_rent = rent(0);
    let expiry = 250u64;
    let falcon0: [u8; FALCON_WIRE_LEN] = falcon_sign(&[]).pubs[&0].as_slice().try_into().unwrap();
    let wire1 = falcon_sign(&[]).pubs[&1].clone();
    let wire2 = falcon_sign(&[]).pubs[&2].clone();

    let vm = mollusk();
    let system = system_id();
    let (_, system_account) = mollusk_svm::program::keyed_account_for_system_program();
    let (vault, mut vault_account, mut payer_account) =
        init_vault(&vm, &payer, &owner_ed, &falcon0, rent(VAULT_LEN) + 10_000_000);
    let vault_bytes: [u8; 32] = *vault.as_array();
    let (msig_bytes, _) = find_msig_pda(&ID_BYTES, &vault_bytes).unwrap();
    let msig = Pubkey::new_from_array(msig_bytes);

    let enable_body = {
        let mut b = vec![2u8, 2u8];
        b.extend_from_slice(&member1_pk);
        b.extend_from_slice(&pending_hash(&member1_pk, &wire1));
        b.extend_from_slice(&member2_pk);
        b.extend_from_slice(&pending_hash(&member2_pk, &wire2));
        b
    };
    let enable_msg = msig_message(&vault_bytes, TAG_ENABLE_MULTISIG, 0, 0, expiry, &enable_body);
    let enable_sigs = falcon_sign(&[("en", 0, &enable_msg)]);
    let enabled = vm.process_instruction(
        &msig_ix(
            TAG_ENABLE_MULTISIG,
            0,
            0,
            expiry,
            ed_sign(&owner_ed, &enable_msg),
            sig_of(&enable_sigs, "en"),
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
    vault_account = account(&enabled, &vault).clone();
    payer_account = account(&enabled, &payer).clone();
    let mut msig_account = account(&enabled, &msig).clone();
    for (idx, ed, wire, sid) in [
        (1u8, &member1_ed, wire1.as_slice(), "a1"),
        (2u8, &member2_ed, wire2.as_slice(), "a2"),
    ] {
        let msg = msig_message(&vault_bytes, TAG_ACCEPT_INVITE, idx, 0, expiry, wire);
        let sigs = falcon_sign(&[(sid, idx, &msg)]);
        let acc = vm.process_instruction(
            &msig_ix(
                TAG_ACCEPT_INVITE,
                idx,
                0,
                expiry,
                ed_sign(ed, &msg),
                sig_of(&sigs, sid),
                wire,
                vec![AccountMeta::new(vault, false), AccountMeta::new(msig, false)],
            ),
            &[(vault, vault_account.clone()), (msig, msig_account.clone())],
        );
        assert_ok(&acc);
        msig_account = account(&acc, &msig).clone();
    }

    let transfer = {
        let mut a = vec![0u8];
        a.extend_from_slice(dest.as_array());
        a.extend_from_slice(&500u64.to_le_bytes());
        a
    };
    let (p0_bytes, _) = find_proposal_pda(&ID_BYTES, &vault_bytes, FIRST_SLOT, 0).unwrap();
    let prop0 = Pubkey::new_from_array(p0_bytes);
    let c0_msg = msig_message(&vault_bytes, TAG_CREATE_PROPOSAL, 0, 0, expiry, &transfer);
    let c0 = vm.process_instruction(
        &msig_ix(
            TAG_CREATE_PROPOSAL,
            0,
            0,
            expiry,
            ed_sign(&owner_ed, &c0_msg),
            sig_of(&falcon_sign(&[("c0", 0, &c0_msg)]), "c0"),
            &transfer,
            vec![
                AccountMeta::new(vault, false),
                AccountMeta::new(msig, false),
                AccountMeta::new(prop0, false),
                AccountMeta::new(payer, true),
                AccountMeta::new_readonly(system, false),
            ],
        ),
        &[
            (vault, vault_account.clone()),
            (msig, msig_account.clone()),
            (prop0, empty_account(system, 0)),
            (payer, payer_account.clone()),
            (system, system_account.clone()),
        ],
    );
    assert_ok(&c0);
    let mut prop0_account = account(&c0, &prop0).clone();
    vault_account = account(&c0, &vault).clone();
    msig_account = account(&c0, &msig).clone();
    payer_account = account(&c0, &payer).clone();

    let a1 = approve_member(
        &vm,
        vault,
        &vault_bytes,
        &vault_account,
        msig,
        &msig_account,
        prop0,
        &prop0_account,
        1,
        &member1_ed,
        0,
        expiry,
    );
    assert_ok(&a1);
    prop0_account = account(&a1, &prop0).clone();

    let raise = [ACTION_SET_THRESHOLD, 3u8];
    let (p1_bytes, _) = find_proposal_pda(&ID_BYTES, &vault_bytes, FIRST_SLOT, 1).unwrap();
    let prop1 = Pubkey::new_from_array(p1_bytes);
    let c1_msg = msig_message(&vault_bytes, TAG_CREATE_PROPOSAL, 0, 1, expiry, &raise);
    let c1 = vm.process_instruction(
        &msig_ix(
            TAG_CREATE_PROPOSAL,
            0,
            1,
            expiry,
            ed_sign(&owner_ed, &c1_msg),
            sig_of(&falcon_sign(&[("c1", 0, &c1_msg)]), "c1"),
            &raise,
            vec![
                AccountMeta::new(vault, false),
                AccountMeta::new(msig, false),
                AccountMeta::new(prop1, false),
                AccountMeta::new(payer, true),
                AccountMeta::new_readonly(system, false),
            ],
        ),
        &[
            (vault, vault_account.clone()),
            (msig, msig_account.clone()),
            (prop1, empty_account(system, 0)),
            (payer, payer_account.clone()),
            (system, system_account.clone()),
        ],
    );
    assert_ok(&c1);
    let mut prop1_account = account(&c1, &prop1).clone();
    vault_account = account(&c1, &vault).clone();
    msig_account = account(&c1, &msig).clone();
    for (idx, ed) in [(1u8, &member1_ed), (2u8, &member2_ed)] {
        let r = approve_member(
            &vm,
            vault,
            &vault_bytes,
            &vault_account,
            msig,
            &msig_account,
            prop1,
            &prop1_account,
            idx,
            ed,
            1,
            expiry,
        );
        assert_ok(&r);
        prop1_account = account(&r, &prop1).clone();
    }
    let e1 = vm.process_instruction(
        &Instruction {
            program_id: program_id(),
            accounts: vec![
                AccountMeta::new(vault, false),
                AccountMeta::new(msig, false),
                AccountMeta::new(prop1, false),
                AccountMeta::new(payer, false),
            ],
            data: { let mut d = vec![TAG_EXECUTE_PROPOSAL]; d.extend_from_slice(&1u64.to_le_bytes()); d },
        },
        &[
            (vault, vault_account.clone()),
            (msig, msig_account.clone()),
            (prop1, prop1_account),
            (payer, payer_account.clone()),
        ],
    );
    assert_ok(&e1);
    msig_account = account(&e1, &msig).clone();
    assert_eq!(prop0_account.data[11], 2, "the stored threshold itself is unchanged");

    let run_ix = Instruction {
        program_id: program_id(),
        accounts: vec![
            AccountMeta::new(vault, false),
            AccountMeta::new(dest, false),
            AccountMeta::new_readonly(system, false),
            AccountMeta::new(msig, false),
            AccountMeta::new(prop0, false),
            AccountMeta::new(payer, false),
        ],
        data: { let mut d = vec![TAG_EXECUTE_PROPOSAL]; d.extend_from_slice(&0u64.to_le_bytes()); d },
    };
    let run = |prop0_account: Account| {
        vm.process_instruction(
            &run_ix,
            &[
                (vault, vault_account.clone()),
                (dest, empty_account(system, dest_rent)),
                (system, system_account.clone()),
                (msig, msig_account.clone()),
                (prop0, prop0_account),
                (payer, payer_account.clone()),
            ],
        )
    };
    assert_custom(&run(prop0_account.clone()), E_THRESHOLD);

    let a2 = approve_member(
        &vm, vault, &vault_bytes, &vault_account, msig, &msig_account, prop0, &prop0_account, 2, &member2_ed, 0, expiry,
    );
    assert_ok(&a2);
    assert_ok(&run(account(&a2, &prop0).clone()));
    let _ = owner_pk;
}

#[test]
fn multisig_remove_signer_drops_stale_approvals() {
    let owner_ed = [11u8; 32];
    let member1_ed = [12u8; 32];
    let member2_ed = [13u8; 32];
    let member1_pk = ed_pub(&member1_ed);
    let member2_pk = ed_pub(&member2_ed);
    let payer = Pubkey::new_from_array([19u8; 32]);
    let dest = Pubkey::new_from_array([14u8; 32]);
    let dest_rent = rent(0);
    let expiry = 250u64;
    let falcon0: [u8; FALCON_WIRE_LEN] = falcon_sign(&[]).pubs[&0].as_slice().try_into().unwrap();
    let wire1 = falcon_sign(&[]).pubs[&1].clone();
    let wire2 = falcon_sign(&[]).pubs[&2].clone();

    let mut vm = mollusk();
    let system = system_id();
    let (_, system_account) = mollusk_svm::program::keyed_account_for_system_program();
    let (vault, mut vault_account, mut payer_account) =
        init_vault(&vm, &payer, &owner_ed, &falcon0, rent(VAULT_LEN) + 10_000_000);
    let vault_bytes: [u8; 32] = *vault.as_array();
    let (msig_bytes, _) = find_msig_pda(&ID_BYTES, &vault_bytes).unwrap();
    let msig = Pubkey::new_from_array(msig_bytes);

    let enable_body = {
        let mut b = vec![2u8, 2u8];
        b.extend_from_slice(&member1_pk);
        b.extend_from_slice(&pending_hash(&member1_pk, &wire1));
        b.extend_from_slice(&member2_pk);
        b.extend_from_slice(&pending_hash(&member2_pk, &wire2));
        b
    };
    let enable_msg = msig_message(&vault_bytes, TAG_ENABLE_MULTISIG, 0, 0, expiry, &enable_body);
    let enable_sigs = falcon_sign(&[("en", 0, &enable_msg)]);
    let enabled = vm.process_instruction(
        &msig_ix(
            TAG_ENABLE_MULTISIG,
            0,
            0,
            expiry,
            ed_sign(&owner_ed, &enable_msg),
            sig_of(&enable_sigs, "en"),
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
    vault_account = account(&enabled, &vault).clone();
    payer_account = account(&enabled, &payer).clone();
    let mut msig_account = account(&enabled, &msig).clone();

    for (idx, ed, wire, sid) in [
        (1u8, &member1_ed, wire1.as_slice(), "ac1"),
        (2u8, &member2_ed, wire2.as_slice(), "ac2"),
    ] {
        let msg = msig_message(&vault_bytes, TAG_ACCEPT_INVITE, idx, 0, expiry, wire);
        let sigs = falcon_sign(&[(sid, idx, &msg)]);
        let acc = vm.process_instruction(
            &msig_ix(
                TAG_ACCEPT_INVITE,
                idx,
                0,
                expiry,
                ed_sign(ed, &msg),
                sig_of(&sigs, sid),
                wire,
                vec![AccountMeta::new(vault, false), AccountMeta::new(msig, false)],
            ),
            &[(vault, vault_account.clone()), (msig, msig_account.clone())],
        );
        assert_ok(&acc);
        msig_account = account(&acc, &msig).clone();
    }

    let transfer_a = {
        let mut a = vec![0u8];
        a.extend_from_slice(dest.as_array());
        a.extend_from_slice(&800u64.to_le_bytes());
        a
    };
    let (p0_bytes, _) = find_proposal_pda(&ID_BYTES, &vault_bytes, FIRST_SLOT, 0).unwrap();
    let prop0 = Pubkey::new_from_array(p0_bytes);
    let c0_msg = msig_message(&vault_bytes, TAG_CREATE_PROPOSAL, 0, 0, expiry, &transfer_a);
    let c0_sigs = falcon_sign(&[("c0", 0, &c0_msg)]);
    let c0 = vm.process_instruction(
        &msig_ix(
            TAG_CREATE_PROPOSAL,
            0,
            0,
            expiry,
            ed_sign(&owner_ed, &c0_msg),
            sig_of(&c0_sigs, "c0"),
            &transfer_a,
            vec![
                AccountMeta::new(vault, false),
                AccountMeta::new(msig, false),
                AccountMeta::new(prop0, false),
                AccountMeta::new(payer, true),
                AccountMeta::new_readonly(system, false),
            ],
        ),
        &[
            (vault, vault_account.clone()),
            (msig, msig_account.clone()),
            (prop0, empty_account(system, 0)),
            (payer, payer_account.clone()),
            (system, system_account.clone()),
        ],
    );
    assert_ok(&c0);
    vault_account = account(&c0, &vault).clone();
    payer_account = account(&c0, &payer).clone();
    msig_account = account(&c0, &msig).clone();
    let mut prop0_account = account(&c0, &prop0).clone();

    let a1 = approve_member(
        &vm,
        vault,
        &vault_bytes,
        &vault_account,
        msig,
        &msig_account,
        prop0,
        &prop0_account,
        1,
        &member1_ed,
        0,
        expiry,
    );
    assert_ok(&a1);
    prop0_account = account(&a1, &prop0).clone();

    let mut remove_m1 = vec![ACTION_REMOVE_SIGNER];
    remove_m1.extend_from_slice(&member1_pk);
    let (p1_bytes, _) = find_proposal_pda(&ID_BYTES, &vault_bytes, FIRST_SLOT, 1).unwrap();
    let prop1 = Pubkey::new_from_array(p1_bytes);
    let c1_msg = msig_message(&vault_bytes, TAG_CREATE_PROPOSAL, 0, 1, expiry, &remove_m1);
    let c1_sigs = falcon_sign(&[("rm", 0, &c1_msg)]);
    let c1 = vm.process_instruction(
        &msig_ix(
            TAG_CREATE_PROPOSAL,
            0,
            1,
            expiry,
            ed_sign(&owner_ed, &c1_msg),
            sig_of(&c1_sigs, "rm"),
            &remove_m1,
            vec![
                AccountMeta::new(vault, false),
                AccountMeta::new(msig, false),
                AccountMeta::new(prop1, false),
                AccountMeta::new(payer, true),
                AccountMeta::new_readonly(system, false),
            ],
        ),
        &[
            (vault, vault_account.clone()),
            (msig, msig_account.clone()),
            (prop1, empty_account(system, 0)),
            (payer, payer_account.clone()),
            (system, system_account.clone()),
        ],
    );
    assert_ok(&c1);
    vault_account = account(&c1, &vault).clone();
    msig_account = account(&c1, &msig).clone();
    let mut prop1_account = account(&c1, &prop1).clone();

    let a2 = approve_member(
        &vm,
        vault,
        &vault_bytes,
        &vault_account,
        msig,
        &msig_account,
        prop1,
        &prop1_account,
        2,
        &member2_ed,
        1,
        expiry,
    );
    assert_ok(&a2);
    prop1_account = account(&a2, &prop1).clone();

    let e1 = vm.process_instruction(
        &Instruction {
            program_id: program_id(),
            accounts: vec![
                AccountMeta::new(vault, false),
                AccountMeta::new(msig, false),
                AccountMeta::new(prop1, false),
                AccountMeta::new(payer, false),
            ],
            data: { let mut d = vec![TAG_EXECUTE_PROPOSAL]; d.extend_from_slice(&1u64.to_le_bytes()); d },
        },
        &[
            (vault, vault_account.clone()),
            (msig, msig_account.clone()),
            (prop1, prop1_account),
            (payer, payer_account.clone()),
        ],
    );
    assert_ok(&e1);
    vault_account = account(&e1, &vault).clone();
    msig_account = account(&e1, &msig).clone();

    let fail_e0 = vm.process_instruction(
        &Instruction {
            program_id: program_id(),
            accounts: vec![
                AccountMeta::new(vault, false),
                AccountMeta::new(dest, false),
                AccountMeta::new_readonly(system, false),
                AccountMeta::new(msig, false),
                AccountMeta::new(prop0, false),
                AccountMeta::new(payer, false),
            ],
            data: { let mut d = vec![TAG_EXECUTE_PROPOSAL]; d.extend_from_slice(&0u64.to_le_bytes()); d },
        },
        &[
            (vault, vault_account),
            (dest, empty_account(system, dest_rent)),
            (system, system_account.clone()),
            (msig, msig_account),
            (prop0, prop0_account),
            (payer, payer_account),
        ],
    );
    assert_custom(&fail_e0, E_PROPOSAL);
}

#[test]
fn multisig_recovery_cancel_via_proposal_action_five() {
    let owner_ed = [21u8; 32];
    let backup_ed = [22u8; 32];
    let member1_ed = [23u8; 32];
    let member2_ed = [24u8; 32];
    let owner_pk = ed_pub(&owner_ed);
    let backup_pk = ed_pub(&backup_ed);
    let member1_pk = ed_pub(&member1_ed);
    let payer = Pubkey::new_from_array([29u8; 32]);
    let expiry = 300u64;

    let f0 = falcon_sign(&[]);
    let falcon0: [u8; FALCON_WIRE_LEN] = f0.pubs[&0].as_slice().try_into().unwrap();
    let wire_b = f0.pubs[&1].clone();
    let wire_m1 = falcon_sign(&[]).pubs[&1].clone();
    let wire_m2 = falcon_sign(&[]).pubs[&2].clone();
    let member2_pk = ed_pub(&member2_ed);

    let mut vm = mollusk();
    let system = system_id();
    let (_, system_account) = mollusk_svm::program::keyed_account_for_system_program();
    let (vault, mut vault_account, mut payer_account) =
        init_vault(&vm, &payer, &owner_ed, &falcon0, rent(VAULT_LEN) + 5_000_000);
    let vault_bytes: [u8; 32] = *vault.as_array();

    let stage_d = stage_digest(&vault_bytes, &owner_pk, &backup_pk, &wire_b);
    let mut stage_msg = [0u8; 64];
    let sn = bind_message(STAGE_DOMAIN, &stage_d, &mut stage_msg);
    let stage_ix = Instruction {
        program_id: program_id(),
        accounts: vec![AccountMeta::new(vault, false)],
        data: {
            let mut d = vec![5u8];
            d.extend_from_slice(&backup_pk);
            d.extend_from_slice(&wire_b);
            d.extend_from_slice(&ed_sign(&owner_ed, &stage_msg[..sn]));
            d
        },
    };
    let staged = vm.process_instruction(&stage_ix, &[(vault, vault_account.clone())]);
    assert_ok(&staged);
    vault_account = account(&staged, &vault).clone();

    let pending = pending_hash(&backup_pk, &wire_b);
    let set_action = {
        let mut a = vec![4u8];
        a.extend_from_slice(&2u64.to_le_bytes());
        a.extend_from_slice(&pending);
        a
    };
    let spend_expiry = 200u64;
    let set_msg = spend_msg_v2(&vault_bytes, 1, 0, spend_expiry, &set_action);
    let set_sigs = falcon_sign(&[("set", 0, &set_msg)]);
    let set_ix = Instruction {
        program_id: program_id(),
        accounts: vec![AccountMeta::new(vault, false)],
        data: {
            let mut d = vec![1u8];
            d.extend_from_slice(&0u64.to_le_bytes());
            d.extend_from_slice(&spend_expiry.to_le_bytes());
            d.extend_from_slice(&ed_sign(&owner_ed, &set_msg));
            d.extend_from_slice(&sig_of(&set_sigs, "set"));
            d.extend_from_slice(&set_action);
            d
        },
    };
    let set = vm.process_instruction(&set_ix, &[(vault, vault_account.clone())]);
    assert_ok(&set);
    vault_account = account(&set, &vault).clone();
    assert_eq!(
        &vault_account.data[OFF_BACKUP_ED..OFF_BACKUP_ED + 32],
        &backup_pk,
        "backup key installed before multisig"
    );

    let (msig_bytes, _) = find_msig_pda(&ID_BYTES, &vault_bytes).unwrap();
    let msig = Pubkey::new_from_array(msig_bytes);
    let enable_body = {
        let mut b = vec![2u8, 2u8];
        b.extend_from_slice(&member1_pk);
        b.extend_from_slice(&pending_hash(&member1_pk, &wire_m1));
        b.extend_from_slice(&member2_pk);
        b.extend_from_slice(&pending_hash(&member2_pk, &wire_m2));
        b
    };
    let en_msg = msig_message(&vault_bytes, TAG_ENABLE_MULTISIG, 0, 1, expiry, &enable_body);
    let en_sigs = falcon_sign(&[("en", 0, &en_msg)]);
    let enabled = vm.process_instruction(
        &msig_ix(
            TAG_ENABLE_MULTISIG,
            0,
            1,
            expiry,
            ed_sign(&owner_ed, &en_msg),
            sig_of(&en_sigs, "en"),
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
    vault_account = account(&enabled, &vault).clone();
    payer_account = account(&enabled, &payer).clone();
    let mut msig_account = account(&enabled, &msig).clone();

    for (idx, ed, wire, sid) in [
        (1u8, &member1_ed, wire_m1.as_slice(), "a1"),
        (2u8, &member2_ed, wire_m2.as_slice(), "a2"),
    ] {
        let msg = msig_message(&vault_bytes, TAG_ACCEPT_INVITE, idx, 0, expiry, wire);
        let sigs = falcon_sign(&[(sid, idx, &msg)]);
        let acc = vm.process_instruction(
            &msig_ix(
                TAG_ACCEPT_INVITE,
                idx,
                0,
                expiry,
                ed_sign(ed, &msg),
                sig_of(&sigs, sid),
                wire,
                vec![AccountMeta::new(vault, false), AccountMeta::new(msig, false)],
            ),
            &[(vault, vault_account.clone()), (msig, msig_account.clone())],
        );
        assert_ok(&acc);
        msig_account = account(&acc, &msig).clone();
    }

    vm.warp_to_slot(10);
    let start_action = [6u8];
    let start_msg = spend_msg_v2(&vault_bytes, 2, 2, spend_expiry, &start_action);
    let start_sigs = falcon_sign(&[("st", 1, &start_msg)]);
    let start_ix = Instruction {
        program_id: program_id(),
        accounts: vec![AccountMeta::new(vault, false)],
        data: {
            let mut d = vec![2u8];
            d.extend_from_slice(&2u64.to_le_bytes());
            d.extend_from_slice(&spend_expiry.to_le_bytes());
            d.extend_from_slice(&ed_sign(&backup_ed, &start_msg));
            d.extend_from_slice(&sig_of(&start_sigs, "st"));
            d.extend_from_slice(&start_action);
            d
        },
    };
    let started = vm.process_instruction(&start_ix, &[(vault, vault_account.clone())]);
    assert_ok(&started);
    vault_account = account(&started, &vault).clone();
    let ready = u64::from_le_bytes(vault_account.data[OFF_READY..OFF_READY + 8].try_into().unwrap());
    assert_eq!(ready, 12, "delay 2 from slot 10");

    let cancel_recovery_action = [5u8];
    let (pr_bytes, _) = find_proposal_pda(&ID_BYTES, &vault_bytes, FIRST_SLOT, 0).unwrap();
    let prop = Pubkey::new_from_array(pr_bytes);
    let cp_msg = msig_message(&vault_bytes, TAG_CREATE_PROPOSAL, 0, 0, expiry, &cancel_recovery_action);
    let cp_sigs = falcon_sign(&[("cp", 0, &cp_msg)]);
    let cp = vm.process_instruction(
        &msig_ix(
            TAG_CREATE_PROPOSAL,
            0,
            0,
            expiry,
            ed_sign(&owner_ed, &cp_msg),
            sig_of(&cp_sigs, "cp"),
            &cancel_recovery_action,
            vec![
                AccountMeta::new(vault, false),
                AccountMeta::new(msig, false),
                AccountMeta::new(prop, false),
                AccountMeta::new(payer, true),
                AccountMeta::new_readonly(system, false),
            ],
        ),
        &[
            (vault, vault_account.clone()),
            (msig, msig_account.clone()),
            (prop, empty_account(system, 0)),
            (payer, payer_account.clone()),
            (system, system_account.clone()),
        ],
    );
    assert_ok(&cp);
    vault_account = account(&cp, &vault).clone();
    msig_account = account(&cp, &msig).clone();
    let mut prop_account = account(&cp, &prop).clone();

    let ap = approve_member(
        &vm,
        vault,
        &vault_bytes,
        &vault_account,
        msig,
        &msig_account,
        prop,
        &prop_account,
        1,
        &member1_ed,
        0,
        expiry,
    );
    assert_ok(&ap);
    prop_account = account(&ap, &prop).clone();

    let exec_ix = Instruction {
        program_id: program_id(),
        accounts: vec![
            AccountMeta::new(vault, false),
            AccountMeta::new(msig, false),
            AccountMeta::new(prop, false),
            AccountMeta::new(payer, false),
        ],
        data: { let mut d = vec![TAG_EXECUTE_PROPOSAL]; d.extend_from_slice(&0u64.to_le_bytes()); d },
    };
    let executed = vm.process_instruction(
        &exec_ix,
        &[
            (vault, vault_account.clone()),
            (msig, msig_account.clone()),
            (prop, prop_account),
            (payer, payer_account),
        ],
    );
    assert_ok(&executed);
    println!("CU cancel recovery via execute_proposal {}", executed.compute_units_consumed);
    vault_account = account(&executed, &vault).clone();
    assert_eq!(&vault_account.data[OFF_READY..OFF_READY + 8], &[0u8; 8]);

    let finish_action = [7u8];
    let finish_msg = spend_msg_v2(&vault_bytes, 3, 4, spend_expiry, &finish_action);
    let finish_sigs = falcon_sign(&[("fin", 1, &finish_msg)]);
    let finish_ix = Instruction {
        program_id: program_id(),
        accounts: vec![
            AccountMeta::new(vault, false),
            AccountMeta::new(msig, false),
            AccountMeta::new(payer, false),
        ],
        data: {
            let mut d = vec![3u8];
            d.extend_from_slice(&4u64.to_le_bytes());
            d.extend_from_slice(&spend_expiry.to_le_bytes());
            d.extend_from_slice(&ed_sign(&backup_ed, &finish_msg));
            d.extend_from_slice(&sig_of(&finish_sigs, "fin"));
            d.extend_from_slice(&finish_action);
            d
        },
    };
    let finish_fail = vm.process_instruction(
        &finish_ix,
        &[
            (vault, vault_account.clone()),
            (msig, account(&executed, &msig).clone()),
            (payer, account(&executed, &payer).clone()),
        ],
    );
    assert_custom(&finish_fail, E_RECOVERY);
}

/// A shared vault with its accounts kept between instructions.
struct Shared {
    vm: Mollusk,
    accounts: HashMap<Pubkey, Account>,
    vault: Pubkey,
    msig: Pubkey,
    payer: Pubkey,
    dest: Pubkey,
    owner: [u8; 32],
    slot: u64,
}

const MEMBER1: [u8; 32] = [52u8; 32];
const MEMBER2: [u8; 32] = [53u8; 32];
const NEWCOMER: [u8; 32] = [54u8; 32];
const BACKUP: [u8; 32] = [55u8; 32];
/// Falcon key index used for both the newcomer and the backup key.
const SPARE: u8 = 3;

fn falcon_wire(key: u8) -> Vec<u8> {
    falcon_sign(&[]).pubs[&key].clone()
}

impl Shared {
    /// A single-signer vault at slot 10. Falcon key 0 belongs to the owner.
    fn single() -> Self {
        let owner = [51u8; 32];
        let payer = Pubkey::new_from_array([59u8; 32]);
        let dest = Pubkey::new_from_array([58u8; 32]);
        let mut vm = mollusk();
        vm.warp_to_slot(10);
        let (vault, vault_account, payer_account) =
            init_vault(&vm, &payer, &owner, &falcon_wire(0), rent(VAULT_LEN) + 10_000_000);
        let msig = Pubkey::new_from_array(find_msig_pda(&ID_BYTES, vault.as_array()).unwrap().0);
        let (system, system_account) = mollusk_svm::program::keyed_account_for_system_program();
        let accounts = HashMap::from([
            (vault, vault_account),
            (payer, payer_account),
            (system, system_account),
            (dest, empty_account(system, rent(0))),
        ]);
        Shared { vm, accounts, vault, msig, payer, dest, owner, slot: 10 }
    }

    /// 2-of-3: owner, MEMBER1, MEMBER2 on Falcon keys 0, 1, 2.
    fn two_of_three() -> Self {
        let mut s = Self::single();
        assert_ok(&s.enable(&s.owner.clone(), 0));
        s.accept_both();
        s
    }

    fn get(&self, key: &Pubkey) -> Account {
        self.accounts.get(key).cloned().unwrap_or_else(|| empty_account(system_id(), 0))
    }

    /// Runs one instruction and keeps the resulting accounts if it succeeded.
    fn run(&mut self, ix: &Instruction) -> InstructionResult {
        let mut input: Vec<(Pubkey, Account)> = Vec::new();
        for meta in &ix.accounts {
            if !input.iter().any(|(k, _)| *k == meta.pubkey) {
                input.push((meta.pubkey, self.get(&meta.pubkey)));
            }
        }
        let result = self.vm.process_instruction(ix, &input);
        if result.program_result.is_ok() {
            self.accounts.extend(result.resulting_accounts.iter().cloned());
        }
        result
    }

    fn warp(&mut self, slot: u64) {
        self.slot = slot;
        self.vm.warp_to_slot(slot);
    }

    fn cfg_u64(&self, at: usize) -> u64 {
        u64::from_le_bytes(self.get(&self.msig).data[at..at + 8].try_into().unwrap())
    }

    fn ready(&self) -> u64 {
        u64::from_le_bytes(self.get(&self.vault).data[OFF_READY..OFF_READY + 8].try_into().unwrap())
    }

    fn proposal(&self, id: u64) -> Pubkey {
        let generation = self.cfg_u64(OFF_MSIG_GENERATION);
        Pubkey::new_from_array(find_proposal_pda(&ID_BYTES, self.vault.as_array(), generation, id).unwrap().0)
    }

    fn signed(&mut self, tag: u8, index: u8, ed: &[u8; 32], falcon: u8, id: u64, hash: [u8; 32], body: &[u8], accounts: Vec<AccountMeta>) -> InstructionResult {
        let expiry = self.slot + 250;
        let msg = msig_message_hash(self.vault.as_array(), tag, index, id, expiry, &hash);
        let sigs = falcon_sign(&[("s", falcon, &msg)]);
        self.run(&msig_ix(tag, index, id, expiry, ed_sign(ed, &msg), sig_of(&sigs, "s"), body, accounts))
    }

    fn enable(&mut self, owner: &[u8; 32], falcon: u8) -> InstructionResult {
        let mut body = vec![2u8, 2];
        for (ed, key) in [(MEMBER1, 1), (MEMBER2, 2)] {
            body.extend_from_slice(&ed_pub(&ed));
            body.extend_from_slice(&pending_hash(&ed_pub(&ed), &falcon_wire(key)));
        }
        let nonce = nonce_of(&self.get(&self.vault).data);
        let metas = vec![
            AccountMeta::new(self.vault, false),
            AccountMeta::new(self.msig, false),
            AccountMeta::new(self.payer, true),
            AccountMeta::new_readonly(system_id(), false),
        ];
        self.signed(TAG_ENABLE_MULTISIG, 0, owner, falcon, nonce, hashv(&[&body]), &body, metas)
    }

    fn accept(&mut self, index: u8, ed: &[u8; 32], falcon: u8) -> InstructionResult {
        let wire = falcon_wire(falcon);
        let metas = vec![AccountMeta::new(self.vault, false), AccountMeta::new(self.msig, false)];
        self.signed(TAG_ACCEPT_INVITE, index, ed, falcon, 0, hashv(&[&wire]), &wire, metas)
    }

    fn accept_both(&mut self) {
        assert_ok(&self.accept(1, &MEMBER1, 1));
        assert_ok(&self.accept(2, &MEMBER2, 2));
    }

    /// The owner opens the next proposal. Returns its account.
    fn propose_as(&mut self, ed: &[u8; 32], falcon: u8, id: u64, action: &[u8]) -> Pubkey {
        let proposal = self.proposal(id);
        let metas = vec![
            AccountMeta::new(self.vault, false),
            AccountMeta::new(self.msig, false),
            AccountMeta::new(proposal, false),
            AccountMeta::new(self.payer, true),
            AccountMeta::new_readonly(system_id(), false),
        ];
        let hash = proposal_action_hash(self.cfg_u64(OFF_MSIG_GENERATION), action);
        assert_ok(&self.signed(TAG_CREATE_PROPOSAL, 0, ed, falcon, id, hash, action, metas));
        proposal
    }

    fn propose(&mut self, id: u64, action: &[u8]) -> Pubkey {
        self.propose_as(&self.owner.clone(), 0, id, action)
    }

    fn approve(&mut self, proposal: Pubkey, id: u64, index: u8, ed: &[u8; 32], falcon: u8) -> InstructionResult {
        let hash = self.get(&proposal).data[32..64].try_into().unwrap();
        let metas = vec![
            AccountMeta::new(self.vault, false),
            AccountMeta::new(self.msig, false),
            AccountMeta::new(proposal, false),
        ];
        self.signed(TAG_APPROVE_PROPOSAL, index, ed, falcon, id, hash, &[], metas)
    }

    /// `extra` holds the accounts the action itself needs.
    fn execute(&mut self, proposal: Pubkey, id: u64, extra: &[AccountMeta]) -> InstructionResult {
        let mut accounts = vec![AccountMeta::new(self.vault, false)];
        accounts.extend_from_slice(extra);
        accounts.extend([
            AccountMeta::new(self.msig, false),
            AccountMeta::new(proposal, false),
            AccountMeta::new(self.payer, false),
        ]);
        let mut data = vec![TAG_EXECUTE_PROPOSAL];
        data.extend_from_slice(&id.to_le_bytes());
        self.run(&Instruction { program_id: program_id(), accounts, data })
    }

    fn execute_sol(&mut self, proposal: Pubkey, id: u64) -> InstructionResult {
        let extra = [AccountMeta::new(self.dest, false), AccountMeta::new_readonly(system_id(), false)];
        self.execute(proposal, id, &extra)
    }

    /// Owner proposes, MEMBER2 approves, anyone executes.
    fn pass(&mut self, id: u64, action: &[u8]) -> InstructionResult {
        let proposal = self.propose(id, action);
        assert_ok(&self.approve(proposal, id, 2, &MEMBER2, 2));
        self.execute(proposal, id, &[])
    }

    /// Short-form close: no signature at all.
    fn reclaim(&mut self, proposal: Pubkey, id: u64, rent_to: Pubkey) -> InstructionResult {
        let mut data = vec![TAG_CANCEL_PROPOSAL];
        data.extend_from_slice(&id.to_le_bytes());
        self.run(&Instruction {
            program_id: program_id(),
            accounts: vec![
                AccountMeta::new(self.vault, false),
                AccountMeta::new(self.msig, false),
                AccountMeta::new(proposal, false),
                AccountMeta::new(rent_to, false),
            ],
            data,
        })
    }

    /// Reclaims and checks that the whole rent reached the payer.
    fn assert_rent_returns(&mut self, proposal: Pubkey, id: u64) {
        let held = self.get(&proposal).lamports;
        assert_eq!(held, rent(PROP_LEN));
        let before = self.get(&self.payer).lamports;
        let thief = self.dest;
        assert!(self.reclaim(proposal, id, thief).program_result.is_err(), "rent only goes to the stored payer");
        assert_ok(&self.reclaim(proposal, id, self.payer));
        assert_eq!(self.get(&self.payer).lamports, before + held);
        assert_eq!(self.get(&proposal).lamports, 0);
    }

    fn stage(&mut self, signer: &[u8; 32], new_ed: &[u8; 32], falcon: u8) -> InstructionResult {
        let wire = falcon_wire(falcon);
        let current: [u8; 32] = self.get(&self.vault).data[52..84].try_into().unwrap();
        let digest = stage_digest(self.vault.as_array(), &current, &ed_pub(new_ed), &wire);
        let mut msg = [0u8; 64];
        let n = bind_message(STAGE_DOMAIN, &digest, &mut msg);
        let mut data = vec![5u8];
        data.extend_from_slice(&ed_pub(new_ed));
        data.extend_from_slice(&wire);
        data.extend_from_slice(&ed_sign(signer, &msg[..n]));
        self.run(&Instruction { program_id: program_id(), accounts: vec![AccountMeta::new(self.vault, false)], data })
    }

    /// Tags 1, 2, 3 and 6, signed with `ed` and Falcon key `falcon`.
    fn spend(&mut self, tag: u8, ed: &[u8; 32], falcon: u8, action: &[u8], extra: &[AccountMeta]) -> InstructionResult {
        let nonce = nonce_of(&self.get(&self.vault).data);
        let expiry = self.slot + 250;
        let msg = spend_msg_v2(self.vault.as_array(), tag, nonce, expiry, action);
        let sigs = falcon_sign(&[("s", falcon, &msg)]);
        let mut data = vec![tag];
        data.extend_from_slice(&nonce.to_le_bytes());
        data.extend_from_slice(&expiry.to_le_bytes());
        data.extend_from_slice(&ed_sign(ed, &msg));
        data.extend_from_slice(&sig_of(&sigs, "s"));
        data.extend_from_slice(action);
        let mut accounts = vec![AccountMeta::new(self.vault, false)];
        accounts.extend_from_slice(extra);
        self.run(&Instruction { program_id: program_id(), accounts, data })
    }

    /// Installs BACKUP while the vault still has one signer.
    fn arm_backup(&mut self, delay: u64) {
        let owner = self.owner;
        assert_ok(&self.stage(&owner, &BACKUP, SPARE));
        assert_ok(&self.spend(1, &owner, 0, &backup_action(4, delay, &BACKUP, SPARE), &[]));
    }

    fn start_recovery(&mut self) -> InstructionResult {
        self.spend(2, &BACKUP, SPARE, &[6], &[])
    }

    fn finish_recovery(&mut self) -> InstructionResult {
        let extra = [AccountMeta::new(self.msig, false), AccountMeta::new(self.payer, false)];
        self.spend(3, &BACKUP, SPARE, &[7], &extra)
    }

    fn sol_action(&self, lamports: u64) -> Vec<u8> {
        let mut a = vec![0u8];
        a.extend_from_slice(self.dest.as_array());
        a.extend_from_slice(&lamports.to_le_bytes());
        a
    }
}

fn backup_action(kind: u8, delay: u64, ed: &[u8; 32], falcon: u8) -> Vec<u8> {
    let mut a = vec![kind];
    a.extend_from_slice(&delay.to_le_bytes());
    a.extend_from_slice(&pending_hash(&ed_pub(ed), &falcon_wire(falcon)));
    a
}

fn remove_action(ed: &[u8; 32]) -> Vec<u8> {
    let mut a = vec![ACTION_REMOVE_SIGNER];
    a.extend_from_slice(&ed_pub(ed));
    a
}

#[test]
fn multisig_reused_slot_does_not_inherit_an_approval() {
    let mut s = Shared::two_of_three();
    let transfer = s.sol_action(700);
    let old = s.propose(0, &transfer);
    assert_ok(&s.approve(old, 0, 1, &MEMBER1, 1));
    // Two valid approvals: without the removal below this would run.
    assert!(s.reclaim(old, 0, s.payer).program_result.is_err(), "a live proposal needs a member to cancel");

    assert_ok(&s.pass(1, &remove_action(&MEMBER1)));
    assert_eq!(s.cfg_u64(OFF_MSIG_EPOCH), 1);

    let mut invite = vec![ACTION_SET_INVITE];
    invite.extend_from_slice(&ed_pub(&NEWCOMER));
    invite.extend_from_slice(&pending_hash(&ed_pub(&NEWCOMER), &falcon_wire(SPARE)));
    assert_ok(&s.pass(2, &invite));
    assert_ok(&s.accept(1, &NEWCOMER, SPARE));
    assert_eq!(s.get(&s.msig).data[88 + 1064..88 + 1064 + 32], ed_pub(&NEWCOMER), "the newcomer has slot 1");

    assert_custom(&s.execute_sol(old, 0), E_PROPOSAL);
    assert_custom(&s.approve(old, 0, 2, &MEMBER2, 2), E_PROPOSAL);
    s.assert_rent_returns(old, 0);

    // The newcomer's own approval counts on a proposal opened after the change.
    let fresh = s.propose(3, &transfer);
    assert_custom(&s.execute_sol(fresh, 3), E_THRESHOLD);
    assert_ok(&s.approve(fresh, 3, 1, &NEWCOMER, SPARE));
    assert_ok(&s.execute_sol(fresh, 3));
}

#[test]
fn multisig_member_can_cancel_a_proposal_from_an_older_epoch() {
    let mut s = Shared::two_of_three();
    let old = s.propose(0, &s.sol_action(700));
    assert_ok(&s.pass(1, &remove_action(&MEMBER1)));
    let hash = s.get(&old).data[32..64].try_into().unwrap();
    let metas = vec![
        AccountMeta::new(s.vault, false),
        AccountMeta::new(s.msig, false),
        AccountMeta::new(old, false),
        AccountMeta::new(s.payer, false),
    ];
    assert_ok(&s.signed(TAG_CANCEL_PROPOSAL, 2, &MEMBER2, 2, 0, hash, &[], metas));
    assert_eq!(s.get(&old).lamports, 0);
}

#[test]
fn multisig_old_proposals_stay_dead_after_recovery_and_reenable() {
    let mut s = Shared::single();
    s.arm_backup(5);
    assert_ok(&s.enable(&s.owner.clone(), 0));
    s.accept_both();
    let transfer = s.sol_action(900);
    let old: Vec<Pubkey> = (0..3).map(|id| s.propose(id, &transfer)).collect();
    for (id, proposal) in old.iter().enumerate() {
        assert_ok(&s.approve(*proposal, id as u64, 1, &MEMBER1, 1));
    }

    assert_ok(&s.start_recovery());
    s.warp(s.ready());
    let finished = s.finish_recovery();
    assert_ok(&finished);
    assert_eq!(s.get(&s.msig).lamports, 0, "config rent was returned");

    // While the vault has one signer there is no config. The rent still comes back.
    assert!(s.execute_sol(old[0], 0).program_result.is_err());
    s.assert_rent_returns(old[0], 0);

    assert_ok(&s.enable(&BACKUP, SPARE));
    s.accept_both();
    let fresh = s.proposal(0);
    assert!(!old.contains(&fresh), "a new generation has its own addresses");

    // The old ones are unexpired and fully approved, and still cannot run.
    assert!(s.slot < u64::from_le_bytes(s.get(&old[1]).data[24..32].try_into().unwrap()));
    assert_custom(&s.execute_sol(old[1], 1), E_PROPOSAL);
    assert_custom(&s.approve(old[1], 1, 2, &MEMBER2, 2), E_PROPOSAL);
    s.assert_rent_returns(old[1], 1);

    // Id 2 was never closed. All three ids are usable again.
    for id in 0..3 {
        let proposal = s.propose_as(&BACKUP, SPARE, id, &transfer);
        assert_ok(&s.approve(proposal, id, 1, &MEMBER1, 1));
        assert_ok(&s.execute_sol(proposal, id));
    }
    s.assert_rent_returns(old[2], 2);
}

#[test]
fn multisig_proposal_rent_returns_after_the_vault_is_closed() {
    let mut s = Shared::single();
    s.arm_backup(5);
    assert_ok(&s.enable(&s.owner.clone(), 0));
    let old = s.propose(0, &s.sol_action(900));
    assert_ok(&s.start_recovery());
    s.warp(s.ready());
    assert_ok(&s.finish_recovery());

    s.accounts.get_mut(&s.vault.clone()).unwrap().lamports = rent(VAULT_LEN);
    assert_ok(&s.spend(6, &BACKUP, SPARE, &[8], &[AccountMeta::new(s.payer, false)]));
    assert_eq!(s.get(&s.vault).lamports, 0);
    s.accounts.insert(s.vault, empty_account(system_id(), 0));
    s.assert_rent_returns(old, 0);
}

#[test]
fn multisig_recovery_cannot_finish_in_the_enable_slot() {
    let mut s = Shared::single();
    s.arm_backup(0);
    assert_ok(&s.enable(&s.owner.clone(), 0));
    assert_ok(&s.start_recovery());
    assert_eq!(s.ready(), s.slot);
    assert_custom(&s.finish_recovery(), E_RECOVERY);
    s.warp(s.slot + 1);
    assert_ok(&s.finish_recovery());
}

#[test]
fn multisig_enable_refuses_a_pending_recovery() {
    let mut s = Shared::single();
    s.arm_backup(5);
    assert_ok(&s.start_recovery());
    let owner = s.owner;
    assert_custom(&s.enable(&owner, 0), E_RECOVERY);
    s.warp(s.ready() + 1);
    assert_custom(&s.enable(&owner, 0), E_RECOVERY);

    assert_ok(&s.spend(1, &owner, 0, &[5], &[]));
    assert_ok(&s.enable(&owner, 0));
}

#[test]
fn multisig_shared_vault_changes_its_backup_key_by_proposal() {
    let mut s = Shared::two_of_three();
    assert_custom(&s.stage(&MEMBER1, &BACKUP, SPARE), E_ED25519);
    let owner = s.owner;
    let staged = s.stage(&owner, &BACKUP, SPARE);
    assert_ok(&staged);
    println!("CU stage on a shared vault {}", staged.compute_units_consumed);
    assert_eq!(s.get(&s.vault).data[OFF_BACKUP_ED..OFF_BACKUP_ED + 32], [0u8; 32], "staging alone arms nothing");

    // The owner cannot commit it alone, and the staged key cannot become the spending key.
    assert_custom(&s.spend(1, &owner, 0, &backup_action(4, 5, &BACKUP, SPARE), &[]), E_MULTISIG);
    let mut rotate = vec![3u8];
    rotate.extend_from_slice(&pending_hash(&ed_pub(&BACKUP), &falcon_wire(SPARE)));
    assert_custom(&s.pass(0, &rotate), E_MULTISIG);

    let action = backup_action(ACTION_SET_BACKUP, 5, &BACKUP, SPARE);
    let proposal = s.propose(1, &action);
    assert_custom(&s.execute(proposal, 1, &[]), E_THRESHOLD);
    assert_ok(&s.approve(proposal, 1, 1, &MEMBER1, 1));

    // A different key staged after the approvals does not go in.
    assert_ok(&s.stage(&owner, &NEWCOMER, SPARE));
    assert_custom(&s.execute(proposal, 1, &[]), E_RECOVERY);
    assert_ok(&s.stage(&owner, &BACKUP, SPARE));
    let set = s.execute(proposal, 1, &[]);
    assert_ok(&set);
    println!("CU set backup via execute_proposal {}", set.compute_units_consumed);

    let data = s.get(&s.vault).data;
    assert_eq!(data[OFF_BACKUP_ED..OFF_BACKUP_ED + 32], ed_pub(&BACKUP));
    assert_eq!(data[OFF_MODE], MODE_MULTISIG);
    assert_eq!(data[52..84], ed_pub(&owner), "the vault key did not move");

    // The new backup works end to end.
    assert_ok(&s.start_recovery());
    s.warp(s.ready());
    assert_ok(&s.finish_recovery());
}

#[test]
fn multisig_signatures_do_not_replay_after_reenable() {
    let mut s = Shared::single();
    s.arm_backup(5);
    assert_ok(&s.enable(&s.owner.clone(), 0));
    s.accept_both();

    // The same members hold the same slots in both generations.
    let action = s.sol_action(900);
    let expiry = 250;
    let hash = proposal_action_hash(s.cfg_u64(OFF_MSIG_GENERATION), &action);
    let open_msg = msig_message_hash(s.vault.as_array(), TAG_CREATE_PROPOSAL, 1, 0, expiry, &hash);
    let sigs = falcon_sign(&[("open", 1, &open_msg)]);
    let open = |s: &Shared| {
        msig_ix(
            TAG_CREATE_PROPOSAL,
            1,
            0,
            expiry,
            ed_sign(&MEMBER1, &open_msg),
            sig_of(&sigs, "open"),
            &action,
            vec![
                AccountMeta::new(s.vault, false),
                AccountMeta::new(s.msig, false),
                AccountMeta::new(s.proposal(0), false),
                AccountMeta::new(s.payer, true),
                AccountMeta::new_readonly(system_id(), false),
            ],
        )
    };
    let first = open(&s);
    assert_ok(&s.run(&first));

    assert_ok(&s.start_recovery());
    s.warp(s.ready());
    assert_ok(&s.finish_recovery());
    assert_ok(&s.enable(&BACKUP, SPARE));
    s.accept_both();

    assert!(s.slot < expiry);
    let replay = open(&s);
    assert_custom(&s.run(&replay), E_ED25519);
}

#[test]
fn multisig_create_proposal_survives_prefunded_pda() {
    let mut s = Shared::two_of_three();
    let next = s.proposal(0);
    // Anyone can dust the next proposal address. CreateAccount alone would fail.
    s.accounts.insert(next, empty_account(system_id(), 1));
    let action = s.sol_action(42);
    let proposal = s.propose(0, &action);
    assert_eq!(proposal, next);
    assert_eq!(s.get(&proposal).data.len(), PROP_LEN);
    assert!(s.get(&proposal).lamports >= rent(PROP_LEN));
}
