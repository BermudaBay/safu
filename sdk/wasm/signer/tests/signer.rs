// SPDX-License-Identifier: MIT

use lean_sphincs_signer::{Error, n16, n20};
use std::process::{Command, Output};

/// One parameter set: its name for the CLI, its lengths, its calls and its known answer.
struct Scheme {
    name: &'static str,
    known_answer: &'static str,
    public_key_len: usize,
    message_len: usize,
    signature_len: usize,
    /// The signature bytes of the top layer's path that depend on the signed leaf: all of it in n16, the kept
    /// subtree's 10 nodes in n20 (the 10 surrogates after them are the same in every signature).
    top_path: core::ops::Range<usize>,
    /// Signature bytes worth a flipped bit: the randomizer, a FORS secret, the last FORS node, then each layer's
    /// counter (first and last byte), first chain value and first path node, n20's first surrogate, and the last
    /// byte.
    tampered: &'static [usize],
    key_gen: fn(&[u8]) -> Result<Vec<u8>, Error>,
    sign: fn(&[u8], &[u8]) -> Result<Vec<u8>, Error>,
    upstream_sign: fn(&[u8], &[u8]) -> Vec<u8>,
    held: fn(&[u8]) -> Box<dyn Fn(&[u8]) -> Result<Vec<u8>, Error>>,
    verify: fn(&[u8], &[u8], &[u8]) -> Result<bool, Error>,
}

const N20: Scheme = Scheme {
    name: "n20",
    known_answer: include_str!("../../vendor/leanvm/lean_sphincs/tests/lean_sphincs/known_answer.hex"),
    public_key_len: 40,
    message_len: 40,
    signature_len: 6772,
    top_path: 6372..6572,
    tampered: &[
        0, 20, 3759, 3760, 3763, 3764, 4564, 4664, 4667, 4668, 5468, 5568, 5571, 5572, 6372, 6572, 6771,
    ],
    key_gen: |seed| n20::key_gen(seed).map(Vec::from),
    sign: |seed, message| n20::Signer::new(seed)?.sign(message).map(Vec::from),
    upstream_sign: |seed, message| {
        lean_sphincs::sign(seed.try_into().unwrap(), message.try_into().unwrap())
            .to_bytes()
            .to_vec()
    },
    held: |seed| {
        let signer = n20::Signer::new(seed).unwrap();
        Box::new(move |message| signer.sign(message).map(Vec::from))
    },
    verify: n20::verify,
};

const N16: Scheme = Scheme {
    name: "n16",
    known_answer: include_str!("../../vendor/leanvm-b813e67/lean_sphincs/tests/lean_sphincs/known_answer.hex"),
    public_key_len: 32,
    message_len: 32,
    signature_len: 7740,
    top_path: 7580..7740,
    tampered: &[
        0, 16, 4239, 4240, 4243, 4244, 5268, 5396, 5399, 5400, 6424, 6552, 6555, 6556, 7580, 7739,
    ],
    key_gen: |seed| n16::key_gen(seed).map(Vec::from),
    sign: |seed, message| n16::Signer::new(seed)?.sign(message).map(Vec::from),
    upstream_sign: |seed, message| {
        lean_sphincs_n16::sign(seed.try_into().unwrap(), message.try_into().unwrap())
            .to_bytes()
            .to_vec()
    },
    held: |seed| {
        let signer = n16::Signer::new(seed).unwrap();
        Box::new(move |message| signer.sign(message).map(Vec::from))
    },
    verify: n16::verify,
};

const SCHEMES: [&Scheme; 2] = [&N20, &N16];

impl Scheme {
    fn message(&self) -> Vec<u8> {
        (0..self.message_len).map(|i| (7 * i + 3) as u8).collect()
    }

    fn known_answer(&self) -> (Vec<u8>, Vec<u8>) {
        let mut lines = self.known_answer.lines();
        (unhex(lines.next().unwrap()), unhex(lines.next().unwrap()))
    }

    fn cli(&self, args: &[&str]) -> Output {
        cli(&[&["--scheme", self.name], args].concat())
    }
}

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

fn length(input: &'static str, expected: usize, got: usize) -> Error {
    Error::Length { input, expected, got }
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
fn the_crate_root_is_n20() {
    assert_eq!(
        (
            lean_sphincs_signer::PUB_KEY_SIZE,
            lean_sphincs_signer::MESSAGE_LEN,
            lean_sphincs_signer::SIG_SIZE
        ),
        (40, 40, 6772)
    );
    assert_eq!((n16::PUB_KEY_SIZE, n16::MESSAGE_LEN, n16::SIG_SIZE), (32, 32, 7740));
    let message = N20.message();
    let signature = lean_sphincs_signer::Signer::new(&seed())
        .unwrap()
        .sign(&message)
        .unwrap();
    assert_eq!(signature[..], N20.known_answer().1[..]);
    let public_key = lean_sphincs_signer::key_gen(&seed()).unwrap();
    assert_eq!(lean_sphincs_signer::verify(&public_key, &message, &signature), Ok(true));
}

#[test]
fn signer_reproduces_the_vendored_known_answers() {
    for scheme in SCHEMES {
        let (public_key, signature) = scheme.known_answer();
        assert_eq!(
            (public_key.len(), signature.len()),
            (scheme.public_key_len, scheme.signature_len)
        );
        assert_eq!((scheme.key_gen)(&seed()).unwrap(), public_key, "{}", scheme.name);
        assert_eq!(
            (scheme.sign)(&seed(), &scheme.message()).unwrap(),
            signature,
            "{}",
            scheme.name
        );
        assert_eq!(
            (scheme.held)(&seed())(&scheme.message()).unwrap(),
            signature,
            "{}",
            scheme.name
        );
    }
}

#[test]
fn one_seed_has_a_different_key_in_each_scheme() {
    for seed in [seed(), [0; 32], [0xff; 32]] {
        let (key20, key16) = ((N20.key_gen)(&seed).unwrap(), (N16.key_gen)(&seed).unwrap());
        assert_eq!((key20.len(), key16.len()), (40, 32));
        assert_ne!(key20[..20], key16[..16]);
    }
}

#[test]
fn a_held_signer_signs_every_message_as_a_fresh_key_does() {
    for scheme in SCHEMES {
        let held = (scheme.held)(&seed());
        let public_key = (scheme.key_gen)(&seed()).unwrap();
        let messages = [
            scheme.message(),
            vec![0; scheme.message_len],
            vec![0xff; scheme.message_len],
            scheme.message(),
        ];
        let signatures: Vec<_> = messages.iter().map(|message| held(message).unwrap()).collect();
        for (message, signature) in messages.iter().zip(&signatures) {
            assert_eq!(*signature, (scheme.sign)(&seed(), message).unwrap());
            assert_eq!(*signature, (scheme.upstream_sign)(&seed(), message));
            assert_eq!((scheme.verify)(&public_key, message, signature), Ok(true));
        }
        let top_path = |signature: &Vec<u8>| signature[scheme.top_path.clone()].to_vec();
        assert_ne!(top_path(&signatures[0]), top_path(&signatures[1]), "{}", scheme.name);
        assert_ne!(top_path(&signatures[0]), top_path(&signatures[2]), "{}", scheme.name);
        assert_ne!(top_path(&signatures[1]), top_path(&signatures[2]), "{}", scheme.name);
    }
}

#[test]
fn signature_verifies_only_under_its_key_message_and_scheme() {
    for scheme in SCHEMES {
        let (message, other) = (vec![9; scheme.message_len], vec![8; scheme.message_len]);
        let public_key = (scheme.key_gen)(&[7; 32]).unwrap();
        let signature = (scheme.sign)(&[7; 32], &message).unwrap();
        assert_eq!((scheme.verify)(&public_key, &message, &signature), Ok(true));
        assert_eq!((scheme.verify)(&public_key, &other, &signature), Ok(false));
        let other_key = (scheme.key_gen)(&[6; 32]).unwrap();
        assert_eq!((scheme.verify)(&other_key, &message, &signature), Ok(false));
    }
    let (key16, sig16) = ((N16.key_gen)(&seed()).unwrap(), (N16.sign)(&seed(), &[1; 32]).unwrap());
    assert_eq!(n20::verify(&key16, &[1; 32], &sig16), Err(length("publicKey", 40, 32)));
}

#[test]
fn tampered_signature_or_public_key_is_rejected() {
    for scheme in SCHEMES {
        let (public_key, signature) = scheme.known_answer();
        let message = scheme.message();
        for &at in scheme.tampered {
            let mut tampered = signature.clone();
            tampered[at] ^= 1;
            assert_eq!(
                (scheme.verify)(&public_key, &message, &tampered),
                Ok(false),
                "{} signature byte {at}",
                scheme.name
            );
        }
        for at in [0, scheme.public_key_len / 2, scheme.public_key_len - 1] {
            let mut tampered = public_key.clone();
            tampered[at] ^= 1;
            assert_eq!(
                (scheme.verify)(&tampered, &message, &signature),
                Ok(false),
                "{} public key byte {at}",
                scheme.name
            );
        }
    }
}

#[test]
fn n20_rejects_the_vendored_reject_cases() {
    let cases = include_str!("../../vendor/leanvm/lean_sphincs/tests/lean_sphincs/known_answer_rejects.hex");
    assert_eq!(cases.lines().count(), 21);
    for line in cases.lines() {
        let mut fields = line.split(' ');
        let name = fields.next().unwrap();
        let [public_key, message, signature] = [(); 3].map(|_| unhex(fields.next().unwrap()));
        assert_eq!(n20::verify(&public_key, &message, &signature), Ok(false), "{name}");
    }
}

#[test]
fn inputs_of_the_wrong_length_are_errors() {
    for scheme in SCHEMES {
        let (public_key, signature) = scheme.known_answer();
        let message = scheme.message();
        let (pk_len, m_len, sig_len) = (scheme.public_key_len, scheme.message_len, scheme.signature_len);
        assert_eq!((scheme.key_gen)(&[0; 31]), Err(length("seed", 32, 31)));
        assert_eq!((scheme.key_gen)(&[0; 33]), Err(length("seed", 32, 33)));
        assert_eq!((scheme.sign)(&[0; 31], &message).err(), Some(length("seed", 32, 31)));
        assert_eq!(
            (scheme.held)(&seed())(&message[1..]),
            Err(length("message", m_len, m_len - 1))
        );
        assert_eq!(
            (scheme.verify)(&public_key[1..], &message, &signature),
            Err(length("publicKey", pk_len, pk_len - 1))
        );
        assert_eq!(
            (scheme.verify)(&public_key, &[&message[..], &[0]].concat(), &signature),
            Err(length("message", m_len, m_len + 1))
        );
        assert_eq!(
            (scheme.verify)(&public_key, &message, &signature[1..]),
            Err(length("signature", sig_len, sig_len - 1))
        );
        assert_eq!(
            (scheme.verify)(&public_key, &message, &[&signature[..], &[0]].concat()),
            Err(length("signature", sig_len, sig_len + 1))
        );
    }
}

#[test]
fn errors_name_the_input_and_both_lengths_or_the_failed_verification() {
    assert_eq!(length("seed", 32, 31).to_string(), "seed: expected 32 bytes, got 31");
    assert_eq!(
        length("message", 40, 0).to_string(),
        "message: expected 40 bytes, got 0"
    );
    assert_eq!(
        length("signature", 6772, 7740).to_string(),
        "signature: expected 6772 bytes, got 7740"
    );
    assert_eq!(Error::Unverified.to_string(), "signature does not verify");
}

#[test]
fn cli_keygen_and_sign_print_the_known_answer() {
    for scheme in SCHEMES {
        let (public_key, signature) = scheme.known_answer();
        assert_eq!(stdout(scheme.cli(&["keygen", &hex(&seed())])), hex(&public_key));
        assert_eq!(stdout(scheme.cli(&["keygen", &hex(&seed())[2..]])), hex(&public_key));
        assert_eq!(
            stdout(scheme.cli(&["sign", &hex(&seed()), &hex(&scheme.message())])),
            hex(&signature)
        );
    }
    let (public_key, signature) = N20.known_answer();
    assert_eq!(stdout(cli(&["keygen", &hex(&seed())])), hex(&public_key));
    assert_eq!(
        stdout(cli(&["sign", &hex(&seed()), &hex(&N20.message())])),
        hex(&signature)
    );
}

#[test]
fn cli_verify_prints_the_verdict() {
    for scheme in SCHEMES {
        let (public_key, mut signature) = scheme.known_answer();
        let message = hex(&scheme.message());
        assert_eq!(
            stdout(scheme.cli(&["verify", &hex(&public_key), &message, &hex(&signature)])),
            "true"
        );
        signature[100] ^= 1;
        assert_eq!(
            stdout(scheme.cli(&["verify", &hex(&public_key), &message, &hex(&signature)])),
            "false"
        );
    }
}

#[test]
fn cli_rejects_bad_arguments_with_exit_code_2() {
    let usage = "usage: lean-sphincs-signer [--scheme n20|n16] keygen <seed32> | sign <seed32> <message> \
| verify <publicKey> <message> <signature>\n";
    assert_eq!(stderr(cli(&[])), usage);
    assert_eq!(stderr(cli(&["keygen"])), usage);
    assert_eq!(stderr(cli(&["sign", &hex(&seed())])), usage);
    assert_eq!(stderr(cli(&["--scheme", "n17", "keygen", &hex(&seed())])), usage);
    assert_eq!(stderr(cli(&["--scheme", "n18", "keygen", &hex(&seed())])), usage);
    assert_eq!(stderr(cli(&["--scheme"])), usage);
    assert_eq!(stderr(cli(&["--scheme", "n16"])), usage);
    assert_eq!(stderr(cli(&["keygen", "0x0"])), "seed: not hex\n");
    assert_eq!(stderr(cli(&["keygen", "0xzz"])), "seed: not hex\n");
    assert_eq!(stderr(cli(&["sign", &hex(&seed()), "0x0g"])), "message: not hex\n");
    assert_eq!(
        stderr(cli(&["verify", &hex(&seed()), &hex(&seed()), "0x1"])),
        "signature: not hex\n"
    );
    assert_eq!(stderr(cli(&["keygen", "0x00"])), "seed: expected 32 bytes, got 1\n");
    assert_eq!(
        stderr(cli(&["sign", &hex(&seed()), &hex(&[0; 32])])),
        "message: expected 40 bytes, got 32\n"
    );
    assert_eq!(
        stderr(N16.cli(&["sign", &hex(&seed()), &hex(&[0; 36])])),
        "message: expected 32 bytes, got 36\n"
    );
    assert_eq!(
        stderr(cli(&["verify", "0x00", &hex(&N20.message()), "0x"])),
        "publicKey: expected 40 bytes, got 1\n"
    );
    assert_eq!(
        stderr(N16.cli(&["verify", "0x00", &hex(&N16.message()), "0x"])),
        "publicKey: expected 32 bytes, got 1\n"
    );
}

/// The vectors of ethereum/lean-sphincs da3cf13's own verifier tests (contracts/lean-sphincs/test/LeanSphincs.t.sol,
/// pinned by contracts/lean-sphincs/SHA256SUMS), made by its Python signer: each `test_python_` function passes a
/// public key, a message and a signature (`hex` literals, or those its helper `pythonKey0_0` returns) to `check`
/// (accepted) or, encoded for `verify`, to `refused` (rejected). Every verdict agrees, and the keys of the seeds
/// `09^32` and `07^32` and their signatures are reproduced byte for byte.
#[test]
fn n20_reproduces_lean_sphincs_da3cf13() {
    let source = include_str!("../../../../contracts/lean-sphincs/test/LeanSphincs.t.sol");
    let function = |name: &str| {
        let rest = &source[source.find(&format!("\n    function {name}(")).unwrap()..];
        &rest[..rest.find("\n    }\n").unwrap()]
    };
    let literal = |text: &str| unhex(&text[..text.find('"').unwrap()]);
    let (mut signed, mut accepted, mut rejected) = (0, 0, 0);
    for head in source.split("\n    function test_python_").skip(1) {
        let label = &head[..head.find('(').unwrap()];
        let body = function(&format!("test_python_{label}"));
        let accept = match (
            body.contains(&format!("check(\"python_{label}\", ")),
            body.contains("refused(abi.encodeCall(v.verify, ("),
        ) {
            (true, false) => true,
            (false, true) => false,
            _ => panic!("{label}: neither check nor refused"),
        };
        let mut inputs: Vec<Vec<u8>> = body.split("hex\"").skip(1).map(literal).collect();
        if inputs.is_empty() {
            let call = &body[body.find(") = ").unwrap() + 4..];
            let helper = function(&call[..call.find("();").unwrap()]);
            inputs = ["pk", "message", "sig"]
                .map(|name| {
                    let assignment = format!(" {name} = hex\"");
                    literal(&helper[helper.find(&assignment).unwrap() + assignment.len()..])
                })
                .into();
        }
        let [public_key, message, signature]: [Vec<u8>; 3] = inputs
            .try_into()
            .unwrap_or_else(|_| panic!("{label}: not a public key, message and signature"));
        assert_eq!(n20::verify(&public_key, &message, &signature), Ok(accept), "{label}");
        if accept {
            accepted += 1;
        } else {
            rejected += 1;
        }
        let seed = match label {
            "key0_0" | "key0_1" => [9u8; 32],
            "key1_2" | "key1_3" => [7u8; 32],
            _ => continue,
        };
        assert_eq!(n20::key_gen(&seed).unwrap()[..], public_key[..], "{label}");
        assert_eq!(
            n20::Signer::new(&seed).unwrap().sign(&message).unwrap()[..],
            signature[..],
            "{label}"
        );
        assert_eq!(stdout(N20.cli(&["keygen", &hex(&seed)])), hex(&public_key), "{label}");
        assert_eq!(
            stdout(N20.cli(&["sign", &hex(&seed), &hex(&message)])),
            hex(&signature),
            "{label}"
        );
        signed += 1;
    }
    assert_eq!((signed, accepted, rejected), (4, 10, 27));
}

/// The known answer of the normative specification, ethereum/lean-sphincs b8baf1b's formal/Tests/Spec.lean: the key of
/// the seed `80 81 .. 9f` (standard profile) and its signature of `a0 a1 .. c7` (lean_spec_known_answer.hex).
#[test]
fn n20_reproduces_the_lean_specification_known_answer() {
    let lines: Vec<Vec<u8>> = include_str!("lean_spec_known_answer.hex").lines().map(unhex).collect();
    let (public_key, signature) = (&lines[0], &lines[1]);
    let seed: [u8; 32] = core::array::from_fn(|i| 0x80 + i as u8);
    let message: [u8; 40] = core::array::from_fn(|i| 0xa0 + i as u8);
    assert_eq!(n20::key_gen(&seed).unwrap()[..], public_key[..]);
    assert_eq!(
        n20::Signer::new(&seed).unwrap().sign(&message).unwrap()[..],
        signature[..]
    );
    assert_eq!(stdout(N20.cli(&["keygen", &hex(&seed)])), hex(public_key));
    assert_eq!(stdout(N20.cli(&["sign", &hex(&seed), &hex(&message)])), hex(signature));
    assert_eq!(n20::verify(public_key, &message, signature), Ok(true));
}
