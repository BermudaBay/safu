# Both signers' wasm-bindgen glue and wasm-opt'd modules without host Rust, built by scripts/build-wasm.sh --docker.
FROM docker.io/library/rust:1.97.1-slim-bookworm@sha256:2775a09d208ff0d7c1f50490c45b62db929e87ba1dcbc3f2132ac71a704bcdd3 AS tools
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends curl \
 && case "$TARGETARCH" in \
      arm64) A=aarch64-linux S=ad560204426015a815faa45693c83bef7d58677d38a39422c272a30ba4b6da2a ;; \
      *) A=x86_64-linux S=3dc677006555b355ea2da5e82602065a161d5e83eaefd3f759afa00b96e83212 ;; esac \
 && curl -fsSL -o /tmp/binaryen.tgz "https://github.com/WebAssembly/binaryen/releases/download/version_117/binaryen-version_117-$A.tar.gz" \
 && echo "$S  /tmp/binaryen.tgz" | sha256sum -c - \
 && tar -xzf /tmp/binaryen.tgz -C /opt
RUN cargo install --locked wasm-bindgen-cli --version 0.2.130 --root /opt/wasm-bindgen-cli
ENV PATH="/opt/binaryen-version_117/bin:/opt/wasm-bindgen-cli/bin:$PATH"
RUN rustup target add wasm32-unknown-unknown

FROM docker.io/library/rust:1.88.0-slim-bookworm@sha256:38bc5a86d998772d4aec2348656ed21438d20fcdce2795b56ca434cf21430d89 AS legacy
COPY --from=tools /opt/binaryen-version_117 /opt/binaryen-version_117
COPY --from=tools /opt/wasm-bindgen-cli /opt/wasm-bindgen-cli
ENV PATH="/opt/binaryen-version_117/bin:/opt/wasm-bindgen-cli/bin:$PATH"
RUN rustup target add wasm32-unknown-unknown
WORKDIR /build
COPY leansphincs/Cargo.toml leansphincs/Cargo.lock ./
COPY leansphincs/src ./src
ENV RUSTFLAGS="--remap-path-prefix=/build=/leansphincs --remap-path-prefix=/usr/local/cargo/registry/src=/cargo"
RUN cargo build --locked --release --target wasm32-unknown-unknown --no-default-features --features wasm \
 && wasm-bindgen --target web --omit-default-module-path --out-dir /out \
      target/wasm32-unknown-unknown/release/leansphincs_layered.wasm \
 && wasm-opt -Oz --enable-bulk-memory --enable-multivalue --enable-reference-types --enable-mutable-globals \
      --enable-nontrapping-float-to-int --enable-sign-ext /out/leansphincs_layered_bg.wasm -o /out/leansphincs_layered_bg.wasm

FROM tools AS signer
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY signer ./signer
COPY vendor ./vendor
ENV RUSTFLAGS="--remap-path-prefix=/build=/wasm --remap-path-prefix=/usr/local/cargo/registry/src=/cargo"
RUN cargo build --locked --release --lib -p lean-sphincs-signer --target wasm32-unknown-unknown \
 && wasm-bindgen --target web --omit-default-module-path --out-dir /out \
      target/wasm32-unknown-unknown/release/lean_sphincs_signer.wasm \
 && wasm-opt -Oz --enable-bulk-memory --enable-multivalue --enable-reference-types --enable-mutable-globals \
      --enable-nontrapping-float-to-int --enable-sign-ext /out/lean_sphincs_signer_bg.wasm -o /out/lean_sphincs_signer_bg.wasm

FROM scratch AS artifacts
COPY --from=legacy /out/ /
COPY --from=signer /out/ /
