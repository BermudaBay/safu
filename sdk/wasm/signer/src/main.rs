// SPDX-License-Identifier: MIT
//! Deterministic leanSPHINCS keys, signatures and verdicts on hex arguments for forge's `vm.ffi`, for test keys only.

use lean_sphincs_signer::{Signer, key_gen, verify};
use std::process::ExitCode;

const USAGE: &str = "usage: lean-sphincs-signer keygen <seed32> | sign <seed32> <message32> \
| verify <publicKey32> <message32> <signature7740>";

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
    match args {
        ["keygen", seed] => Ok(hex(&key_gen(&unhex("seed", seed)?).map_err(|e| e.to_string())?)),
        ["sign", seed, message] => {
            let signer = Signer::new(&unhex("seed", seed)?).map_err(|e| e.to_string())?;
            let signature = signer.sign(&unhex("message", message)?).map_err(|e| e.to_string())?;
            Ok(hex(&signature))
        }
        ["verify", public_key, message, signature] => {
            let (public_key, message) = (unhex("publicKey", public_key)?, unhex("message", message)?);
            let valid = verify(&public_key, &message, &unhex("signature", signature)?).map_err(|e| e.to_string())?;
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
