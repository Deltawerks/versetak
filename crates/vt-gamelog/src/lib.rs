//! VerseTAK Game.log reading: turns one log line into one `vt_core::LogEvent`,
//! and follows the log file as the game appends to it.

mod parse;
mod tail;

pub use parse::{line_timestamp, parse_line};
pub use tail::{LogTail, MAX_HELD_BYTES, MAX_POLL_BYTES, TailItem};
