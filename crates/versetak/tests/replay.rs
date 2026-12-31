//! Replaying a recording through the reducer.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use sc_telemetry_proto::v1;
use sc_telemetry_proto::v1::game_event::GameEventType;
use versetak::recording::{RecordReader, Recorder};
use versetak::replay::{ReplayLine, replay};
use vt_core::PlayerState;

struct TempDir(PathBuf);

impl TempDir {
    fn new(name: &str) -> Self {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("versetak-replay-{name}-{}-{n}", std::process::id()));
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

const JOIN: &str = r#"<2026-12-21T20:30:30.100Z> [Notice] <SHUDEvent_OnNotification> Added notification "You have joined channel 'Aegis Sabre Firebird : WINGMATE'."#;
const LEFT: &str = r#"<2026-12-21T20:32:00.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "You have left the channel 'Aegis Sabre Firebird : WINGMATE'."#;
/// `JOIN`'s timestamp in Unix ms.
const T0: u64 = 1_797_885_030_100;
/// `LEFT`'s timestamp in Unix ms.
const T_LEFT: u64 = 1_797_885_120_000;

fn frame(health: f32, events: &[GameEventType]) -> v1::TelemetryStreamResponse {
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
                ..Default::default()
            }),
            state: Some(v1::ActorState {
                player_name: "TESTPILOT".into(),
                ..Default::default()
            }),
            ..Default::default()
        }),
        events: Some(v1::EventsFrame {
            events: events
                .iter()
                .map(|&e| v1::GameEvent { r#type: e as i32 })
                .collect(),
        }),
        ..Default::default()
    }
}

/// Join channel, health 100 -> 40 -> 0, a mark, `Downed`, health 20, leave channel.
fn write_session(path: &Path) {
    let mut rec = Recorder::create(path).expect("create");
    rec.log(T0, JOIN).expect("join");
    rec.telemetry(T0 + 1_000, &frame(100.0, &[])).expect("tel");
    rec.telemetry(T0 + 2_000, &frame(40.0, &[])).expect("tel");
    rec.telemetry(T0 + 3_000, &frame(0.0, &[])).expect("tel");
    rec.mark(T0 + 3_500, "downed now").expect("mark");
    rec.telemetry(T0 + 4_000, &frame(0.0, &[GameEventType::ActorDowned]))
        .expect("tel");
    rec.telemetry(T0 + 5_000, &frame(20.0, &[])).expect("tel");
    rec.log(T_LEFT, LEFT).expect("left");
    rec.finish().expect("finish");
}

#[derive(Debug, PartialEq)]
enum Seen {
    Status {
        offset_ms: Option<u64>,
        channel: bool,
        health: Option<u8>,
        state: PlayerState,
    },
    Mark(Option<u64>, String),
    Lost(Option<u64>, String),
    Reset(Option<u64>),
}

fn seen(path: &Path) -> Vec<Seen> {
    let mut seen = Vec::new();
    replay(RecordReader::open(path).expect("open"), |line| {
        seen.push(match line {
            ReplayLine::Status {
                offset_ms, status, ..
            } => Seen::Status {
                offset_ms,
                channel: status.ship_channel.is_some(),
                health: status.health_pct,
                state: status.state,
            },
            ReplayLine::Mark {
                offset_ms, text, ..
            } => Seen::Mark(offset_ms, text),
            ReplayLine::Lost { offset_ms, why, .. } => Seen::Lost(offset_ms, why),
            ReplayLine::Reset { offset_ms, .. } => Seen::Reset(offset_ms),
        });
        Ok(())
    })
    .expect("replay");
    seen
}

fn status(offset_ms: Option<u64>, channel: bool, health: Option<u8>, state: PlayerState) -> Seen {
    Seen::Status {
        offset_ms,
        channel,
        health,
        state,
    }
}

#[test]
fn replay_produces_the_recorded_status_sequence() {
    let dir = TempDir::new("sequence");
    let path = dir.0.join("session.jsonl");
    write_session(&path);

    // Without a start record, offsets count from the first record.
    assert_eq!(
        seen(&path),
        vec![
            // channel set
            status(Some(0), true, None, PlayerState::Unknown),
            status(Some(1_000), true, Some(100), PlayerState::Up),
            // health_pct 40
            status(Some(2_000), true, Some(40), PlayerState::Up),
            // state Down
            status(Some(3_000), true, Some(0), PlayerState::Down),
            Seen::Mark(Some(3_500), "downed now".into()),
            // `Downed` while already down changes nothing; health 20 is the revive: state Up
            status(Some(5_000), true, Some(20), PlayerState::Up),
            // channel cleared
            status(Some(T_LEFT - T0), false, Some(20), PlayerState::Up),
        ]
    );
}

#[test]
fn replay_command_prints_time_offset_and_status_json() {
    let dir = TempDir::new("command");
    let path = dir.0.join("session.jsonl");
    write_session(&path);

    let output = Command::new(env!("CARGO_BIN_EXE_versetak-cli"))
        .arg("replay")
        .arg(&path)
        .output()
        .expect("run versetak replay");
    assert!(output.status.success(), "{output:?}");
    let stdout = String::from_utf8(output.stdout).expect("utf-8");
    let lines: Vec<&str> = stdout.lines().collect();
    assert_eq!(lines.len(), 7, "{stdout}");

    let (t, rest) = lines[0].split_once(' ').expect("t");
    assert_eq!(t, T0.to_string());
    let (offset, json) = rest.split_once(' ').expect("offset");
    assert_eq!(offset, "00:00");
    let status: serde_json::Value = serde_json::from_str(json).expect("status JSON");
    assert_eq!(status["ship_channel"], "Aegis Sabre Firebird : WINGMATE");

    assert_eq!(lines[4], format!("{} 00:03 mark: downed now", T0 + 3_500));
    assert!(
        lines[6].starts_with(&format!("{T_LEFT} 01:29 {{")),
        "{}",
        lines[6]
    );
}

#[test]
fn dump_command_prints_every_record() {
    let dir = TempDir::new("dump");
    let path = dir.0.join("session.jsonl");
    write_session(&path);

    let output = Command::new(env!("CARGO_BIN_EXE_versetak-cli"))
        .arg("dump")
        .arg(&path)
        .output()
        .expect("run versetak dump");
    assert!(output.status.success(), "{output:?}");
    let stdout = String::from_utf8(output.stdout).expect("utf-8");
    let lines: Vec<&str> = stdout.lines().collect();
    assert_eq!(lines.len(), 8, "{stdout}");
    assert_eq!(lines[0], format!("{T0} log {JOIN}"));
    assert!(lines[1].starts_with(&format!("{} tel TelemetryStreamResponse {{", T0 + 1_000)));
    assert!(lines[1].contains("TESTPILOT"));
    assert_eq!(lines[4], format!("{} mark downed now", T0 + 3_500));
}

/// OSC title set, clear screen, a C1 CSI and DEL.
const HOSTILE: &str = "a\u{1b}]0;x\u{7}b\u{1b}[2Jc\u{9b}d\u{7f}e";

fn run_command(command: &str, path: &Path) -> String {
    let output = Command::new(env!("CARGO_BIN_EXE_versetak-cli"))
        .arg(command)
        .arg(path)
        .output()
        .expect("run versetak");
    assert!(output.status.success(), "{output:?}");
    for byte in [0x1b, 0x07, 0x7f] {
        assert!(
            !output.stdout.contains(&byte),
            "{command}: raw control byte {byte:#04x} reached stdout"
        );
    }
    let stdout = String::from_utf8(output.stdout).expect("utf-8");
    assert!(
        stdout.chars().all(|c| c == '\n' || !c.is_control()),
        "{command}: a raw control character reached stdout: {stdout:?}"
    );
    stdout
}

#[test]
fn dump_and_replay_escape_control_characters_from_the_file() {
    let dir = TempDir::new("hostile");
    let path = dir.0.join("session.jsonl");
    let mut rec = Recorder::create(&path).expect("create");
    rec.log(T0, &format!("{JOIN}{HOSTILE}")).expect("log");
    rec.mark(T0 + 1_000, HOSTILE).expect("mark");
    rec.finish().expect("finish");

    let dump = run_command("dump", &path);
    let replay = run_command("replay", &path);
    let escaped = r"a\u{1b}]0;x\u{7}b\u{1b}[2Jc\u{9b}d\u{7f}e";
    assert!(dump.contains(escaped), "{dump}");
    assert!(replay.contains(&format!("mark: {escaped}")), "{replay}");
}

const INCAPACITATED: &str = r#"<2026-12-21T19:30:00.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Incapacitated : " [46] to queue. New queue size: 1"#;
/// An hour before `T0`: `JOIN` as it stood in the backlog.
const OLD_JOIN: &str = r#"<2026-12-21T19:30:30.100Z> [Notice] <SHUDEvent_OnNotification> Added notification "You have joined channel 'Aegis Sabre Firebird : WINGMATE'."#;
const T_OLD: u64 = T0 - 3_600_000;
/// When the agent finished reading the backlog.
const T_START: u64 = T0 + 10_000;

/// The backlog (an hour-old join and incapacitated notice), `start`, then a live session with
/// a loss and a log reset.
fn write_session_with_start(path: &Path) {
    let mut rec = Recorder::create(path).expect("create");
    rec.log(T_OLD, OLD_JOIN).expect("join");
    rec.log(T_OLD + 1, INCAPACITATED).expect("incapacitated");
    rec.start(T_START, "0.1.0").expect("start");
    rec.telemetry(T_START + 1_000, &frame(80.0, &[]))
        .expect("tel");
    rec.lost(T_START + 2_000, "ended").expect("lost");
    rec.reset(T_START + 3_000).expect("reset");
    rec.mark(T_START + 4_000, "back in").expect("mark");
    rec.finish().expect("finish");
}

#[test]
fn replay_treats_records_before_start_as_the_backlog() {
    let dir = TempDir::new("start");
    let path = dir.0.join("session.jsonl");
    write_session_with_start(&path);

    assert_eq!(
        seen(&path),
        vec![
            // The backlog's join; its old incapacitated notice is not applied.
            status(None, true, None, PlayerState::Unknown),
            // The recovered status at `start`, as the live loop prints it.
            status(Some(0), true, None, PlayerState::Unknown),
            // A healthy player is up.
            status(Some(1_000), true, Some(80), PlayerState::Up),
            Seen::Lost(Some(2_000), "ended".into()),
            status(Some(2_000), true, None, PlayerState::Up),
            Seen::Reset(Some(3_000)),
            // The restarted game: no channel, state unknown.
            status(Some(3_000), false, None, PlayerState::Unknown),
            Seen::Mark(Some(4_000), "back in".into()),
        ]
    );
}

#[test]
fn replay_and_dump_commands_print_the_new_kinds() {
    let dir = TempDir::new("start-command");
    let path = dir.0.join("session.jsonl");
    write_session_with_start(&path);

    let replay = run_command("replay", &path);
    let lines: Vec<&str> = replay.lines().collect();
    assert_eq!(lines.len(), 8, "{replay}");
    assert!(
        lines[0].starts_with(&format!("{T_OLD} --:-- {{")),
        "{}",
        lines[0]
    );
    assert!(
        lines[1].starts_with(&format!("{T_START} 00:00 {{")),
        "{}",
        lines[1]
    );
    assert_eq!(lines[3], format!("{} 00:02 lost: ended", T_START + 2_000));
    assert_eq!(lines[5], format!("{} 00:03 reset", T_START + 3_000));
    assert_eq!(lines[7], format!("{} 00:04 mark: back in", T_START + 4_000));

    let dump = run_command("dump", &path);
    let lines: Vec<&str> = dump.lines().collect();
    assert_eq!(lines.len(), 7, "{dump}");
    assert_eq!(lines[2], format!("{T_START} start 0.1.0"));
    assert_eq!(lines[4], format!("{} lost ended", T_START + 2_000));
    assert_eq!(lines[5], format!("{} reset", T_START + 3_000));
}

#[test]
fn a_channel_name_with_c1_and_del_is_escaped_in_status_lines() {
    let name = "Aegis\u{9b}2J Sabre\u{7f} : WINGMATE";
    let join = format!(
        r#"<2026-12-21T20:30:30.100Z> [Notice] <SHUDEvent_OnNotification> Added notification "You have joined channel '{name}'."#
    );
    assert_eq!(
        vt_gamelog::parse_line(&join).map(|(_, event)| event),
        Some(vt_core::LogEvent::ChannelJoined(name.into())),
        "the hostile name really is a channel join"
    );
    let dir = TempDir::new("c1-channel");
    let path = dir.0.join("session.jsonl");
    let mut rec = Recorder::create(&path).expect("create");
    rec.log(T0, &join).expect("join");
    rec.finish().expect("finish");

    // `run_command` fails on any raw control character in stdout.
    let replay = run_command("replay", &path);
    let (_, json) = replay
        .trim_end()
        .split_once(" 00:00 ")
        .expect("a status line");
    assert!(json.contains(r"Aegis\u009b2J Sabre\u007f"), "{json}");
    let status: serde_json::Value = serde_json::from_str(json).expect("still valid JSON");
    assert_eq!(status["ship_channel"], name);
}
