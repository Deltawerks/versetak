//! A sharing session from start to stop, in this process, against the hub's stand-in and CIG's
//! mock telemetry server.

mod support;

use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use prost::Message as _;
use serde_json::json;
use support::{
    BALANCE, CODE, CRIME, Hub, OP, PASS, Pc, TOKEN, eventually, game, game_that_ends, log_text,
    no_game, rich_game, text,
};
use tokio::runtime::Handle;
use versetak::game_dir::Installs;
use versetak::recording::{Record, RecordReader};
use versetak::replay::{format_record, format_replay_line, replay};
use versetak::share::{
    EndReason, GameLink, HubLink, IdentityTrouble, Share, ShareOptions, ShareSetup, ShareState,
};
use vt_hub::OpCode;
use vt_telemetry::TelemetryStreamResponse;

fn options(pc: &Pc) -> ShareOptions {
    ShareOptions {
        op: OpCode::parse(OP).expect("a code"),
        nonce: None,
        installs: pc.installs(),
        passphrase: Some(PASS.to_owned()),
        record: None,
        log: pc.log(),
    }
}

fn setup(pc: &Pc, hub: &Hub, telemetry_port: u16) -> ShareSetup {
    ShareSetup {
        hub: hub.config(),
        identity: pc.path("local").join("identity.json"),
        telemetry_port,
    }
}

fn start(pc: &Pc, hub: &Hub, port: u16) -> Share {
    Share::start_with(&Handle::current(), options(pc), setup(pc, hub, port))
}

async fn reaches(share: &Share, wanted: ShareState) {
    let mut state = share.state();
    let reached = state.wait_for(|state| *state == wanted);
    let guarded = tokio::time::timeout(Duration::from_secs(20), reached).await;
    assert!(
        guarded.is_ok_and(|reached| reached.is_ok()),
        "never {wanted:?} but {:?}",
        share.state().borrow()
    );
}

fn sharing(game: GameLink, hub_ok: bool) -> ShareState {
    reading("LIVE", game, hub_ok)
}

fn reading(channel: &str, game: GameLink, hub_ok: bool) -> ShareState {
    ShareState::Sharing {
        game,
        channel: Some(channel.to_owned()),
        hub: if hub_ok {
            HubLink::Taking
        } else {
            HubLink::Silent
        },
    }
}

/// On one thread, so that the clock can be moved.
#[tokio::test]
async fn a_session_shares_both_records_and_leaves() {
    let (pc, hub, game) = (Pc::new(), Hub::with_op().await, game().await);
    let share = start(&pc, &hub, game.addr().port());
    let state = share.state();
    assert_eq!(*state.borrow(), ShareState::Starting);
    reaches(&share, sharing(GameLink::Live, true)).await;
    hub.member("the game's values", |roster, vitals| {
        vitals["hp"] == 52 && roster["handle"] == "TESTPILOT"
    })
    .await;

    let op = hub.op(CODE).expect("the op");
    let roster = &op.roster["uid1"];
    assert_eq!(roster["lvl"], "up");
    assert_eq!(roster["shard"], "pub_test_1");
    assert_eq!(roster["in_game"], true);
    assert_eq!(roster["ver"], env!("CARGO_PKG_VERSION"));
    assert_eq!(roster["ch"], "LIVE");
    assert_eq!(roster.get("gl"), None, "the game is connected");
    assert_eq!(roster["id"], "new", "the first run");
    assert_eq!(op.vitals["uid1"]["hr"], 145);
    eventually("the brief record", async || {
        let op = hub.op(CODE)?;
        let (slow, brief) = (op.roster.get("uid1")?, op.brief.get("uid1")?);
        let same = |name: &&str| slow.get(*name) == brief.get(*name);
        let last = |place: &serde_json::Value| place.as_array()?.last().cloned();
        let place = slow.get("place").and_then(last);
        let same = support::rules::BRIEF.iter().all(same) && brief.get("pl") == place.as_ref();
        same.then_some(())
    })
    .await;
    let writes = hub.writes();
    assert!(writes.iter().all(|w| w.status == 200), "{writes:?}");
    assert!(writes[0].path.contains("/roster/"), "the slow record first");

    assert_eq!(share.op().to_string(), OP);
    let link = format!("http://view.test/#r={CODE}");
    assert_eq!(share.invite_link(), Some(link.clone()));
    assert_eq!(share.board_link(), Some(format!("{link}&me=uid1")));

    share.stop().await;
    assert_eq!(*state.borrow(), ShareState::Ended(EndReason::Left));
    let op = hub.op(CODE).expect("the op stays");
    assert!(op.roster.is_empty() && op.vitals.is_empty() && op.brief.is_empty());
    let log = hub.data().log.clone();
    let records: Vec<&serde_json::Value> = log.values().collect();
    let [usage] = records[..] else {
        panic!("{log:?}");
    };
    assert_eq!(
        (usage["u"].as_str(), usage["n"].as_str()),
        (Some("uid1"), Some("TESTPILOT"))
    );
    assert_eq!(usage["v"], env!("CARGO_PKG_VERSION"));
    let writes = hub.writes();
    let is_note = |w: &&support::Seen| w.path.starts_with("/log/");
    let noted: Vec<&support::Seen> = writes.iter().filter(is_note).collect();
    let [first, last] = noted[..] else {
        panic!("{noted:?}");
    };
    assert_eq!([&first.verb, &last.verb], ["PUT", "PATCH"]);
    assert_eq!(last.body["t1"], json!({".sv": "timestamp"}));
    assert!(last.body["tx"].as_u64() > first.body["tx"].as_u64());
    assert_eq!(usage["tx"], last.body["tx"], "written again at the end");
    assert!(writes.iter().all(|w| w.status == 200), "{writes:?}");
    let requests = hub.data().seen.len();
    let telemetry = game.counters();
    // Past every heartbeat, retry and poll that a loop still running would be waiting for, and
    // then real time for what it would send.
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(120)).await;
    tokio::time::resume();
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(hub.data().seen.len(), requests, "nothing after stop");
    let later = game.counters();
    assert_eq!(later.stream_opens, telemetry.stream_opens);
    assert!(
        later.frames_sent <= telemetry.frames_sent + 1,
        "the connection to the game is closed"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_hub_that_does_not_know_the_brief_record_changes_nothing_else() {
    let (pc, hub, game) = (Pc::new(), Hub::with_op().await, game().await);
    hub.data().knows_no_brief = true;
    let share = start(&pc, &hub, game.addr().port());
    reaches(&share, sharing(GameLink::Live, true)).await;
    hub.member("the game's values", |_, vitals| vitals["hp"] == 52)
        .await;
    pc.change_shard("pub_test_2");
    hub.member("the new shard", |roster, _| roster["shard"] == "pub_test_2")
        .await;
    assert_eq!(*share.state().borrow(), sharing(GameLink::Live, true));
    share.stop().await;

    let op = hub.op(CODE).expect("the op stays");
    assert!(op.roster.is_empty() && op.vitals.is_empty(), "left");
    let (briefs, others): (Vec<_>, Vec<_>) = hub
        .writes()
        .into_iter()
        .partition(|w| w.path.contains("/brief/"));
    assert_eq!(briefs.len(), 1, "offered once: {briefs:?}");
    assert!(others.iter().all(|w| w.status == 200), "{others:?}");
    assert_eq!(hub.data().refreshes, 0, "no new token for that");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_dropped_session_leaves_too() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let share = start(&pc, &hub, no_game());
    hub.member("a record", |_, _| true).await;
    drop(share);
    eventually("the leave", async || {
        hub.op(CODE)?.roster.is_empty().then_some(())
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_game_that_is_not_running_is_no_error() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let share = start(&pc, &hub, no_game());
    reaches(&share, sharing(GameLink::Waiting, true)).await;
    hub.member("not in game", |roster, vitals| {
        roster["in_game"] == false && roster["gl"] == "wait" && *vitals == serde_json::json!({})
    })
    .await;
    share.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_op_that_is_not_there_ends_the_session_before_anything_is_sent() {
    let pc = Pc::new();
    let missing = Hub::start().await;
    let ended = Hub::with_op().await;
    ended.end(CODE);
    for (hub, reason) in [
        (&missing, EndReason::NoSuchOp),
        (&ended, EndReason::OpEnded),
    ] {
        let share = start(&pc, hub, no_game());
        reaches(&share, ShareState::Ended(reason)).await;
        assert!(hub.writes().is_empty());
        share.stop().await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_op_that_is_ended_ends_the_session() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let share = start(&pc, &hub, no_game());
    hub.member("a record", |_, _| true).await;
    hub.end(CODE);
    pc.change_shard("pub_test_2");
    reaches(&share, ShareState::Ended(EndReason::OpEnded)).await;
    let count = hub.data().seen.len();
    share.stop().await;
    assert_eq!(hub.data().seen.len(), count, "there is nothing to leave");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_nonce_reaches_the_slow_record() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let mut options = options(&pc);
    options.nonce = Some("first-nonce".to_owned());
    let setup = setup(&pc, &hub, no_game());
    let share = Share::start_with(&Handle::current(), options, setup);
    hub.member("the first", |roster, _| roster["jn"] == "first-nonce")
        .await;
    share.set_nonce("second-nonce".to_owned());
    hub.member("the second", |roster, _| roster["jn"] == "second-nonce")
        .await;
    share.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn each_record_is_sent_whole_once_and_then_only_what_changed() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let mut options = options(&pc);
    options.nonce = Some("first-nonce".to_owned());
    let setup = setup(&pc, &hub, no_game());
    let share = Share::start_with(&Handle::current(), options, setup);
    hub.member("everything there is without a game", |roster, _| {
        roster["gl"] == "wait" && roster["shard"] == "pub_test_1" && roster["ch"] == "LIVE"
    })
    .await;
    let before = hub.op(CODE).expect("the op").roster["uid1"].clone();
    share.set_nonce("second-nonce".to_owned());
    hub.member("the second", |roster, _| roster["jn"] == "second-nonce")
        .await;
    let after = hub.op(CODE).expect("the op").roster["uid1"].clone();
    share.stop().await;

    let writes = hub.record_writes("roster");
    let verbs: Vec<&str> = writes.iter().map(|w| w.verb.as_str()).collect();
    assert_eq!(verbs[0], "PUT");
    assert!(verbs[1..].iter().all(|verb| *verb == "PATCH"), "{verbs:?}");
    let change = json!({"jn": "second-nonce", "seen": {".sv": "timestamp"}});
    assert_eq!(writes.last().expect("a change").body, change);
    let mut expected = before;
    expected["jn"] = json!("second-nonce");
    assert_eq!(after, expected, "everything else stays");
    assert!(hub.writes().iter().all(|w| w.status == 200));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_passphrase_that_appears_later_is_found() {
    let (pc, hub, game) = (Pc::new(), Hub::with_op().await, game().await);
    let mut options = options(&pc);
    options.passphrase = None;
    let setup = setup(&pc, &hub, game.addr().port());
    let share = Share::start_with(&Handle::current(), options, setup);
    reaches(&share, sharing(GameLink::NoPassphrase, true)).await;

    hub.member("telemetry is off", |roster, _| roster["gl"] == "notel")
        .await;
    pc.set_passphrase("LIVE", PASS);
    reaches(&share, sharing(GameLink::Live, true)).await;
    share.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_hub_that_fails_for_a_while_gets_the_newest_state_afterwards() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let share = start(&pc, &hub, no_game());
    reaches(&share, sharing(GameLink::Waiting, true)).await;
    hub.data().failing = true;
    pc.change_shard("pub_test_2");
    reaches(&share, sharing(GameLink::Waiting, false)).await;
    pc.change_shard("pub_test_3");
    tokio::time::sleep(Duration::from_millis(600)).await;
    hub.data().failing = false;
    reaches(&share, sharing(GameLink::Waiting, true)).await;
    hub.member("the newest shard", |roster, _| {
        roster["shard"] == "pub_test_3"
    })
    .await;
    share.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_recording_holds_the_session_and_no_secret() {
    let (pc, hub, game) = (Pc::new(), Hub::with_op().await, game().await);
    let mut options = options(&pc);
    options.record = Some(pc.path(r"local\recordings"));
    let setup = setup(&pc, &hub, game.addr().port());
    let share = Share::start_with(&Handle::current(), options, setup);
    share.mark("downed now".to_owned());
    hub.member("the game's values", |_, vitals| vitals["hp"] == 52)
        .await;
    share.stop().await;

    let files = pc.files(r"local\recordings");
    assert_eq!(files.len(), 1);
    let name = files[0].file_name().expect("name").to_string_lossy();
    assert!(name.starts_with("session-20") && name.ends_with(".jsonl"));
    let records: Vec<Record> = RecordReader::open(&files[0])
        .expect("open")
        .collect::<Result<_, _>>()
        .expect("the recording parses");
    let has = |wanted: fn(&Record) -> bool| records.iter().any(wanted);
    assert!(has(|r| matches!(r, Record::Start { .. })));
    assert!(has(|r| matches!(r, Record::Telemetry { .. })));
    assert!(has(
        |r| matches!(r, Record::Mark { text, .. } if text == "downed now")
    ));
    let recording = text(&files[0]);
    assert!(!recording.contains(PASS) && !recording.contains(TOKEN));
}

/// Everything that the game reports and the log tells arrives, and the balance and the crime stat
/// are nowhere: not in what is sent, not in the program's log, not in the recording, nor in what
/// is printed from it.
#[tokio::test(flavor = "multi_thread")]
async fn the_new_fields_arrive_and_money_and_crime_go_nowhere() {
    let (pc, hub, game) = (Pc::new(), Hub::with_op().await, rich_game().await);
    let mut options = options(&pc);
    options.record = Some(pc.path(r"local\recordings"));
    let setup = setup(&pc, &hub, game.addr().port());
    let share = Share::start_with(&Handle::current(), options, setup);
    reaches(&share, sharing(GameLink::Live, true)).await;
    let now = chrono::Utc::now();
    pc.write_log(&format!(
        "<{}> [Notice] <SHUDEvent_OnNotification> Added notification \"Fined. Balance: {BALANCE} \
         aUEC, CrimeStat {CRIME}: \" [44] to queue.",
        now.format("%Y-%m-%dT%H:%M:%S%.3fZ")
    ));
    // Each of them holds one of the words that keep a line out of the recording.
    for private in [
        format!("Price {BALANCE} UEC"),
        format!("Transferred {BALANCE}auec"),
        format!("\"Crime committed: \" {CRIME}"),
        format!("nocrimestat {CRIME}"),
        format!("mycrime stat {CRIME}"),
        format!("<CWallet> {BALANCE}"),
        format!("<OnCurrencyBalanceChanged> {BALANCE}"),
    ] {
        pc.write_log(&private);
    }
    let kept = [
        "<ValueChanged> kept",
        "queueCount kept",
        "grin_ptv_nocrimesagainst_1",
        "major_torq_imbalance",
        "painted/fine/x.dds",
        "bluecap",
    ];
    for line in kept {
        pc.write_log(line);
    }
    pc.write_log(&format!(
        "<{}> [Notice] <SHUDEvent_OnNotification> Added notification \"Minor Injury Detected - \
         Left arm - Tier 3 Treatment Required : \" [45] to queue.",
        now.format("%Y-%m-%dT%H:%M:%S%.3fZ")
    ));
    hub.member("the injury", |roster, vitals| {
        roster.get("inj").is_some() && vitals.get("al").is_some()
    })
    .await;
    let op = hub.op(CODE).expect("the op");
    let (roster, vitals) = (&op.roster["uid1"], &op.vitals["uid1"]);
    let wanted = serde_json::json!({
        "op": "mining", "seat": "Test Seat", "arm": true, "ld": true, "mm": "scm",
        "inj": [{"p": "Left arm", "s": "minor", "t": 3, "at": now.timestamp_millis()}],
    });
    for (key, value) in wanted.as_object().expect("fields") {
        assert_eq!(roster.get(key), Some(value), "{key}");
    }
    assert_eq!(roster.get("gs"), None);
    let wanted = serde_json::json!({
        "xt": -48, "air": false, "atm": 0.3, "g": 1.0, "sf": [75, 25], "cm": {"d": 22, "n": 0},
        "al": {"m": 1, "s": 2}, "sv": 28, "ping": 40,
    });
    for (key, value) in wanted.as_object().expect("fields") {
        assert_eq!(vitals.get(key), Some(value), "{key}");
    }
    share.stop().await;

    let file = &pc.files(r"local\recordings")[0];
    let recording = text(file);
    assert!(recording.contains("Left arm"), "it holds the log's lines");
    for line in kept {
        assert!(recording.contains(line), "{line}");
    }
    // Decoded here, because the reader would remove them too.
    let mut frames = 0;
    for line in recording.lines() {
        let line: serde_json::Value = serde_json::from_str(line).expect("a line");
        let Some(frame) = line["b64"].as_str() else {
            continue;
        };
        let frame = BASE64.decode(frame).expect("base64");
        let frame = TelemetryStreamResponse::decode(&*frame).expect("a frame");
        let state = frame.actor.and_then(|a| a.state).expect("the state");
        assert_eq!((state.uec_balance, state.crime_stat), (0, 0));
        frames += 1;
    }
    assert!(frames > 0);
    let records = || RecordReader::open(file).expect("open");
    let mut shown = String::new();
    for record in records() {
        shown += &format_record(&record.expect("a record"));
    }
    replay(records(), |line| {
        shown += &format_replay_line(&line);
        Ok(())
    })
    .expect("the recording replays");
    assert!(shown.contains("Test Seat"), "it holds the session");
    let sent = format!("{:?}", hub.data().seen);
    let log = log_text(&pc.path(r"local\versetak.log"));
    for secret in [BALANCE.to_string(), CRIME.to_string()] {
        for (what, text) in [
            ("the hub", &sent),
            ("the log", &log),
            ("the recording", &recording),
            ("the printed recording", &shown),
        ] {
            assert!(!text.contains(&secret), "{secret} in {what}");
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn no_recording_goes_into_a_game_folder_and_sharing_goes_on() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let mut options = options(&pc);
    options.record = Some(pc.path("LIVE").join("recordings"));
    let setup = setup(&pc, &hub, no_game());
    let share = Share::start_with(&Handle::current(), options, setup);
    hub.member("a record", |_, _| true).await;
    share.stop().await;
    assert_eq!(pc.files("LIVE").len(), 1, "only Game.log");
}

/// The sentence a session that cannot start ends with.
async fn failure(share: Share) -> String {
    let mut state = share.state();
    let ended = state.wait_for(|state| matches!(state, ShareState::Ended(_)));
    match ended.await.expect("an end").clone() {
        ShareState::Ended(EndReason::Failed(sentence)) => sentence,
        other => panic!("{other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_that_cannot_start_says_why() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let begin = |options, setup| Share::start_with(&Handle::current(), options, setup);

    let other = pc.path("other");
    fs::create_dir(&other).expect("folder");
    fs::write(other.join("Data.p4k"), "").expect("file");
    for inside in [pc.path("LIVE"), other] {
        let mut setup = setup(&pc, &hub, no_game());
        setup.identity = inside.join("identity.json");
        let sentence = failure(begin(options(&pc), setup)).await;
        assert!(sentence.contains("inside a game folder"), "{sentence}");
        assert!(!inside.join("identity.json").exists());
    }
    let mut relative = setup(&pc, &hub, no_game());
    relative.identity = Path::new("identity.json").to_owned();
    let sentence = failure(begin(options(&pc), relative)).await;
    assert!(sentence.contains("in the current folder"), "{sentence}");
    assert_eq!(hub.data().accounts, 0, "nobody signed up");

    let mut offline = setup(&pc, &hub, no_game());
    offline.hub.auth_url = format!("http://127.0.0.1:{}", no_game());
    let sentence = failure(begin(options(&pc), offline)).await;
    assert!(sentence.contains("cannot reach its server"), "{sentence}");
    assert!(hub.writes().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn stopping_while_starting_does_not_wait_for_the_hub() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    hub.data().delay = Duration::from_secs(3);
    let share = start(&pc, &hub, no_game());
    eventually("the question about the op", async || {
        (!hub.data().seen.is_empty()).then_some(())
    })
    .await;
    let state = share.state();
    let stopped = Instant::now();
    share.stop().await;
    assert!(stopped.elapsed() < Duration::from_secs(1));
    assert_eq!(*state.borrow(), ShareState::Ended(EndReason::Left));
    assert!(hub.writes().is_empty());
}

/// Waits for a line in the log that has this part.
async fn logs(pc: &Pc, part: &str) {
    let log = pc.path(r"local\versetak.log");
    eventually(part, async || {
        let text = fs::read_to_string(&log).ok()?;
        text.contains(part).then_some(())
    })
    .await;
}

fn pinned(pc: &Pc, folder: &str) -> ShareOptions {
    let mut options = options(pc);
    options.installs = Installs::pinned(pc.path(folder));
    options.passphrase = None;
    options
}

#[tokio::test(flavor = "multi_thread")]
async fn the_install_with_the_newest_log_is_read_with_its_own_passphrase() {
    let (pc, hub, game) = (Pc::new(), Hub::with_op().await, game().await);
    pc.set_passphrase("LIVE", "words-of-another-install");
    pc.age_log("LIVE", 1);
    pc.add_channel("HOTFIX", "pub_test_hotfix", PASS);
    let mut options = options(&pc);
    options.passphrase = None;
    let setup = setup(&pc, &hub, game.addr().port());
    let share = Share::start_with(&Handle::current(), options, setup);
    reaches(&share, reading("HOTFIX", GameLink::Live, true)).await;
    hub.member("the hotfix", |roster, vitals| {
        roster["ch"] == "HOTFIX" && roster["shard"] == "pub_test_hotfix" && vitals["hp"] == 52
    })
    .await;
    share.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_game_that_starts_from_another_folder_is_followed_until_it_is_connected() {
    let (pc, hub, game) = (Pc::new(), Hub::with_op().await, game_that_ends().await);
    pc.set_passphrase("LIVE", "words-of-another-install");
    let mut options = options(&pc);
    options.passphrase = None;
    options.record = Some(pc.path(r"local\recordings"));
    let setup = setup(&pc, &hub, game.addr().port());
    let share = Share::start_with(&Handle::current(), options, setup);
    reaches(&share, sharing(GameLink::Refused, true)).await;
    hub.member("refused", |roster, _| {
        roster["gl"] == "refused" && roster["ch"] == "LIVE" && roster["shard"] == "pub_test_1"
    })
    .await;

    // The log of the other install is made later.
    pc.add_channel("HOTFIX", "pub_test_hotfix", PASS);
    reaches(&share, reading("HOTFIX", GameLink::Live, true)).await;
    hub.member("the hotfix", |roster, _| {
        let connected = roster.get("gl").is_none() && roster["ch"] == "HOTFIX";
        connected && roster["shard"] == "pub_test_hotfix"
    })
    .await;

    // While it is connected, a newer log elsewhere changes nothing.
    let opens = game.counters().stream_opens;
    pc.change_shard("pub_test_2");
    tokio::time::sleep(Duration::from_secs(3)).await;
    let op = hub.op(CODE).expect("the op");
    let roster = &op.roster["uid1"];
    assert_eq!(roster["ch"], "HOTFIX");
    assert_eq!(roster["shard"], "pub_test_hotfix");
    assert_eq!(game.counters().stream_opens, opens, "still the same one");

    // The connection ends, and the newest log is the other one's.
    reaches(&share, sharing(GameLink::Refused, true)).await;
    hub.member("the first install again", |roster, _| {
        roster["ch"] == "LIVE" && roster["shard"] == "pub_test_2" && roster["gl"] == "refused"
    })
    .await;
    share.stop().await;

    logs(&pc, "install: switched from LIVE to HOTFIX; found ").await;
    logs(&pc, "install: switched from HOTFIX to LIVE; found ").await;
    logs(&pc, "telemetry: receiving from HOTFIX").await;
    let log = log_text(&pc.path(r"local\versetak.log"));
    let recording = text(&pc.files(r"local\recordings")[0]);
    let usage = hub.data().log.keys().next().cloned();
    let usage = usage.expect("a usage record");
    for secret in [
        PASS,
        "words-of-another-install",
        TOKEN,
        "auth=",
        "pub_test",
        "TESTPILOT",
        &usage,
        CODE,
        OP,
    ] {
        assert!(!log.contains(secret), "{secret} in {log}");
    }
    // The player's id is where it always was: in the line about the identity, and nowhere else.
    let mut told = log.lines().filter(|line| line.contains("uid1"));
    assert!(told.all(|line| line.contains("identity: ")), "{log}");
    assert!(!recording.contains(PASS));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_pinned_folder_is_read_whatever_else_is_written() {
    let (pc, hub, game) = (Pc::new(), Hub::with_op().await, game().await);
    pc.set_passphrase("LIVE", PASS);
    pc.age_log("LIVE", 1);
    pc.add_channel("HOTFIX", "pub_test_hotfix", "words-of-another-install");
    let setup = setup(&pc, &hub, game.addr().port());
    let share = Share::start_with(&Handle::current(), pinned(&pc, "LIVE"), setup);
    reaches(&share, sharing(GameLink::Live, true)).await;
    share.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn without_a_game_folder_it_shares_that_and_finds_one_that_comes_later() {
    let (pc, hub, game) = (Pc::new(), Hub::with_op().await, game().await);
    let setup = setup(&pc, &hub, game.addr().port());
    let share = Share::start_with(&Handle::current(), pinned(&pc, "PTU"), setup);
    let nowhere = ShareState::Sharing {
        game: GameLink::NoGame,
        channel: None,
        hub: HubLink::Taking,
    };
    reaches(&share, nowhere).await;
    hub.member("no game", |roster, _| {
        roster["gl"] == "nogame" && roster.get("ch").is_none()
    })
    .await;
    pc.add_channel("PTU", "pub_test_ptu", PASS);
    share.look_again();
    reaches(&share, reading("PTU", GameLink::Live, true)).await;
    hub.member("the game", |roster, _| {
        roster.get("gl").is_none() && roster["shard"] == "pub_test_ptu"
    })
    .await;
    share.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn only_a_new_identity_is_marked_and_one_that_is_not_saved_is_told() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    for new in [true, false] {
        let share = start(&pc, &hub, no_game());
        hub.member("a record", |roster, _| {
            roster.get("id") == new.then(|| serde_json::json!("new")).as_ref()
        })
        .await;
        assert_eq!(share.identity(), Some(("uid1", new)));
        assert_eq!(
            *share.identity_trouble().borrow(),
            IdentityTrouble::default()
        );
        share.stop().await;
    }
    logs(&pc, "identity: there is no file").await;
    logs(&pc, "identity: signed up anew, uid uid1").await;
    logs(&pc, "identity: found in its file, uid uid1").await;

    hub.data().gone = Some("uid1");
    // Folders in the way of the file's replacement and of its copy's.
    for name in ["identity.tmp", "identity.copy.tmp"] {
        fs::create_dir(pc.path("local").join(name)).expect("folder");
    }
    let share = start(&pc, &hub, no_game());
    hub.member("somebody new", |roster, _| roster["id"] == "new")
        .await;
    let trouble = *share.identity_trouble().borrow();
    assert!(trouble.unsaved && trouble.replaced, "{trouble:?}");
    logs(&pc, "the stored one is gone: HTTP 400, USER_NOT_FOUND").await;
    logs(
        &pc,
        "identity: it takes the place of one that was stored before",
    )
    .await;
    logs(&pc, "identity: could not be saved: ").await;
    share.stop().await;
}

/// Installs whose folders answer only after this long.
fn slow(pc: &Pc, wait: Duration) -> Installs {
    let root = pc.path("");
    Installs::among(move || {
        std::thread::sleep(wait);
        vec![root.clone()]
    })
}

#[tokio::test(flavor = "multi_thread")]
async fn folders_that_do_not_answer_yet_are_waited_for_and_not_called_missing() {
    let (pc, hub, game) = (Pc::new(), Hub::with_op().await, game().await);
    pc.set_passphrase("LIVE", PASS);
    let mut options = options(&pc);
    options.passphrase = None;
    options.installs = slow(&pc, Duration::from_secs(6));
    let setup = setup(&pc, &hub, game.addr().port());
    let share = Share::start_with(&Handle::current(), options, setup);
    let mut state = share.state();
    let mut seen = Vec::new();
    let live = async {
        loop {
            state.changed().await.expect("it goes on");
            let now = state.borrow_and_update().clone();
            seen.push(now.clone());
            if now == sharing(GameLink::Live, true) {
                return;
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(20), live)
        .await
        .expect("found in the end");
    let unknown = ShareState::Sharing {
        game: GameLink::Waiting,
        channel: None,
        hub: HubLink::Taking,
    };
    assert!(seen.contains(&unknown), "{seen:?}");
    for state in &seen {
        if let ShareState::Sharing { game, .. } = state {
            assert!(
                matches!(game, GameLink::Waiting | GameLink::Live),
                "{seen:?}"
            );
        }
    }
    let gl: Vec<_> = hub
        .writes()
        .iter()
        .filter_map(|w| w.body.get("gl").cloned())
        // Taken out when the game is connected.
        .filter(|gl| !gl.is_null())
        .collect();
    assert!(!gl.is_empty() && gl.iter().all(|gl| gl == "wait"), "{gl:?}");
    share.stop().await;
}

/// The first look hangs, and the folder that is chosen meanwhile is on another drive.
#[tokio::test(flavor = "multi_thread")]
async fn a_choice_counts_at_once_while_an_older_look_hangs() {
    let (pc, hub, game) = (Pc::new(), Hub::with_op().await, game().await);
    pc.set_passphrase("LIVE", PASS);
    let root = pc.path("");
    let chosen = Arc::new(AtomicBool::new(false));
    let is_chosen = chosen.clone();
    let mut options = options(&pc);
    options.passphrase = None;
    options.installs = Installs::among(move || {
        if !is_chosen.load(Ordering::Relaxed) {
            std::thread::sleep(Duration::from_secs(12));
            return Vec::new();
        }
        vec![root.clone()]
    });
    let setup = setup(&pc, &hub, game.addr().port());
    let share = Share::start_with(&Handle::current(), options, setup);
    hub.member("waiting", |roster, _| roster["gl"] == "wait")
        .await;
    chosen.store(true, Ordering::Relaxed);
    let started = Instant::now();
    share.look_again();
    reaches(&share, sharing(GameLink::Live, true)).await;
    assert!(started.elapsed() < Duration::from_secs(3));
    share.stop().await;
}

/// The game is not connected to with what an older look found.
#[tokio::test(flavor = "multi_thread")]
async fn nothing_is_connected_to_while_a_look_hangs() {
    let (pc, hub, game) = (Pc::new(), Hub::with_op().await, game().await);
    let looks = AtomicUsize::new(0);
    let root = pc.path("");
    let mut options = options(&pc);
    options.installs = Installs::among(move || {
        if looks.fetch_add(1, Ordering::Relaxed) > 0 {
            std::thread::sleep(Duration::from_secs(9));
        }
        vec![root.clone()]
    });
    let setup = setup(&pc, &hub, game.addr().port());
    let share = Share::start_with(&Handle::current(), options, setup);
    logs(&pc, "the folders have not answered yet").await;
    assert_eq!(game.counters().stream_opens, 0);
    reaches(&share, sharing(GameLink::Live, true)).await;
    share.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn what_the_old_log_told_is_forgotten_at_a_switch() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let share = start(&pc, &hub, no_game());
    hub.member("the old shard", |roster, _| roster["shard"] == "pub_test_1")
        .await;
    pc.add_channel("HOTFIX", "x", PASS);
    fs::write(pc.path("HOTFIX").join("Game.log"), "nothing yet\n").expect("log");
    share.look_again();
    hub.member("no shard", |roster, _| {
        roster["ch"] == "HOTFIX" && roster.get("shard").is_none()
    })
    .await;
    share.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_identity_that_is_gone_ends_the_session_with_what_to_do() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    hub.data().short_tokens = true;
    let share = start(&pc, &hub, no_game());
    reaches(&share, sharing(GameLink::Waiting, true)).await;
    hub.data().gone = Some("uid1");
    pc.change_shard("pub_test_2");
    let sentence = "VerseTAK stopped sharing because the hub no longer recognizes this PC. To join \
                    again, open the op's link and press SHARE MY STATUS.";
    let ended = ShareState::Ended(EndReason::Failed(sentence.to_owned()));
    reaches(&share, ended).await;
    share.stop().await;
    assert_eq!(hub.data().accounts, 1, "nobody new signs up by itself");

    // Joining again does.
    let share = start(&pc, &hub, no_game());
    reaches(&share, sharing(GameLink::Waiting, true)).await;
    assert_eq!(share.identity(), Some(("uid2", true)));
    share.stop().await;
}

#[test]
fn every_end_has_a_sentence() {
    assert_eq!(
        EndReason::LeftUnconfirmed.to_string(),
        "VerseTAK stopped sharing, but the hub did not confirm it. Your last status stays in the \
         op: the board shows you as offline and hides you after 10 minutes."
    );
    assert_eq!(
        EndReason::OpEnded.to_string(),
        "That op has ended. VerseTAK stopped sharing."
    );
    assert_eq!(
        EndReason::NoSuchOp.to_string(),
        "There is no such op. Check the link with whoever sent it."
    );
    assert_eq!(EndReason::Failed("Because.".into()).to_string(), "Because.");
}
