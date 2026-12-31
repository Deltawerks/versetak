//! The command line's checks before it starts: each case exits with code 2 before reading the
//! log or dialling telemetry, so nothing here connects anywhere.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

/// Invented for these tests; starts with `-` on purpose.
const DASH_PASS: &str = "-invented-dash-words";

/// Says what makes a folder a game folder.
const REFUSED: &str = "the recording would be inside a game folder (the one in use, any that holds Game.log or Data.p4k, or the one around it)";

struct TempDir(PathBuf);

impl TempDir {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("versetak-cli-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("temp dir");
        TempDir(dir)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn agent(args: &[&str], game_dir: &Path) -> Output {
    Command::new(env!("CARGO_BIN_EXE_versetak-cli"))
        .args(args)
        .arg("--game-dir")
        .arg(game_dir)
        .env_remove("VERSETAK_GAME_DIR")
        .env_remove("VERSETAK_PASSPHRASE")
        .output()
        .expect("run versetak")
}

fn stderr(output: &Output) -> String {
    String::from_utf8_lossy(&output.stderr).into_owned()
}

#[test]
fn a_missing_game_folder_is_named_with_both_fixes_and_exits_2() {
    let dir = TempDir::new("missing");
    let game = dir.0.join("NotStarCitizen").join("LIVE");
    for command in ["watch", "record"] {
        let mut args = vec![command, "--passphrase", DASH_PASS];
        let out = dir.0.join("session.jsonl");
        let out = out.to_str().expect("utf-8 path");
        if command == "record" {
            args.extend(["--out", out]);
        }
        let output = agent(&args, &game);
        let text = stderr(&output);
        assert_eq!(output.status.code(), Some(2), "{command}: {text}");
        assert!(text.contains(&game.display().to_string()), "{text}");
        assert!(text.contains("--game-dir"), "{text}");
        assert!(text.contains("VERSETAK_GAME_DIR"), "{text}");
        assert!(
            !text.contains(DASH_PASS),
            "a passphrase starting with - is taken as a value, never echoed: {text}"
        );
        assert!(output.stdout.is_empty());
    }
    assert!(!dir.0.join("session.jsonl").exists());
}

#[test]
fn an_out_path_inside_the_game_folder_is_refused() {
    let dir = TempDir::new("inside");
    let game = dir.0.join("LIVE");
    fs::create_dir_all(&game).expect("game dir");
    let out = game.join("logs").join("session.jsonl");
    let output = agent(
        &[
            "record",
            "--passphrase",
            DASH_PASS,
            "--out",
            out.to_str().expect("utf-8 path"),
        ],
        &game,
    );
    let text = stderr(&output);
    assert_eq!(output.status.code(), Some(2), "{text}");
    assert!(text.contains(REFUSED), "{text}");
    assert!(!text.contains(DASH_PASS), "{text}");
    assert!(
        !game.join("logs").exists(),
        "nothing was created in the game folder"
    );
}

#[test]
fn an_out_path_inside_or_right_beside_another_installation_is_refused() {
    let dir = TempDir::new("other");
    let (game, other) = (dir.0.join("LIVE"), dir.0.join("PTU"));
    for folder in [&game, &other] {
        fs::create_dir_all(folder).expect("folder");
    }
    fs::write(other.join("Data.p4k"), "").expect("file");
    let record = |out: PathBuf| {
        let out = out.to_str().expect("utf-8 path");
        let output = agent(&["record", "--out", out], &game);
        assert_eq!(output.status.code(), Some(2));
        stderr(&output)
    };

    let text = record(other.join("logs").join("session.jsonl"));
    assert!(text.contains(REFUSED), "{text}");
    assert!(text.contains("\\PTU\n"), "{text}");
    assert!(!other.join("logs").exists(), "nothing was created");

    // The folder around it is the game's too.
    let text = record(dir.0.join("session.jsonl"));
    assert!(text.contains(REFUSED), "{text}");
    let text = record(dir.0.join("new").join("session.jsonl"));
    assert!(text.contains(REFUSED), "{text}");
    assert!(!dir.0.join("new").exists(), "nothing was created");

    // Accepted: it gets as far as the next check, the missing passphrase.
    let mine = dir.0.join("mine");
    fs::create_dir(&mine).expect("folder");
    let text = record(mine.join("session.jsonl"));
    assert!(!text.contains(REFUSED), "{text}");
    assert!(text.contains("No telemetry passphrase found"), "{text}");
}

#[test]
fn no_passphrase_help_also_names_the_game_folder_option() {
    let dir = TempDir::new("no-pass");
    let output = agent(&["watch"], &dir.0);
    let text = stderr(&output);
    assert_eq!(output.status.code(), Some(2), "{text}");
    assert!(text.contains("--passphrase"), "{text}");
    assert!(text.contains("--game-dir"), "{text}");
}
