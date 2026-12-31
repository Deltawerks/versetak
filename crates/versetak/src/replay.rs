//! `replay` and `dump`: read a recording back.
//!
//! `replay` treats a recording the way the live loop treated the session. The records before
//! the `start` record are the backlog (the log as it stood when the agent started): only its
//! durable facts are applied, as at start-up, and its lines print `--:--` as their offset. At
//! `start` the recovered status is printed, as the live loop prints it, and offsets count from
//! there. A recording without a `start` record (stopped during the startup read) counts its
//! leading log records as the backlog and its offsets from its first record.

use std::io;

use vt_core::{Input, Reducer, Status};

use crate::recording::{Record, RecordError};
use crate::run::{LiveItem, TICK, is_durable, to_input};
use crate::text::{escape_control, status_json};

/// One line of replay output. `offset_ms` counts from the `start` record; `None` for a line
/// from the backlog.
#[derive(Debug, Clone, PartialEq)]
#[allow(
    clippy::large_enum_variant,
    reason = "lines are printed one at a time; only the backlog's few are held"
)]
pub enum ReplayLine {
    /// The status changed, or (at `start`) the recovered status.
    Status {
        t: u64,
        offset_ms: Option<u64>,
        status: Status,
    },
    Mark {
        t: u64,
        offset_ms: Option<u64>,
        text: String,
    },
    /// Telemetry was lost, for the recorded reason.
    Lost {
        t: u64,
        offset_ms: Option<u64>,
        why: String,
    },
    /// `Game.log` was replaced.
    Reset { t: u64, offset_ms: Option<u64> },
}

impl ReplayLine {
    fn t(&self) -> u64 {
        match self {
            ReplayLine::Status { t, .. }
            | ReplayLine::Mark { t, .. }
            | ReplayLine::Lost { t, .. }
            | ReplayLine::Reset { t, .. } => *t,
        }
    }

    fn set_offset(&mut self, offset: Option<u64>) {
        match self {
            ReplayLine::Status { offset_ms, .. }
            | ReplayLine::Mark { offset_ms, .. }
            | ReplayLine::Lost { offset_ms, .. }
            | ReplayLine::Reset { offset_ms, .. } => *offset_ms = offset,
        }
    }
}

/// Feeds `records` through a fresh reducer in file order and hands each status change, mark,
/// loss and log reset to `emit`.
///
/// Telemetry, marks, losses and resets use their recorded `t`; a log line uses the timestamp in
/// the line (one without an event VerseTAK reads changes nothing). After the backlog,
/// `Reducer::tick` runs once per recorded second, as the live loop runs it once per second.
pub fn replay(
    records: impl IntoIterator<Item = Result<Record, RecordError>>,
    emit: impl FnMut(ReplayLine) -> io::Result<()>,
) -> Result<(), RecordError> {
    let mut replayer = Replayer {
        emit,
        reducer: Reducer::new(),
        first: None,
        base: None,
        held: Vec::new(),
        last_tick: None,
        tick_ms: u64::try_from(TICK.as_millis()).unwrap_or(u64::MAX),
    };
    for record in records {
        replayer.record(record?).map_err(RecordError::Io)?;
    }
    replayer.finish().map_err(RecordError::Io)
}

struct Replayer<E> {
    emit: E,
    reducer: Reducer,
    /// The first record's `t`.
    first: Option<u64>,
    /// Where offsets count from; `None` while still in the backlog.
    base: Option<u64>,
    /// The backlog's lines, held until it is known whether a `start` record ends the backlog
    /// (their offsets depend on it).
    held: Vec<ReplayLine>,
    last_tick: Option<u64>,
    tick_ms: u64,
}

impl<E: FnMut(ReplayLine) -> io::Result<()>> Replayer<E> {
    fn record(&mut self, record: Record) -> io::Result<()> {
        let first = *self.first.get_or_insert(record.t());
        if self.base.is_none() {
            match record {
                Record::Start { t, .. } => {
                    self.end_backlog(t, false)?;
                    let status = self.reducer.status().clone();
                    return (self.emit)(ReplayLine::Status {
                        t,
                        offset_ms: Some(0),
                        status,
                    });
                }
                Record::Log { line, .. } => {
                    if let Some((t, Input::Log(event))) = to_input(LiveItem::LogLine(line))
                        && is_durable(&event)
                    {
                        self.hold_change(t, Input::Log(event));
                    }
                    return Ok(());
                }
                Record::Reset { t } => {
                    self.held.push(ReplayLine::Reset { t, offset_ms: None });
                    self.hold_change(t, Input::LogReset);
                    return Ok(());
                }
                // A live record with no `start` before it, such as a mark typed before the stop.
                live => {
                    self.end_backlog(first, true)?;
                    return self.live(live);
                }
            }
        }
        self.live(record)
    }

    fn hold_change(&mut self, t: u64, input: Input) {
        if let Some(status) = self.reducer.apply(t, input) {
            self.held.push(ReplayLine::Status {
                t,
                offset_ms: None,
                status,
            });
        }
    }

    /// Offsets count from `base` from now on. The held backlog lines are emitted, with offsets
    /// only when there was no `start` record.
    fn end_backlog(&mut self, base: u64, with_offsets: bool) -> io::Result<()> {
        self.base = Some(base);
        for mut line in std::mem::take(&mut self.held) {
            if with_offsets {
                line.set_offset(Some(line.t().saturating_sub(base)));
            }
            (self.emit)(line)?;
        }
        Ok(())
    }

    fn offset(&self, t: u64) -> Option<u64> {
        self.base.map(|base| t.saturating_sub(base))
    }

    fn live(&mut self, record: Record) -> io::Result<()> {
        let item = match record {
            Record::Mark { t, text } => {
                let offset_ms = self.offset(t);
                return (self.emit)(ReplayLine::Mark { t, offset_ms, text });
            }
            // A second `start` has nothing to replay.
            Record::Start { .. } => return Ok(()),
            Record::Lost { t, why } => {
                let offset_ms = self.offset(t);
                (self.emit)(ReplayLine::Lost { t, offset_ms, why })?;
                LiveItem::StreamEnd { at_ms: t }
            }
            Record::Reset { t } => {
                let offset_ms = self.offset(t);
                (self.emit)(ReplayLine::Reset { t, offset_ms })?;
                LiveItem::LogReset { at_ms: t }
            }
            Record::Telemetry { t, response } => LiveItem::Telemetry { at_ms: t, response },
            Record::Log { line, .. } => LiveItem::LogLine(line),
        };
        let Some((t, input)) = to_input(item) else {
            return Ok(());
        };
        let mut changed = Vec::with_capacity(2);
        if self
            .last_tick
            .is_none_or(|last| t >= last.saturating_add(self.tick_ms))
        {
            self.last_tick = Some(t);
            changed.extend(self.reducer.tick(t));
        }
        changed.extend(self.reducer.apply(t, input));
        let offset_ms = self.offset(t);
        for status in changed {
            (self.emit)(ReplayLine::Status {
                t,
                offset_ms,
                status,
            })?;
        }
        Ok(())
    }

    /// A recording that is all backlog (no `start`, no live record) still shows its lines.
    fn finish(&mut self) -> io::Result<()> {
        if self.base.is_none() {
            self.end_backlog(self.first.unwrap_or(0), true)?;
        }
        Ok(())
    }
}

/// `<t> <mm:ss> <Status JSON>`, `<t> <mm:ss> mark: <text>`, `<t> <mm:ss> lost: <why>` or
/// `<t> <mm:ss> reset`; a backlog line has `--:--` for its offset.
pub fn format_replay_line(line: &ReplayLine) -> String {
    match line {
        ReplayLine::Status {
            t,
            offset_ms,
            status,
        } => format!("{t} {} {}", mm_ss(*offset_ms), status_json(status)),
        ReplayLine::Mark { t, offset_ms, text } => {
            format!("{t} {} mark: {}", mm_ss(*offset_ms), escape_control(text))
        }
        ReplayLine::Lost { t, offset_ms, why } => {
            format!("{t} {} lost: {}", mm_ss(*offset_ms), escape_control(why))
        }
        ReplayLine::Reset { t, offset_ms } => format!("{t} {} reset", mm_ss(*offset_ms)),
    }
}

/// `<t> tel <Debug>`, `<t> log <line>`, `<t> mark <text>`, `<t> start <agent>`,
/// `<t> lost <why>` or `<t> reset`; text from the file has its control characters escaped.
pub fn format_record(record: &Record) -> String {
    match record {
        Record::Telemetry { t, response } => format!("{t} tel {response:?}"),
        Record::Log { t, line } => format!("{t} log {}", escape_control(line)),
        Record::Mark { t, text } => format!("{t} mark {}", escape_control(text)),
        Record::Start { t, agent } => format!("{t} start {}", escape_control(agent)),
        Record::Lost { t, why } => format!("{t} lost {}", escape_control(why)),
        Record::Reset { t } => format!("{t} reset"),
    }
}

/// Minutes may run past 59 in a long recording; `--:--` for a backlog line.
fn mm_ss(offset_ms: Option<u64>) -> String {
    let Some(offset_ms) = offset_ms else {
        return "--:--".to_owned();
    };
    let secs = offset_ms / 1000;
    format!("{:02}:{:02}", secs / 60, secs % 60)
}

#[cfg(test)]
mod tests {
    use super::mm_ss;

    #[test]
    fn offsets_are_minutes_and_seconds() {
        assert_eq!(mm_ss(Some(0)), "00:00");
        assert_eq!(mm_ss(Some(84_811)), "01:24");
        assert_eq!(mm_ss(Some(3_600_000 + 5_000)), "60:05");
        assert_eq!(mm_ss(None), "--:--");
    }
}
