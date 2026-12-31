//! `versetak.exe` itself, as far as it goes without a window and without touching the registry or
//! the pipe of a tray program that may be running on this PC.

use std::fs;
use std::path::Path;

const PROGRAM: &str = env!("CARGO_BIN_EXE_versetak");
const TOOL: &str = env!("CARGO_BIN_EXE_versetak-cli");

/// Whether the file has this text in it, in any letter case.
fn has(file: &str, text: &str) -> bool {
    let program = fs::read(file).expect("the program");
    let mut parts = program.windows(text.len());
    parts.any(|part| part.eq_ignore_ascii_case(text.as_bytes()))
}

/// `cargo test --release` checks the program that ships.
#[test]
fn the_test_switches_are_in_debug_builds_only() {
    for switch in [
        "VERSETAK_TEST_ANSWER",
        "VERSETAK_TEST_QUIET",
        "test-log.txt",
        "VERSETAK_UPDATE_URL",
        "VERSETAK_UPDATE_KEY",
    ] {
        assert_eq!(has(PROGRAM, switch), cfg!(debug_assertions), "{switch}");
    }
    assert!(
        has(PROGRAM, "That is not a VerseTAK link."),
        "it finds text"
    );
}

/// The fields of the hub's address are put together at run time, so their common start counts.
#[test]
fn a_release_knows_no_other_hub_and_no_other_telemetry_port() {
    for program in [PROGRAM, TOOL] {
        for name in ["VERSETAK_HUB_", "VERSETAK_TELEMETRY_PORT"] {
            let there = has(program, name);
            assert_eq!(there, cfg!(debug_assertions), "{name} in {program}");
        }
        for name in ["VERSETAK_GAME_DIR", "VERSETAK_PASSPHRASE"] {
            assert!(has(program, name), "{name} is for people");
        }
    }
    assert!(
        !has(TOOL, "VERSETAK_UPDATE_"),
        "only the tray program updates"
    );
}

/// See `.cargo\config.toml`.
#[test]
fn both_programs_bring_the_c_runtime_with_them() {
    for program in [PROGRAM, TOOL] {
        for library in ["VCRUNTIME140", "api-ms-win-crt-", "ucrtbase"] {
            assert!(!has(program, library), "{program} needs {library}");
        }
        assert!(has(program, "kernel32.dll"), "it finds libraries");
    }
}

/// The `DependentLoadFlags` of a 64-bit program, which tell Windows where to look for the libraries
/// it is linked to. The numbers are the places the PE format gives each field.
fn dependent_load_flags(file: &str) -> u16 {
    const LOAD_CONFIGURATION: usize = 10;
    let program = fs::read(file).expect("the program");
    let short = |at: usize| u16::from_le_bytes([program[at], program[at + 1]]);
    let long = |at: usize| usize::from(short(at)) | usize::from(short(at + 2)) << 16;
    let header = long(0x3c);
    assert_eq!(&program[header..header + 4], b"PE\0\0");
    let optional = header + 24;
    assert_eq!(short(optional), 0x20b, "a 64-bit program");
    let address = long(optional + 112 + 8 * LOAD_CONFIGURATION);
    assert_ne!(address, 0, "it has a load configuration");
    // The address is one in memory; the section it lies in says where that is in the file.
    let sections = optional + usize::from(short(header + 20));
    let configuration = (0..usize::from(short(header + 6)))
        .map(|n| sections + 40 * n)
        .find_map(|section| {
            let within = address.checked_sub(long(section + 12))?;
            (within < long(section + 16)).then(|| long(section + 20) + within)
        })
        .expect("the section with the load configuration");
    assert!(long(configuration) >= 0x50, "it is long enough");
    short(configuration + 0x4e)
}

/// See `.cargo\config.toml`.
#[test]
fn both_programs_look_for_libraries_in_the_system_folder_only() {
    for program in [PROGRAM, TOOL] {
        assert_eq!(dependent_load_flags(program), 0x800, "{program}");
    }
}

/// See `.cargo\config.toml`. Bit 0x4000 of the DLL characteristics is `GUARD_CF`.
#[test]
fn both_programs_have_control_flow_guard() {
    for path in [PROGRAM, TOOL] {
        let program = fs::read(path).expect("the program");
        let number = |at: usize| u16::from_le_bytes([program[at], program[at + 1]]);
        let header = usize::from(number(0x3c));
        assert_eq!(&program[header..header + 4], b"PE\0\0");
        assert_ne!(number(header + 24 + 70) & 0x4000, 0, "{path}");
    }
}

#[test]
fn the_version_information_says_whose_it_is() {
    let program = fs::read(PROGRAM).expect("the program");
    let line = "© 2026 DeltaWerks LLC".encode_utf16();
    let line: Vec<u8> = line.flat_map(u16::to_le_bytes).collect();
    assert!(program.windows(line.len()).any(|part| part == line));
}

/// Byte 0x5C of the optional header tells Windows whether to open a console.
#[test]
fn it_is_a_windows_program_and_the_developers_tool_a_console_one() {
    let subsystem = |path: &str| {
        let program = fs::read(Path::new(path)).expect("the program");
        let number = |at: usize| u16::from_le_bytes([program[at], program[at + 1]]);
        let header = usize::from(number(0x3c));
        assert_eq!(&program[header..header + 4], b"PE\0\0");
        number(header + 0x5c)
    };
    assert_eq!(subsystem(PROGRAM), 2, "a window program");
    assert_eq!(subsystem(TOOL), 3, "a console program");
}

#[cfg(debug_assertions)]
#[test]
fn a_bad_link_and_the_version_are_boxes_and_nothing_else() {
    use std::process::Command;

    let dir = tempfile::tempdir().expect("temp dir");
    let run = |args: &[&str]| {
        Command::new(PROGRAM)
            .args(args)
            .env("LOCALAPPDATA", dir.path())
            .env("VERSETAK_TEST_QUIET", "1")
            .env("VERSETAK_TEST_ANSWER", "join")
            .status()
            .expect("run versetak")
            .code()
    };
    assert_eq!(run(&["--version"]), Some(0));
    for args in [
        &["versetak://quit"][..],
        &["versetak://join/K7QM2XPA9RT"],
        &["versetak://leave", "unregister"],
        &["https://versetak.test/"],
    ] {
        assert_eq!(run(args), Some(1), "{args:?}");
    }
    let folder = dir.path().join("VerseTAK");
    let log = fs::read_to_string(folder.join("test-log.txt")).expect("the log");
    let refused = "box: That is not a VerseTAK link.\n";
    let version = concat!("box: VerseTAK ", env!("CARGO_PKG_VERSION"), "\n");
    assert_eq!(log, format!("{version}{}", refused.repeat(4)));
    assert_eq!(fs::read_dir(folder).expect("folder").count(), 1);
}
