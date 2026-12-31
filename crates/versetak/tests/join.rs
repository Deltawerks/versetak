//! `join` as a person runs it: the program itself against the hub's stand-in and CIG's mock
//! telemetry server.
// Release builds know no hub but the real one.
#![cfg(debug_assertions)]

mod support;

use std::fs;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, SystemTime};

use support::{CODE, Hub, OP, PASS, Pc, TOKEN, eventually, game, no_game, text};

#[tokio::test(flavor = "multi_thread")]
async fn join_shares_and_leaves_without_showing_a_secret() {
    let (pc, hub, game) = (Pc::new(), Hub::with_op().await, game().await);
    let nonce = "nonce_from-link";
    let args = [
        "join",
        OP,
        "--nonce",
        nonce,
        "--passphrase",
        PASS,
        "--record",
    ];
    let mut agent = pc.run(&args, &hub.uri(), game.addr().port());
    agent.types("downed now");
    hub.member("the game's values", |roster, vitals| {
        vitals["hp"] == 52 && roster["jn"] == nonce
    })
    .await;
    agent.says("mark recorded").await;
    agent.says("sharing; receiving from the game (LIVE)").await;
    agent.stop().await;
    let op = hub.op(CODE).expect("the op stays");
    assert!(op.roster.is_empty() && op.vitals.is_empty(), "left");

    let stderr = agent.stderr();
    for line in [
        format!("Joining op {OP}"),
        format!("Game folder: {} (LIVE)", pc.path("LIVE").display()),
        format!("Board: http://view.test/#r={CODE}&me=uid1\n"),
        "Shared with anyone who has the op's link: callsign, health".to_owned(),
        "Leaving the op…".to_owned(),
        "recorded ".to_owned(),
    ] {
        assert!(stderr.contains(&line), "no {line:?} in {stderr}");
    }
    let recordings = pc.files(r"run\recordings");
    assert_eq!(recordings.len(), 1);
    for shown in [&stderr, &agent.stdout(), &text(&recordings[0])] {
        assert!(!shown.contains(PASS) && !shown.contains(TOKEN), "{shown}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_op_that_is_not_there_ends_with_code_1_and_a_mistyped_code_with_2() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let join = |code| pc.run(&["join", code], &hub.uri(), no_game());
    let mut agent = join("ZZZZ-ZZZZ-ZZZZ");
    assert_eq!(agent.exit_code().await, 1);
    let stderr = agent.stderr();
    assert!(stderr.contains("There is no such op."), "{stderr}");

    hub.end(CODE);
    let mut agent = join("k7qm 2xpa 9rtd");
    assert_eq!(agent.exit_code().await, 1);
    let stderr = agent.stderr();
    assert!(stderr.contains("That op has ended."), "{stderr}");
    assert!(hub.writes().is_empty());

    let mut agent = join("nonsense");
    assert_eq!(agent.exit_code().await, 2);
    assert!(agent.stderr().contains("K7QM-2XPA-9RTD"));
}

#[tokio::test(flavor = "multi_thread")]
async fn no_connection_ends_with_code_1() {
    let pc = Pc::new();
    let nowhere = format!("http://127.0.0.1:{}", no_game());
    let mut agent = pc.run(&["join", OP], &nowhere, no_game());
    assert_eq!(agent.exit_code().await, 1);
    let stderr = agent.stderr();
    assert!(stderr.contains("cannot reach its server"), "{stderr}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_second_stop_signal_does_not_cut_the_leave_short() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let mut agent = pc.run(&["join", OP], &hub.uri(), no_game());
    agent.says("hub: connected").await;
    // Slow enough that the second signal arrives during the leave.
    hub.data().delay = Duration::from_millis(500);
    agent.press_ctrl_break();
    eventually("the leave", async || {
        hub.op(CODE)?.roster.is_empty().then_some(())
    })
    .await;
    agent.stop().await;
    let stderr = agent.stderr();
    assert_eq!(stderr.matches("Leaving the op…").count(), 1, "{stderr}");
}

#[tokio::test(flavor = "multi_thread")]
async fn output_that_nobody_reads_any_more_does_not_end_the_session() {
    let (pc, hub, game) = (Pc::new(), Hub::with_op().await, game().await);
    let args = ["join", OP, "--passphrase", PASS];
    let mut agent = pc.run_unheard(&args, &hub.uri(), game.addr().port());
    hub.member("the game's values", |_, vitals| vitals["hp"] == 52)
        .await;
    // More to say: the connection comes and goes.
    hub.data().failing = true;
    pc.change_shard("pub_test_2");
    eventually("a failed write", async || {
        let last = hub.data().seen.last()?.status;
        (last == 503).then_some(())
    })
    .await;
    hub.data().failing = false;
    hub.member("the new shard", |roster, _| roster["shard"] == "pub_test_2")
        .await;
    agent.stop().await;
    assert!(hub.op(CODE).expect("the op stays").roster.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_leave_that_is_never_confirmed_is_said_and_one_that_works_later_is_a_leave() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    for (failures, confirmed) in [(2, true), (99, false)] {
        let mut agent = pc.run(&["join", OP], &hub.uri(), no_game());
        hub.member("a record", |_, _| true).await;
        hub.data().failing_leaves = failures;
        agent.stop().await;
        let stderr = agent.stderr();
        assert_eq!(!stderr.contains("did not confirm"), confirmed, "{stderr}");
        let left = hub.op(CODE).expect("the op stays").roster.is_empty();
        assert_eq!(left, confirmed);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_identity_is_made_on_the_first_run_and_used_on_the_next() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    assert!(pc.files("local").is_empty());
    for refreshed in [0, 1] {
        let mut agent = pc.run(&["join", OP], &hub.uri(), no_game());
        agent.says("hub: connected").await;
        agent.stop().await;
        assert!(pc.path(r"local\VerseTAK\identity.json").is_file());
        assert_eq!(hub.data().accounts, 1);
        assert_eq!(hub.data().refreshes, refreshed);
        assert!(!agent.stderr().contains("cannot "), "{}", agent.stderr());
    }
    assert!(pc.files("run").is_empty(), "no recording unless asked");
}

/// A PC whose chosen root has an old `LIVE` and a `HOTFIX` that is running, whatever this PC has in
/// the stock place: its log is dated a little ahead, which a corrected clock explains.
fn two_installs() -> Pc {
    let pc = Pc::new();
    pc.set_passphrase("LIVE", "words-of-another-install");
    pc.age_log("LIVE", 5);
    pc.add_channel("HOTFIX", "pub_test_hotfix", PASS);
    let log = fs::OpenOptions::new()
        .append(true)
        .open(pc.path(r"HOTFIX\Game.log"));
    let time = SystemTime::now() + Duration::from_secs(200);
    let times = fs::FileTimes::new().set_modified(time);
    log.expect("log").set_times(times).expect("times");
    let folder = pc.path(r"local\VerseTAK");
    fs::create_dir_all(&folder).expect("folder");
    let root = pc
        .path("LIVE")
        .parent()
        .expect("root")
        .display()
        .to_string();
    fs::write(folder.join("game-folder.txt"), root).expect("the choice");
    pc
}

#[tokio::test(flavor = "multi_thread")]
async fn watch_and_record_read_the_install_that_is_running() {
    let (pc, game) = (two_installs(), game().await);
    let port = game.addr().port();
    let nobody = format!("http://127.0.0.1:{}", no_game());
    let not_pinned = [("VERSETAK_GAME_DIR", Path::new(""))];
    let reads = |name: &str| {
        let log = pc.path(name).join("Game.log");
        format!("watching {} and telemetry", log.display())
    };

    let mut agent = pc.run_with(&["watch"], &nobody, port, &not_pinned);
    agent.says(&reads("HOTFIX")).await;
    eventually("the hotfix's status", async || {
        let out = agent.stdout();
        (out.contains("pub_test_hotfix") && out.contains(r#""health_pct":52"#)).then_some(())
    })
    .await;
    assert!(
        agent.stderr().starts_with(&reads("HOTFIX")),
        "it comes first"
    );
    agent.stop().await;

    let out = pc.path("run").join("session.jsonl");
    let record = ["record", "--out", out.to_str().expect("utf-8")];
    let mut agent = pc.run_with(&record, &nobody, port, &not_pinned);
    agent.says(&reads("HOTFIX")).await;
    agent.says("telemetry: receiving").await;
    agent.stop().await;
    let recording = text(&out);
    assert!(recording.contains("pub_test_hotfix") && !recording.contains(PASS));

    // Named, it is the one that is read; and no recording goes into any of them.
    let live = pc.path("LIVE");
    let live = live.to_str().expect("utf-8");
    let pinned = ["watch", "--game-dir", live, "--passphrase", PASS];
    let mut agent = pc.run_with(&pinned, &nobody, port, &not_pinned);
    agent.says(&reads("LIVE")).await;
    agent.stop().await;
    for channel in ["LIVE", "HOTFIX"] {
        let inside = pc.path(channel).join("session.jsonl");
        let record = ["record", "--out", inside.to_str().expect("utf-8")];
        let mut agent = pc.run_with(&record, &nobody, port, &not_pinned);
        assert_eq!(agent.exit_code().await, 2, "{}", agent.stderr());
        assert!(!inside.exists());
    }
}

#[test]
fn no_command_is_the_help_which_hides_the_developer_commands() {
    let output = Command::new(env!("CARGO_BIN_EXE_versetak-cli"))
        .stdin(Stdio::null())
        .output()
        .expect("run versetak");
    assert_eq!(output.status.code(), Some(0));
    let help = String::from_utf8_lossy(&output.stdout);
    for shown in ["join", "watch", "record", "replay", "dump"] {
        assert!(help.contains(&format!("\n  {shown} ")), "{shown}: {help}");
    }
    for hidden in ["sim", "sim-op", "op-create", "op-end"] {
        assert!(!help.contains(&format!("\n  {hidden} ")), "{hidden}");
    }
}
