//! The usage record: one small record on the hub for each time of sharing, of who shared, for how
//! long and how much went back and forth. Only the hub's owner can read it.
//!
//! It is never in the way. Its writes run beside those of the player's own records, a failed one
//! is told to nobody and waits for the next turn, and after a refusal there are no more.

use std::future::pending;
use std::time::Duration;

use tokio::task::{JoinError, JoinSet};
use tokio::time::{Instant, sleep_until};

use crate::client::HubError;
use crate::code::random;
use crate::record::RosterRecord;

/// How often the record is brought up to date.
pub(crate) const USAGE_INTERVAL: Duration = Duration::from_secs(5 * 60);

/// The record's name on the hub. Like the op's code it belongs in no log, so it has no `Debug`.
#[derive(Clone)]
pub(crate) struct UsageId(String);

impl UsageId {
    pub(crate) fn new() -> UsageId {
        UsageId(random::<20>())
    }

    pub(crate) fn as_str(&self) -> &str {
        &self.0
    }
}

/// One write of the record.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Note {
    /// All of it, as the hub does not hold it.
    Whole { callsign: String, version: String },
    /// Only what changes: the time and the bytes, and the callsign when the hub is not known to
    /// hold this one.
    Change { callsign: Option<String> },
}

/// Writes one [`Note`] to the hub without holding up anything else.
pub(crate) trait Scribe: Send + 'static {
    fn write(self, note: Note) -> impl Future<Output = Result<(), HubError>> + Send;
}

/// Whether the hub holds the record.
#[derive(Clone, Copy)]
enum Held {
    No,
    /// The whole one was sent and nobody knows whether it arrived.
    Unsure,
    Yes,
}

#[derive(Clone, Copy)]
enum Turn {
    /// Nothing is shared yet.
    Waiting,
    At(Instant),
    /// The hub does not take the record.
    Over,
}

/// The usage record of one time of sharing and how its writes are going.
pub(crate) struct Usage {
    held: Held,
    turn: Turn,
    /// The callsign that the hub is known to hold.
    callsign: Option<String>,
    /// The one that the last write left the hub with, if that got through.
    written: String,
    /// The write under way, if any. It ends with this.
    writing: JoinSet<Result<(), HubError>>,
}

impl Usage {
    pub(crate) fn new() -> Usage {
        Usage {
            held: Held::No,
            turn: Turn::Waiting,
            callsign: None,
            written: String::new(),
            writing: JoinSet::new(),
        }
    }

    /// The hub has the player's slow record, so the player shares.
    pub(crate) fn sharing(&mut self) {
        if matches!(self.turn, Turn::Waiting) {
            self.turn = Turn::At(Instant::now());
        }
    }

    /// Resolves when a write is due. Can be dropped and called again at any time.
    pub(crate) async fn due(&mut self) {
        loop {
            let turn = self.turn;
            let turn = async move {
                match turn {
                    Turn::At(at) => sleep_until(at).await,
                    Turn::Waiting | Turn::Over => pending().await,
                }
            };
            tokio::select! {
                biased;
                Some(result) = self.writing.join_next() => self.ended(result),
                () = turn => return,
            }
        }
    }

    /// Starts the write that is due.
    pub(crate) fn write(&mut self, scribe: impl Scribe, record: &RosterRecord) {
        self.turn = Turn::At(Instant::now() + USAGE_INTERVAL);
        let note = self.note(record);
        self.writing.spawn(scribe.write(note));
    }

    /// Writes once more, after the write under way.
    pub(crate) async fn finish(mut self, scribe: impl Scribe, record: RosterRecord) {
        while let Some(result) = self.writing.join_next().await {
            self.ended(result);
        }
        if matches!(self.turn, Turn::At(_)) {
            // There is no later turn that could make up for a failure.
            let note = self.note(&record);
            let _ = scribe.write(note).await;
        }
    }

    fn note(&mut self, record: &RosterRecord) -> Note {
        let callsign = record.callsign().to_owned();
        self.written.clone_from(&callsign);
        match self.held {
            Held::No => Note::Whole {
                callsign,
                version: record.version().to_owned(),
            },
            Held::Unsure | Held::Yes => Note::Change {
                callsign: (self.callsign.as_ref() != Some(&self.written)).then_some(callsign),
            },
        }
    }

    fn ended(&mut self, result: Result<Result<(), HubError>, JoinError>) {
        match &result {
            Ok(Ok(())) => self.callsign = Some(self.written.clone()),
            // The hub may hold either.
            Ok(Err(error)) if error.may_have_arrived() => self.callsign = None,
            _ => {}
        }
        match (self.held, result) {
            (_, Ok(Ok(()))) => self.held = Held::Yes,
            // It never arrived, and there is nothing to change.
            (Held::Unsure, Ok(Err(HubError::Refused))) => self.held = Held::No,
            (_, Ok(Err(HubError::Refused)) | Err(_)) => self.turn = Turn::Over,
            (Held::No, Ok(Err(error))) if error.may_have_arrived() => self.held = Held::Unsure,
            (_, Ok(Err(_))) => {}
        }
    }
}
