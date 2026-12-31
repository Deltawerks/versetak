//! Picks the hub configuration to build in: `hub.json`, which is not published, or else the
//! example with its placeholders.

use std::path::{Path, PathBuf};
use std::{env, fs};

const OWN: &str = "hub.json";
const EXAMPLE: &str = "hub.example.json";

fn main() {
    println!("cargo:rerun-if-changed={OWN}");
    println!("cargo:rerun-if-changed={EXAMPLE}");
    let folder = env::var_os("CARGO_MANIFEST_DIR").expect("cargo sets CARGO_MANIFEST_DIR");
    let out = env::var_os("OUT_DIR").expect("cargo sets OUT_DIR");
    let chosen = choose(Path::new(&folder));
    if chosen.ends_with(EXAMPLE) {
        println!(
            "cargo:warning=This build has no hub configured, so nothing can be shared. \
             Copy crates/vt-hub/{EXAMPLE} to {OWN} and fill in your own Firebase project."
        );
    }
    fs::copy(&chosen, Path::new(&out).join(OWN)).expect("the hub configuration can be copied");
}

/// `hub.json` in `folder` if there is one, otherwise the example.
pub fn choose(folder: &Path) -> PathBuf {
    let own = folder.join(OWN);
    if own.exists() {
        own
    } else {
        folder.join(EXAMPLE)
    }
}
