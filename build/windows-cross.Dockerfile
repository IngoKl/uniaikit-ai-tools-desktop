# syntax=docker/dockerfile:1.7
#
# Builds the Windows installer (NSIS) on Linux, so a Linux machine needs only
# Docker. Tauri's cross-compile path: Rust target x86_64-pc-windows-msvc with
# cargo-xwin as the runner (it fetches the MSVC CRT and Windows SDK), LLVM's
# clang/lld/llvm-rc instead of the Microsoft tools, and Debian's NSIS. The
# Tauri CLI also looks for the Linux tray library (the app uses the
# `tray-icon` feature) even for a Windows target, through pkg-config, so
# libayatana-appindicator3-dev is installed although the Windows app never
# uses it.
# https://v2.tauri.app/distribute/windows-installer/
#
# Use it through `npm run app:build:windows -- --docker`, or directly:
#
#   docker build -f build/windows-cross.Dockerfile --target export \
#     --output type=local,dest=src-tauri/target/windows-cross .
#
# Cache mounts keep the cargo registry, the xwin SDK download, the Rust build
# and the npm cache between runs; only the first build is slow.

# Debian 13 (trixie): its NSIS 3.11 has the headers Tauri's installer script
# includes (Win\RestartManager.nsh); bookworm's 3.08 does not.
ARG NODE_IMAGE=node:24-trixie

# ------------------------------------------------------------- toolchain
FROM ${NODE_IMAGE} AS toolchain

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl nsis clang lld llvm pkg-config libayatana-appindicator3-dev \
 && rm -rf /var/lib/apt/lists/*

ENV RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH=/usr/local/cargo/bin:$PATH

# The toolchain (version, components, Windows target) comes from the repo's
# rust-toolchain.toml, the same file local and CI builds use.
WORKDIR /toolchain
COPY rust-toolchain.toml ./
RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \
      | sh -s -- -y --no-modify-path --profile minimal --default-toolchain none \
 && rustup toolchain install \
 && rustc --version

ARG CARGO_XWIN_VERSION=0.25.0
RUN cargo install --locked cargo-xwin --version "${CARGO_XWIN_VERSION}" \
 && rm -rf /usr/local/cargo/registry

# ----------------------------------------------------------------- build
FROM toolchain AS build
WORKDIR /src
ENV XWIN_CACHE_DIR=/cache/xwin \
    CARGO_TARGET_DIR=/cache/target

COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund

COPY . .

# PLATFORM_URL locks the build to one instance (UNIAIKIT_PLATFORM_URL).
# Empty means an unlocked build: the variable must then not be set at all.
ARG PLATFORM_URL=
# Extra arguments for `tauri build`, e.g. "--debug".
ARG TAURI_BUILD_ARGS=
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/cache/xwin \
    --mount=type=cache,target=/cache/target \
    set -eu; \
    if [ -n "${PLATFORM_URL}" ]; then export UNIAIKIT_PLATFORM_URL="${PLATFORM_URL}"; fi; \
    rm -rf /cache/target/x86_64-pc-windows-msvc/*/bundle/nsis; \
    npx tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc ${TAURI_BUILD_ARGS}; \
    mkdir -p /out; \
    cp /cache/target/x86_64-pc-windows-msvc/*/bundle/nsis/*.exe /out/

# ---------------------------------------------------------------- export
FROM scratch AS export
COPY --from=build /out/ /
