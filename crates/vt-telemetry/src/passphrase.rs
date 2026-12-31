//! Finds the telemetry passphrase the game saved in the player's profile, the way CIG's StarDeck
//! plugin does (`crates/sc-streamdeck/src/game_install.rs` in `cig-oss/sc-stardeck-plugin`).
//!
//! - **File:** `<game_dir>\USER\Client\<n>\Profiles\default\attributes.xml`, inside the channel
//!   folder (`...\StarCitizen\LIVE`). Folder names are matched without regard to case (some
//!   installations have `user\client\0\`). One file per client folder; they are tried
//!   newest-modified first and the first valid passphrase wins.
//! - **Key:** the `<Attr name="GameTelemetryPassphrase" value="..."/>` row under `<Attributes>`.
//! - **Format:** the `value` attribute, XML-unescaped and trimmed. Valid when non-empty, printable
//!   ASCII only (`0x20..=0x7E`) and at most 128 bytes (the game rejects longer). An empty,
//!   invalid or unreadable value, or malformed XML, counts as no passphrase in that file.
//!
//! The file is only read, never written. The passphrase is never logged or printed.

use std::{
    fs,
    path::{Path, PathBuf},
    time::SystemTime,
};

use quick_xml::{Reader, XmlVersion, events::Event};

const ATTRIBUTE: &str = "GameTelemetryPassphrase";
/// The longest passphrase, in bytes, that the game accepts.
const MAX_LEN: usize = 128;

/// The passphrase from the newest profile under `game_dir` that holds a valid one.
/// Returns `None` when it cannot be read.
pub fn discover_passphrase(game_dir: &Path) -> Option<String> {
    profile_files(game_dir)
        .into_iter()
        .filter_map(|file| fs::read_to_string(file).ok())
        .find_map(|xml| passphrase_in(&xml))
}

/// Every client's default profile under the channel folder, newest modified first.
fn profile_files(game_dir: &Path) -> Vec<PathBuf> {
    let Some(clients) = child(game_dir, "USER").and_then(|user| child(&user, "Client")) else {
        return Vec::new();
    };
    let Ok(entries) = fs::read_dir(clients) else {
        return Vec::new();
    };
    let mut files: Vec<(Option<SystemTime>, PathBuf)> = entries
        .flatten()
        .filter_map(|client| {
            let default = child(&child(&client.path(), "Profiles")?, "default")?;
            let file = child(&default, "attributes.xml")?;
            file.is_file()
                .then(|| (fs::metadata(&file).and_then(|m| m.modified()).ok(), file))
        })
        .collect();
    files.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    files.into_iter().map(|(_, file)| file).collect()
}

/// The entry of `dir` named `name`, ignoring case.
fn child(dir: &Path, name: &str) -> Option<PathBuf> {
    fs::read_dir(dir)
        .ok()?
        .flatten()
        .find(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .eq_ignore_ascii_case(name)
        })
        .map(|entry| entry.path())
}

/// The valid passphrase in one profile's XML, if any. Malformed XML reads as none.
fn passphrase_in(xml: &str) -> Option<String> {
    let mut reader = Reader::from_str(xml);
    loop {
        match reader.read_event() {
            Ok(Event::Start(tag) | Event::Empty(tag)) if tag.name().as_ref() == "Attr" => {
                let is_ours = tag
                    .try_get_attribute("name")
                    .ok()
                    .flatten()
                    .is_some_and(|name| name.value.as_ref() == ATTRIBUTE);
                if is_ours {
                    let value = tag.try_get_attribute("value").ok()??;
                    let value = value.normalized_value(XmlVersion::Implicit1_0).ok()?;
                    return valid(&value);
                }
            }
            Ok(Event::Eof) | Err(_) => return None,
            Ok(_) => {}
        }
    }
}

fn valid(value: &str) -> Option<String> {
    let trimmed = value.trim();
    let printable = trimmed.bytes().all(|byte| (0x20..0x7f).contains(&byte));
    (!trimmed.is_empty() && printable && trimmed.len() <= MAX_LEN).then(|| trimmed.to_owned())
}
