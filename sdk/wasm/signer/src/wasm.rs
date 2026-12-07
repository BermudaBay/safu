// SPDX-License-Identifier: MIT

use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

fn js_error(error: crate::Error) -> JsError {
    JsError::new(&error.to_string())
}

/// A key in wasm memory, the only copy of SK.seed and SK.prf, which `free()` wipes; values derived in signing may stay.
#[wasm_bindgen(js_name = Signer)]
pub struct WasmSigner(crate::Signer);

#[wasm_bindgen(js_class = Signer)]
impl WasmSigner {
    /// The key of a 32-byte seed, the whole secret key; the seed's copy in wasm memory is wiped.
    #[wasm_bindgen(constructor)]
    pub fn new(seed: Vec<u8>) -> Result<WasmSigner, JsError> {
        let seed = Zeroizing::new(seed);
        crate::Signer::new(seed.as_slice()).map(WasmSigner).map_err(js_error)
    }

    /// The 32-byte public key `PK.seed ‖ PK.root`.
    #[wasm_bindgen(js_name = publicKey)]
    pub fn public_key(&self) -> Vec<u8> {
        self.0.public_key().to_vec()
    }

    /// The 7,740-byte signature of a 32-byte message, verified before it is returned.
    pub fn sign(&self, message: &[u8]) -> Result<Vec<u8>, JsError> {
        self.0
            .sign(message)
            .map(|signature| signature.to_vec())
            .map_err(js_error)
    }
}

/// The 32-byte public key `PK.seed ‖ PK.root` of a 32-byte seed, leaving no copy of the seed in wasm memory.
#[wasm_bindgen(js_name = keyGen)]
pub fn key_gen(seed: Vec<u8>) -> Result<Vec<u8>, JsError> {
    let seed = Zeroizing::new(seed);
    crate::key_gen(seed.as_slice())
        .map(|public_key| public_key.to_vec())
        .map_err(js_error)
}

/// Whether a 7,740-byte signature of a 32-byte message verifies under a 32-byte public key; any other length throws.
#[wasm_bindgen]
pub fn verify(public_key: &[u8], message: &[u8], signature: &[u8]) -> Result<bool, JsError> {
    crate::verify(public_key, message, signature).map_err(js_error)
}
