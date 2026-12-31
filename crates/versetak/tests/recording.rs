//! The recording file: writer, reader, and what gets recorded.

use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use prost::Message as _;
use sc_telemetry_proto::v1;
use versetak::recording::{
    RECORDED_LOG_MARKERS, Record, RecordCounts, RecordError, RecordReader, Recorder,
    is_recorded_log_line,
};
use versetak::replay::{format_record, format_replay_line, replay};

/// A fresh, empty directory under the system temp folder, removed on drop.
struct TempDir(PathBuf);

impl TempDir {
    fn new(name: &str) -> Self {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "versetak-recording-{name}-{}-{n}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("temp dir");
        TempDir(dir)
    }

    fn file(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

const SHARD: &str = "<2026-12-21T19:58:30.500Z> [Notice] <Update Shard Id> New Shard Id: pub_test_1. Old Shard Id [x]";

fn response() -> v1::TelemetryStreamResponse {
    v1::TelemetryStreamResponse {
        actor: Some(v1::ActorFrame {
            vitals: Some(v1::ActorVitals {
                health: Some(v1::Gauge {
                    current: 42.0,
                    max: 100.0,
                }),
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

fn read_all(path: &std::path::Path) -> (Vec<Record>, bool) {
    let mut reader = RecordReader::open(path).expect("open recording");
    let records = reader
        .by_ref()
        .collect::<Result<Vec<_>, RecordError>>()
        .expect("valid records");
    (records, reader.truncated())
}

#[test]
fn round_trips_all_six_record_kinds() {
    let dir = TempDir::new("round-trip");
    let path = dir.file("session.jsonl");
    let mut rec = Recorder::create(&path).expect("create");
    rec.telemetry(1_000, &response()).expect("tel");
    rec.log(1_001, SHARD).expect("log");
    rec.mark(1_002, "downed now \"quoted\"").expect("mark");
    rec.start(1_003, "0.1.0").expect("start");
    rec.lost(1_004, "not_running").expect("lost");
    rec.reset(1_005).expect("reset");
    rec.finish().expect("finish");

    let (records, truncated) = read_all(&path);
    assert!(!truncated);
    assert_eq!(
        records,
        vec![
            Record::Telemetry {
                t: 1_000,
                response: Box::new(response()),
            },
            Record::Log {
                t: 1_001,
                line: SHARD.into(),
            },
            Record::Mark {
                t: 1_002,
                text: "downed now \"quoted\"".into(),
            },
            Record::Start {
                t: 1_003,
                agent: "0.1.0".into(),
            },
            Record::Lost {
                t: 1_004,
                why: "not_running".into(),
            },
            Record::Reset { t: 1_005 },
        ]
    );

    // The documented line shapes, field order included.
    let text = fs::read_to_string(&path).expect("read");
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines.len(), 6);
    assert!(
        lines[0].starts_with(r#"{"t":1000,"k":"tel","b64":""#),
        "{}",
        lines[0]
    );
    assert!(
        lines[1].starts_with(r#"{"t":1001,"k":"log","line":""#),
        "{}",
        lines[1]
    );
    assert_eq!(
        lines[2],
        r#"{"t":1002,"k":"mark","text":"downed now \"quoted\""}"#
    );
    assert_eq!(lines[3], r#"{"t":1003,"k":"start","agent":"0.1.0"}"#);
    assert_eq!(lines[4], r#"{"t":1004,"k":"lost","why":"not_running"}"#);
    assert_eq!(lines[5], r#"{"t":1005,"k":"reset"}"#);
    assert!(text.ends_with('\n'));
}

#[test]
fn truncated_last_line_is_skipped_not_fatal() {
    let dir = TempDir::new("truncated");
    let path = dir.file("session.jsonl");
    let mut rec = Recorder::create(&path).expect("create");
    rec.mark(1, "one").expect("mark");
    rec.log(2, SHARD).expect("log");
    rec.finish().expect("finish");
    let mut file = OpenOptions::new().append(true).open(&path).expect("append");
    file.write_all(br#"{"t":3,"k":"mark","te"#)
        .expect("partial");
    drop(file);

    let (records, truncated) = read_all(&path);
    assert_eq!(records.len(), 2);
    assert!(truncated, "the cut-short line is reported as skipped");
}

#[test]
fn invalid_complete_line_is_an_error_with_its_number() {
    let dir = TempDir::new("invalid");
    let path = dir.file("session.jsonl");
    fs::write(
        &path,
        "{\"t\":1,\"k\":\"mark\",\"text\":\"one\"}\n{\"t\":2,\"k\":\"nope\"}\n{\"t\":3,\"k\":\"mark\",\"text\":\"three\"}\n",
    )
    .expect("write");
    let results: Vec<_> = RecordReader::open(&path).expect("open").collect();
    assert!(results[0].is_ok());
    assert!(matches!(
        results[1],
        Err(RecordError::Invalid { line: 2, .. })
    ));
}

#[test]
fn refuses_to_overwrite() {
    let dir = TempDir::new("overwrite");
    let path = dir.file("session.jsonl");
    fs::write(&path, "keep me\n").expect("write");
    let error = Recorder::create(&path).err().expect("refused");
    assert_eq!(error.kind(), ErrorKind::AlreadyExists);
    assert_eq!(fs::read_to_string(&path).expect("read"), "keep me\n");
}

#[test]
fn recorded_log_lines_are_exactly_the_listed_markers() {
    for marker in RECORDED_LOG_MARKERS {
        assert!(is_recorded_log_line(&format!(
            "<2026-12-21T19:58:30.500Z> [Notice] {marker} x"
        )));
    }
    assert!(!is_recorded_log_line(
        "<2026-12-21T20:30:30.103Z> [Notice] <UpdateNotificationItem> Notification \"x\""
    ));
    assert!(!is_recorded_log_line(""));
}

#[test]
fn a_kind_with_a_foreign_field_is_invalid() {
    let dir = TempDir::new("foreign");
    let path = dir.file("session.jsonl");
    fs::write(&path, "{\"t\":1,\"k\":\"reset\",\"why\":\"x\"}\n").expect("write");
    let results: Vec<_> = RecordReader::open(&path).expect("open").collect();
    assert!(matches!(
        results[0],
        Err(RecordError::Invalid { line: 1, .. })
    ));
}

#[test]
fn create_makes_missing_parent_folders() {
    let dir = TempDir::new("parents");
    let path = dir
        .0
        .join("recordings")
        .join("deeper")
        .join("session.jsonl");
    let mut rec = Recorder::create(&path).expect("create with missing parents");
    rec.mark(1, "one").expect("mark");
    rec.finish().expect("finish");
    assert_eq!(read_all(&path).0.len(), 1);
}

#[test]
fn finish_reports_what_was_written() {
    let dir = TempDir::new("summary");
    let path = dir.file("session.jsonl");
    let mut rec = Recorder::create(&path).expect("create");
    rec.log(1, SHARD).expect("log");
    rec.start(2, "0.1.0").expect("start");
    rec.telemetry(3, &response()).expect("tel");
    rec.telemetry(4, &response()).expect("tel");
    rec.lost(5, "ended").expect("lost");
    rec.reset(6).expect("reset");
    rec.mark(7, "downed now").expect("mark");
    let summary = rec.finish().expect("finish");
    assert_eq!(
        summary.counts,
        RecordCounts {
            telemetry: 2,
            log: 1,
            mark: 1,
        }
    );
    assert_eq!(summary.bytes, fs::metadata(&path).expect("meta").len());
    assert_eq!(summary.path, path);
    let text = summary.to_string();
    assert!(
        text.starts_with("recorded 2 telemetry, 1 log and 1 mark records ("),
        "{text}"
    );
    assert!(text.contains(" bytes) to "), "{text}");
}

#[test]
fn the_balance_and_the_crime_stat_are_neither_written_nor_read_back() {
    let dir = TempDir::new("private");
    let path = dir.file("session.jsonl");
    let mut telling = response();
    let state = telling.actor.as_mut().and_then(|a| a.state.as_mut());
    let state = state.expect("a state");
    (state.uec_balance, state.crime_stat) = (987_654_321, 77_031);
    let mut rec = Recorder::create(&path).expect("create");
    rec.telemetry(1_000, &telling).expect("tel");
    rec.finish().expect("finish");
    let expected = Record::Telemetry {
        t: 1_000,
        response: Box::new(response()),
    };
    assert_eq!(read_all(&path).0, std::slice::from_ref(&expected));
    let line = fs::read_to_string(&path).expect("read");

    // The same frame from a program that still wrote them.
    let plain = BASE64.encode(response().encode_to_vec());
    let old = line.replace(&plain, &BASE64.encode(telling.encode_to_vec()));
    assert_ne!(old, line, "the recording holds the frame without them");
    fs::write(&path, old).expect("write");
    assert_eq!(read_all(&path).0, [expected]);
}

#[test]
fn log_lines_about_money_or_crime_are_neither_written_nor_read_back() {
    let dir = TempDir::new("private-lines");
    let path = dir.file("session.jsonl");
    let notice = |text: &str| {
        format!(
            "<2026-12-21T20:30:30.100Z> <SHUDEvent_OnNotification> Added notification \"{text}\""
        )
    };
    let lines = [
        notice("You received 4815 aUEC"),
        notice("4815 AUEC transferred"),
        notice("CrimeStat increased to 4815"),
        notice("crimestat 4815"),
        notice("Your Crime Stat is 4815"),
        notice("CRIME STAT: 4815"),
    ];
    let mut rec = Recorder::create(&path).expect("create");
    rec.log(999, SHARD).expect("log");
    for line in &lines {
        rec.log(1_000, line).expect("log");
    }
    let summary = rec.finish().expect("finish");
    assert_eq!(summary.counts.log, 1, "only what is there is counted");
    let written = fs::read_to_string(&path).expect("read");
    assert!(written.contains("pub_test_1") && !written.contains("4815"));

    // From a program that still wrote them.
    let old = lines.iter().map(|line| {
        let line = serde_json::json!({"t": 1_000, "k": "log", "line": line});
        format!("{line}\n")
    });
    fs::write(&path, written + &old.collect::<String>()).expect("write");
    let mut shown = String::new();
    let records = || RecordReader::open(&path).expect("open");
    for record in records() {
        shown += &format_record(&record.expect("a record"));
    }
    replay(records(), |line| {
        shown += &format_replay_line(&line);
        Ok(())
    })
    .expect("replay");
    assert!(
        shown.contains("pub_test_1") && !shown.contains("4815"),
        "{shown}"
    );
}
