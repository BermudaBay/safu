#!/usr/bin/env bash
# Regenerates src/wasm/ (wasm-bindgen glue + inlined wasm) from wasm/leansphincs.
# Local: Rust pinned by wasm/rust-toolchain.toml, wasm-bindgen 0.2.130, wasm-opt (binaryen 117).
# --docker: the same build in wasm/Dockerfile (docker or podman), no host Rust.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=src/wasm
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
if [ "${1:-}" = "--docker" ]; then
  DOCKER=${DOCKER:-$(command -v docker || command -v podman)}
  "$DOCKER" build -f wasm/Dockerfile --target artifacts -o "type=local,dest=$TMP" wasm
else
  cd wasm
  CRATE=$PWD/leansphincs
  CARGO_HOME=${CARGO_HOME:-$HOME/.cargo}
  RUSTFLAGS="--remap-path-prefix=$CRATE=/leansphincs --remap-path-prefix=$CARGO_HOME/registry/src=/cargo" \
    cargo build --manifest-path "$CRATE/Cargo.toml" --release --locked \
    --target wasm32-unknown-unknown --no-default-features --features wasm
  cd ..
  "${WASM_BINDGEN:-wasm-bindgen}" --target web --omit-default-module-path --out-dir "$TMP" \
    wasm/leansphincs/target/wasm32-unknown-unknown/release/leansphincs_layered.wasm
  "${WASM_OPT:-wasm-opt}" -Oz --enable-bulk-memory --enable-multivalue --enable-reference-types \
    --enable-mutable-globals --enable-nontrapping-float-to-int --enable-sign-ext \
    "$TMP/leansphincs_layered_bg.wasm" -o "$TMP/leansphincs_layered_bg.wasm"
fi
cp "$TMP/leansphincs_layered.js" "$TMP/leansphincs_layered.d.ts" "$OUT/"
node scripts/gen-inline.mjs "$TMP/leansphincs_layered_bg.wasm" "$OUT/wasm-inline.ts"
