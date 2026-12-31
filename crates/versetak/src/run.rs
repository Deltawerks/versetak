//! The live loop shared by `watch`, `record` and a sharing session.
//!
//! On start it reads the whole log so far (the backlog) without printing, applying only the
//! facts that still hold hours later (see [`is_durable`]), and prints the recovered status once.
//! Then it prints one JSON `Status` line per change: the log is polled every 250 ms,
//! `Reducer::tick` runs every second, and telemetry arrives from the follower task in
//! [`crate::telemetry`].

use std::fmt;
use std::future::Future;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tokio::sync::{Notify, mpsc, watch};
use tokio::task::JoinHandle;
use tokio::time::MissedTickBehavior;
use vt_core::{Input, LogEvent, Reducer, Status};
use vt_gamelog::{LogTail, TailItem, line_timestamp, parse_line};
use vt_telemetry::{TelemetryStreamResponse, frame_from_proto};

use crate::config;
use crate::game_dir::{Installs, Look, Reading};
use crate::log::Log;
use crate::recording::{Recorder, is_recorded_log_line};
use crate::telemetry::{Follower, Game, TelEvent, follow_telemetry};
use crate::text::status_json;

const LOG_POLL: Duration = Duration::from_millis(250);
pub(crate) const TICK: Duration = Duration::from_secs(1);
/// Written to the `start` record.
pub(crate) const AGENT_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Where the telemetry passphrase comes from. Never printed or recorded.
#[derive(Clone)]
pub enum Passphrase {
    Given(String),
    /// Looked up in the game's profile, in the channel folder that is read, before each connection
    /// attempt: the game makes one when the player turns Game Telemetry on, perhaps while this
    /// runs.
    InProfile,
}

impl Passphrase {
    pub(crate) fn find(&self, game_dir: &Path) -> Option<String> {
        match self {
            Passphrase::Given(passphrase) => Some(passphrase.clone()),
            Passphrase::InProfile => vt_telemetry::discover_passphrase(game_dir),
        }
    }
}

/// How the connection to the game is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GameLink {
    /// The game is not answering, most often because it is not running.
    Waiting,
    /// Game Telemetry is off in the game: it has made no passphrase, or says so itself.
    NoPassphrase,
    /// The game refused the passphrase.
    Refused,
    /// There is no game folder.
    NoGame,
    /// Frames are arriving.
    Live,
}

/// Where the live loop reports to besides its output.
#[derive(Clone)]
pub struct Feed {
    /// Gets the recovered status and then each changed one, printed or not.
    pub status: watch::Sender<Status>,
    pub game: watch::Sender<GameLink>,
    /// Gets which install is read whenever that changes.
    pub reading: watch::Sender<Reading>,
    /// Gets a sentence when the recording cannot go on, although the run does.
    pub recording: watch::Sender<Option<String>>,
}

/// What the live loop reads from.
#[derive(Clone)]
pub struct LiveConfig {
    /// Asked for the active install before each attempt to reach the game.
    pub installs: Installs,
    /// What was found at first; `None` when the folders have not answered yet.
    pub look: Option<Look>,
    pub port: u16,
    /// Never shown by `Debug`.
    pub passphrase: Passphrase,
    pub log: Log,
    /// Makes the next attempt to reach the game come at once.
    pub again: Arc<Notify>,
}

impl LiveConfig {
    /// Reads this channel folder and no other, and keeps no log.
    pub fn pinned(game_dir: PathBuf, port: u16, passphrase: Passphrase) -> LiveConfig {
        let installs = Installs::pinned(game_dir);
        LiveConfig {
            look: Some(installs.look()),
            installs,
            port,
            passphrase,
            log: Log::default(),
            again: Arc::default(),
        }
    }

    /// Reads whichever install is active, which `look` told for the beginning, and keeps no log.
    /// `passphrase` is the one that was given, if any.
    pub fn following(installs: Installs, look: Look, passphrase: Option<String>) -> LiveConfig {
        LiveConfig {
            installs,
            look: Some(look),
            port: config::telemetry_port(),
            passphrase: config::passphrase_source(passphrase),
            log: Log::default(),
            again: Arc::default(),
        }
    }
}

impl fmt::Debug for LiveConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("LiveConfig")
            .field("look", &self.look)
            .field("port", &self.port)
            .field("passphrase", &"<redacted>")
            .finish_non_exhaustive()
    }
}

/// Where `record` writes, the marks the user types, and which log lines it keeps.
pub struct Recording {
    pub recorder: Recorder,
    pub marks: mpsc::UnboundedReceiver<String>,
    /// Record every log line read after the startup drain, not only those with one of the
    /// recorded markers. The backlog is always recorded by marker only.
    pub all_log_lines: bool,
    /// Whether the run ends when the recording cannot be written, or goes on without it.
    pub required: bool,
}

/// How the log's lines are read.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Read {
    /// The log as it stood at the start.
    Backlog,
    /// The log of another install, as it stood when that became the active one. What does not
    /// hold any more is not recorded either: in the recording these lines come after the start.
    Switched,
    /// New lines.
    Live,
}

/// One thing the live loop saw.
#[derive(Debug)]
pub(crate) enum LiveItem {
    Telemetry {
        at_ms: u64,
        response: Box<TelemetryStreamResponse>,
    },
    LogLine(String),
    LogReset {
        at_ms: u64,
    },
    /// The stream failed, ended, or went quiet.
    StreamEnd {
        at_ms: u64,
    },
}

/// Maps one live item to its reducer input and the time to apply it at. A log line carries its
/// own timestamp; everything else the time it was seen.
pub(crate) fn to_input(item: LiveItem) -> Option<(u64, Input)> {
    match item {
        LiveItem::Telemetry { at_ms, response } => {
            Some((at_ms, Input::Telemetry(frame_from_proto(&response))))
        }
        LiveItem::LogLine(line) => parse_line(&line).map(|(t, event)| (t, Input::Log(event))),
        LiveItem::LogReset { at_ms } => Some((at_ms, Input::LogReset)),
        LiveItem::StreamEnd { at_ms } => Some((at_ms, Input::TelemetryLost)),
    }
}

/// Whether a log event from the backlog (the log as it stood at start-up, or the records of a
/// recording before its `start`) still holds now: who the player is, the shard, the ship channel,
/// what the missions are called and which contract the player quit or failed. An incapacitated
/// notice or an injury may be hours old, so the backlog's are not applied.
///
/// While the game is not running, `Game.log` is still the file of the last session. A contract quit
/// in that session is therefore shared, with the time it was quit, until the game starts and the log
/// starts over.
pub(crate) fn is_durable(event: &LogEvent) -> bool {
    match event {
        LogEvent::Handle(_)
        | LogEvent::Shard(_)
        | LogEvent::ChannelJoined(_)
        | LogEvent::ChannelLeft(_)
        | LogEvent::ContractTitle { .. }
        | LogEvent::ContractEnded { .. } => true,
        LogEvent::Incapacitated | LogEvent::Injury { .. } => false,
    }
}

/// The system clock in Unix milliseconds.
pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// Aborts the task when the loop returns, early or not.
pub(crate) struct AbortOnDrop<T>(pub(crate) JoinHandle<T>);

impl<T> Drop for AbortOnDrop<T> {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// The loop's state, apart from its inputs.
struct Live<W> {
    /// Where status lines go; `None` when they are not printed, or no longer.
    out: Option<W>,
    /// Whether a failed write to `out` ends the run (`watch`) or only stops the printing
    /// (`record`, where the recording matters more).
    out_required: bool,
    feed: Option<Feed>,
    reducer: Reducer,
    recorder: Option<Recorder>,
    all_log_lines: bool,
    recording_required: bool,
}

impl<W: Write> Live<W> {
    /// Writes to the recording, if there is one. A failure ends the run when the recording is
    /// required, and otherwise only the recording.
    fn record(&mut self, write: impl FnOnce(&mut Recorder) -> io::Result<()>) -> io::Result<()> {
        let written = self.recorder.as_mut().map_or(Ok(()), write);
        match written {
            Err(error) if !self.recording_required => {
                self.recorder = None;
                self.lost_recording(format!("The recording of this session stopped: {error}."));
                Ok(())
            }
            other => other,
        }
    }

    fn lost_recording(&self, sentence: String) {
        say!("{sentence}");
        if let Some(feed) = &self.feed {
            feed.recording.send_replace(Some(sentence));
        }
    }

    fn emit(&mut self, status: Option<Status>) -> io::Result<()> {
        let Some(status) = status else {
            return Ok(());
        };
        if let Some(feed) = &self.feed {
            feed.status.send_replace(status.clone());
        }
        let Some(out) = self.out.as_mut() else {
            return Ok(());
        };
        let mut line = status_json(&status);
        line.push('\n');
        let written = out.write_all(line.as_bytes()).and_then(|()| out.flush());
        self.check_out(written)
    }

    fn report_reading(&self, reading: &Reading) {
        if let Some(feed) = &self.feed {
            feed.reading.send_replace(reading.clone());
        }
    }

    fn report_game(&self, link: GameLink) {
        if let Some(feed) = &self.feed {
            feed.game.send_if_modified(|game| {
                let changed = *game != link;
                *game = link;
                changed
            });
        }
    }

    /// A failed write to `out` ends the run, or, when recording, stops the printing only.
    fn check_out(&mut self, written: io::Result<()>) -> io::Result<()> {
        match written {
            Err(error) if !self.out_required => {
                self.out = None;
                say!(
                    "stdout: cannot print status lines ({error}); the recording continues without them"
                );
                Ok(())
            }
            other => other,
        }
    }

    /// Records the item if it is recorded, then applies it; returns the new status if it
    /// changed. A log line from the backlog changes the state only if it is durable.
    fn apply_log(&mut self, item: TailItem, read: Read) -> io::Result<Option<Status>> {
        match item {
            TailItem::Line(line) => {
                let parsed = parse_line(&line);
                let holds = parsed.as_ref().is_some_and(|(_, event)| is_durable(event));
                if read == Read::Switched && !holds {
                    return Ok(None);
                }
                // `--all-log-lines` covers new lines only; the backlog keeps the markers.
                if (self.all_log_lines && read == Read::Live) || is_recorded_log_line(&line) {
                    // A line keeps its own time; only an unstamped one gets the clock's.
                    let t = parsed
                        .as_ref()
                        .map(|(t, _)| *t)
                        .or_else(|| line_timestamp(&line))
                        .unwrap_or_else(now_ms);
                    self.record(|recorder| recorder.log(t, &line))?;
                }
                let Some((t, event)) = parsed else {
                    return Ok(None);
                };
                if read == Read::Backlog && !holds {
                    return Ok(None);
                }
                Ok(self.reducer.apply(t, Input::Log(event)))
            }
            TailItem::Reset => {
                say!("log: Game.log was replaced (the game restarted); reading the new one");
                let at_ms = now_ms();
                self.record(|recorder| recorder.reset(at_ms))?;
                Ok(self.apply(LiveItem::LogReset { at_ms }))
            }
        }
    }

    /// Writes the marks already typed, then flushes and closes the recording (saying what it
    /// holds) and `out`.
    fn finish(mut self, mut marks: Option<mpsc::UnboundedReceiver<String>>) -> io::Result<()> {
        // Marks typed just before the stop still count.
        if let Some(marks) = marks.as_mut() {
            while let Ok(text) = marks.try_recv() {
                self.record(|recorder| recorder.mark(now_ms(), &text))?;
            }
        }
        if let Some(recorder) = self.recorder.take() {
            match recorder.finish() {
                Ok(summary) => say!("{summary}"),
                Err(error) if self.recording_required => return Err(error),
                Err(error) => self.lost_recording(format!(
                    "The end of this session's recording could not be written: {error}."
                )),
            }
        }
        if let Some(out) = self.out.as_mut() {
            let flushed = out.flush();
            self.check_out(flushed)?;
        }
        Ok(())
    }

    fn apply(&mut self, item: LiveItem) -> Option<Status> {
        let (t, input) = to_input(item)?;
        self.reducer.apply(t, input)
    }
}

/// The log that is read, if there is one.
#[derive(Default)]
struct GameLog {
    tail: Option<(PathBuf, LogTail)>,
    /// Whether a failed read was reported since the last one that succeeded.
    shown: bool,
    /// Whether the log as it stood at first has not been read to its end yet, so that its lines may
    /// be hours old.
    behind: bool,
}

impl GameLog {
    fn of(reading: &Reading) -> GameLog {
        let path = reading.dir.as_deref().map(config::log_path);
        if let Some(path) = path.as_ref().filter(|path| !path.exists()) {
            say!("log: {} not found yet; waiting for it", path.display());
        }
        GameLog {
            behind: path.is_some(),
            tail: path.map(|path| (path.clone(), LogTail::open(path))),
            shown: false,
        }
    }

    /// What is new; `None` when the log cannot be read at the moment.
    fn poll(&mut self) -> Option<Vec<TailItem>> {
        let Some((log, tail)) = &mut self.tail else {
            return Some(Vec::new());
        };
        match tail.poll() {
            Ok(items) => {
                self.shown = false;
                self.behind &= !tail.is_at_end();
                Some(items)
            }
            Err(error) => {
                if !std::mem::replace(&mut self.shown, true) {
                    say!("log: cannot read {}: {error}; retrying", log.display());
                }
                None
            }
        }
    }
}

/// Reads the log as it stands, to its end, or until it cannot be read: then it stays `behind`.
/// Returns whether `stop` resolved meanwhile.
async fn catch_up<W: Write>(
    live: &mut Live<W>,
    log: &mut GameLog,
    read: Read,
    mut stop: Pin<&mut impl Future<Output = ()>>,
) -> io::Result<bool> {
    loop {
        let Some(items) = log.poll() else {
            return Ok(false);
        };
        for item in items {
            let status = live.apply_log(item, read)?;
            if read == Read::Switched {
                live.emit(status)?;
            }
        }
        // A long log takes seconds to read; a stop in the meantime ends the run cleanly.
        tokio::task::yield_now().await;
        if resolved(stop.as_mut()).await {
            return Ok(true);
        }
        if !log.behind {
            return Ok(false);
        }
    }
}

/// Runs until `stop` resolves: prints one JSON `Status` line to `out` (when given) per change
/// and, when `recording` is given, appends every record to it. Human messages go to stderr.
/// `feed`, when given, is told the status and the connection to the game, whether or not anything
/// is printed. When this returns, the connection to the game is closed.
///
/// Without a recording (`watch`), a failed write to `out` ends the run with that error. With
/// one (`record`), it only stops the printing. Otherwise an error is returned only when a
/// required recording cannot be written.
pub async fn run<W: Write>(
    cfg: LiveConfig,
    out: Option<W>,
    recording: Option<Recording>,
    feed: Option<Feed>,
    stop: impl Future<Output = ()>,
) -> io::Result<()> {
    let (recorder, mut marks, all_log_lines, recording_required) = match recording {
        Some(Recording {
            recorder,
            marks,
            all_log_lines,
            required,
        }) => (Some(recorder), Some(marks), all_log_lines, required),
        None => (None, None, false, false),
    };
    let mut live = Live {
        out,
        out_required: recorder.is_none(),
        feed,
        reducer: Reducer::new(),
        recorder,
        all_log_lines,
        recording_required,
    };

    // State recovery: the whole log so far, without printing.
    tokio::pin!(stop);
    let mut reading = cfg.look.as_ref().map(Look::reading).unwrap_or_default();
    live.report_reading(&reading);
    if cfg.look.is_some() && reading.dir.is_none() {
        live.report_game(GameLink::NoGame);
    }
    let mut log = GameLog::of(&reading);
    if catch_up(&mut live, &mut log, Read::Backlog, stop.as_mut()).await? {
        return live.finish(marks);
    }
    live.record(|recorder| recorder.start(now_ms(), AGENT_VERSION))?;
    let recovered = live.reducer.status().clone();
    live.emit(Some(recovered))?;

    let (tel_tx, mut tel_rx) = mpsc::channel(64);
    let port = cfg.port;
    let follower = Follower {
        port,
        passphrase: cfg.passphrase,
        log: cfg.log,
        again: cfg.again,
        game: Game::new(cfg.installs, cfg.look),
    };
    let mut follower = AbortOnDrop(tokio::spawn(follow_telemetry(follower, tel_tx)));
    let mut receiving = false;
    let mut last_loss: Option<u8> = None;

    let mut log_timer = tokio::time::interval(LOG_POLL);
    log_timer.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut tick_timer = tokio::time::interval(TICK);
    tick_timer.set_missed_tick_behavior(MissedTickBehavior::Delay);

    loop {
        tokio::select! {
            biased;
            () = &mut stop => break,
            event = tel_rx.recv() => match event {
                Some(TelEvent::Reading { at_ms, reading: now }) => {
                    let switched = now.dir != reading.dir;
                    if let Some(other) = now.elsewhere.as_ref().filter(|_| reading.elsewhere.is_none()) {
                        say!("The game seems to run from {}, which is not read", other.display());
                    }
                    reading = now;
                    live.report_reading(&reading);
                    if !switched {
                        continue;
                    }
                    say!("{}", folder_line(&reading));
                    live.record(|recorder| recorder.reset(at_ms))?;
                    let status = live.apply(LiveItem::LogReset { at_ms });
                    live.emit(status)?;
                    if reading.dir.is_some() {
                        // What was said about the one before does not hold for this one.
                        live.report_game(GameLink::Waiting);
                    }
                    log = GameLog::of(&reading);
                    if catch_up(&mut live, &mut log, Read::Switched, stop.as_mut()).await? {
                        break;
                    }
                }
                Some(TelEvent::Response { at_ms, response }) => {
                    live.record(|recorder| recorder.telemetry(at_ms, &response))?;
                    if !receiving {
                        say!("telemetry: receiving");
                        receiving = true;
                        live.report_game(GameLink::Live);
                        last_loss = None;
                    }
                    let status = live.apply(LiveItem::Telemetry { at_ms, response });
                    live.emit(status)?;
                }
                Some(TelEvent::Lost { at_ms, loss }) => {
                    live.record(|recorder| recorder.lost(at_ms, loss.why()))?;
                    receiving = false;
                    live.report_game(loss.link());
                    if last_loss != Some(loss.case()) {
                        say!("{}", loss.message(port));
                        last_loss = Some(loss.case());
                    }
                    let status = live.apply(LiveItem::StreamEnd { at_ms });
                    live.emit(status)?;
                }
                None => return Err(io::Error::other("the telemetry follower stopped")),
            },
            mark = recv_mark(&mut marks) => match mark {
                Some(text) => {
                    live.record(|recorder| recorder.mark(now_ms(), &text))?;
                    if live.recorder.is_some() {
                        say!("mark recorded");
                    }
                }
                // End of stdin does not stop the recording.
                None => marks = None,
            },
            _ = log_timer.tick() => {
                // What was there before is old however late it can be read.
                let read = if log.behind { Read::Switched } else { Read::Live };
                for item in log.poll().unwrap_or_default() {
                    let status = live.apply_log(item, read)?;
                    live.emit(status)?;
                }
            }
            _ = tick_timer.tick() => {
                let status = live.reducer.tick(now_ms());
                live.emit(status)?;
                live.record(Recorder::flush)?;
            }
        }
    }

    follower.0.abort();
    let _ = (&mut follower.0).await;
    live.finish(marks)
}

/// The line printed when an install begins to be read.
pub(crate) fn folder_line(reading: &Reading) -> String {
    reading.dir.as_ref().map_or_else(
        || "Game folder: none found".to_owned(),
        |dir| {
            let channel = reading.channel().unwrap_or_default();
            let searched = if reading.searched {
                ", found by searching"
            } else {
                ""
            };
            format!("Game folder: {} ({channel}{searched})", dir.display())
        },
    )
}

/// Whether `stop` has already resolved, without waiting for it. Not called again once it has.
async fn resolved(stop: Pin<&mut impl Future<Output = ()>>) -> bool {
    tokio::select! {
        biased;
        () = stop => true,
        () = std::future::ready(()) => false,
    }
}

/// The next typed mark; never resolves when there is no mark source.
async fn recv_mark(marks: &mut Option<mpsc::UnboundedReceiver<String>>) -> Option<String> {
    match marks {
        Some(marks) => marks.recv().await,
        None => std::future::pending().await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_recording_that_fails_ends_only_itself_unless_it_is_required() {
        let dir = tempfile::tempdir().expect("temp dir");
        let (recording, trouble) = watch::channel(None);
        let feed = Feed {
            status: watch::Sender::default(),
            game: watch::Sender::new(GameLink::Waiting),
            reading: watch::Sender::default(),
            recording,
        };
        let live = |required, name| Live::<io::Stdout> {
            out: None,
            out_required: false,
            feed: Some(feed.clone()),
            reducer: Reducer::new(),
            recorder: Some(Recorder::unwritable(&dir.path().join(name)).expect("file")),
            all_log_lines: true,
            recording_required: required,
        };
        let down = Input::Log(LogEvent::Incapacitated);

        let mut sharing = live(false, "a.jsonl");
        sharing.reducer.apply(1, down.clone());
        // Buffered, so this is only noticed when it is flushed.
        let mark = |recorder: &mut Recorder| recorder.mark(2, "x");
        sharing.record(mark).expect("buffered");
        sharing.record(Recorder::flush).expect("goes on");
        assert!(sharing.recorder.is_none());
        let said = || trouble.borrow().clone().unwrap_or_default();
        assert!(said().starts_with("The recording of this session stopped"));
        assert_eq!(sharing.reducer.status().state, vt_core::PlayerState::Down);
        sharing.record(Recorder::flush).expect("nothing to do");

        let mut unfinished = live(false, "b.jsonl");
        unfinished.record(mark).expect("buffered");
        unfinished.finish(None).expect("only said");
        assert!(said().starts_with("The end of this session's recording"));

        let mut recording = live(true, "c.jsonl");
        recording.record(mark).expect("buffered");
        assert!(recording.record(Recorder::flush).is_err());
        assert!(recording.finish(None).is_err());
    }

    #[test]
    fn log_reset_becomes_log_reset_input() {
        assert_eq!(
            to_input(LiveItem::LogReset { at_ms: 7 }),
            Some((7, Input::LogReset))
        );
    }

    #[test]
    fn stream_end_becomes_telemetry_lost() {
        assert_eq!(
            to_input(LiveItem::StreamEnd { at_ms: 9 }),
            Some((9, Input::TelemetryLost))
        );
    }

    #[test]
    fn unparsed_log_line_becomes_nothing() {
        assert_eq!(
            to_input(LiveItem::LogLine(
                "<2026-12-21T20:30:30.100Z> [Notice] <Something> else".into()
            )),
            None
        );
        assert_eq!(to_input(LiveItem::LogLine(String::new())), None);
    }

    #[test]
    fn parsed_log_line_uses_its_own_timestamp() {
        let line = "<2026-12-21T19:58:30.500Z> [Notice] <Update Shard Id> New Shard Id: pub_test_1. Old Shard Id [x]";
        let (t, input) = to_input(LiveItem::LogLine(line.into())).expect("a shard line");
        assert_eq!(input, Input::Log(LogEvent::Shard("pub_test_1".into())));
        assert_eq!(t, 1_797_883_110_500);
    }

    #[test]
    fn telemetry_becomes_a_frame_at_receipt_time() {
        let (t, input) = to_input(LiveItem::Telemetry {
            at_ms: 42,
            response: Box::default(),
        })
        .expect("telemetry always maps");
        assert_eq!(t, 42);
        assert!(matches!(input, Input::Telemetry(frame) if !frame.in_game));
    }

    #[test]
    fn only_who_where_which_channel_and_the_contracts_survive_the_backlog() {
        assert!(is_durable(&LogEvent::Handle("TESTPILOT".into())));
        assert!(is_durable(&LogEvent::Shard("pub_test_1".into())));
        assert!(is_durable(&LogEvent::ChannelJoined("x".into())));
        assert!(is_durable(&LogEvent::ChannelLeft("x".into())));
        assert!(is_durable(&LogEvent::ContractTitle {
            id: "a".into(),
            title: "Test Haul".into(),
        }));
        assert!(is_durable(&LogEvent::ContractEnded {
            id: "a".into(),
            player: "TESTPILOT".into(),
            how: vt_core::ContractEnd::Quit,
        }));
        assert!(!is_durable(&LogEvent::Incapacitated));
        assert!(!is_durable(&LogEvent::Injury {
            severity: vt_core::Severity::Minor,
            part: "Left arm".into(),
            tier: 3,
        }));
    }
}
