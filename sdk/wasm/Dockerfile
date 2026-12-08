# The signer's wasm-bindgen glue and wasm-opt'd module without host Rust, built by scripts/build-wasm.sh --docker.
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
COPY --from=signer /out/ /
