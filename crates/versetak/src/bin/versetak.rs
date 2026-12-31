//! `versetak.exe`: the tray program. The work lives in [`versetak::tray`].
#![windows_subsystem = "windows"]

use std::process::ExitCode;

fn main() -> ExitCode {
    versetak::tray::start()
}
