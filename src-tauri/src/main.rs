//! The UniAiKit Desktop executable; everything lives in the library (`lib.rs`).

// Hide the console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    uniaikit_desktop_lib::run();
}
