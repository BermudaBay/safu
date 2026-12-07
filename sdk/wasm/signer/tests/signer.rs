// SPDX-License-Identifier: MIT

use lean_sphincs_signer::{Error, PUB_KEY_SIZE, SIG_SIZE, Signer, key_gen, verify};
use std::process::{Command, Output};

const KNOWN_ANSWER: &str = include_str!("../../vendor/leanvm/lean_sphincs/tests/lean_sphincs/known_answer.hex");
const TOP_PATH_LEN: usize = 10 * 16;

fn unhex(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap())
        .collect()
}

fn hex(bytes: &[u8]) -> String {
    bytes
        .iter()
        .fold(String::from("0x"), |out, byte| out + &format!("{byte:02x}"))
}

fn seed() -> [u8; 32] {
    std::array::from_fn(|i| (37 * i + 11) as u8)
}

fn message() -> [u8; 32] {
    std::array::from_fn(|i| (7 * i + 3) as u8)
}

fn known_answer() -> (Vec<u8>, Vec<u8>) {
    let mut lines = KNOWN_ANSWER.lines();
    (unhex(lines.next().unwrap()), unhex(lines.next().unwrap()))
}

fn cli(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_lean-sphincs-signer"))
        .args(args)
        .output()
        .unwrap()
}

fn stdout(output: Output) -> String {
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    String::from_utf8(output.stdout).unwrap()
}

fn stderr(output: Output) -> String {
    assert_eq!(output.status.code(), Some(2));
    assert!(output.stdout.is_empty());
    String::from_utf8(output.stderr).unwrap()
}

#[test]
fn signer_reproduces_the_leanvm_known_answer() {
    let (public_key, signature) = known_answer();
    let signer = Signer::new(&seed()).unwrap();
    assert_eq!(signer.public_key()[..], public_key[..]);
    assert_eq!(signer.sign(&message()).unwrap()[..], signature[..]);
    assert_eq!(key_gen(&seed()).unwrap()[..], public_key[..]);
}

#[test]
fn a_held_signer_signs_every_message_as_a_fresh_key_does() {
    let signer = Signer::new(&seed()).unwrap();
    let messages = [message(), [0; 32], [0xff; 32], message()];
    let signatures = messages.map(|message| signer.sign(&message).unwrap());
    for (message, signature) in messages.iter().zip(&signatures) {
        assert_eq!(signature[..], Signer::new(&seed()).unwrap().sign(message).unwrap()[..]);
        assert_eq!(signature[..], lean_sphincs::sign(&seed(), message).to_bytes()[..]);
        assert_eq!(verify(&signer.public_key(), message, signature), Ok(true));
    }
    let top_path = |signature: &[u8; SIG_SIZE]| signature[SIG_SIZE - TOP_PATH_LEN..].to_vec();
    assert_ne!(top_path(&signatures[0]), top_path(&signatures[1]));
    assert_ne!(top_path(&signatures[0]), top_path(&signatures[2]));
    assert_ne!(top_path(&signatures[1]), top_path(&signatures[2]));
}

#[test]
fn known_answer_verifies() {
    let (public_key, signature) = known_answer();
    assert_eq!(verify(&public_key, &message(), &signature), Ok(true));
}

#[test]
fn signature_verifies_only_under_its_key_and_message() {
    let signer = Signer::new(&[7; 32]).unwrap();
    let signature = signer.sign(&[9; 32]).unwrap();
    assert_eq!(verify(&signer.public_key(), &[9; 32], &signature), Ok(true));
    assert_eq!(verify(&signer.public_key(), &[8; 32], &signature), Ok(false));
    assert_eq!(verify(&key_gen(&[6; 32]).unwrap(), &[9; 32], &signature), Ok(false));
}

#[test]
fn tampered_signature_or_public_key_is_rejected() {
    let (public_key, signature) = known_answer();
    for at in [0, 16, 4239, 4240, 4244, 5268, 5396, 6552, 6556, 7580, SIG_SIZE - 1] {
        let mut tampered = signature.clone();
        tampered[at] ^= 1;
        assert_eq!(
            verify(&public_key, &message(), &tampered),
            Ok(false),
            "signature byte {at}"
        );
    }
    for at in [0, PUB_KEY_SIZE / 2, PUB_KEY_SIZE - 1] {
        let mut tampered = public_key.clone();
        tampered[at] ^= 1;
        assert_eq!(
            verify(&tampered, &message(), &signature),
            Ok(false),
            "public key byte {at}"
        );
    }
}

#[test]
fn inputs_of_the_wrong_length_are_errors() {
    let (public_key, signature) = known_answer();
    assert_eq!(Signer::new(&[0; 31]).err(), Some(Error::SeedLength(31)));
    assert_eq!(key_gen(&[0; 33]), Err(Error::SeedLength(33)));
    assert_eq!(
        Signer::new(&seed()).unwrap().sign(&[0; 31]),
        Err(Error::MessageLength(31))
    );
    assert_eq!(
        verify(&public_key[1..], &message(), &signature),
        Err(Error::PublicKeyLength(31))
    );
    assert_eq!(verify(&public_key, &[0; 33], &signature), Err(Error::MessageLength(33)));
    assert_eq!(
        verify(&public_key, &message(), &signature[1..]),
        Err(Error::SignatureLength(SIG_SIZE - 1))
    );
    assert_eq!(
        verify(&public_key, &message(), &[&signature[..], &[0]].concat()),
        Err(Error::SignatureLength(SIG_SIZE + 1))
    );
}

#[test]
fn errors_name_the_input_and_both_lengths_or_the_failed_verification() {
    assert_eq!(Error::SeedLength(31).to_string(), "seed: expected 32 bytes, got 31");
    assert_eq!(Error::MessageLength(0).to_string(), "message: expected 32 bytes, got 0");
    assert_eq!(
        Error::PublicKeyLength(64).to_string(),
        "publicKey: expected 32 bytes, got 64"
    );
    assert_eq!(
        Error::SignatureLength(7739).to_string(),
        "signature: expected 7740 bytes, got 7739"
    );
    assert_eq!(Error::Unverified.to_string(), "signature does not verify");
}

#[test]
fn cli_keygen_and_sign_print_the_known_answer() {
    let (public_key, signature) = known_answer();
    assert_eq!(stdout(cli(&["keygen", &hex(&seed())])), hex(&public_key));
    assert_eq!(stdout(cli(&["keygen", &hex(&seed())[2..]])), hex(&public_key));
    assert_eq!(stdout(cli(&["sign", &hex(&seed()), &hex(&message())])), hex(&signature));
}

#[test]
fn cli_verify_prints_the_verdict() {
    let (public_key, mut signature) = known_answer();
    assert_eq!(
        stdout(cli(&["verify", &hex(&public_key), &hex(&message()), &hex(&signature)])),
        "true"
    );
    signature[100] ^= 1;
    assert_eq!(
        stdout(cli(&["verify", &hex(&public_key), &hex(&message()), &hex(&signature)])),
        "false"
    );
}

#[test]
fn cli_rejects_bad_arguments_with_exit_code_2() {
    let usage = "usage: lean-sphincs-signer keygen <seed32> | sign <seed32> <message32> \
| verify <publicKey32> <message32> <signature7740>\n";
    assert_eq!(stderr(cli(&[])), usage);
    assert_eq!(stderr(cli(&["keygen"])), usage);
    assert_eq!(stderr(cli(&["sign", &hex(&seed())])), usage);
    assert_eq!(stderr(cli(&["keygen", "0x0"])), "seed: not hex\n");
    assert_eq!(stderr(cli(&["keygen", "0xzz"])), "seed: not hex\n");
    assert_eq!(stderr(cli(&["sign", &hex(&seed()), "0x0g"])), "message: not hex\n");
    assert_eq!(
        stderr(cli(&["verify", &hex(&message()), &hex(&message()), "0x1"])),
        "signature: not hex\n"
    );
    assert_eq!(stderr(cli(&["keygen", "0x00"])), "seed: expected 32 bytes, got 1\n");
    assert_eq!(
        stderr(cli(&["sign", &hex(&seed()), "0x00"])),
        "message: expected 32 bytes, got 1\n"
    );
    assert_eq!(
        stderr(cli(&["verify", "0x00", &hex(&message()), "0x"])),
        "publicKey: expected 32 bytes, got 1\n"
    );
}
