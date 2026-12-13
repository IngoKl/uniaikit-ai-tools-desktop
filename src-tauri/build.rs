//! Build script: Tauri's code generation, and a rebuild when the locked
//! platform address changes.

// Cargo reads its instructions from the build script's standard output.
#![allow(clippy::print_stdout)]

fn main() {
    // Rebuild when the platform address baked into the binary changes.
    println!("cargo:rerun-if-env-changed=UNIAIKIT_PLATFORM_URL");
    tauri_build::build();
}
