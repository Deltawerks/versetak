//! What a panic leaves in the log. Alone in its program, because the hook is there for all of it.

use versetak::log::Log;
use versetak::tray::log_panics;

#[test]
fn a_panic_leaves_one_line_without_its_message() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("versetak.log");
    log_panics(Log::at(path.clone()));
    let panics = std::thread::spawn(|| panic!("canary-words of somebody"));
    let line = line!() - 1;
    assert!(panics.join().is_err());
    let text = std::fs::read_to_string(path).expect("the log");
    assert_eq!(text.lines().count(), 1, "{text}");
    assert!(!text.contains("canary"), "{text}");
    let place = format!("tests\\panic.rs, line {line}\n");
    assert!(text.ends_with(&place), "{text}");
}
