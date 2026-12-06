fn main() {
    // Rebuild when the platform address baked into the binary changes.
    println!("cargo:rerun-if-env-changed=UNIAIKIT_PLATFORM_URL");
    tauri_build::build();
}
