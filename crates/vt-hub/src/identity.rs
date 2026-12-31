//! The player's anonymous identity and the file it is kept in.

use std::ffi::OsString;
use std::fmt;
use std::fs;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::time::sleep;

use crate::client::HubError;

/// How often a file that is there and cannot be read is tried, and the pause in between.
const READ_TRIES: u32 = 5;
const READ_RETRY: Duration = Duration::from_millis(500);

/// An anonymous account. The refresh token is a secret, so there is no `Debug` here.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Identity {
    pub uid: String,
    pub refresh_token: String,
}

/// What kind of failure an [`io::Error`] is. Its own text can quote anything, this cannot.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IoCode {
    kind: io::ErrorKind,
    os: Option<i32>,
}

impl From<&io::Error> for IoCode {
    fn from(error: &io::Error) -> IoCode {
        IoCode {
            kind: error.kind(),
            os: error.raw_os_error(),
        }
    }
}

impl IoCode {
    /// Whether a file was missing, could not be opened or was said to hold a virus, which is how it
    /// looks when an antivirus has taken or blocked it.
    pub fn looks_blocked(&self) -> bool {
        // ERROR_FILE_NOT_FOUND, ERROR_ACCESS_DENIED, ERROR_VIRUS_INFECTED and ERROR_VIRUS_DELETED.
        matches!(self.os, Some(2 | 5 | 225 | 226))
    }
}

impl fmt::Display for IoCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:?}", self.kind)?;
        self.os
            .map_or(Ok(()), |code| write!(f, ", Windows error {code}"))
    }
}

/// What happened to the identity or its file. Never holds a token.
#[derive(Debug, Clone, PartialEq)]
pub enum IdentityNews {
    /// The file holds this player.
    Found {
        uid: String,
    },
    /// There is no file.
    Missing,
    /// The file is there and could not be read.
    Unreadable(IoCode),
    /// The file was read and holds no identity.
    Broken,
    /// The copy beside the file holds this player.
    FoundCopy {
        uid: String,
    },
    /// The hub does not take the stored identity. When it is `gone`, the player signs up anew.
    Refused {
        gone: bool,
        error: HubError,
    },
    /// The hub made a new identity.
    SignedUp {
        uid: String,
    },
    /// Somebody new takes the place of a player who was stored here before.
    Replaced,
    Saved,
    /// The file could not be written, but the copy was, so the next run uses that.
    OnlyCopied(IoCode),
    /// The identity in the file is good, and the copy could not be brought up to date.
    NotCopied(IoCode),
    /// The next run cannot use the identity.
    NotSaved(IoCode),
}

type Listener = Arc<dyn Fn(IdentityNews) + Send + Sync>;

/// An identity that was stored.
pub(crate) struct Stored {
    pub identity: Identity,
    /// Whether the file itself needs to be written again.
    pub from_copy: bool,
}

/// The file that holds the identity between runs, and a copy beside it for when that is damaged.
#[derive(Clone)]
pub struct IdentityStore {
    path: PathBuf,
    listener: Option<Listener>,
}

impl fmt::Debug for IdentityStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("IdentityStore")
            .field("path", &self.path)
            .finish_non_exhaustive()
    }
}

impl IdentityStore {
    pub fn at(path: impl Into<PathBuf>) -> IdentityStore {
        IdentityStore {
            path: path.into(),
            listener: None,
        }
    }

    /// Tells `listener` everything that happens to the identity from here on, also while a session
    /// that was signed in with this store goes on.
    pub fn telling(self, listener: impl Fn(IdentityNews) + Send + Sync + 'static) -> Self {
        IdentityStore {
            listener: Some(Arc::new(listener)),
            ..self
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub(crate) fn tell(&self, news: IdentityNews) {
        if let Some(listener) = &self.listener {
            listener(news);
        }
    }

    /// `%LOCALAPPDATA%\VerseTAK\identity.json`.
    pub fn default_path() -> PathBuf {
        default_in(|name| std::env::var_os(name))
    }

    /// Whether signing in would use a stored identity instead of signing up as somebody new.
    pub fn is_stored(&self) -> bool {
        self.quietly().is_some()
    }

    /// The stored player's id. Tells nobody.
    pub fn uid(&self) -> Option<String> {
        self.quietly().map(|identity| identity.uid)
    }

    fn quietly(&self) -> Option<Identity> {
        let stored = read(&self.path).or_else(|_| read(&self.copy()));
        stored.ok()
    }

    /// `identity.copy.json` beside `identity.json`.
    fn copy(&self) -> PathBuf {
        self.path.with_extension("copy.json")
    }

    /// Whether anybody was stored here, readable or not.
    pub(crate) fn has_files(&self) -> bool {
        self.path.exists() || self.copy().exists()
    }

    /// The stored identity, or the one in the copy when the file gives none; `None` when neither
    /// does. A file that is there and cannot be read, because a scanner holds it for example, is
    /// tried again for two seconds, and is an error when there is no copy either.
    pub(crate) async fn load(&self) -> Result<Option<Stored>, HubError> {
        let mut unreadable = false;
        for attempt in 1..=READ_TRIES {
            let news = match read(&self.path) {
                Ok(identity) => {
                    let uid = identity.uid.clone();
                    self.tell(IdentityNews::Found { uid });
                    return Ok(Some(Stored {
                        identity,
                        from_copy: false,
                    }));
                }
                Err(news) => news,
            };
            unreadable = matches!(news, IdentityNews::Unreadable(_));
            self.tell(news);
            if !unreadable {
                break;
            }
            if attempt < READ_TRIES {
                sleep(READ_RETRY).await;
            }
        }
        if let Ok(identity) = read(&self.copy()) {
            let uid = identity.uid.clone();
            self.tell(IdentityNews::FoundCopy { uid });
            return Ok(Some(Stored {
                identity,
                from_copy: true,
            }));
        }
        if unreadable {
            Err(HubError::IdentityUnreadable)
        } else {
            Ok(None)
        }
    }

    /// Stores the identity in the file and in the copy. One of the two is enough for the next run.
    pub(crate) fn save(&self, identity: &Identity) {
        let copied = write(&self.copy(), identity);
        self.tell(match (write(&self.path, identity), copied) {
            (Ok(()), _) => IdentityNews::Saved,
            (Err(error), Ok(())) => IdentityNews::OnlyCopied(IoCode::from(&error)),
            (Err(error), Err(_)) => IdentityNews::NotSaved(IoCode::from(&error)),
        });
    }

    /// Brings the copy up to date after the identity in the file proved good.
    pub(crate) fn back_up(&self, identity: &Identity) {
        if let Err(error) = write(&self.copy(), identity) {
            self.tell(IdentityNews::NotCopied(IoCode::from(&error)));
        }
    }
}

/// The identity in a file, or why there is none.
fn read(path: &Path) -> Result<Identity, IdentityNews> {
    let text = fs::read(path).map_err(|error| match error.kind() {
        io::ErrorKind::NotFound => IdentityNews::Missing,
        _ => IdentityNews::Unreadable(IoCode::from(&error)),
    })?;
    serde_json::from_slice(&text)
        .ok()
        .filter(|identity: &Identity| {
            !identity.uid.is_empty() && !identity.refresh_token.is_empty()
        })
        .ok_or(IdentityNews::Broken)
}

/// Replaces a file in one step. The new text is on the disk before it takes the old one's place,
/// so that a PC that loses power cannot be left with an empty file.
fn write(path: &Path, identity: &Identity) -> io::Result<()> {
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder)?;
    }
    let new = path.with_extension("tmp");
    let text = serde_json::to_vec(identity)?;
    let write_new = || {
        let mut file = fs::File::create(&new)?;
        file.write_all(&text)?;
        file.sync_all()
    };
    let saved = write_new().and_then(|()| fs::rename(&new, path));
    if saved.is_err() {
        // The token belongs in the identity file and its copy and nowhere else.
        let _ = fs::remove_file(&new);
    }
    saved
}

/// The default path, from the variables Windows sets for every user. The profile folder stands in
/// for a missing `LOCALAPPDATA`; without either the path is relative.
fn default_in(env: impl Fn(&str) -> Option<OsString>) -> PathBuf {
    let folder = |name| env(name).filter(|v| !v.is_empty()).map(PathBuf::from);
    folder("LOCALAPPDATA")
        .or_else(|| folder("USERPROFILE").map(|home| home.join("AppData").join("Local")))
        .unwrap_or_default()
        .join("VerseTAK")
        .join("identity.json")
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;

    #[test]
    fn a_security_program_is_known_by_its_codes() {
        let blocked = |code| IoCode::from(&io::Error::from_raw_os_error(code)).looks_blocked();
        for code in [2, 5, 225, 226] {
            assert!(blocked(code), "{code}");
        }
        for code in [32, 112] {
            assert!(!blocked(code), "{code}");
        }
        let no_code = io::Error::from(io::ErrorKind::PermissionDenied);
        assert!(!IoCode::from(&no_code).looks_blocked());
    }

    #[tokio::test(start_paused = true)]
    async fn what_happens_to_the_file_is_told_without_the_token() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("identity.json");
        let told = Arc::new(Mutex::new(Vec::new()));
        let heard = told.clone();
        let store = IdentityStore::at(&path).telling(move |news| heard.lock().unwrap().push(news));
        let identity = Identity {
            uid: "uid1".into(),
            refresh_token: "canary-token".into(),
        };
        let _ = store.load().await;
        store.save(&identity);
        let _ = store.load().await;
        std::fs::remove_file(store.copy()).unwrap();
        std::fs::write(&path, r#"{"refresh_token":"canary-token"}"#).unwrap();
        let _ = store.load().await;
        std::fs::remove_file(&path).unwrap();
        // A folder in the file's place can be neither read nor replaced.
        std::fs::create_dir(&path).unwrap();
        let _ = store.load().await;
        std::fs::create_dir(store.copy()).unwrap();
        store.save(&identity);
        assert!(!store.is_stored() && store.uid().is_none(), "asked quietly");

        let told = told.lock().unwrap();
        let uid = "uid1".to_owned();
        let first = [
            IdentityNews::Missing,
            IdentityNews::Saved,
            IdentityNews::Found { uid },
            IdentityNews::Broken,
        ];
        assert_eq!(told[..4], first);
        let last = &told[4..];
        assert!(
            matches!(
                last,
                [
                    IdentityNews::Unreadable(_),
                    IdentityNews::Unreadable(_),
                    IdentityNews::Unreadable(_),
                    IdentityNews::Unreadable(_),
                    IdentityNews::Unreadable(_),
                    IdentityNews::NotSaved(_)
                ]
            ),
            "{last:?}"
        );
        assert!(!format!("{told:?}{store:?}").contains("canary"));
    }

    #[tokio::test(start_paused = true)]
    async fn a_file_that_is_held_for_a_moment_is_read_on_the_next_try() {
        use std::os::windows::fs::OpenOptionsExt;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("identity.json");
        std::fs::write(&path, r#"{"uid":"uid1","refresh_token":"token"}"#).unwrap();
        // Shared with nobody, as a scanner may open it.
        let held = fs::OpenOptions::new().read(true).share_mode(0).open(&path);
        let held = Mutex::new(Some(held.unwrap()));
        let told = Arc::new(Mutex::new(Vec::new()));
        let heard = told.clone();
        let store = IdentityStore::at(&path).telling(move |news| {
            heard.lock().unwrap().push(news);
            held.lock().unwrap().take();
        });
        let identity = store.load().await.unwrap().unwrap();
        assert_eq!(identity.identity.uid, "uid1");
        assert!(!identity.from_copy);
        let told = told.lock().unwrap();
        assert!(
            matches!(
                &told[..],
                [IdentityNews::Unreadable(_), IdentityNews::Found { .. }]
            ),
            "{told:?}"
        );
    }

    #[tokio::test]
    async fn the_copy_stands_in_for_a_missing_empty_or_broken_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("identity.json");
        let store = IdentityStore::at(&path);
        let identity = Identity {
            uid: "uid1".into(),
            refresh_token: "token".into(),
        };
        store.save(&identity);
        for damaged in [None, Some(""), Some("\0\0\0\0"), Some("{\"uid\":")] {
            std::fs::remove_file(&path).unwrap();
            if let Some(text) = damaged {
                std::fs::write(&path, text).unwrap();
            }
            let stored = store.load().await.unwrap().unwrap();
            assert!(
                stored.from_copy && stored.identity == identity,
                "{damaged:?}"
            );
            assert_eq!(store.uid().as_deref(), Some("uid1"));
            std::fs::write(&path, "").unwrap();
        }
        std::fs::remove_file(store.copy()).unwrap();
        assert!(store.load().await.unwrap().is_none());
        assert!(store.has_files(), "somebody was here");
    }

    #[test]
    fn a_saved_identity_loads_and_can_be_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let store = IdentityStore::at(dir.path().join("new").join("identity.json"));
        assert!(!store.is_stored() && !store.has_files());
        for uid in ["one", "two"] {
            let identity = Identity {
                uid: uid.into(),
                refresh_token: format!("token-{uid}"),
            };
            store.save(&identity);
            assert!(read(&store.path).ok() == Some(identity.clone()));
            assert!(read(&store.copy()).ok() == Some(identity));
            assert!(store.is_stored());
        }
        let files = std::fs::read_dir(dir.path().join("new")).unwrap().count();
        assert_eq!(files, 2, "nothing is left beside the file and its copy");
    }

    #[test]
    fn an_unusable_file_counts_as_missing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("identity.json");
        for text in ["", "{", "{}", r#"{"uid":"","refresh_token":""}"#] {
            std::fs::write(&path, text).unwrap();
            assert!(read(&path).is_err(), "{text:?}");
        }
    }

    #[test]
    fn a_failed_save_leaves_no_token_behind() {
        let dir = tempfile::tempdir().unwrap();
        // A folder in the file's place cannot be replaced by a file.
        let path = dir.path().join("identity.json");
        std::fs::create_dir(&path).unwrap();
        let identity = Identity {
            uid: "uid1".into(),
            refresh_token: "token".into(),
        };
        assert!(write(&path, &identity).is_err());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn the_default_is_in_the_local_application_data() {
        let path = |local: Option<&str>, profile: Option<&str>| {
            default_in(|name| match name {
                "LOCALAPPDATA" => local.map(OsString::from),
                "USERPROFILE" => profile.map(OsString::from),
                _ => None,
            })
        };
        let expected = PathBuf::from(r"C:\P\AppData\Local\VerseTAK\identity.json");
        assert_eq!(path(Some(r"C:\P\AppData\Local"), Some(r"C:\Q")), expected);
        assert_eq!(path(None, Some(r"C:\P")), expected);
        assert_eq!(path(Some(""), Some(r"C:\P")), expected);
        assert_eq!(path(None, None), PathBuf::from(r"VerseTAK\identity.json"));
    }
}
