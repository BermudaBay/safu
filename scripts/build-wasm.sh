#!/usr/bin/env bash
# Regenerates sdk/src/wasm from sdk/wasm/signer; --docker uses sdk/wasm/Dockerfile.
set -euo pipefail
cd "$(dirname "$0")/../sdk"
mkdir -p wasm/target
OUT=$(mktemp -d wasm/target/artifacts.XXXXXX)
if [ "${1:-}" = "--docker" ]; then
  DOCKER=${DOCKER:-$(command -v docker || command -v podman)}
  "$DOCKER" build -f wasm/Dockerfile --target artifacts -o "type=local,dest=$OUT" wasm
else
  if ! "${WASM_OPT:-wasm-opt}" --version | grep -Eq '^wasm-opt version 117( |$)'; then
    echo "wasm-opt must be binaryen version 117" >&2
    exit 1
  fi
  REGISTRY=${CARGO_HOME:-$HOME/.cargo}/registry/src
  (cd wasm && RUSTFLAGS="--remap-path-prefix=$PWD=/wasm --remap-path-prefix=$REGISTRY=/cargo" \
    cargo build --release --locked --lib -p lean-sphincs-signer --target wasm32-unknown-unknown)
  "${WASM_BINDGEN:-wasm-bindgen}" --target web --omit-default-module-path --out-dir "$OUT" \
    wasm/target/wasm32-unknown-unknown/release/lean_sphincs_signer.wasm
  "${WASM_OPT:-wasm-opt}" -Oz --enable-bulk-memory --enable-multivalue --enable-reference-types \
    --enable-mutable-globals --enable-nontrapping-float-to-int --enable-sign-ext "$OUT/lean_sphincs_signer_bg.wasm" -o "$OUT/lean_sphincs_signer_bg.wasm"
fi
cp "$OUT/lean_sphincs_signer.js" "$OUT/lean_sphincs_signer.d.ts" src/wasm/
node ../scripts/gen-inline.mjs "$OUT/lean_sphincs_signer_bg.wasm" src/wasm/lean_sphincs_signer_inline.ts
