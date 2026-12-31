//! The live loop against CIG's mock telemetry server on an ephemeral port and a temp log file.
//! Nothing here touches port 2942.

use std::fs;
use std::future::Future;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use sc_telemetry_mock::MockServer;
use sc_telemetry_proto::v1;
use serde_json::Value;
use tokio::sync::{mpsc, oneshot, watch};
use versetak::recording::{Record, RecordReader, Recorder};
use versetak::run::{Feed, GameLink, LiveConfig, Passphrase, Recording, run};
use vt_core::Status;
use vt_telemetry::PORT;

/// Invented for these tests; not anyone's real passphrase.
const PASS: &str = "invented-test-words";
const GUARD: Duration = Duration::from_secs(20);
const LOGIN: &str = "<2026-12-21T19:58:05.250Z> [Notice] <CLoginSession> [CompleteAuthentication] {success} Fully authenticated : handle[TESTPILOT] hub[1] in 9.5s [Team_GameServices][Login]";
const SHARD: &str = "<2026-12-21T19:58:30.500Z> [Notice] <Update Shard Id> New Shard Id: pub_test_1. Old Shard Id [x]";
const NOISE: &str = "<2026-12-21T19:58:40.000Z> [Notice] <Something Else> not recorded";
const INCAPACITATED: &str = r#"<2026-12-21T19:58:39.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Incapacitated : " [46] to queue. New queue size: 1"#;
const ACCEPTED: &str = r#"<2026-12-21T19:58:36.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Contract Accepted:  Test Haul <EM4>[100 Rep]</EM4>: " [44] to queue. New queue size: 1, MissionId: [00000000-0000-4000-8000-000000000001], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#;
const ABANDONED: &str = "<2026-12-21T19:58:38.250Z> [Notice] <EndMission> Ending mission for player. MissionId[00000000-0000-4000-8000-000000000001] Player[TESTPILOT] PlayerId[200000000001] CompletionType[Abandon] Reason[Player left] [Team_MissionFeatures][Missions]";
/// `ABANDONED`'s timestamp in Unix ms.
const ABANDONED_T: u64 = 1_797_883_118_250;
/// `SHARD`'s and `NOISE`'s timestamps in Unix ms.
const SHARD_T: u64 = 1_797_883_110_500;
const NOISE_T: u64 = 1_797_883_120_000;

struct TempDir(PathBuf);

impl TempDir {
    fn new(name: &str) -> Self {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("versetak-run-{name}-{}-{n}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("temp dir");
        TempDir(dir)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Hands each complete line written to it to a channel.
struct LineSink {
    tx: mpsc::UnboundedSender<String>,
    buf: Vec<u8>,
}

impl Write for LineSink {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.buf.extend_from_slice(bytes);
        while let Some(i) = self.buf.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = self.buf.drain(..=i).collect();
            let line = String::from_utf8(line).expect("utf-8 status line");
            let _ = self.tx.send(line.trim_end().to_owned());
        }
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn sink() -> (LineSink, mpsc::UnboundedReceiver<String>) {
    let (tx, rx) = mpsc::unbounded_channel();
    (
        LineSink {
            tx,
            buf: Vec::new(),
        },
        rx,
    )
}

/// A stdout that has gone away: every write fails.
struct Broken;

impl Write for Broken {
    fn write(&mut self, _: &[u8]) -> io::Result<usize> {
        Err(io::ErrorKind::BrokenPipe.into())
    }

    fn flush(&mut self) -> io::Result<()> {
        Err(io::ErrorKind::BrokenPipe.into())
    }
}

async fn guarded<T>(what: &str, fut: impl Future<Output = T>) -> T {
    tokio::time::timeout(GUARD, fut)
        .await
        .unwrap_or_else(|_| panic!("{what} did not happen within {GUARD:?}"))
}

/// Reads status lines until one matches.
async fn wait_for(
    lines: &mut mpsc::UnboundedReceiver<String>,
    what: &str,
    matches: impl Fn(&Value) -> bool,
) -> Value {
    guarded(what, async {
        loop {
            let line = lines.recv().await.expect("the loop is still running");
            let status: Value = serde_json::from_str(&line).expect("each line is Status JSON");
            if matches(&status) {
                return status;
            }
        }
    })
    .await
}

/// Waits until the recording on disk holds a telemetry record (the loop flushes every second).
async fn wait_for_telemetry_record(path: &Path) {
    guarded("a telemetry record on disk", async {
        loop {
            if fs::read_to_string(path).is_ok_and(|text| text.contains(r#""k":"tel""#)) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await;
}

fn frame(health: f32) -> v1::TelemetryStreamResponse {
    v1::TelemetryStreamResponse {
        game: Some(v1::GameFrame {
            state: v1::GameState::InGame as i32,
            ..Default::default()
        }),
        actor: Some(v1::ActorFrame {
            vitals: Some(v1::ActorVitals {
                health: Some(v1::Gauge {
                    current: health,
                    max: 100.0,
                }),
                heart_rate: 61.5,
                ..Default::default()
            }),
            state: Some(v1::ActorState {
                player_name: "TESTPILOT".into(),
                ..Default::default()
            }),
            ..Default::default()
        }),
        ..Default::default()
    }
}

/// A few frames at 80 % health, then the stream ends.
async fn mock() -> MockServer {
    let mock = MockServer::builder()
        .frames(vec![frame(80.0); 5])
        .interval(Duration::from_millis(20))
        .end_stream()
        .passphrase(PASS)
        .start()
        .await;
    assert_ne!(mock.addr().port(), PORT);
    mock
}

fn live(log: PathBuf, mock: &MockServer) -> LiveConfig {
    at_port(&log, mock.addr().port())
}

/// Reads this log, which has to be named `Game.log`.
fn at_port(log: &Path, port: u16) -> LiveConfig {
    let folder = log.parent().expect("a folder").to_path_buf();
    LiveConfig::pinned(folder, port, Passphrase::Given(PASS.to_owned()))
}

fn recording(path: &Path, all_log_lines: bool) -> (mpsc::UnboundedSender<String>, Recording) {
    let (marks_tx, marks) = mpsc::unbounded_channel();
    let recording = Recording {
        recorder: Recorder::create(path).expect("create"),
        marks,
        all_log_lines,
        required: true,
    };
    (marks_tx, recording)
}

fn read_records(path: &Path) -> Vec<Record> {
    let mut reader = RecordReader::open(path).expect("open");
    let records = reader
        .by_ref()
        .collect::<Result<_, _>>()
        .expect("the recording parses");
    assert!(!reader.truncated(), "the recording was flushed and closed");
    records
}

fn kind(record: &Record) -> &'static str {
    match record {
        Record::Telemetry { .. } => "tel",
        Record::Log { .. } => "log",
        Record::Mark { .. } => "mark",
        Record::Start { .. } => "start",
        Record::Lost { .. } => "lost",
        Record::Reset { .. } => "reset",
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn run_loop_reports_status_then_loss_then_log_reset() {
    let dir = TempDir::new("loss-reset");
    let log = dir.0.join("Game.log");
    fs::write(&log, format!("{LOGIN}\n{SHARD}\n{NOISE}\n")).expect("log");
    let mock = mock().await;

    let (out, mut lines) = sink();
    let (stop, stopped) = oneshot::channel::<()>();
    let task = tokio::spawn(run(
        live(log.clone(), &mock),
        Some(out),
        None,
        None,
        async {
            let _ = stopped.await;
        },
    ));

    let status = wait_for(&mut lines, "a status with health and shard", |s| {
        s["health_pct"] == 80 && s["shard"] == "pub_test_1"
    })
    .await;
    assert_eq!(status["handle"], "TESTPILOT");
    assert_eq!(status["heart_rate_bpm"], 62);
    assert_eq!(status["in_game"], true);

    guarded("mock shutdown", mock.shutdown()).await;
    let lost = wait_for(&mut lines, "telemetry loss", |s| s["in_game"] == false).await;
    assert_eq!(lost["health_pct"], Value::Null);
    assert_eq!(lost["heart_rate_bpm"], Value::Null);
    assert_eq!(
        lost["shard"], "pub_test_1",
        "losing telemetry keeps the shard"
    );

    // The game restarted: a new, shorter log.
    fs::write(&log, "x\n").expect("replace log");
    let reset = wait_for(&mut lines, "shard cleared by the log reset", |s| {
        s["shard"].is_null()
    })
    .await;
    assert_eq!(reset["in_game"], false);
    assert_eq!(reset["state"], "unknown", "a restarted game starts unknown");

    stop.send(()).expect("loop still running");
    guarded("loop stop", task)
        .await
        .expect("loop task")
        .expect("loop ends cleanly");
}

#[tokio::test(flavor = "multi_thread")]
async fn record_writes_responses_log_lines_and_marks_never_the_passphrase() {
    let dir = TempDir::new("record");
    let log = dir.0.join("Game.log");
    fs::write(&log, format!("{LOGIN}\n{SHARD}\n{NOISE}\n")).expect("log");
    let out_path = dir.0.join("session.jsonl");
    let mock = mock().await;

    let (marks_tx, recording) = recording(&out_path, false);
    marks_tx.send("downed now".to_owned()).expect("mark");

    let (out, mut lines) = sink();
    let (stop, stopped) = oneshot::channel::<()>();
    let task = tokio::spawn(run(
        live(log, &mock),
        Some(out),
        Some(recording),
        None,
        async {
            let _ = stopped.await;
        },
    ));
    wait_for(&mut lines, "a status with health", |s| {
        s["health_pct"] == 80
    })
    .await;
    // The mock ends the stream after its frames, as when the game exits mid-stream.
    wait_for(&mut lines, "telemetry loss", |s| s["in_game"] == false).await;
    stop.send(()).expect("loop still running");
    guarded("loop stop", task)
        .await
        .expect("loop task")
        .expect("loop ends cleanly");

    let text = fs::read_to_string(&out_path).expect("recording");
    assert!(
        !text.contains(PASS),
        "the passphrase never reaches the recording"
    );

    let records = read_records(&out_path);
    assert!(
        records
            .iter()
            .any(|r| matches!(r, Record::Telemetry { response, .. } if **response == frame(80.0)))
    );
    let logs: Vec<&str> = records
        .iter()
        .filter_map(|r| match r {
            Record::Log { line, .. } => Some(line.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(logs, vec![LOGIN, SHARD], "only marked lines are recorded");
    assert!(
        records
            .iter()
            .any(|r| matches!(r, Record::Mark { text, .. } if text == "downed now"))
    );

    // One `start`, after the backlog's lines and before the first live record.
    let kinds: Vec<&str> = records.iter().map(kind).collect();
    assert_eq!(kinds.iter().filter(|k| **k == "start").count(), 1);
    let start = kinds.iter().position(|k| *k == "start").expect("start");
    assert_eq!(kinds[..start], ["log", "log"], "{kinds:?}");
    assert!(
        matches!(&records[start], Record::Start { agent, .. } if agent == env!("CARGO_PKG_VERSION"))
    );
    // A loss after responses is recorded as the connection ending.
    let why = records
        .iter()
        .find_map(|r| match r {
            Record::Lost { why, .. } => Some(why.as_str()),
            _ => None,
        })
        .expect("a lost record");
    assert_eq!(why, "ended");
    // A log line keeps its own time.
    assert!(matches!(&records[1], Record::Log { t, .. } if *t == SHARD_T));
}

#[tokio::test(flavor = "multi_thread")]
async fn all_log_lines_records_every_new_line_but_only_markers_from_the_backlog() {
    let dir = TempDir::new("all-lines");
    let log = dir.0.join("Game.log");
    // Backlog: one marker line and two that match no marker.
    fs::write(&log, format!("{LOGIN}\n{NOISE}\nold unstamped\n")).expect("log");
    let out_path = dir.0.join("session.jsonl");
    let (_marks_tx, recording) = recording(&out_path, true);
    // Nothing listens on this port: telemetry is simply lost; the log is what matters here.
    let cfg = at_port(&log, free_port());

    let (out, mut lines) = sink();
    let (stop, stopped) = oneshot::channel::<()>();
    let task = tokio::spawn(run(cfg, Some(out), Some(recording), None, async {
        let _ = stopped.await;
    }));
    // The recovered status is printed after the `start` record: the drain is done.
    wait_for(&mut lines, "the recovered status", |_| true).await;

    let new_noise = NOISE.replace("not recorded", "new noise");
    let before = now_ms();
    let mut file = fs::OpenOptions::new()
        .append(true)
        .open(&log)
        .expect("append");
    writeln!(file, "{new_noise}\nnew unstamped").expect("live lines");
    drop(file);
    guarded("the new lines on disk", async {
        loop {
            if fs::read_to_string(&out_path).is_ok_and(|text| text.contains("new unstamped")) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await;
    stop.send(()).expect("loop still running");
    guarded("loop stop", task)
        .await
        .expect("loop task")
        .expect("loop ends cleanly");
    let after = now_ms();

    let records = read_records(&out_path);
    let start = records
        .iter()
        .position(|r| matches!(r, Record::Start { .. }))
        .expect("start");
    let logs = |records: &[Record]| -> Vec<(u64, String)> {
        records
            .iter()
            .filter_map(|r| match r {
                Record::Log { t, line } => Some((*t, line.clone())),
                _ => None,
            })
            .collect()
    };
    let backlog = logs(&records[..start]);
    assert_eq!(
        backlog,
        vec![(1_797_883_085_250, LOGIN.to_owned())],
        "the backlog is recorded by marker only"
    );
    let live = logs(&records[start..]);
    assert_eq!(live.len(), 2, "{live:?}");
    assert_eq!(live[0], (NOISE_T, new_noise), "its own time, not the clock");
    assert_eq!(live[1].1, "new unstamped");
    assert!(
        (before..=after).contains(&live[1].0),
        "an unstamped line gets the clock's time"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_contract_quit_before_the_start_is_known_until_the_log_starts_over() {
    let dir = TempDir::new("quit");
    let log = dir.0.join("Game.log");
    fs::write(&log, format!("{LOGIN}\n{ACCEPTED}\n{ABANDONED}\n")).expect("log");
    let mock = mock().await;

    let (out, mut lines) = sink();
    let (stop, stopped) = oneshot::channel::<()>();
    let task = tokio::spawn(run(
        live(log.clone(), &mock),
        Some(out),
        None,
        None,
        async {
            let _ = stopped.await;
        },
    ));
    let recovered = wait_for(&mut lines, "the recovered status", |_| true).await;
    assert_eq!(
        recovered["ended_contract"],
        serde_json::json!({"title": "Test Haul [100 Rep]", "how": "quit", "at_ms": ABANDONED_T})
    );

    // Shorter than before, as a restarted game leaves it.
    fs::write(&log, format!("{SHARD}\n")).expect("new log");
    let status = wait_for(&mut lines, "the new log's shard", |s| {
        s["shard"] == "pub_test_1"
    })
    .await;
    assert_eq!(status["ended_contract"], Value::Null);

    stop.send(()).expect("loop still running");
    guarded("loop stop", task)
        .await
        .expect("loop task")
        .expect("loop ends cleanly");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_backlog_sets_who_and_where_but_not_an_old_incapacitated_notice() {
    old_notice_is_not_applied("backlog", 0).await;
}

/// More than one read brings nothing but zeros, as a power failure leaves them.
#[tokio::test(flavor = "multi_thread")]
async fn a_damaged_log_does_not_bring_old_events_back() {
    old_notice_is_not_applied("damaged", 2 * vt_gamelog::MAX_POLL_BYTES + 5).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_log_that_can_be_read_only_later_does_not_bring_old_events_back() {
    let dir = TempDir::new("locked");
    let log = dir.0.join("Game.log");
    fs::write(&log, format!("{LOGIN}\n{INCAPACITATED}\n{SHARD}\n")).expect("log");
    let held = fs::File::open(&log).expect("the log");
    held.lock().expect("the lock");
    let mock = mock().await;
    let (out, mut lines) = sink();
    let task = tokio::spawn(run(
        live(log.clone(), &mock),
        Some(out),
        None,
        None,
        std::future::pending(),
    ));
    let first = wait_for(&mut lines, "a first status", |_| true).await;
    assert_ne!(first["handle"], "TESTPILOT", "nothing could be read");
    held.unlock().expect("unlock");
    drop(held);
    wait_for(&mut lines, "the shard", |s| {
        assert_ne!(s["state"], "down", "the notice is old");
        s["shard"] == "pub_test_1"
    })
    .await;
    task.abort();
}

async fn old_notice_is_not_applied(name: &str, zeros: usize) {
    let dir = TempDir::new(name);
    let log = dir.0.join("Game.log");
    let zeros = "\0".repeat(zeros);
    let text = format!("{LOGIN}\n{zeros}\n{INCAPACITATED}\n{SHARD}\n");
    fs::write(&log, text).expect("log");
    let mock = mock().await;

    let (out, mut lines) = sink();
    let (stop, stopped) = oneshot::channel::<()>();
    let task = tokio::spawn(run(
        live(log.clone(), &mock),
        Some(out),
        None,
        None,
        async {
            let _ = stopped.await;
        },
    ));
    let recovered = wait_for(&mut lines, "the recovered status", |_| true).await;
    assert_eq!(recovered["handle"], "TESTPILOT");
    assert_eq!(recovered["shard"], "pub_test_1");
    assert_eq!(
        recovered["state"], "unknown",
        "the old notice is not applied"
    );

    let status = wait_for(&mut lines, "a status with health", |s| {
        s["health_pct"] == 80
    })
    .await;
    assert_eq!(status["state"], "up", "a healthy player is up, not down");

    // The same notice arriving live is applied.
    let mut file = fs::OpenOptions::new()
        .append(true)
        .open(&log)
        .expect("append");
    writeln!(file, "{INCAPACITATED}").expect("live line");
    drop(file);
    wait_for(&mut lines, "down from a live notice", |s| {
        s["state"] == "down"
    })
    .await;

    stop.send(()).expect("loop still running");
    guarded("loop stop", task)
        .await
        .expect("loop task")
        .expect("loop ends cleanly");
}

#[tokio::test(flavor = "multi_thread")]
async fn record_keeps_recording_when_stdout_fails() {
    let dir = TempDir::new("broken-record");
    let log = dir.0.join("Game.log");
    fs::write(&log, format!("{LOGIN}\n")).expect("log");
    let out_path = dir.0.join("session.jsonl");
    let mock = mock().await;
    let (_marks_tx, recording) = recording(&out_path, false);

    let (stop, stopped) = oneshot::channel::<()>();
    let task = tokio::spawn(run(
        live(log, &mock),
        Some(Broken),
        Some(recording),
        None,
        async {
            let _ = stopped.await;
        },
    ));
    // The first status line already fails; telemetry still reaches the file afterwards.
    wait_for_telemetry_record(&out_path).await;
    stop.send(()).expect("loop still running");
    guarded("loop stop", task)
        .await
        .expect("loop task")
        .expect("a failed stdout does not end a recording");
}

#[tokio::test(flavor = "multi_thread")]
async fn record_without_printing_records() {
    let dir = TempDir::new("no-print");
    let log = dir.0.join("Game.log");
    fs::write(&log, format!("{LOGIN}\n")).expect("log");
    let out_path = dir.0.join("session.jsonl");
    let mock = mock().await;
    let (_marks_tx, recording) = recording(&out_path, false);

    let (stop, stopped) = oneshot::channel::<()>();
    let task = tokio::spawn(run(
        live(log, &mock),
        None::<LineSink>,
        Some(recording),
        None,
        async {
            let _ = stopped.await;
        },
    ));
    wait_for_telemetry_record(&out_path).await;
    stop.send(()).expect("loop still running");
    guarded("loop stop", task)
        .await
        .expect("loop task")
        .expect("loop ends cleanly");
}

#[tokio::test(flavor = "multi_thread")]
async fn watch_ends_when_stdout_fails() {
    let dir = TempDir::new("broken-watch");
    let log = dir.0.join("Game.log");
    fs::write(&log, format!("{LOGIN}\n")).expect("log");
    let cfg = at_port(&log, free_port());
    let result = guarded(
        "watch to end on a failed stdout",
        run(cfg, Some(Broken), None, None, std::future::pending()),
    )
    .await;
    assert_eq!(
        result
            .expect_err("watch has nothing to do without stdout")
            .kind(),
        io::ErrorKind::BrokenPipe
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn stop_during_the_startup_drain_ends_cleanly_with_a_whole_recording() {
    let dir = TempDir::new("drain-stop");
    let log = dir.0.join("Game.log");
    fs::write(&log, format!("{LOGIN}\n{SHARD}\n{NOISE}\n")).expect("log");
    let out_path = dir.0.join("session.jsonl");
    let (_marks_tx, recording) = recording(&out_path, false);
    // Nothing listens here; the loop must not get as far as telemetry anyway.
    let cfg = at_port(&log, free_port());

    let (out, mut lines) = sink();
    guarded(
        "run with an already-resolved stop",
        run(cfg, Some(out), Some(recording), None, async {}),
    )
    .await
    .expect("a stop during the drain is a clean end");
    assert!(
        lines.try_recv().is_err(),
        "stopped during the drain: no status line is printed"
    );

    let records = read_records(&out_path);
    let logs: Vec<&str> = records
        .iter()
        .filter_map(|r| match r {
            Record::Log { line, .. } => Some(line.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(logs, vec![LOGIN, SHARD], "the drained batch was recorded");
    assert!(
        !records.iter().any(|r| matches!(r, Record::Start { .. })),
        "stopped before the drain finished: no start record"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_status_channel_gets_the_recovered_status_and_every_change_without_printing() {
    let dir = TempDir::new("channel");
    let log = dir.0.join("Game.log");
    fs::write(&log, format!("{LOGIN}\n{SHARD}\n")).expect("log");
    let mock = mock().await;

    let (status_tx, mut status) = watch::channel(Status::default());
    let (game_tx, mut game) = watch::channel(GameLink::Waiting);
    let (stop, stopped) = oneshot::channel::<()>();
    let task = tokio::spawn(run(
        live(log.clone(), &mock),
        None::<LineSink>,
        None,
        Some(Feed {
            status: status_tx,
            game: game_tx,
            reading: watch::Sender::default(),
            recording: watch::Sender::default(),
        }),
        async {
            let _ = stopped.await;
        },
    ));
    let recovered = guarded("the recovered status", async {
        status.changed().await.expect("the loop is still running");
        status.borrow_and_update().clone()
    })
    .await;
    assert_eq!(recovered.handle.as_deref(), Some("TESTPILOT"));
    assert_eq!(recovered.shard.as_deref(), Some("pub_test_1"));

    let mut until = async |what: &str, matches: fn(&Status) -> bool| {
        guarded(what, status.wait_for(matches))
            .await
            .expect("the loop is still running");
    };
    until("health", |s| s.health_pct == Some(80)).await;
    until("telemetry loss", |s| !s.in_game).await;
    // The mock's five frames come and go, and then every new connection gets five more.
    guarded("live", game.wait_for(|g| *g == GameLink::Live))
        .await
        .expect("the loop is still running");
    guarded("waiting", game.wait_for(|g| *g == GameLink::Waiting))
        .await
        .expect("the loop is still running");
    let mut file = fs::OpenOptions::new()
        .append(true)
        .open(&log)
        .expect("append");
    writeln!(file, "{}", SHARD.replace("pub_test_1", "pub_test_2")).expect("live line");
    drop(file);
    until("the new shard", |s| {
        s.shard.as_deref() == Some("pub_test_2")
    })
    .await;

    stop.send(()).expect("loop still running");
    guarded("loop stop", task)
        .await
        .expect("loop task")
        .expect("loop ends cleanly");
}

/// Reads status lines until one matches, keeping every line read in `kept`.
async fn wait_keeping(
    lines: &mut mpsc::UnboundedReceiver<String>,
    kept: &mut Vec<Value>,
    what: &str,
    matches: impl Fn(&Value) -> bool,
) {
    guarded(what, async {
        loop {
            let line = lines.recv().await.expect("the loop is still running");
            let status: Value = serde_json::from_str(&line).expect("each line is Status JSON");
            let done = matches(&status);
            kept.push(status);
            if done {
                return;
            }
        }
    })
    .await;
}

/// The seam between `record` and `replay`: what `replay` prints from a recording is what the
/// live loop printed while making it, across a telemetry loss and a log reset.
#[tokio::test(flavor = "multi_thread")]
async fn replay_of_a_recording_prints_what_the_live_loop_printed() {
    let dir = TempDir::new("seam");
    let log = dir.0.join("Game.log");
    fs::write(
        &log,
        format!("{LOGIN}\n{SHARD}\n{INCAPACITATED}\n{NOISE}\n"),
    )
    .expect("log");
    let out_path = dir.0.join("session.jsonl");
    let mock = mock().await;
    let (marks_tx, recording) = recording(&out_path, false);

    let (out, mut lines) = sink();
    let (stop, stopped) = oneshot::channel::<()>();
    let task = tokio::spawn(run(
        live(log.clone(), &mock),
        Some(out),
        Some(recording),
        None,
        async {
            let _ = stopped.await;
        },
    ));
    let mut printed = Vec::new();
    wait_keeping(&mut lines, &mut printed, "health", |s| {
        s["health_pct"] == 80
    })
    .await;
    marks_tx.send("mid-session".to_owned()).expect("mark");
    // The stream ends after the mock's frames: a loss.
    wait_keeping(&mut lines, &mut printed, "loss", |s| s["in_game"] == false).await;
    guarded("mock shutdown", mock.shutdown()).await;
    // The game restarted: a new, shorter log, then a line in it.
    fs::write(&log, "x\n").expect("replace log");
    wait_keeping(&mut lines, &mut printed, "reset", |s| s["shard"].is_null()).await;
    let new_shard = SHARD.replace("pub_test_1", "pub_test_2");
    let mut file = fs::OpenOptions::new()
        .append(true)
        .open(&log)
        .expect("append");
    writeln!(file, "{new_shard}").expect("live line");
    drop(file);
    wait_keeping(&mut lines, &mut printed, "new shard", |s| {
        s["shard"] == "pub_test_2"
    })
    .await;
    stop.send(()).expect("loop still running");
    guarded("loop stop", task)
        .await
        .expect("loop task")
        .expect("loop ends cleanly");
    while let Ok(line) = lines.try_recv() {
        printed.push(serde_json::from_str(&line).expect("Status JSON"));
    }

    let records = read_records(&out_path);
    for kind_seen in ["start", "lost", "reset", "mark"] {
        assert!(
            records.iter().any(|r| kind(r) == kind_seen),
            "the recording has a {kind_seen} record"
        );
    }

    let output = std::process::Command::new(env!("CARGO_BIN_EXE_versetak-cli"))
        .arg("replay")
        .arg(&out_path)
        .output()
        .expect("run versetak replay");
    assert!(output.status.success(), "{output:?}");
    let stdout = String::from_utf8(output.stdout).expect("utf-8");
    // `<t> <mm:ss> <json>`; backlog lines (`--:--`) were never printed live.
    let replayed: Vec<Value> = stdout
        .lines()
        .filter_map(|line| {
            let (_, rest) = line.split_once(' ')?;
            let (offset, json) = rest.split_once(' ')?;
            (offset != "--:--" && json.starts_with('{'))
                .then(|| serde_json::from_str(json).expect("Status JSON"))
        })
        .collect();
    assert_eq!(replayed, printed, "replay:\n{stdout}");
}

fn now_ms() -> u64 {
    u64::try_from(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock")
            .as_millis(),
    )
    .expect("ms")
}

/// A port nothing listens on.
fn free_port() -> u16 {
    loop {
        let port = std::net::TcpListener::bind(("127.0.0.1", 0))
            .expect("bind")
            .local_addr()
            .expect("addr")
            .port();
        if port != PORT {
            return port;
        }
    }
}
