// SPDX-License-Identifier: MIT

use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

fn js_error(error: crate::Error) -> JsError {
    JsError::new(&error.to_string())
}

macro_rules! bindings {
    ($scheme:ident, $signer:ident, $js_signer:literal, $js_key_gen:literal, $key_gen:ident, $js_verify:literal, $verify:ident) => {
        /// A key in wasm memory, the only copy of SK.seed and SK.prf, which `free()` wipes; values derived in signing
        /// may stay.
        #[wasm_bindgen(js_name = $js_signer)]
        pub struct $signer(crate::$scheme::Signer);

        #[wasm_bindgen(js_class = $js_signer)]
        impl $signer {
            /// The key of a 32-byte seed, the whole secret key; the seed's copy in wasm memory is wiped.
            #[wasm_bindgen(constructor)]
            pub fn new(seed: Vec<u8>) -> Result<$signer, JsError> {
                let seed = Zeroizing::new(seed);
                crate::$scheme::Signer::new(seed.as_slice())
                    .map($signer)
                    .map_err(js_error)
            }

            /// The public key `PK.seed ‖ PK.root`.
            #[wasm_bindgen(js_name = publicKey)]
            pub fn public_key(&self) -> Vec<u8> {
                self.0.public_key().to_vec()
            }

            /// The signature of a message, verified before it is returned.
            pub fn sign(&self, message: &[u8]) -> Result<Vec<u8>, JsError> {
                self.0
                    .sign(message)
                    .map(|signature| signature.to_vec())
                    .map_err(js_error)
            }
        }

        /// The public key `PK.seed ‖ PK.root` of a 32-byte seed, leaving no copy of the seed in wasm memory.
        #[wasm_bindgen(js_name = $js_key_gen)]
        pub fn $key_gen(seed: Vec<u8>) -> Result<Vec<u8>, JsError> {
            let seed = Zeroizing::new(seed);
            crate::$scheme::key_gen(seed.as_slice())
                .map(|public_key| public_key.to_vec())
                .map_err(js_error)
        }

        /// Whether a signature of a message verifies under a public key; an input of any other length throws.
        #[wasm_bindgen(js_name = $js_verify)]
        pub fn $verify(public_key: &[u8], message: &[u8], signature: &[u8]) -> Result<bool, JsError> {
            crate::$scheme::verify(public_key, message, signature).map_err(js_error)
        }
    };
}

// ethereum/lean-sphincs b8baf1b's leanSPHINCS:160-v1: 40-byte public keys and messages, 6,772-byte signatures.
bindings!(n20, Signer, "Signer", "keyGen", key_gen, "verify", verify);

// leanVM b813e67's leanSPHINCS, Safu 2.0.5's owners: 32-byte public keys and messages, 7,740-byte signatures.
bindings!(
    n16,
    SignerN16,
    "SignerN16",
    "keyGenN16",
    key_gen_n16,
    "verifyN16",
    verify_n16
);
