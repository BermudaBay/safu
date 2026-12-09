// SPDX-License-Identifier: MIT
//! Deterministic leanSPHINCS keys, signatures and verdicts on hex arguments for forge's `vm.ffi`, for test keys only.

use lean_sphincs_signer::{Error, n16, n18};
use std::process::ExitCode;

const USAGE: &str = "usage: lean-sphincs-signer [--scheme n18|n16] keygen <seed32> | sign <seed32> <message> \
| verify <publicKey> <message> <signature>";

/// One parameter set's calls.
struct Scheme {
    key_gen: fn(&[u8]) -> Result<Vec<u8>, Error>,
    sign: fn(&[u8], &[u8]) -> Result<Vec<u8>, Error>,
    verify: fn(&[u8], &[u8], &[u8]) -> Result<bool, Error>,
}

const N18: Scheme = Scheme {
    key_gen: |seed| n18::key_gen(seed).map(Vec::from),
    sign: |seed, message| n18::Signer::new(seed)?.sign(message).map(Vec::from),
    verify: n18::verify,
};

const N16: Scheme = Scheme {
    key_gen: |seed| n16::key_gen(seed).map(Vec::from),
    sign: |seed, message| n16::Signer::new(seed)?.sign(message).map(Vec::from),
    verify: n16::verify,
};

fn hex(bytes: &[u8]) -> String {
    bytes
        .iter()
        .fold(String::from("0x"), |out, byte| out + &format!("{byte:02x}"))
}

fn unhex(name: &str, text: &str) -> Result<Vec<u8>, String> {
    let nibble = |digit: u8| char::from(digit).to_digit(16);
    text.strip_prefix("0x")
        .unwrap_or(text)
        .as_bytes()
        .chunks(2)
        .map(|pair| match *pair {
            [high, low] => Some((nibble(high)? << 4 | nibble(low)?) as u8),
            _ => None,
        })
        .collect::<Option<Vec<u8>>>()
        .ok_or_else(|| format!("{name}: not hex"))
}

fn run(args: &[&str]) -> Result<String, String> {
    let (scheme, args) = match args {
        ["--scheme", "n18", rest @ ..] => (&N18, rest),
        ["--scheme", "n16", rest @ ..] => (&N16, rest),
        ["--scheme", ..] => return Err(USAGE.into()),
        rest => (&N18, rest),
    };
    let failed = |error: Error| error.to_string();
    match *args {
        ["keygen", seed] => Ok(hex(&(scheme.key_gen)(&unhex("seed", seed)?).map_err(failed)?)),
        ["sign", seed, message] => {
            let (seed, message) = (unhex("seed", seed)?, unhex("message", message)?);
            Ok(hex(&(scheme.sign)(&seed, &message).map_err(failed)?))
        }
        ["verify", public_key, message, signature] => {
            let (public_key, message) = (unhex("publicKey", public_key)?, unhex("message", message)?);
            let signature = unhex("signature", signature)?;
            let valid = (scheme.verify)(&public_key, &message, &signature).map_err(failed)?;
            Ok(valid.to_string())
        }
        _ => Err(USAGE.into()),
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(&args.iter().map(String::as_str).collect::<Vec<_>>()) {
        Ok(out) => {
            print!("{out}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("{error}");
            ExitCode::from(2)
        }
    }
}
