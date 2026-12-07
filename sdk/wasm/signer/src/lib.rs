// SPDX-License-Identifier: MIT
//! leanSPHINCS as leanVM b813e67 implements it (`lean_sphincs`), over byte slices of checked lengths.

#![forbid(unsafe_code)]

use lean_sphincs::{LeanSphincsPublicKey, LeanSphincsSignature, Message, SigningKey};
use zeroize::{Zeroize, Zeroizing};

#[cfg(target_arch = "wasm32")]
mod wasm;

pub use lean_sphincs::{MESSAGE_LEN, PUB_KEY_SIZE, SECRET_KEY_LEN, SIG_SIZE};

const SCRUBBED_STACK_LEN: usize = 64 * 1024;

/// Why a call failed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    /// A seed of this many bytes, not [`SECRET_KEY_LEN`].
    SeedLength(usize),
    /// A message of this many bytes, not [`MESSAGE_LEN`].
    MessageLength(usize),
    /// A public key of this many bytes, not [`PUB_KEY_SIZE`].
    PublicKeyLength(usize),
    /// A signature of this many bytes, not [`SIG_SIZE`].
    SignatureLength(usize),
    /// A signature that did not verify under the key's public key, withheld.
    Unverified,
}

impl core::fmt::Display for Error {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        let (what, expected, got) = match *self {
            Error::SeedLength(got) => ("seed", SECRET_KEY_LEN, got),
            Error::MessageLength(got) => ("message", MESSAGE_LEN, got),
            Error::PublicKeyLength(got) => ("publicKey", PUB_KEY_SIZE, got),
            Error::SignatureLength(got) => ("signature", SIG_SIZE, got),
            Error::Unverified => return f.write_str("signature does not verify"),
        };
        write!(f, "{what}: expected {expected} bytes, got {got}")
    }
}

impl std::error::Error for Error {}

/// A boxed `SigningKey` with its top tree built once; calls wipe the stack they used, drop wipes the secrets.
pub struct Signer {
    key: Box<SigningKey>,
}

impl Signer {
    /// The key whose secret key `SK.seed` is the 32-byte `seed`.
    pub fn new(seed: &[u8]) -> Result<Self, Error> {
        if seed.len() != SECRET_KEY_LEN {
            return Err(Error::SeedLength(seed.len()));
        }
        let key = signing_key(seed);
        scrub_stack();
        Ok(Self { key })
    }

    /// The public key `PK.seed ‖ PK.root`.
    pub fn public_key(&self) -> [u8; PUB_KEY_SIZE] {
        self.key.public_key().to_bytes()
    }

    /// The deterministic signature of a 32-byte message, returned only if it verifies under the public key.
    pub fn sign(&self, message: &[u8]) -> Result<[u8; SIG_SIZE], Error> {
        let message = message_of(message)?;
        let signature = self.key.sign(&message);
        let verified = lean_sphincs::verify(self.key.public_key(), &message, &signature);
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

/// Whether a 7,740-byte signature of a 32-byte message verifies under a 32-byte public key.
pub fn verify(public_key: &[u8], message: &[u8], signature: &[u8]) -> Result<bool, Error> {
    let public_key = public_key
        .try_into()
        .map_err(|_| Error::PublicKeyLength(public_key.len()))?;
    let message = message_of(message)?;
    let signature = signature
        .try_into()
        .map_err(|_| Error::SignatureLength(signature.len()))?;
    Ok(lean_sphincs::verify(
        &LeanSphincsPublicKey::from_bytes(public_key),
        &message,
        &LeanSphincsSignature::from_bytes(signature),
    ))
}

fn message_of(message: &[u8]) -> Result<Message, Error> {
    message.try_into().map_err(|_| Error::MessageLength(message.len()))
}

#[inline(never)]
fn signing_key(seed: &[u8]) -> Box<SigningKey> {
    let mut secret_key = Zeroizing::new([0; SECRET_KEY_LEN]);
    secret_key.copy_from_slice(seed);
    Box::new(SigningKey::new(&secret_key))
}

#[inline(never)]
fn scrub_stack() {
    let mut stack = [0u8; SCRUBBED_STACK_LEN];
    stack.zeroize();
}
