//! Environment variables with which tests and the person checking a debug build get by
//! without clicking a box, and without another program taking over this PC's `versetak://` links.
//! In a release build none exists.

/// The answer of `VERSETAK_TEST_ANSWER` to every question: `join` agrees, `cancel` does not.
#[cfg(debug_assertions)]
pub(super) fn answer() -> Option<bool> {
    match std::env::var("VERSETAK_TEST_ANSWER").ok()?.as_str() {
        "join" => Some(true),
        "cancel" => Some(false),
        _ => None,
    }
}

/// With `VERSETAK_TEST_QUIET=1`, adds a line to `test-log.txt` in place of a box or a notice, and
/// returns true.
#[cfg(debug_assertions)]
pub(super) fn noted(what: &str, text: &str) -> bool {
    use std::io::Write as _;

    if std::env::var_os("VERSETAK_TEST_QUIET").is_none_or(|value| value != "1") {
        return false;
    }
    let path = super::program::data_file("test-log.txt");
    if let Some(reason) = crate::command::data_file_refusal("the test log", &path, None) {
        say!("{reason}");
        return true;
    }
    let line = format!("{what}: {}\n", text.replace('\n', " "));
    let written = path
        .parent()
        .map_or(Ok(()), std::fs::create_dir_all)
        .and_then(|()| {
            let mut options = std::fs::OpenOptions::new();
            options.create(true).append(true).open(&path)
        })
        .and_then(|mut log| log.write_all(line.as_bytes()));
    if let Err(error) = written {
        say!("cannot write the test log: {error}");
    }
    true
}

/// With `VERSETAK_TEST_QUIET=1`, the link type stays as it is.
#[cfg(debug_assertions)]
pub(super) fn leaves_links_alone() -> bool {
    std::env::var_os("VERSETAK_TEST_QUIET").is_some_and(|value| value == "1")
}

#[cfg(not(debug_assertions))]
pub(super) fn leaves_links_alone() -> bool {
    false
}

#[cfg(not(debug_assertions))]
pub(super) fn answer() -> Option<bool> {
    None
}

#[cfg(not(debug_assertions))]
pub(super) fn noted(_what: &str, _text: &str) -> bool {
    false
}
