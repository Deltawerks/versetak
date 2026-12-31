//! The `versetak://` link type, registered for the current Windows user only.

use std::path::Path;

use windows_registry::{CURRENT_USER, Result};

const KEY: &str = r"Software\Classes\versetak";

/// One value: the key below [`KEY`] (empty for itself), the value's name (empty for the default
/// one) and its text.
type Entry = (&'static str, &'static str, String);

/// What makes Windows start `program` with a link of this type. `None` when no value can: in a
/// command, Windows puts something else in the place of `%1`, `%2` and so on wherever they are,
/// and a path that is not Unicode cannot be written down exactly.
fn entries(program: &Path) -> Option<[Entry; 4]> {
    let program = program.to_str().filter(|path| !path.contains('%'))?;
    Some([
        ("", "", "URL:VerseTAK".to_owned()),
        ("", "URL Protocol", String::new()),
        ("DefaultIcon", "", format!("\"{program}\",0")),
        (r"shell\open\command", "", format!("\"{program}\" \"%1\"")),
    ])
}

/// Registers the link type for `program`, replacing what was there. False when that failed.
pub(super) fn add(program: &Path) -> bool {
    entries(program).is_some_and(|entries| write(KEY, entries).is_ok())
}

/// Removes the link type. After success it is gone; one that was not there is no error.
pub(super) fn remove() -> Result<()> {
    erase(KEY)
}

fn write(key: &str, entries: [Entry; 4]) -> Result<()> {
    let key = CURRENT_USER.create(key)?;
    for (below, name, text) in entries {
        if below.is_empty() {
            key.set_string(name, text)?;
        } else {
            key.create(below)?.set_string(name, text)?;
        }
    }
    Ok(())
}

fn erase(key: &str) -> Result<()> {
    match CURRENT_USER.open(key) {
        Ok(_) => CURRENT_USER.remove_tree(key),
        Err(error) if is_missing(error.code().0) => Ok(()),
        Err(error) => Err(error),
    }
}

/// Whether this result of the registry says that the key does not exist.
fn is_missing(code: i32) -> bool {
    // ERROR_FILE_NOT_FOUND
    code == 0x8007_0002_u32 as i32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_values_for_a_path() {
        let entries = entries(Path::new(r"D:\My Tools\versetak.exe")).expect("a plain path");
        let expected = [
            ("", "", "URL:VerseTAK"),
            ("", "URL Protocol", ""),
            ("DefaultIcon", "", r#""D:\My Tools\versetak.exe",0"#),
            (
                r"shell\open\command",
                "",
                r#""D:\My Tools\versetak.exe" "%1""#,
            ),
        ];
        assert_eq!(
            entries.each_ref().map(|(k, n, t)| (*k, *n, t.as_str())),
            expected
        );
        assert_eq!(KEY, r"Software\Classes\versetak");
    }

    #[test]
    fn a_path_that_windows_would_change_is_not_registered() {
        for path in [r"D:\tools%1\versetak.exe", r"D:\100%\versetak.exe"] {
            assert_eq!(entries(Path::new(path)), None, "{path}");
        }
    }

    #[test]
    fn only_a_key_that_does_not_exist_counts_as_missing() {
        assert!(is_missing(0x8007_0002_u32 as i32));
        // Access denied, marked for deletion, a broken registry.
        for code in [0x8007_0005_u32, 0x8007_03fa, 0x8007_03f1] {
            assert!(!is_missing(code as i32), "{code:x}");
        }
    }

    /// The only test that touches the registry, under a name of its own.
    #[test]
    fn a_key_is_written_moved_and_removed() {
        let random = vt_hub::OpCode::generate();
        let name = format!(r"Software\Classes\versetak-test-{}", random.as_str());
        let read = |below: &str, value: &str| {
            let key = CURRENT_USER.open(format!(r"{name}\{below}"))?;
            key.get_string(value)
        };
        for program in [r"C:\first\versetak.exe", r"C:\moved here\versetak.exe"] {
            write(&name, entries(Path::new(program)).expect("a plain path")).expect("write");
            let command = read(r"shell\open\command", "").expect("the command");
            assert_eq!(command, format!("\"{program}\" \"%1\""));
            assert!(read("DefaultIcon", "").expect("the icon").contains(program));
        }
        let key = CURRENT_USER.open(&name).expect("the key");
        assert_eq!(key.get_string("").expect("the name"), "URL:VerseTAK");
        assert_eq!(key.get_string("URL Protocol").expect("the mark"), "");
        drop(key);
        erase(&name).expect("remove");
        assert!(CURRENT_USER.open(&name).is_err(), "gone");
        erase(&name).expect("nothing to remove");
    }
}
