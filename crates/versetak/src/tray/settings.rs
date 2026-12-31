//! What the tray program remembers between runs, in `settings.json`.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Deserializer, Serialize};
use vt_hub::OpCode;

use super::link::strict_code;
use super::overlay::Spot;
use crate::command::data_file_refusal;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Settings {
    /// The op that "Rejoin last op" goes back to.
    pub last_op: Option<OpCode>,
    /// The nonce of the link it was joined with.
    pub last_nonce: Option<String>,
    /// Whether sharing sessions are recorded.
    pub record: bool,
    /// Whether the box of the very first start was shown.
    pub welcomed: bool,
    /// When the program last found out whether there is a newer version, in Unix seconds.
    pub update_checked: Option<u64>,
    /// The channel folders that the person does not want to be read.
    pub declined: Vec<PathBuf>,
    pub handover: Handover,
    pub overlay: OverlaySettings,
}

/// What is remembered about the overlay.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct OverlaySettings {
    /// Whether it is switched on.
    pub on: bool,
    /// Where the person put it, if they ever did.
    pub place: Option<Spot>,
}

/// The op that a program which ends for an update gives to the one it started. Only with it does
/// the new one go back to an op, so that nothing else that ends a program makes another one share.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum Handover {
    /// The file does not say: it is from 0.2.3 or before. It is never saved like that.
    #[default]
    Unsaid,
    Nothing,
    Op(OpCode),
}

/// The file's own shape.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct File {
    last_op: Option<String>,
    last_nonce: Option<String>,
    record: bool,
    welcomed: bool,
    update_checked: Option<u64>,
    declined: Vec<PathBuf>,
    /// `None` when the file does not have it, `Some(None)` when it is `null`.
    #[serde(deserialize_with = "there")]
    handover: Option<Option<String>>,
    overlay: OverlaySettings,
}

/// Tells a value that is `null` from one that is not there.
fn there<'de, D: Deserializer<'de>>(value: D) -> Result<Option<Option<String>>, D::Error> {
    Option::deserialize(value).map(Some)
}

impl Settings {
    /// The settings in `path`. A file that is missing or broken gives the defaults.
    pub fn load(path: &Path) -> Settings {
        let file: File = std::fs::read(path)
            .ok()
            .and_then(|text| serde_json::from_slice(&text).ok())
            .unwrap_or_default();
        Settings {
            last_op: file.last_op.as_deref().and_then(strict_code),
            last_nonce: file.last_nonce.filter(|nonce| vt_hub::is_nonce(nonce)),
            record: file.record,
            welcomed: file.welcomed,
            update_checked: file.update_checked,
            declined: file.declined,
            handover: match file.handover {
                None => Handover::Unsaid,
                Some(code) => code
                    .as_deref()
                    .and_then(strict_code)
                    .map_or(Handover::Nothing, Handover::Op),
            },
            overlay: file.overlay,
        }
    }

    /// Replaces the file in one step. Refuses a place inside a game folder.
    pub fn save(&self, path: &Path) -> Result<(), String> {
        if let Some(reason) = data_file_refusal("the settings file", path, None) {
            return Err(reason);
        }
        let file = File {
            last_op: self.last_op.as_ref().map(OpCode::to_string),
            last_nonce: self.last_nonce.clone(),
            record: self.record,
            welcomed: self.welcomed,
            update_checked: self.update_checked,
            declined: self.declined.clone(),
            handover: Some(match &self.handover {
                Handover::Unsaid | Handover::Nothing => None,
                Handover::Op(op) => Some(op.to_string()),
            }),
            overlay: self.overlay,
        };
        let new = path.with_extension("tmp");
        let write = || {
            path.parent().map_or(Ok(()), std::fs::create_dir_all)?;
            std::fs::write(&new, serde_json::to_vec_pretty(&file)?)?;
            std::fs::rename(&new, path)
        };
        write().map_err(|error| format!("{}: {error}", path.display()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_missing_or_broken_file_gives_the_defaults() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("settings.json");
        assert_eq!(Settings::load(&path), Settings::default());
        for text in [
            "",
            "{",
            "[]",
            "{}",
            r#"{"record":"yes"}"#,
            r#"{"last_op":"../x"}"#,
            r#"{"last_nonce":"../nonce"}"#,
        ] {
            std::fs::write(&path, text).expect("write");
            assert_eq!(Settings::load(&path), Settings::default(), "{text}");
        }
        assert!(!Settings::default().record, "recording is off by default");
    }

    #[test]
    fn settings_come_back_as_they_were_saved() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("new").join("settings.json");
        let mut settings = Settings {
            last_op: OpCode::parse("K7QM2XPA9RTD"),
            last_nonce: Some("nonce-12".to_owned()),
            record: true,
            welcomed: true,
            update_checked: Some(1_766_000_000),
            declined: vec![PathBuf::from(r"D:\Games\StarCitizen\LIVE")],
            handover: Handover::Op(OpCode::parse("K7QM2XPA9RTD").expect("a code")),
            overlay: OverlaySettings {
                on: true,
                place: Some(Spot { x: -1200, y: 360 }),
            },
        };
        settings.save(&path).expect("save");
        assert_eq!(Settings::load(&path), settings);
        settings.last_op = None;
        settings.handover = Handover::Nothing;
        settings.save(&path).expect("save again");
        assert_eq!(Settings::load(&path), settings);
        let files = std::fs::read_dir(dir.path().join("new")).expect("folder");
        assert_eq!(files.count(), 1, "nothing is left beside the file");
    }

    #[test]
    fn without_its_entry_the_overlay_is_off_and_has_no_place() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("settings.json");
        let read = |text: &str| {
            std::fs::write(&path, text).expect("write");
            let settings = Settings::load(&path);
            assert!(settings.record, "the rest is read: {text}");
            settings.overlay
        };
        for text in [r#"{"record":true}"#, r#"{"record":true,"overlay":{}}"#] {
            assert_eq!(read(text), OverlaySettings::default(), "{text}");
        }
        assert!(!OverlaySettings::default().on);
        let on = read(r#"{"record":true,"overlay":{"on":true}}"#);
        assert_eq!((on.on, on.place), (true, None));
        let placed = read(r#"{"record":true,"overlay":{"on":false,"place":{"x":0,"y":-7}}}"#);
        assert_eq!(
            (placed.on, placed.place),
            (false, Some(Spot { x: 0, y: -7 }))
        );
    }

    #[test]
    fn a_handover_is_there_in_every_file_of_this_version() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("settings.json");
        let read = |text: &str| {
            std::fs::write(&path, text).expect("write");
            Settings::load(&path).handover
        };
        assert_eq!(read(r#"{"last_op":"K7QM-2XPA-9RTD"}"#), Handover::Unsaid);
        // What cannot be read hands nothing over.
        for text in [r#"{"handover":null}"#, r#"{"handover":"../x"}"#] {
            assert_eq!(read(text), Handover::Nothing, "{text}");
        }
        Settings::default().save(&path).expect("save");
        assert_eq!(Settings::load(&path).handover, Handover::Nothing);
    }

    #[test]
    fn nothing_is_saved_in_a_game_folder_or_in_the_current_one() {
        let dir = tempfile::tempdir().expect("temp dir");
        std::fs::write(dir.path().join("Data.p4k"), "").expect("file");
        let folder = dir.path().join("VerseTAK");
        assert!(
            Settings::default()
                .save(&folder.join("settings.json"))
                .is_err()
        );
        assert!(!folder.exists());
        let relative = Path::new("VerseTAK").join("settings.json");
        assert!(Settings::default().save(&relative).is_err());
        assert!(!relative.exists());
    }
}
