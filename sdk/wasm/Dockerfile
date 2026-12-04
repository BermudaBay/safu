# leanSPHINCS -> wasm-opt'd wasm + wasm-bindgen glue, no host Rust. Context: sdk/wasm.
# docker build -f wasm/Dockerfile --target artifacts -o type=local,dest=out wasm
FROM docker.io/library/rust:1.88.0-slim-bookworm AS wasm
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends curl && rm -rf /var/lib/apt/lists/* \
 && case "$TARGETARCH" in \
      arm64) A=aarch64-linux S=ad560204426015a815faa45693c83bef7d58677d38a39422c272a30ba4b6da2a ;; \
      *) A=x86_64-linux S=3dc677006555b355ea2da5e82602065a161d5e83eaefd3f759afa00b96e83212 ;; esac \
 && curl -fsSL -o /tmp/binaryen.tgz "https://github.com/WebAssembly/binaryen/releases/download/version_117/binaryen-version_117-$A.tar.gz" \
 && echo "$S  /tmp/binaryen.tgz" | sha256sum -c - \
 && tar -xzf /tmp/binaryen.tgz -C /opt && ln -s /opt/binaryen-version_117/bin/wasm-opt /usr/local/bin/wasm-opt
RUN rustup target add wasm32-unknown-unknown && cargo install --locked wasm-bindgen-cli --version 0.2.130
WORKDIR /build
COPY leansphincs/Cargo.toml leansphincs/Cargo.lock ./
COPY leansphincs/src ./src
ENV RUSTFLAGS="--remap-path-prefix=/build=/leansphincs --remap-path-prefix=/usr/local/cargo/registry/src=/cargo"
RUN cargo build --locked --release --target wasm32-unknown-unknown --no-default-features --features wasm \
 && wasm-bindgen --target web --omit-default-module-path --out-dir /out \
      target/wasm32-unknown-unknown/release/leansphincs_layered.wasm \
 && wasm-opt -Oz --enable-bulk-memory --enable-multivalue --enable-reference-types --enable-mutable-globals \
      --enable-nontrapping-float-to-int --enable-sign-ext /out/leansphincs_layered_bg.wasm -o /out/leansphincs_layered_bg.wasm

FROM scratch AS artifacts
COPY --from=wasm /out/ /
