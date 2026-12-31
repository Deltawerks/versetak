//! Session recordings: one JSON object per line.
//!
//! - `{"t":<unix_ms>,"k":"tel","b64":"<base64 of the raw protobuf response>"}`
//! - `{"t":<unix_ms>,"k":"log","line":"<text>"}`
//! - `{"t":<unix_ms>,"k":"mark","text":"<text>"}`
//! - `{"t":<unix_ms>,"k":"start","agent":"<agent version>"}`: written once, when the startup read
//!   of the log so far (the backlog) is done; every record before it is backlog.
//! - `{"t":<unix_ms>,"k":"lost","why":"<reason>"}`: telemetry was lost. The reason is one of
//!   `not_running`, `telemetry_off`, `no_passphrase`, `bad_passphrase`, `idle`, `ended` or `other`.
//! - `{"t":<unix_ms>,"k":"reset"}`: `Game.log` was replaced (the game restarted).
//!
//! A recording holds other players' names; real ones belong in the gitignored `recordings\`.
//! It never holds the passphrase, the player's balance or crime stat, or a log line about either.

use std::borrow::Cow;
use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use prost::Message as _;
use serde::{Deserialize, Serialize};
use vt_telemetry::TelemetryStreamResponse;

/// Log lines containing any of these are recorded.
pub const RECORDED_LOG_MARKERS: [&str; 8] = [
    "<SHUDEvent_OnNotification>",
    "<Vehicle Destroyed>",
    "<AttachmentReceived>",
    "CSCActorCorpseUtils",
    "<Join PU>",
    "<Update Shard Id>",
    "<CLoginSession>",
    "<EndMission>",
];

/// Whether a log line belongs in a recording.
pub fn is_recorded_log_line(line: &str) -> bool {
    RECORDED_LOG_MARKERS
        .iter()
        .any(|marker| line.contains(marker))
}

/// Whether a log line is about money or the crime stat, which no recording holds.
fn is_private_log_line(line: &str) -> bool {
    let line = line.to_lowercase();
    let anywhere = [
        "auec",
        "crimestat",
        "crime stat",
        "wallet",
        "currencybalance",
    ];
    // `uec` is inside `ValueChanged` and `queueCount` too, and `crime` in the ids of missions.
    let is_letter = |c: Option<char>| c.is_some_and(char::is_alphabetic);
    let starts = |at: usize| !is_letter(line[..at].chars().next_back());
    let ends = |at: usize| !is_letter(line[at..].chars().next());
    anywhere.iter().any(|word| line.contains(word))
        || line
            .match_indices("uec")
            .any(|(at, word)| starts(at) && ends(at + word.len()))
        || line.match_indices("crime").any(|(at, _)| starts(at))
}

/// Whether the frame tells the player's balance or crime stat.
fn tells_private(response: &TelemetryStreamResponse) -> bool {
    let state = response.actor.as_ref().and_then(|a| a.state.as_ref());
    state.is_some_and(|state| state.uec_balance != 0 || state.crime_stat != 0)
}

fn remove_private(response: &mut TelemetryStreamResponse) {
    if let Some(state) = response.actor.as_mut().and_then(|a| a.state.as_mut()) {
        state.uec_balance = 0;
        state.crime_stat = 0;
    }
}

/// One record of a recording.
#[derive(Debug, Clone, PartialEq)]
pub enum Record {
    Telemetry {
        t: u64,
        response: Box<TelemetryStreamResponse>,
    },
    Log {
        t: u64,
        line: String,
    },
    Mark {
        t: u64,
        text: String,
    },
    /// The backlog is done; live records follow.
    Start {
        t: u64,
        agent: String,
    },
    /// Telemetry was lost.
    Lost {
        t: u64,
        why: String,
    },
    /// `Game.log` was replaced.
    Reset {
        t: u64,
    },
}

impl Record {
    pub fn t(&self) -> u64 {
        match self {
            Record::Telemetry { t, .. }
            | Record::Log { t, .. }
            | Record::Mark { t, .. }
            | Record::Start { t, .. }
            | Record::Lost { t, .. }
            | Record::Reset { t } => *t,
        }
    }
}

/// How many records of each counted kind a recorder wrote.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RecordCounts {
    pub telemetry: u64,
    pub log: u64,
    pub mark: u64,
}

/// What a finished recording holds, so each player can confirm it worked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecordingSummary {
    pub path: PathBuf,
    pub counts: RecordCounts,
    /// The file's size on disk.
    pub bytes: u64,
}

impl fmt::Display for RecordingSummary {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let RecordCounts {
            telemetry,
            log,
            mark,
        } = self.counts;
        write!(
            f,
            "recorded {telemetry} telemetry, {log} log and {mark} mark records ({}) to {}",
            size(self.bytes),
            self.path.display()
        )
    }
}

/// A file size for people: bytes, KB or MB (powers of 1000).
fn size(bytes: u64) -> String {
    // Display only; the precision lost converting to f64 does not show at one decimal.
    #[allow(clippy::cast_precision_loss)]
    let value = bytes as f64;
    if bytes < 1_000 {
        format!("{bytes} bytes")
    } else if bytes < 1_000_000 {
        format!("{:.1} KB", value / 1e3)
    } else {
        format!("{:.1} MB", value / 1e6)
    }
}

/// A line of a recording that could not be read.
#[derive(Debug)]
pub enum RecordError {
    Io(io::Error),
    /// A complete line (1-based number) that is not a valid record.
    Invalid {
        line: usize,
        reason: String,
    },
}

impl fmt::Display for RecordError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            RecordError::Io(e) => write!(f, "reading the recording: {e}"),
            RecordError::Invalid { line, reason } => write!(f, "line {line}: {reason}"),
        }
    }
}

impl std::error::Error for RecordError {}

/// One line on disk. Field order is the documented order: `t`, `k`, then the payload.
#[derive(Serialize, Deserialize)]
struct Line<'a> {
    t: u64,
    k: &'a str,
    #[serde(skip_serializing_if = "Option::is_none", borrow)]
    b64: Option<Cow<'a, str>>,
    #[serde(skip_serializing_if = "Option::is_none", borrow)]
    line: Option<Cow<'a, str>>,
    #[serde(skip_serializing_if = "Option::is_none", borrow)]
    text: Option<Cow<'a, str>>,
    #[serde(skip_serializing_if = "Option::is_none", borrow)]
    agent: Option<Cow<'a, str>>,
    #[serde(skip_serializing_if = "Option::is_none", borrow)]
    why: Option<Cow<'a, str>>,
}

impl<'a> Line<'a> {
    fn new(t: u64, k: &'a str) -> Self {
        Line {
            t,
            k,
            b64: None,
            line: None,
            text: None,
            agent: None,
            why: None,
        }
    }

    /// Each kind takes exactly its own payload field.
    fn into_record(self) -> Result<Record, String> {
        let Line {
            t,
            k,
            b64,
            line,
            text,
            agent,
            why,
        } = self;
        match (k, b64, line, text, agent, why) {
            ("tel", Some(b64), None, None, None, None) => {
                let bytes = BASE64
                    .decode(b64.as_bytes())
                    .map_err(|e| format!("telemetry is not base64: {e}"))?;
                let mut response = TelemetryStreamResponse::decode(bytes.as_slice())
                    .map_err(|e| format!("telemetry does not decode: {e}"))?;
                // Recordings from before 0.2.2 hold them.
                remove_private(&mut response);
                Ok(Record::Telemetry {
                    t,
                    response: Box::new(response),
                })
            }
            ("log", None, Some(line), None, None, None) => Ok(Record::Log {
                t,
                line: line.into_owned(),
            }),
            ("mark", None, None, Some(text), None, None) => Ok(Record::Mark {
                t,
                text: text.into_owned(),
            }),
            ("start", None, None, None, Some(agent), None) => Ok(Record::Start {
                t,
                agent: agent.into_owned(),
            }),
            ("lost", None, None, None, None, Some(why)) => Ok(Record::Lost {
                t,
                why: why.into_owned(),
            }),
            ("reset", None, None, None, None, None) => Ok(Record::Reset { t }),
            (k, ..) => Err(format!(
                "not a valid \"{}\" record",
                crate::text::escape_control(k)
            )),
        }
    }
}

/// Appends records to a new file.
pub struct Recorder {
    out: BufWriter<File>,
    path: PathBuf,
    counts: RecordCounts,
}

impl Recorder {
    /// Creates `path`, and its parent folders if they are missing; refuses with `AlreadyExists`
    /// when the file is already there.
    pub fn create(path: &Path) -> io::Result<Self> {
        if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            fs::create_dir_all(parent)?;
        }
        let file = OpenOptions::new().write(true).create_new(true).open(path)?;
        Ok(Recorder {
            out: BufWriter::new(file),
            path: path.to_path_buf(),
            counts: RecordCounts::default(),
        })
    }

    /// A recorder whose file cannot be written to, as on a full disk.
    #[cfg(test)]
    pub(crate) fn unwritable(path: &Path) -> io::Result<Self> {
        File::create(path)?;
        Ok(Recorder {
            out: BufWriter::new(File::open(path)?),
            path: path.to_path_buf(),
            counts: RecordCounts::default(),
        })
    }

    /// Writes the frame without the player's balance and crime stat.
    pub fn telemetry(&mut self, t: u64, response: &TelemetryStreamResponse) -> io::Result<()> {
        let mut response = Cow::Borrowed(response);
        if tells_private(&response) {
            remove_private(response.to_mut());
        }
        let mut line = Line::new(t, "tel");
        line.b64 = Some(BASE64.encode(response.encode_to_vec()).into());
        self.write(&line)?;
        self.counts.telemetry += 1;
        Ok(())
    }

    /// Writes the line, unless it is about money or the crime stat.
    pub fn log(&mut self, t: u64, text: &str) -> io::Result<()> {
        if is_private_log_line(text) {
            return Ok(());
        }
        let mut line = Line::new(t, "log");
        line.line = Some(text.into());
        self.write(&line)?;
        self.counts.log += 1;
        Ok(())
    }

    pub fn mark(&mut self, t: u64, text: &str) -> io::Result<()> {
        let mut line = Line::new(t, "mark");
        line.text = Some(text.into());
        self.write(&line)?;
        self.counts.mark += 1;
        Ok(())
    }

    /// `agent` is the agent's version.
    pub fn start(&mut self, t: u64, agent: &str) -> io::Result<()> {
        let mut line = Line::new(t, "start");
        line.agent = Some(agent.into());
        self.write(&line)
    }

    /// `why` is one of the fixed reasons in the module documentation.
    pub fn lost(&mut self, t: u64, why: &str) -> io::Result<()> {
        let mut line = Line::new(t, "lost");
        line.why = Some(why.into());
        self.write(&line)
    }

    pub fn reset(&mut self, t: u64) -> io::Result<()> {
        self.write(&Line::new(t, "reset"))
    }

    pub fn flush(&mut self) -> io::Result<()> {
        self.out.flush()
    }

    /// Flushes and closes the file, and says what it holds.
    pub fn finish(mut self) -> io::Result<RecordingSummary> {
        self.out.flush()?;
        let file = self.out.get_ref();
        file.sync_all()?;
        Ok(RecordingSummary {
            bytes: file.metadata()?.len(),
            path: self.path,
            counts: self.counts,
        })
    }

    fn write(&mut self, line: &Line<'_>) -> io::Result<()> {
        let mut bytes = serde_json::to_vec(line).map_err(io::Error::other)?;
        bytes.push(b'\n');
        self.out.write_all(&bytes)
    }
}

/// Reads a recording one record at a time.
///
/// A last line that was cut short (no line ending and not a valid record, as when the agent was
/// killed mid-write) ends the iteration and sets [`RecordReader::truncated`]; it is not an error.
/// Any other invalid line is an error carrying its line number.
pub struct RecordReader {
    input: BufReader<File>,
    line_no: usize,
    truncated: bool,
}

impl RecordReader {
    pub fn open(path: &Path) -> io::Result<Self> {
        Ok(RecordReader {
            input: BufReader::new(File::open(path)?),
            line_no: 0,
            truncated: false,
        })
    }

    /// Whether a cut-short last line was skipped.
    pub fn truncated(&self) -> bool {
        self.truncated
    }
}

impl Iterator for RecordReader {
    type Item = Result<Record, RecordError>;

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            let mut raw = String::new();
            match self.input.read_line(&mut raw) {
                Ok(0) => return None,
                Ok(_) => {}
                Err(e) => return Some(Err(RecordError::Io(e))),
            }
            self.line_no += 1;
            let complete = raw.ends_with('\n');
            let text = raw.trim_end_matches(['\r', '\n']);
            if text.trim().is_empty() {
                continue;
            }
            let parsed = serde_json::from_str::<Line<'_>>(text)
                .map_err(|e| e.to_string())
                .and_then(Line::into_record);
            return match parsed {
                // From a recording made before 0.2.4.
                Ok(Record::Log { line, .. }) if is_private_log_line(&line) => continue,
                Ok(record) => Some(Ok(record)),
                Err(_) if !complete => {
                    self.truncated = true;
                    None
                }
                Err(reason) => Some(Err(RecordError::Invalid {
                    line: self.line_no,
                    reason,
                })),
            };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_with_uec_as_a_word_is_left_out_and_valuechanged_stays() {
        // Each is caught by one of the filter's words and by no other.
        for private in [
            "You received 4815 aUEC",
            "4815auec",
            "xAUECx",
            "nocrimestat 4815",
            "mycrime stat 4815",
            "<CWalletService> 4815",
            "OnCurrencyBalanceChanged_4815",
            "12 UEC",
            "4815uec",
            "reward_uec 5",
            "uec",
            "ValueChanged to 4815 UEC.",
            "Crime Committed",
            "crimes: 2",
            "crime_1",
            "grin_ptv_nocrimesagainst_1: crime",
        ] {
            assert!(is_private_log_line(private), "{private}");
        }
        for other in [
            "<ValueChanged> 4815",
            "queueCount: 4815",
            "mission grin_ptv_nocrimesagainst_1",
            "major_torq_imbalance",
            "painted/fine/x.dds",
            "bluecap",
            "\u{e4}uec uec\u{e4} \u{e4}crime",
            "",
        ] {
            assert!(!is_private_log_line(other), "{other}");
        }
    }
}
