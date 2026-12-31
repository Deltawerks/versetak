//! Where the game is, and the telemetry passphrase.

use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};

use crate::run::Passphrase;

/// The stock LIVE channel folder.
pub const DEFAULT_GAME_DIR: &str = r"C:\Program Files\Roberts Space Industries\StarCitizen\LIVE";
pub const GAME_DIR_ENV: &str = "VERSETAK_GAME_DIR";
pub const PASSPHRASE_ENV: &str = "VERSETAK_PASSPHRASE";
/// For tests, in debug builds only: the loopback port a sharing session reads telemetry from
/// instead of the game's.
#[cfg(debug_assertions)]
const TELEMETRY_PORT_ENV: &str = "VERSETAK_TELEMETRY_PORT";

/// What to tell the user when no passphrase can be found. Exit code 2 goes with it.
pub const NO_PASSPHRASE_HELP: &str = "No telemetry passphrase found.\n\
1. In Star Citizen, open Options \u{203a} Comms, FOIP, VR & Head Tracking and set Game Telemetry to Yes.\n\
2. Start the game once so it creates the passphrase.\n\
3. Then run VerseTAK again.\n\
You can also pass the passphrase with --passphrase <text>, or set the VERSETAK_PASSPHRASE environment variable.\n\
If the game is not installed in the stock folder, also pass its channel folder (the one that \
holds Game.log) with --game-dir <path>, or set VERSETAK_GAME_DIR.";

/// What to tell the user when the game folder does not exist. Exit code 2 goes with it.
pub fn missing_game_dir_help(dir: &Path) -> String {
    format!(
        "The game folder {} does not exist.\n\
         Pass the game's channel folder (the one that holds Game.log) with --game-dir <path>, \
         or set the VERSETAK_GAME_DIR environment variable.",
        dir.display()
    )
}

/// Why `what` must not be written to `path`, when that is inside a game folder: `game_dir` (which
/// must exist) or any other installation. `None` when it may.
pub fn game_folder_refusal(
    what: &str,
    path: &Path,
    game_dir: Option<&Path>,
) -> io::Result<Option<String>> {
    let found = match game_dir {
        Some(dir) if is_inside_game_dir(path, dir)? => Some(dir.to_path_buf()),
        _ => game_dir_around(path)?,
    };
    Ok(found.map(|dir| {
        let dir = dir.display().to_string();
        // How Windows marks a resolved path.
        let dir = dir.strip_prefix(r"\\?\").unwrap_or(&dir);
        format!(
            "{what} would be inside a game folder (the one in use, any that holds Game.log or \
             Data.p4k, or the one around it), where VerseTAK never writes: {dir}"
        )
    }))
}

/// Whether writing `out` would put a file inside `game_dir` (which must exist), after
/// resolving `.`, `..`, links and letter case. `out` need not exist yet.
fn is_inside_game_dir(out: &Path, game_dir: &Path) -> io::Result<bool> {
    let game = std::fs::canonicalize(game_dir)?;
    Ok(resolve(out)?.starts_with(&game))
}

/// The game channel folder that `path` lies in, if any: the nearest folder above it with a
/// `Game.log` or a `Data.p4k`. Works for every installation, whichever one is in use. The folder that
/// `path` would be written into, and one that would get a new folder for it, also count when they
/// have the game's folder directly in them. `path` need not exist yet; links are followed.
fn game_dir_around(path: &Path) -> io::Result<Option<PathBuf>> {
    let resolved = resolve(path)?;
    let inside = resolved.ancestors().skip(1).find(|dir| holds_game(dir));
    let around = || {
        // Every folder up to the first that is there would be made.
        let mut there = false;
        let mut written = resolved.ancestors().skip(1).take_while(|dir| {
            let goes_on = !there;
            there = dir.is_dir();
            goes_on
        });
        written.find(|dir| has_game_below(dir))
    };
    Ok(inside.or_else(around).map(Path::to_path_buf))
}

/// Whether a folder directly in this one holds the game, as `StarCitizen` has `LIVE`. Only the game's
/// data tells: a copy of a `Game.log` may lie in any folder, beside this program too.
fn has_game_below(dir: &Path) -> bool {
    let entries = std::fs::read_dir(dir).into_iter().flatten().flatten();
    entries
        .filter(|entry| entry.file_type().is_ok_and(|kind| !kind.is_file()))
        .any(|entry| entry.path().join("Data.p4k").is_file())
}

/// Whether this is a game's channel folder: it has a `Game.log` or a `Data.p4k`.
pub(crate) fn holds_game(dir: &Path) -> bool {
    ["Game.log", "Data.p4k"]
        .iter()
        .any(|file| dir.join(file).is_file())
}

/// The absolute, canonical form of a path that may not exist yet: its longest existing
/// ancestor canonicalized, with the missing rest appended.
fn resolve(path: &Path) -> io::Result<PathBuf> {
    // On Windows this also folds `.` and `..`, before any folder is looked up.
    let absolute = std::path::absolute(path)?;
    let mut existing = absolute.as_path();
    let mut missing: Vec<OsString> = Vec::new();
    loop {
        if let Ok(mut resolved) = std::fs::canonicalize(existing) {
            resolved.extend(missing.iter().rev());
            return Ok(resolved);
        }
        match (existing.parent(), existing.file_name()) {
            (Some(parent), Some(name)) => {
                missing.push(name.to_owned());
                existing = parent;
            }
            _ => return Ok(absolute),
        }
    }
}

/// The game folder the user named: `--game-dir`, else `VERSETAK_GAME_DIR`.
pub fn named_game_dir(flag: Option<PathBuf>) -> Option<PathBuf> {
    pick_game_dir(flag, std::env::var_os(GAME_DIR_ENV).map(PathBuf::from))
}

fn pick_game_dir(flag: Option<PathBuf>, env: Option<PathBuf>) -> Option<PathBuf> {
    flag.or(env).filter(|dir| !dir.as_os_str().is_empty())
}

/// `<game-dir>\Game.log`.
pub fn log_path(game_dir: &Path) -> PathBuf {
    game_dir.join("Game.log")
}

/// `--passphrase`, else `VERSETAK_PASSPHRASE`, else the one the game saved in the profile.
/// Empty values count as not given.
pub fn passphrase(flag: Option<String>, game_dir: &Path) -> Option<String> {
    pick_passphrase(flag, std::env::var(PASSPHRASE_ENV).ok(), || {
        vt_telemetry::discover_passphrase(game_dir)
    })
}

/// `--passphrase`, else `VERSETAK_PASSPHRASE`, else whatever the game has in its profile each time
/// it is needed.
pub(crate) fn passphrase_source(flag: Option<String>) -> Passphrase {
    pick_passphrase(flag, std::env::var(PASSPHRASE_ENV).ok(), || None)
        .map_or(Passphrase::InProfile, Passphrase::Given)
}

/// The game's telemetry port.
#[cfg(not(debug_assertions))]
pub(crate) fn telemetry_port() -> u16 {
    vt_telemetry::PORT
}

/// The game's telemetry port, unless a test set another.
#[cfg(debug_assertions)]
pub(crate) fn telemetry_port() -> u16 {
    std::env::var(TELEMETRY_PORT_ENV)
        .ok()
        .and_then(|port| port.parse().ok())
        .unwrap_or(vt_telemetry::PORT)
}

fn pick_passphrase(
    flag: Option<String>,
    env: Option<String>,
    discover: impl FnOnce() -> Option<String>,
) -> Option<String> {
    let given = |value: Option<String>| value.filter(|v| !v.trim().is_empty());
    given(flag).or_else(|| given(env)).or_else(discover)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_named_game_dir_is_the_flag_then_env() {
        let flag = Some(PathBuf::from(r"D:\flag"));
        let env = Some(PathBuf::from(r"D:\env"));
        assert_eq!(
            pick_game_dir(flag.clone(), env.clone()),
            Some(PathBuf::from(r"D:\flag"))
        );
        assert_eq!(pick_game_dir(None, env), Some(PathBuf::from(r"D:\env")));
        assert_eq!(pick_game_dir(None, None), None);
        assert_eq!(pick_game_dir(Some(PathBuf::new()), None), None);
    }

    #[test]
    fn a_path_below_any_game_folder_is_recognised() {
        let dir = tempfile::tempdir().expect("temp dir");
        let root = std::fs::canonicalize(dir.path()).expect("canonical");
        for (name, file) in [("LIVE", "Game.log"), ("PTU", "Data.p4k")] {
            let game = root.join(name);
            std::fs::create_dir(&game).expect("folder");
            let path = game.join("missing").join("identity.json");
            assert_eq!(game_dir_around(&path).expect("check"), None, "no {file}");
            std::fs::write(game.join(file), "").expect("file");
            for inside in [
                path,
                game.join("identity.json"),
                root.join("elsewhere")
                    .join("..")
                    .join(name)
                    .join("identity.json"),
            ] {
                let found = game_dir_around(&inside).expect("check");
                assert_eq!(found.as_ref(), Some(&game), "{}", inside.display());
            }
        }
        // The folder around them counts for what is written into it, and for a new folder there.
        for beside in ["identity.json", "LIVE-notes/new/identity.json"] {
            let found = game_dir_around(&root.join(beside)).expect("check");
            assert_eq!(found.as_ref(), Some(&root), "{beside}");
        }
        std::fs::create_dir(root.join("LIVE-notes")).expect("folder");
        for outside in ["LIVE-notes/identity.json", "LIVE-notes/new/identity.json"] {
            assert_eq!(game_dir_around(&root.join(outside)).expect("check"), None);
        }
        // Two folders up is not around it.
        let above = root.join("Library").join("StarCitizen");
        std::fs::create_dir_all(above.join("LIVE")).expect("folder");
        let data = above.join("LIVE").join("Data.p4k");
        std::fs::write(&data, "").expect("file");
        let program = root.join("Library").join("versetak.exe");
        assert_eq!(game_dir_around(&program).expect("check"), None);
        let program = above.join("versetak.exe");
        assert_eq!(
            game_dir_around(&program).expect("check"),
            Some(above.clone())
        );
        // Somebody's copy of a log makes nothing a game folder but its own.
        std::fs::rename(&data, data.with_file_name("Game.log")).expect("rename");
        assert_eq!(game_dir_around(&program).expect("check"), None);
    }

    #[test]
    fn log_is_game_log_in_the_game_dir() {
        assert_eq!(
            log_path(Path::new(r"D:\SC\LIVE")),
            PathBuf::from(r"D:\SC\LIVE\Game.log")
        );
    }

    #[test]
    fn passphrase_prefers_flag_then_env_then_discovery() {
        let found = || Some("found-words".to_owned());
        let flag = Some("flag-words".to_owned());
        let env = Some("env-words".to_owned());
        assert_eq!(
            pick_passphrase(flag, env.clone(), found).as_deref(),
            Some("flag-words")
        );
        assert_eq!(
            pick_passphrase(None, env, found).as_deref(),
            Some("env-words")
        );
        assert_eq!(
            pick_passphrase(Some(" ".into()), Some(String::new()), found).as_deref(),
            Some("found-words")
        );
        assert_eq!(pick_passphrase(None, None, || None), None);
    }

    #[test]
    fn help_says_what_to_do_in_order_and_then_names_the_flags() {
        let mut rest = NO_PASSPHRASE_HELP;
        for step in [
            "Options \u{203a} Comms, FOIP, VR & Head Tracking",
            "Game Telemetry to Yes",
            "Start the game once so it creates the passphrase",
            "run VerseTAK again",
            "--passphrase",
            "--game-dir",
        ] {
            let at = rest
                .find(step)
                .unwrap_or_else(|| panic!("no {step:?} in {rest}"));
            rest = &rest[at..];
        }
        assert!(NO_PASSPHRASE_HELP.contains(GAME_DIR_ENV));
    }

    #[test]
    fn missing_game_dir_help_names_the_folder_and_both_ways_to_fix_it() {
        let help = missing_game_dir_help(Path::new(r"D:\Games\SC\LIVE"));
        assert!(help.contains(r"D:\Games\SC\LIVE"), "{help}");
        assert!(help.contains("--game-dir"), "{help}");
        assert!(help.contains(GAME_DIR_ENV), "{help}");
    }

    #[test]
    fn an_out_path_inside_the_game_folder_is_found_however_it_is_written() {
        let root = std::env::temp_dir().join(format!("versetak-config-{}", std::process::id()));
        let game = root.join("StarCitizen").join("LIVE");
        std::fs::create_dir_all(game.join("logs")).expect("game dir");
        let inside = |out: PathBuf| is_inside_game_dir(&out, &game).expect("resolves");

        assert!(inside(game.join("session.jsonl")));
        assert!(inside(game.join("logs").join("session.jsonl")));
        assert!(inside(
            game.join("new").join("deeper").join("session.jsonl")
        ));
        assert!(inside(
            root.join("StarCitizen")
                .join("x")
                .join("..")
                .join("LIVE")
                .join("s.jsonl")
        ));
        let upper = PathBuf::from(game.to_string_lossy().to_uppercase()).join("s.jsonl");
        assert!(inside(upper), "letter case does not matter on Windows");

        assert!(!inside(root.join("StarCitizen").join("session.jsonl")));
        assert!(!inside(
            root.join("StarCitizen").join("LIVE2").join("s.jsonl")
        ));
        assert!(!inside(game.join("..").join("session.jsonl")));
        assert!(!inside(PathBuf::from("recordings").join("session.jsonl")));
        let _ = std::fs::remove_dir_all(&root);
    }
}
