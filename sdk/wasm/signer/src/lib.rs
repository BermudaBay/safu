// SPDX-License-Identifier: MIT
//! leanSPHINCS over byte slices of checked lengths, in two parameter sets: [`n20`], ethereum/lean-sphincs b8baf1b's
//! `leanSPHINCS:160-v1` on leanVM ae8153d (Safu 2.0.6's owners, the crate root re-exports it), and [`n16`], leanVM
//! b813e67's (Safu 2.0.5's owners, which sign their Safe's upgrade). One 32-byte seed is the whole secret key of a key
//! in each.

#![forbid(unsafe_code)]

use zeroize::Zeroize;

#[cfg(target_arch = "wasm32")]
mod wasm;

/// Bytes of a seed, `SK.seed`, in both parameter sets.
pub const SECRET_KEY_LEN: usize = 32;

const SCRUBBED_STACK_LEN: usize = 64 * 1024;

/// Why a call failed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    /// An input of the wrong length: its name, the bytes expected and the bytes given.
    Length {
        input: &'static str,
        expected: usize,
        got: usize,
    },
    /// A signature that did not verify under the key's public key, withheld.
    Unverified,
}

impl core::fmt::Display for Error {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match *self {
            Error::Length { input, expected, got } => write!(f, "{input}: expected {expected} bytes, got {got}"),
            Error::Unverified => f.write_str("signature does not verify"),
        }
    }
}

impl std::error::Error for Error {}

fn fixed<const LEN: usize>(input: &'static str, bytes: &[u8]) -> Result<[u8; LEN], Error> {
    bytes.try_into().map_err(|_| Error::Length {
        input,
        expected: LEN,
        got: bytes.len(),
    })
}

#[inline(never)]
fn scrub_stack() {
    let mut stack = [0u8; SCRUBBED_STACK_LEN];
    stack.zeroize();
}

macro_rules! scheme {
    ($(#[$doc:meta])* $scheme:ident, $lean:ident) => {
        $(#[$doc])*
        pub mod $scheme {
            use crate::{Error, SECRET_KEY_LEN, fixed, scrub_stack};
            use $lean::{LeanSphincsPublicKey, LeanSphincsSignature, SigningKey};
            pub use $lean::{MESSAGE_LEN, PUB_KEY_SIZE, SIG_SIZE};
            use zeroize::Zeroizing;

            const _: () = assert!($lean::SECRET_KEY_LEN == SECRET_KEY_LEN);

            /// A boxed `SigningKey` with its kept top tree built once; calls wipe the stack they used, drop wipes the
            /// secrets.
            pub struct Signer {
                key: Box<SigningKey>,
            }

            impl Signer {
                /// The key whose secret key `SK.seed` is the 32-byte `seed`.
                pub fn new(seed: &[u8]) -> Result<Self, Error> {
                    let key = signing_key(seed)?;
                    scrub_stack();
                    Ok(Self { key })
                }

                /// The public key `PK.seed ‖ PK.root`.
                pub fn public_key(&self) -> [u8; PUB_KEY_SIZE] {
                    self.key.public_key().to_bytes()
                }

                /// The deterministic signature of a message, returned only if it verifies under the public key.
                pub fn sign(&self, message: &[u8]) -> Result<[u8; SIG_SIZE], Error> {
                    let message = fixed::<MESSAGE_LEN>("message", message)?;
                    let signature = self.key.sign(&message);
                    let verified = $lean::verify(self.key.public_key(), &message, &signature);
                    scrub_stack();
                    if !verified {
                        return Err(Error::Unverified);
                    }
                    Ok(signature.to_bytes())
                }
            }

            /// The public key `PK.seed ‖ PK.root` of the 32-byte seed `SK.seed`.
            pub fn key_gen(seed: &[u8]) -> Result<[u8; PUB_KEY_SIZE], Error> {
                Signer::new(seed).map(|signer| signer.public_key())
            }

            /// Whether a signature of a message verifies under a public key; an input of any other length is an
            /// error.
            pub fn verify(public_key: &[u8], message: &[u8], signature: &[u8]) -> Result<bool, Error> {
                let public_key = fixed::<PUB_KEY_SIZE>("publicKey", public_key)?;
                let message = fixed::<MESSAGE_LEN>("message", message)?;
                let signature = fixed::<SIG_SIZE>("signature", signature)?;
                Ok($lean::verify(
                    &LeanSphincsPublicKey::from_bytes(&public_key),
                    &message,
                    &LeanSphincsSignature::from_bytes(&signature),
                ))
            }

            #[inline(never)]
            fn signing_key(seed: &[u8]) -> Result<Box<SigningKey>, Error> {
                let secret_key = Zeroizing::new(fixed::<SECRET_KEY_LEN>("seed", seed)?);
                Ok(Box::new(SigningKey::new(&secret_key)))
            }
        }
    };
}

scheme!(
    /// leanSPHINCS as ethereum/lean-sphincs b8baf1b specifies it, `leanSPHINCS:160-v1`, on leanVM ae8153d with
    /// `n20.patch`: 40-byte public keys and messages, 6,772-byte signatures, at most 130,687 signing requests a key.
    n20,
    lean_sphincs
);

scheme!(
    /// leanSPHINCS as leanVM b813e67 implements it, the keys of Safu 2.0.5's owners: 32-byte public keys and messages,
    /// 7,740-byte signatures.
    n16,
    lean_sphincs_n16
);

pub use n20::{MESSAGE_LEN, PUB_KEY_SIZE, SIG_SIZE, Signer, key_gen, verify};
