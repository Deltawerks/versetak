//! What the console commands that talk to the hub have in common: how they fail, the runtime,
//! and signing in.

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use tokio::runtime::Runtime;
use vt_hub::{HubConfig, HubError, IdentityStore, OpCode, OpMeta, Session};

use crate::{config, console};

/// Why a command cannot go on, and its exit code.
#[derive(Debug)]
pub(crate) struct Fatal {
    pub code: u8,
    pub message: String,
}

impl Fatal {
    /// Something to put right before starting again.
    pub(crate) fn setup(message: impl Into<String>) -> Fatal {
        Fatal {
            code: 2,
            message: message.into(),
        }
    }

    /// The command started and could not do its work.
    pub(crate) fn failure(message: impl Into<String>) -> Fatal {
        Fatal {
            code: 1,
            message: message.into(),
        }
    }
}

impl From<HubError> for Fatal {
    fn from(error: HubError) -> Fatal {
        Fatal::setup(hub_sentence(&error))
    }
}

/// The hub does not know the stored identity any more. The next join makes a new one.
pub(crate) const SIGNED_OUT: &str = "VerseTAK stopped sharing because the hub no longer recognizes this \
PC. To join again, open the op's link and press SHARE MY STATUS.";

/// What a person can do about a hub that cannot be used.
pub(crate) fn hub_sentence(error: &HubError) -> String {
    match error {
        HubError::Offline(_) | HubError::TimedOut => {
            "VerseTAK cannot reach its server. Check your internet connection, then try again."
                .to_owned()
        }
        HubError::BadConfig(reason) => format!(
            "This build has no hub configured ({reason}).\n\
             Official builds are on the project's Releases page.\n\
             To build your own, copy crates/vt-hub/hub.example.json to hub.json in the same \
             folder and fill in your own Firebase project."
        ),
        HubError::NoIdentity(reason) => {
            format!("VerseTAK could not sign in to its server ({reason}). Try again later.")
        }
        HubError::SignedOut => SIGNED_OUT.to_owned(),
        HubError::IdentityUnreadable => "VerseTAK could not read its identity file. Another \
             program may be holding it. Try again in a moment."
            .to_owned(),
        HubError::Refused => "VerseTAK's server refused the request.".to_owned(),
        HubError::Server(status) => {
            format!("VerseTAK's server has a problem (HTTP {status}). Try again later.")
        }
        HubError::Unreadable => "VerseTAK could not read its server's answer. \
             A newer version of the program may be needed."
            .to_owned(),
    }
}

/// Runs `body` on a new runtime without waiting afterwards for work it left behind, such as a
/// name lookup that hangs while there is no network.
pub(crate) fn with_runtime<T>(body: impl FnOnce(&Runtime) -> Result<T, Fatal>) -> Result<T, Fatal> {
    let runtime = Runtime::new().map_err(|error| Fatal::failure(format!("versetak: {error}")))?;
    let result = body(&runtime);
    runtime.shutdown_background();
    result
}

/// Reports a fatal error, readable even in a window that closes with the program.
pub(crate) fn finish(result: Result<(), Fatal>) -> ExitCode {
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(Fatal { code, message }) => {
            say!("{message}");
            console::hold_own_window();
            ExitCode::from(code)
        }
    }
}

/// Why the identity file must not be at `identity`; see [`data_file_refusal`].
pub(crate) fn identity_refusal(identity: &Path, game_dir: Option<&Path>) -> Option<String> {
    data_file_refusal("the identity file", identity, game_dir)
        .map(|reason| format!("refusing to start: {reason}"))
}

/// Why `what`, which the program keeps between runs, must not be at `file`: it would be inside a
/// game folder (`game_dir`, which has to exist, or any other), or in whatever folder happens to
/// be the current one.
pub(crate) fn data_file_refusal(
    what: &str,
    file: &Path,
    game_dir: Option<&Path>,
) -> Option<String> {
    if !file.is_absolute() {
        return Some(format!(
            "{what} {} would be in the current folder; set LOCALAPPDATA",
            file.display()
        ));
    }
    config::game_folder_refusal(what, file, game_dir).unwrap_or_else(|error| {
        Some(format!(
            "cannot check where {} would go: {error}",
            file.display()
        ))
    })
}

/// Signs in with the stored identity, or a new one that is then kept there.
pub(crate) async fn sign_in(hub: HubConfig, store: &IdentityStore) -> Result<Session, HubError> {
    let session = Session::sign_in(hub, store).await?;
    check_stored(store);
    Ok(session)
}

/// Says when the identity could not be stored, with which signing in succeeds all the same.
pub(crate) fn check_stored(store: &IdentityStore) {
    if !store.is_stored() {
        say!(
            "cannot save your identity to {}; the next run joins as somebody new",
            store.path().display()
        );
    }
}

/// The file or folder named on the command line, wherever it was named from, or else `default`.
pub(crate) fn named_or(
    named: Option<PathBuf>,
    default: impl FnOnce() -> PathBuf,
) -> Result<PathBuf, Fatal> {
    let Some(named) = named else {
        return Ok(default());
    };
    std::path::absolute(&named)
        .map_err(|error| Fatal::setup(format!("cannot use {}: {error}", named.display())))
}

/// Checks where the identity file is and signs in with it.
pub(crate) fn sign_in_with(runtime: &Runtime, identity: &Path) -> Result<Session, Fatal> {
    if let Some(reason) = identity_refusal(identity, None) {
        return Err(Fatal::setup(reason));
    }
    let store = IdentityStore::at(identity);
    Ok(runtime.block_on(sign_in(HubConfig::embedded()?, &store))?)
}

/// The meta of the op with this code, which has to exist.
pub(crate) async fn existing_op(session: &mut Session, op: &OpCode) -> Result<OpMeta, Fatal> {
    let meta = session.op_meta(op).await?;
    meta.ok_or_else(|| Fatal::setup(format!("There is no op {op}, or it has ended.")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_build_without_a_hub_says_what_to_do() {
        let fatal = Fatal::from(HubError::BadConfig("api_key is not set".into()));
        assert_eq!(fatal.code, 2);
        for part in ["api_key is not set", "Releases page", "hub.example.json"] {
            assert!(fatal.message.contains(part), "{}", fatal.message);
        }
    }

    #[test]
    fn a_relative_identity_path_is_refused() {
        let refusal = identity_refusal(Path::new(r"VerseTAK\identity.json"), None);
        assert!(refusal.is_some_and(|text| text.contains("in the current folder")));
    }
}
