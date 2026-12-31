//! Follows a Game.log that the running game keeps appending to.
//!
//! The follower polls the file's length and reads from a saved offset; it uses
//! no file watcher. Every poll opens the file by path and closes it again,
//! because the game moves the old log into a backup folder on each launch and
//! a held handle would keep following the moved file. It only ever reads.

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

/// The most bytes one `poll` reads, so a large existing log arrives in pieces.
pub const MAX_POLL_BYTES: usize = 8 * 1024 * 1024;

/// The most bytes that are held of a line whose end has not come. A longer one is no line of the
/// game's, but what a power failure left, and is dropped up to the next line end.
pub const MAX_HELD_BYTES: usize = 1024 * 1024;

/// One thing the follower saw.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TailItem {
    /// One complete line, without its line ending.
    Line(String),
    /// The file was recreated or shrank; what follows starts from its top.
    Reset,
}

/// Follows one log file by path.
///
/// A recreated log is detected by its length only: a file shorter than the
/// saved offset counts as new. A new log that has already grown past the old
/// offset by the next poll is not detected; its first bytes are skipped and it
/// is read on as if it were the old file.
#[derive(Debug)]
pub struct LogTail {
    path: PathBuf,
    /// Bytes of the file already consumed (complete lines plus `partial`).
    offset: u64,
    /// The start of a line whose newline has not been written yet.
    partial: Vec<u8>,
    /// A shrink was seen but its `Reset` has not been returned yet, because
    /// the read that followed it failed. Survives until a poll succeeds.
    pending_reset: bool,
    /// Whether the start of the current line was dropped, so that the rest has to go too.
    dropping: bool,
    /// Whether the last successful poll read all that was in the file.
    at_end: bool,
}

impl LogTail {
    /// Starts at byte 0 so the current shard, handle and channel are recovered from a running game.
    ///
    /// Never fails and does not touch the disk: the file may not exist yet.
    pub fn open(path: impl AsRef<Path>) -> Self {
        LogTail {
            path: path.as_ref().to_path_buf(),
            offset: 0,
            partial: Vec::new(),
            pending_reset: false,
            dropping: false,
            at_end: false,
        }
    }

    /// Returns complete lines appended since the last call. Never blocks.
    ///
    /// A missing file yields an empty vec, not an error, and keeps the saved
    /// offset. A file shorter than the saved offset yields `TailItem::Reset`
    /// first, drops any held partial line, and is read again from byte 0 in
    /// the same call.
    ///
    /// One call reads at most [`MAX_POLL_BYTES`]. When more than that is
    /// waiting (the first read of a long log), the rest arrives on the
    /// following calls; keep polling until [`LogTail::is_at_end`]. A call that
    /// returns nothing may just have read a piece without a line end.
    ///
    /// An error is retryable: apart from a detected shrink (below), the saved
    /// offset and any held partial line are unchanged, so the next call reads
    /// the same bytes again. If a read fails after a shrink was detected, the
    /// error is returned and the `Reset` is kept: the next successful call
    /// returns it first.
    pub fn poll(&mut self) -> io::Result<Vec<TailItem>> {
        let lines = self.read_new_lines()?;
        let mut items = Vec::with_capacity(lines.len() + 1);
        if std::mem::take(&mut self.pending_reset) {
            items.push(TailItem::Reset);
        }
        items.extend(lines);
        Ok(items)
    }

    /// Whether the last successful poll read everything that was in the file, or
    /// found no file.
    pub fn is_at_end(&self) -> bool {
        self.at_end
    }

    /// Reads what was appended since the saved offset. A detected shrink is
    /// recorded in `pending_reset`, so a later error cannot lose it.
    fn read_new_lines(&mut self) -> io::Result<Vec<TailItem>> {
        let mut items = Vec::new();

        // std opens with read, write and delete sharing on Windows, so the
        // game's own write handle does not block this read.
        let mut file = match File::open(&self.path) {
            Ok(f) => f,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                self.at_end = true;
                return Ok(items);
            }
            Err(e) => return Err(e),
        };

        let len = file.metadata()?.len();
        if len < self.offset {
            self.pending_reset = true;
            self.partial.clear();
            self.dropping = false;
            self.offset = 0;
        }
        if len == self.offset {
            self.at_end = true;
            return Ok(items);
        }

        file.seek(SeekFrom::Start(self.offset))?;
        let mut buf = Vec::new();
        let read = file.take(MAX_POLL_BYTES as u64).read_to_end(&mut buf)?;
        self.offset += read as u64;
        self.at_end = self.offset >= len;

        let mut new = &buf[..];
        if self.dropping {
            let Some(end) = new.iter().position(|&b| b == b'\n') else {
                return Ok(items);
            };
            new = &new[end + 1..];
            self.dropping = false;
        }
        self.partial.extend_from_slice(new);
        if let Some(last_nl) = self.partial.iter().rposition(|&b| b == b'\n') {
            let rest = self.partial.split_off(last_nl + 1);
            let complete = std::mem::replace(&mut self.partial, rest);
            for raw in complete[..complete.len() - 1].split(|&b| b == b'\n') {
                let raw = raw.strip_suffix(b"\r").unwrap_or(raw);
                items.push(TailItem::Line(String::from_utf8_lossy(raw).into_owned()));
            }
        }
        if self.partial.len() > MAX_HELD_BYTES {
            self.partial = Vec::new();
            self.dropping = true;
        }

        Ok(items)
    }
}
