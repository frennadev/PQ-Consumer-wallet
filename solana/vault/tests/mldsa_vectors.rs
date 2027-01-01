//! Official ML-DSA-44 verify vectors (Project Wycheproof + NIST ACVP), checked
//! with the same `solana-ml-dsa` prepared-key path the vault uses on spend.
//! Empty-context cases match Noble `ml_dsa44` and the vault's FIPS 204 context.

use serde_json::Value;
use solana_ml_dsa::ml_dsa_44::{Signature, VerifyingKey};

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect()
}

fn wycheproof_groups() -> Vec<Value> {
    serde_json::from_str(include_str!("fixtures/wycheproof_mldsa44_verify.json")).unwrap()
}

fn acvp_cases() -> Vec<Value> {
    serde_json::from_str(include_str!("fixtures/acvp_mldsa44_sigver.json")).unwrap()
}

#[test]
fn wycheproof_prepared_key_verify() {
    let mut seen = [0usize; 2];
    let mut wrong_length = 0;
    for group in wycheproof_groups() {
        let key = VerifyingKey::<false>::try_from(&unhex(group["publicKey"].as_str().unwrap())[..]);
        let prepared = key.as_ref().ok().map(VerifyingKey::prepare);
        for case in group["tests"].as_array().unwrap() {
            let expected = match case["result"].as_str().unwrap() {
                "valid" => true,
                "invalid" => false,
                other => panic!("tcId {}: unexpected result {other}", case["tcId"]),
            };
            let msg = unhex(case["msg"].as_str().unwrap());
            let ctx = case
                .get("ctx")
                .map_or(Vec::new(), |c| unhex(c.as_str().unwrap()));
            let (Ok(key), Some(prepared), Ok(sig)) = (
                &key,
                &prepared,
                Signature::try_from(&unhex(case["sig"].as_str().unwrap())[..]),
            ) else {
                assert!(!expected, "tcId {}: {}", case["tcId"], case["comment"]);
                wrong_length += 1;
                seen[0] += 1;
                continue;
            };
            assert_eq!(
                prepared.verify_with_context(&msg, &ctx, &sig).is_ok(),
                expected,
                "tcId {}: {}",
                case["tcId"],
                case["comment"]
            );
            assert_eq!(
                key.verify_with_context(&msg, &ctx, &sig).is_ok(),
                expected,
                "raw key, tcId {}: {}",
                case["tcId"],
                case["comment"]
            );
            seen[expected as usize] += 1;
        }
    }
    assert_eq!(seen, [103, 77], "103 invalid and 77 valid Wycheproof cases");
    assert_eq!(wrong_length, 7);
}

#[test]
fn acvp_external_pure_prepared_key_verify() {
    let mut seen = [0usize; 2];
    for case in acvp_cases()
        .iter()
        .filter(|c| c["interface"] == "external" && c["preHash"] == "pure")
    {
        let pk: [u8; 1312] = unhex(case["pk"].as_str().unwrap()).try_into().unwrap();
        let sig: [u8; 2420] = unhex(case["signature"].as_str().unwrap()).try_into().unwrap();
        let prepared = VerifyingKey::<false>::from_bytes(&pk).prepare();
        let signature = Signature::from_bytes(&sig);
        let ctx = unhex(case["context"].as_str().unwrap());
        let msg = unhex(case["message"].as_str().unwrap());
        let expected = case["testPassed"].as_bool().unwrap();
        assert_eq!(
            prepared.verify_with_context(&msg, &ctx, &signature).is_ok(),
            expected,
            "tcId {}: {}",
            case["tcId"],
            case["reason"]
        );
        seen[expected as usize] += 1;
    }
    assert_eq!(seen, [12, 3], "3 valid and 12 modified ACVP external-pure cases");
}

#[test]
fn empty_context_matches_vault_path() {
    // Vault spends call verify(msg) with an empty FIPS 204 context. Pick the
    // Wycheproof empty-context valids and confirm prepared verify() agrees.
    let mut valids = 0;
    let mut invalids = 0;
    for group in wycheproof_groups() {
        let Ok(key) = VerifyingKey::<false>::try_from(&unhex(group["publicKey"].as_str().unwrap())[..]) else {
            continue;
        };
        let prepared = key.prepare();
        for case in group["tests"].as_array().unwrap() {
            let ctx = case.get("ctx").map_or(String::new(), |c| c.as_str().unwrap().to_string());
            if !ctx.is_empty() {
                continue;
            }
            let Ok(sig) = Signature::try_from(&unhex(case["sig"].as_str().unwrap())[..]) else {
                continue;
            };
            let msg = unhex(case["msg"].as_str().unwrap());
            let expected = case["result"].as_str().unwrap() == "valid";
            assert_eq!(prepared.verify(&msg, &sig).is_ok(), expected, "tcId {}", case["tcId"]);
            if expected {
                valids += 1;
            } else {
                invalids += 1;
            }
        }
    }
    assert!(valids > 0 && invalids > 0, "valids={valids} invalids={invalids}");
}
