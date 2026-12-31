use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use vt_gamelog::{LogTail, MAX_HELD_BYTES, MAX_POLL_BYTES, TailItem};

/// A fresh, empty directory under the system temp folder, removed on drop.
struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("vt-gamelog-tail-{}-{}", std::process::id(), n));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        TempDir(dir)
    }

    fn log(&self) -> PathBuf {
        self.0.join("Game.log")
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn append(path: &Path, bytes: &[u8]) {
    let mut f = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .unwrap();
    f.write_all(bytes).unwrap();
}

fn line(s: &str) -> TailItem {
    TailItem::Line(s.to_string())
}

#[test]
fn reads_existing_lines_from_the_start() {
    let dir = TempDir::new();
    let path = dir.log();
    append(&path, b"first\nsecond\n");

    let mut tail = LogTail::open(&path);
    assert_eq!(tail.poll().unwrap(), vec![line("first"), line("second")]);
}

#[test]
fn returns_only_new_lines_on_second_poll() {
    let dir = TempDir::new();
    let path = dir.log();
    append(&path, b"one\ntwo\n");

    let mut tail = LogTail::open(&path);
    assert_eq!(tail.poll().unwrap(), vec![line("one"), line("two")]);
    assert_eq!(tail.poll().unwrap(), vec![]);

    append(&path, b"three\n");
    assert_eq!(tail.poll().unwrap(), vec![line("three")]);
    assert_eq!(tail.poll().unwrap(), vec![]);
}

#[test]
fn partial_line_is_held_until_its_newline() {
    let dir = TempDir::new();
    let path = dir.log();
    append(&path, b"abc");

    let mut tail = LogTail::open(&path);
    assert_eq!(tail.poll().unwrap(), vec![]);

    append(&path, b"def\n");
    assert_eq!(tail.poll().unwrap(), vec![line("abcdef")]);
}

#[test]
fn multibyte_character_split_across_reads_decodes_correctly() {
    let dir = TempDir::new();
    let path = dir.log();
    let word = "Göteborg".as_bytes();
    let split = 2; // inside the two-byte 'ö'
    append(&path, &word[..split]);

    let mut tail = LogTail::open(&path);
    assert_eq!(tail.poll().unwrap(), vec![]);

    append(&path, &word[split..]);
    append(&path, b"\n");
    assert_eq!(tail.poll().unwrap(), vec![line("Göteborg")]);
}

#[test]
fn handles_crlf_and_lf() {
    let dir = TempDir::new();
    let path = dir.log();
    append(&path, b"windows\r\nunix\nempty-next\r\n\r\nlast\n");

    let mut tail = LogTail::open(&path);
    assert_eq!(
        tail.poll().unwrap(),
        vec![
            line("windows"),
            line("unix"),
            line("empty-next"),
            line(""),
            line("last"),
        ]
    );
}

#[test]
fn invalid_utf8_is_replaced_not_fatal() {
    let dir = TempDir::new();
    let path = dir.log();
    append(&path, b"bad \xFF\xFE byte\ngood\n");

    let mut tail = LogTail::open(&path);
    assert_eq!(
        tail.poll().unwrap(),
        vec![line("bad \u{FFFD}\u{FFFD} byte"), line("good")]
    );
}

#[test]
fn shrunk_file_yields_reset_then_lines_from_the_top() {
    let dir = TempDir::new();
    let path = dir.log();
    append(&path, b"old session line one\nold session line two\nhalf");

    let mut tail = LogTail::open(&path);
    assert_eq!(
        tail.poll().unwrap(),
        vec![line("old session line one"), line("old session line two")]
    );

    // The game moves the old log away and starts a new, shorter one.
    fs::remove_file(&path).unwrap();
    append(&path, b"new\n");

    // The held partial "half" is dropped, not glued onto "new".
    assert_eq!(tail.poll().unwrap(), vec![TailItem::Reset, line("new")]);
    assert_eq!(tail.poll().unwrap(), vec![]);
}

#[test]
fn missing_file_yields_nothing_then_lines_once_created() {
    let dir = TempDir::new();
    let path = dir.log();

    let mut tail = LogTail::open(&path);
    assert_eq!(tail.poll().unwrap(), vec![]);
    assert_eq!(tail.poll().unwrap(), vec![]);

    append(&path, b"hello\n");
    assert_eq!(tail.poll().unwrap(), vec![line("hello")]);
}

#[test]
fn file_that_disappears_keeps_its_offset_until_it_returns_shorter() {
    let dir = TempDir::new();
    let path = dir.log();
    append(&path, b"a long line from the last session\n");

    let mut tail = LogTail::open(&path);
    assert_eq!(
        tail.poll().unwrap(),
        vec![line("a long line from the last session")]
    );

    fs::remove_file(&path).unwrap();
    assert_eq!(tail.poll().unwrap(), vec![]);

    append(&path, b"fresh\n");
    assert_eq!(tail.poll().unwrap(), vec![TailItem::Reset, line("fresh")]);
}

#[test]
fn reset_survives_a_read_that_fails_after_the_shrink() {
    let dir = TempDir::new();
    let path = dir.log();
    append(&path, b"a long line from the last session\n");

    let mut tail = LogTail::open(&path);
    assert_eq!(
        tail.poll().unwrap(),
        vec![line("a long line from the last session")]
    );

    fs::remove_file(&path).unwrap();
    append(&path, b"fresh\n");

    // An exclusive lock held by another handle lets the open and the length
    // check succeed but makes the read itself fail (Windows lock violation).
    let locker = File::open(&path).unwrap();
    locker.lock().unwrap();
    assert!(tail.poll().is_err(), "the locked read should fail");
    locker.unlock().unwrap();
    drop(locker);

    assert_eq!(tail.poll().unwrap(), vec![TailItem::Reset, line("fresh")]);
    assert_eq!(tail.poll().unwrap(), vec![]);
}

#[test]
fn reads_while_another_handle_holds_the_file_open_for_writing() {
    let dir = TempDir::new();
    let path = dir.log();
    let mut writer: File = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(&path)
        .unwrap();
    writer.write_all(b"held open\n").unwrap();
    writer.flush().unwrap();

    let mut tail = LogTail::open(&path);
    assert_eq!(tail.poll().unwrap(), vec![line("held open")]);

    writer.write_all(b"still writing\n").unwrap();
    writer.flush().unwrap();
    assert_eq!(tail.poll().unwrap(), vec![line("still writing")]);

    drop(writer);
}

#[test]
fn large_backlog_arrives_across_several_polls_without_loss() {
    let dir = TempDir::new();
    let path = dir.log();

    // Lines of uneven length so line ends never line up with the read cap.
    let mut expected = Vec::new();
    let mut bytes = Vec::new();
    let mut i = 0usize;
    while bytes.len() < MAX_POLL_BYTES * 2 + MAX_POLL_BYTES / 2 {
        let text = format!("line {i} {}", "x".repeat(i % 97));
        bytes.extend_from_slice(text.as_bytes());
        bytes.extend_from_slice(b"\r\n");
        expected.push(text);
        i += 1;
    }
    append(&path, &bytes);

    let mut tail = LogTail::open(&path);
    let mut got = Vec::new();
    let mut polls = 0;
    loop {
        let items = tail.poll().unwrap();
        polls += 1;
        if items.is_empty() {
            break;
        }
        for item in items {
            match item {
                TailItem::Line(s) => got.push(s),
                TailItem::Reset => panic!("unexpected reset"),
            }
        }
    }

    // Three reads carry the data, the fourth finds nothing new.
    assert_eq!(polls, 4, "the backlog should span three capped reads");
    assert_eq!(got.len(), expected.len());
    assert!(got == expected, "lines were lost, split or reordered");
}

#[test]
fn a_piece_without_a_line_end_is_not_the_end_of_the_file() {
    let dir = TempDir::new();
    let path = dir.log();
    let mut tail = LogTail::open(&path);
    assert!(!tail.is_at_end(), "nothing was read yet");
    assert_eq!(tail.poll().unwrap(), vec![]);
    assert!(tail.is_at_end(), "there is no file");

    // What a power failure may leave.
    append(&path, b"first\n");
    append(&path, &vec![0; 2 * MAX_POLL_BYTES]);
    append(&path, b" rest of it\nafter\nhalf");
    assert_eq!(tail.poll().unwrap(), vec![line("first")]);
    assert!(!tail.is_at_end());
    assert_eq!(tail.poll().unwrap(), vec![]);
    assert!(!tail.is_at_end(), "nothing came, and there is more");
    assert_eq!(tail.poll().unwrap(), vec![line("after")]);
    assert!(tail.is_at_end());
    append(&path, b" a line\n");
    assert_eq!(tail.poll().unwrap(), vec![line("half a line")]);
}

#[test]
fn a_held_piece_is_kept_up_to_the_limit_and_dropped_beyond_it() {
    for (more, kept) in [(0, true), (1, false)] {
        let dir = TempDir::new();
        let path = dir.log();
        let piece = "x".repeat(MAX_HELD_BYTES + more);
        append(&path, piece.as_bytes());
        let mut tail = LogTail::open(&path);
        assert_eq!(tail.poll().unwrap(), vec![]);
        append(&path, b"y");
        append(&path, b"\nnext\n");
        let items = tail.poll().unwrap();
        assert_eq!(items.len(), if kept { 2 } else { 1 });
        assert_eq!(items.last(), Some(&line("next")));
    }
}

#[test]
fn a_new_file_is_read_from_its_first_line_even_while_a_piece_is_dropped() {
    let dir = TempDir::new();
    let path = dir.log();
    append(&path, &vec![0; MAX_HELD_BYTES + 1]);
    let mut tail = LogTail::open(&path);
    assert_eq!(tail.poll().unwrap(), vec![]);
    fs::remove_file(&path).unwrap();
    append(&path, b"new\n");
    assert_eq!(tail.poll().unwrap(), vec![TailItem::Reset, line("new")]);
}
