//! The tray program without its window: links arrive through a pipe of the test's own, as from a
//! second start of the program, and records arrive at the hub's stand-in.

mod support;

use std::cell::RefCell;
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde_json::json;
use support::{
    CODE, Hub, NewProgram, OP, Op, PASS, Pc, Releases, TOKEN, eventually, game, log_text, no_game,
    text,
};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use versetak::game_dir::Installs;
use versetak::share::{GameLink, HubLink, ShareSetup};
use versetak::tray::link::{Join, Link};
use versetak::tray::overlay::{Overlay, OverlayNews, Spot, Trouble};
use versetak::tray::pipe::{Answer, Delivery, Door, Request, deliver};
use versetak::tray::program::{Command, Desk, FolderChoice, Place, Updates, run};
use versetak::tray::settings::{Handover, OverlaySettings, Settings};
use versetak::tray::words::{Item, OverlayView, Update, View};
use vt_hub::OpCode;

const OTHER: &str = "AAAA-BBBB-CCCC";
const OTHER_CODE: &str = "AAAABBBBCCCC";
const PIPE_FILE: &str = "tray-pipe.txt";
const OVERLAY: &str = r"local\web\view\overlay";
const STARTED: &str = "Sharing your status with op K7QM-2XPA-9RTD";
const BY_LINK: &str = "You left the op because a link asked VerseTAK to stop sharing. STOP SHARING on the board does that. To go back: right-click the icon › Rejoin last op.";
const TELEMETRY: &str = "Game Telemetry is off in LIVE. Turn it on in that game (Options › Comms, FOIP, VR & Head Tracking), then restart the game.";

/// What the person would have seen.
#[derive(Default)]
struct Seen {
    view: View,
    notices: Vec<String>,
    pages: Vec<String>,
    copied: Vec<String>,
    boxes: Vec<String>,
    /// The folders it was asked about: whether to read the first instead of the second.
    folders: Vec<(PathBuf, PathBuf)>,
    /// How often it was asked whether to update.
    questions: usize,
    /// What became of the overlay's window, in order.
    overlay: Vec<Window>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Window {
    Shown(Overlay),
    Hidden,
    Moving(bool),
}

#[derive(Clone, Default)]
struct Screen(Arc<Mutex<Seen>>);

impl Screen {
    fn seen(&self) -> MutexGuard<'_, Seen> {
        self.0.lock().expect("seen")
    }
}

impl Desk for Screen {
    fn show(&self, view: View) {
        self.seen().view = view;
    }

    fn notice(&self, text: &str) {
        self.seen().notices.push(text.to_owned());
    }

    fn show_box(&self, text: &'static str) {
        self.seen().boxes.push(text.to_owned());
    }

    fn ask_folder(&self, other: PathBuf, trusted: PathBuf) {
        self.seen().folders.push((other, trusted));
    }

    fn ask_update(&self) {
        self.seen().questions += 1;
    }

    fn open_page(&self, link: &str, _board: bool) {
        self.seen().pages.push(link.to_owned());
    }

    fn copy(&self, text: &str, done: Option<&'static str>) {
        let mut seen = self.seen();
        seen.copied.push(text.to_owned());
        seen.notices.extend(done.map(str::to_owned));
    }

    fn show_overlay(&self, overlay: Overlay) {
        self.seen().overlay.push(Window::Shown(overlay));
    }

    fn hide_overlay(&self) {
        self.seen().overlay.push(Window::Hidden);
    }

    fn move_overlay(&self, on: bool) {
        self.seen().overlay.push(Window::Moving(on));
    }
}

/// A running tray program.
struct Tray {
    pipe: PathBuf,
    screen: Screen,
    commands: mpsc::UnboundedSender<Command>,
    running: JoinHandle<()>,
    serving: JoinHandle<()>,
}

impl Drop for Tray {
    fn drop(&mut self) {
        self.serving.abort();
    }
}

impl Tray {
    /// On a PC with Game Telemetry turned on.
    fn start(pc: &Pc, hub: &Hub, telemetry_port: u16) -> Tray {
        pc.set_passphrase("LIVE", PASS);
        Tray::start_as_is(pc, hub, telemetry_port)
    }

    fn start_as_is(pc: &Pc, hub: &Hub, telemetry_port: u16) -> Tray {
        let (root, memory) = (pc.path(""), pc.path("chosen.txt"));
        let remembered = memory.clone();
        let find = move || {
            let chosen = fs::read_to_string(&remembered).map(PathBuf::from).ok();
            chosen.into_iter().chain([root.clone()]).collect()
        };
        Tray::start_finding(pc, hub, telemetry_port, find, memory)
    }

    /// With `find` to name the folders that installs are in, and the chosen one written to `memory`.
    fn start_finding(
        pc: &Pc,
        hub: &Hub,
        telemetry_port: u16,
        find: impl Fn() -> Vec<PathBuf> + Send + Sync + 'static,
        memory: PathBuf,
    ) -> Tray {
        let installs = Installs::among(find);
        Tray::start_with(pc, hub, telemetry_port, move || installs.clone(), memory)
    }

    fn start_with(
        pc: &Pc,
        hub: &Hub,
        telemetry_port: u16,
        installs: impl Fn() -> Installs + Send + Sync + 'static,
        memory: PathBuf,
    ) -> Tray {
        Tray::start_updating(pc, hub, telemetry_port, installs, memory, None)
    }

    fn start_updating(
        pc: &Pc,
        hub: &Hub,
        telemetry_port: u16,
        installs: impl Fn() -> Installs + Send + Sync + 'static,
        memory: PathBuf,
        updates: Option<Updates>,
    ) -> Tray {
        let answers = Duration::from_secs(15);
        Tray::start_waiting(pc, hub, telemetry_port, installs, memory, updates, answers)
    }

    /// With this time for the overlay's window to answer.
    fn start_waiting(
        pc: &Pc,
        hub: &Hub,
        telemetry_port: u16,
        installs: impl Fn() -> Installs + Send + Sync + 'static,
        memory: PathBuf,
        updates: Option<Updates>,
        overlay_answers: Duration,
    ) -> Tray {
        let long = Duration::from_secs(3600);
        Tray::start_timed(
            pc,
            hub,
            telemetry_port,
            installs,
            memory,
            updates,
            [overlay_answers, long],
        )
    }

    /// With this time for the overlay's window to answer, and this one without the hub before the
    /// person is told.
    fn start_timed(
        pc: &Pc,
        hub: &Hub,
        telemetry_port: u16,
        installs: impl Fn() -> Installs + Send + Sync + 'static,
        memory: PathBuf,
        updates: Option<Updates>,
        [overlay_answers, cut_off_after]: [Duration; 2],
    ) -> Tray {
        let (hub, identity) = (hub.config(), pc.path("local").join("identity.json"));
        let place = Place {
            settings: pc.path("local").join("settings.json"),
            recordings: pc.path("local").join("recordings"),
            identity: identity.clone(),
            overlay: pc.path(OVERLAY),
            overlay_answers,
            cut_off_after,
            log: pc.log(),
            installs: Box::new(installs),
            choose_game: Arc::new(move |dir| {
                let games = [dir.join("Game.log"), dir.join("LIVE").join("Game.log")];
                if !games.iter().any(|log| log.is_file()) {
                    return Err("not the game".to_owned());
                }
                fs::write(&memory, dir.display().to_string()).map_err(|e| e.to_string())
            }),
            updates,
            setup: Box::new(move || {
                Ok(ShareSetup {
                    hub: hub.clone(),
                    identity: identity.clone(),
                    telemetry_port,
                })
            }),
        };
        let pipe = pc.path("local").join(PIPE_FILE);
        let screen = Screen::default();
        let (commands, orders) = mpsc::unbounded_channel();
        let door = Door::open(&pipe).expect("the pipe");
        let serving = tokio::spawn(door.serve(commands.clone()));
        let running = tokio::spawn(run(place, Arc::new(screen.clone()), orders));
        Tray {
            pipe,
            screen,
            commands,
            running,
            serving,
        }
    }

    /// Starts the program again with this link. Returns the questions the person was asked, all of
    /// which got the same answer.
    async fn link(&self, link: &str, answer: bool) -> Vec<String> {
        let link = Link::parse(link).expect("a link");
        self.request(Request::Link(link), answer).await
    }

    async fn request(&self, mut request: Request, answer: bool) -> Vec<String> {
        let asked = RefCell::new(Vec::new());
        let delivery = deliver(&self.pipe, &mut request, |question| {
            asked.borrow_mut().push(question.title.clone());
            answer
        });
        assert_eq!(delivery.await, Delivery::Done);
        asked.into_inner()
    }

    fn order(&self, command: Command) {
        self.commands.send(command).expect("a running program");
    }

    fn view(&self) -> View {
        self.screen.seen().view.clone()
    }

    async fn shows(&self, what: &str, matches: impl Fn(&View) -> bool) {
        eventually(what, async || matches(&self.view()).then_some(())).await;
    }

    async fn notices(&self, count: usize) -> Vec<String> {
        eventually("a notice", async || {
            let notices = self.screen.seen().notices.clone();
            (notices.len() >= count).then_some(notices)
        })
        .await
    }

    async fn stop(mut self) {
        // It may have ended by itself.
        let _ = self.commands.send(Command::Quit);
        let ended = tokio::time::timeout(Duration::from_secs(7), &mut self.running);
        ended.await.expect("in time").expect("a clean end");
    }
}

/// Adds a second op to the hub.
fn add_other(hub: &Hub) {
    let op = Op {
        meta: json!({"created": 1, "by": "uid0", "shape": "squad"}),
        ..Op::default()
    };
    hub.data().ops.insert(OTHER_CODE.to_owned(), op);
}

/// What the program keeps, as it is on the disk.
fn stored(pc: &Pc) -> Settings {
    Settings::load(&pc.path(r"local\settings.json"))
}

/// Writes the handover into the settings, as the version before does when it ends for an update.
fn hand_over(pc: &Pc, handover: Handover) {
    let settings = Settings {
        handover,
        ..stored(pc)
    };
    let saved = settings.save(&pc.path(r"local\settings.json"));
    saved.expect("the handover");
}

fn members(hub: &Hub, code: &str) -> usize {
    hub.op(code)
        .map_or(0, |op| op.roster.len() + op.vitals.len())
}

async fn left(hub: &Hub, code: &str) {
    eventually("the leave", async || {
        (members(hub, code) == 0).then_some(())
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_link_joins_after_a_question_and_another_leaves() {
    let (pc, hub, game) = (Pc::new(), Hub::with_op().await, game().await);
    let tray = Tray::start(&pc, &hub, game.addr().port());
    let join = format!("versetak://join/{CODE}?n=first-nonce");

    assert_eq!(tray.link(&join, false).await, ["Join op K7QM-2XPA-9RTD?"]);
    assert_eq!(tray.view().sharing, None, "Cancel shares nothing");
    assert_eq!(hub.data().accounts, 0);

    assert_eq!(tray.link(&join, true).await, ["Join op K7QM-2XPA-9RTD?"]);
    hub.member("the game's values", |roster, vitals| {
        vitals["hp"] == 52 && roster["jn"] == "first-nonce"
    })
    .await;
    tray.shows("sharing", |view| {
        view.sharing.as_ref().is_some_and(|sharing| {
            sharing.joined
                && sharing.game == GameLink::Live
                && sharing.hub == HubLink::Taking
                && sharing.links
        })
    })
    .await;
    assert_eq!(
        tray.view().tooltip(),
        format!("VerseTAK: sharing {OP} · LIVE")
    );
    assert_eq!(tray.notices(1).await, [STARTED]);

    assert!(tray.link("versetak://open", true).await.is_empty());
    tray.order(Command::CopyInvite);
    let link = format!("http://view.test/#r={CODE}");
    eventually("the links", async || {
        let seen = tray.screen.seen();
        (seen.copied == [link.clone()] && seen.pages == [format!("{link}&me=uid1")]).then_some(())
    })
    .await;

    assert!(tray.link("versetak://leave", true).await.is_empty());
    left(&hub, CODE).await;
    assert_eq!(tray.notices(2).await, [STARTED, BY_LINK]);
    tray.shows("not sharing", |view| view.sharing.is_none())
        .await;
    tray.stop().await;
    assert!(pc.files(r"local\recordings").is_empty(), "off by default");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_second_link_for_the_same_op_changes_nothing_unless_it_is_another_browser_s() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let tray = Tray::start(&pc, &hub, no_game());
    let link = |nonce| format!("versetak://join/{OP}?n={nonce}");
    tray.link(&link("first-nonce"), true).await;
    hub.member("the first", |roster, _| roster["jn"] == "first-nonce")
        .await;
    for same in [link("first-nonce"), format!("versetak://join/{CODE}")] {
        assert!(tray.link(&same, true).await.is_empty(), "{same}");
    }
    let asked = tray.link(&link("second-nonce"), true).await;
    assert_eq!(asked, [OTHER_BROWSER]);
    hub.member("the second", |roster, _| roster["jn"] == "second-nonce")
        .await;
    assert_eq!(hub.data().accounts, 1);
    assert!(
        hub.writes()
            .iter()
            .all(|w| w.verb != "PATCH" || w.body.get("seen").is_some())
    );
    assert_eq!(
        hub.op(CODE).expect("the op").roster["uid1"]["jn"],
        "second-nonce"
    );
    tray.stop().await;
    assert_eq!(members(&hub, CODE), 0, "quitting leaves");
}

#[tokio::test(flavor = "multi_thread")]
async fn joining_another_op_leaves_the_first() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    add_other(&hub);
    let tray = Tray::start(&pc, &hub, no_game());
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    hub.member("a record", |_, _| true).await;

    let other = format!("versetak://join/{OTHER_CODE}");
    let question = format!("Leave {OP} and join {OTHER}?");
    assert_eq!(tray.link(&other, false).await, [&*question]);
    assert_eq!(members(&hub, CODE), 2, "Cancel changes nothing");
    assert_eq!(tray.link(&other, true).await, [question]);
    eventually("the other op", async || {
        (members(&hub, OTHER_CODE) == 2).then_some(())
    })
    .await;
    assert_eq!(members(&hub, CODE), 0);
    tray.stop().await;
    assert_eq!(members(&hub, OTHER_CODE), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agreement_counts_only_for_what_was_asked() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    add_other(&hub);
    let tray = Tray::start(&pc, &hub, no_game());
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    hub.member("a record", |_, _| true).await;
    // Asked while nothing was shared, answered when the first op was.
    let agreed = Request::Agreed {
        leaving: None,
        join: Join {
            op: OpCode::parse(OTHER).expect("a code"),
            nonce: None,
        },
    };
    let question = format!("Leave {OP} and join {OTHER}?");
    assert_eq!(tray.request(agreed, false).await, [question]);
    assert_eq!(members(&hub, CODE), 2);
    assert_eq!(members(&hub, OTHER_CODE), 0);
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_last_op_is_remembered_and_rejoined_by_the_next_run() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let tray = Tray::start(&pc, &hub, no_game());
    tray.order(Command::Rejoin);
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    tray.notices(1).await;
    tray.order(Command::Leave);
    left(&hub, CODE).await;
    tray.stop().await;

    let tray = Tray::start(&pc, &hub, no_game());
    let last = OpCode::parse(OP);
    tray.shows("the last op", |view| view.last_op == last).await;
    assert_eq!(tray.view().sharing, None, "nothing is joined unasked");
    tray.order(Command::Rejoin);
    hub.member("a record", |_, _| true).await;
    // Again at once: a leave that takes a few tries must not take the new records away.
    hub.data().failing_leaves = 3;
    tray.order(Command::Leave);
    tray.order(Command::Rejoin);
    tray.notices(2).await;
    hub.member("the new records", |_, _| true).await;
    for _ in 0..80 {
        assert_eq!(members(&hub, CODE), 2, "the records stay");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_nonce_of_the_link_is_kept_over_rejoining_and_an_update() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let nonce = async |what: &str, nonce: Option<&str>| {
        hub.member(what, |roster, _| {
            roster.get("jn").and_then(|jn| jn.as_str()) == nonce
        })
        .await;
    };
    let tray = Tray::start(&pc, &hub, no_game());
    let link = |query: &str| format!("versetak://join/{CODE}{query}");
    tray.link(&link("?n=first-nonce"), true).await;
    nonce("the link's", Some("first-nonce")).await;
    tray.notices(1).await;
    tray.order(Command::Leave);
    left(&hub, CODE).await;
    tray.order(Command::Rejoin);
    nonce("rejoined", Some("first-nonce")).await;
    // What the person agrees to in between is kept too.
    let asked = tray.link(&link("?n=second-nonce"), true).await;
    assert_eq!(asked, [OTHER_BROWSER]);
    nonce("the other browser", Some("second-nonce")).await;
    tray.stop().await;

    hand_over(&pc, Handover::Op(OpCode::parse(OP).expect("a code")));
    let tray = Tray::start(&pc, &hub, no_game());
    tray.order(Command::Updated(OpCode::parse(OP)));
    nonce("after an update", Some("second-nonce")).await;
    tray.notices(2).await;
    tray.order(Command::Leave);
    left(&hub, CODE).await;
    // A new link without a nonce, and it is forgotten.
    tray.link(&link(""), true).await;
    nonce("no nonce", None).await;
    tray.notices(3).await;
    tray.stop().await;
    let settings = Settings::load(&pc.path(r"local\settings.json"));
    assert_eq!(settings.last_op, OpCode::parse(OP));
    assert_eq!(settings.last_nonce, None);
    let log = log_text(&pc.path(r"local\versetak.log"));
    assert!(!log.contains("-nonce"), "{log}");
}

const OTHER_BROWSER: &str = "Did you just press SHARE MY STATUS?";

#[tokio::test(flavor = "multi_thread")]
async fn another_browser_s_link_changes_nothing_before_the_person_agrees() {
    // The op was joined with a browser's link, or with one that names none.
    for (query, nonce) in [("?n=first-nonce", Some("first-nonce")), ("", None)] {
        let (pc, hub) = (Pc::new(), Hub::with_op().await);
        let tray = Tray::start(&pc, &hub, no_game());
        tray.link(&format!("versetak://join/{CODE}{query}"), true)
            .await;
        hub.member("a record", |_, _| true).await;
        tray.notices(1).await;
        let file = pc.path(r"local\settings.json");
        // Saved only after the notice.
        eventually("the settings", async || {
            (Settings::load(&file).last_op == OpCode::parse(OP)).then_some(())
        })
        .await;
        let settings = || text(&file);
        let (record, kept) = (hub.op(CODE).expect("the op").roster, settings());
        let sent = record["uid1"].get("jn").and_then(|jn| jn.as_str());
        assert_eq!(sent, nonce);

        let rosters = || {
            let writes = hub.record_writes("roster").into_iter();
            writes.map(|w| w.body).collect::<Vec<_>>()
        };
        let before = rosters();
        let link = Link::parse(&format!("versetak://join/{CODE}?n=other-nonce"));
        let mut request = Request::Link(link.expect("a link"));
        let unchanged = || {
            // Longer than the slow record's pace, while the question is on the screen.
            std::thread::sleep(Duration::from_millis(1500));
            assert_eq!(hub.op(CODE).expect("the op").roster, record);
            assert_eq!(rosters(), before, "nothing else was sent");
            assert_eq!(settings(), kept);
        };
        let delivery = deliver(&tray.pipe, &mut request, |question| {
            assert_eq!(question.title, OTHER_BROWSER);
            assert!(question.text.starts_with("You are already sharing in op"));
            unchanged();
            false
        });
        assert_eq!(delivery.await, Delivery::Done);
        unchanged();

        assert_eq!(tray.request(request, true).await, [OTHER_BROWSER]);
        hub.member("the other one", |roster, _| roster["jn"] == "other-nonce")
            .await;
        tray.stop().await;
    }
}

/// Who agreed to join has not agreed to another browser for an op that was joined meanwhile.
#[tokio::test(flavor = "multi_thread")]
async fn an_agreement_to_join_is_none_to_another_browser() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let tray = Tray::start(&pc, &hub, no_game());
    tray.link(&format!("versetak://join/{CODE}?n=first-nonce"), true)
        .await;
    hub.member("a record", |_, _| true).await;
    let agreed = Request::Agreed {
        leaving: None,
        join: Join {
            op: OpCode::parse(OP).expect("a code"),
            nonce: Some("other-nonce".to_owned()),
        },
    };
    assert_eq!(tray.request(agreed, false).await, [OTHER_BROWSER]);
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_last_board_opens_without_sharing() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let settings = Settings {
        last_op: OpCode::parse(OP),
        ..Settings::default()
    };
    let file = pc.path(r"local\settings.json");
    settings.save(&file).expect("the last op");
    let tray = Tray::start(&pc, &hub, no_game());
    let pages = async |count: usize| {
        eventually("the page", async || {
            let pages = tray.screen.seen().pages.clone();
            (pages.len() == count).then_some(pages)
        })
        .await
    };
    let link = format!("http://view.test/#r={CODE}");
    tray.order(Command::OpenLast);
    assert_eq!(pages(1).await, [&*link], "nobody is known yet");
    tray.order(Command::BoardFailed);
    let failed = "The board could not be opened in your browser. Try again.";
    assert_eq!(tray.notices(1).await, [failed]);
    assert_eq!(tray.view().sharing, None);
    assert!(hub.data().seen.is_empty(), "nothing is sent");
    assert_eq!(hub.data().accounts, 0);

    tray.order(Command::Rejoin);
    hub.member("a record", |_, _| true).await;
    tray.order(Command::OpenLast);
    tray.order(Command::Leave);
    left(&hub, CODE).await;
    tray.order(Command::OpenLast);
    let mine = format!("{link}&me=uid1");
    assert_eq!(pages(2).await, [link, mine], "not while it shares");
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_op_that_ends_is_noticed_and_forgotten() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let tray = Tray::start(&pc, &hub, no_game());
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    hub.member("a record", |_, _| true).await;
    tray.notices(1).await;
    hub.end(CODE);
    pc.change_shard("pub_test_2");
    let ended = "That op has ended. VerseTAK stopped sharing.";
    let notices = tray.notices(2).await;
    assert_eq!(notices.last().map(String::as_str), Some(ended));
    tray.shows("nothing to rejoin", |view| *view == View::default())
        .await;

    tray.link(&format!("versetak://join/{OTHER_CODE}"), true)
        .await;
    let missing = "There is no such op. Check the link with whoever sent it.";
    let notices = tray.notices(3).await;
    assert_eq!(notices.last().map(String::as_str), Some(missing));
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn telemetry_that_is_off_is_said_once_a_session() {
    let (pc, hub, game) = (Pc::new(), Hub::with_op().await, game().await);
    let tray = Tray::start_as_is(&pc, &hub, game.addr().port());
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    tray.shows("telemetry is off", |view| {
        view.sharing
            .as_ref()
            .is_some_and(|sharing| sharing.game == GameLink::NoPassphrase)
    })
    .await;
    let mut notices = tray.notices(2).await;
    notices.sort();
    assert_eq!(notices, [TELEMETRY, STARTED]);
    // The connection comes and goes, which is news of the same state.
    hub.data().failing = true;
    pc.change_shard("pub_test_2");
    let hub_ok = |wanted| {
        move |view: &View| {
            view.sharing
                .as_ref()
                .is_some_and(|s| (s.hub == HubLink::Taking) == wanted)
        }
    };
    tray.shows("no connection", hub_ok(false)).await;
    hub.data().failing = false;
    tray.shows("connected again", hub_ok(true)).await;
    assert_eq!(tray.screen.seen().notices.len(), 2);
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn each_install_without_telemetry_is_said_once() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let tray = Tray::start_as_is(&pc, &hub, no_game());
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    let count = |name: &str| {
        let part = format!("Game Telemetry is off in {name}.");
        let seen = tray.screen.seen();
        seen.notices.iter().filter(|n| n.starts_with(&part)).count()
    };
    let told = async |name: &str| {
        eventually(name, async || (count(name) == 1).then_some(())).await;
    };
    told("LIVE").await;
    // The person starts the other install, and later the first again.
    pc.add_channel("HOTFIX", "pub_test_hotfix", PASS);
    fs::remove_dir_all(pc.path(r"HOTFIX\USER")).expect("no passphrase");
    tray.order(Command::GameFolder(pc.path("")));
    told("HOTFIX").await;
    pc.change_shard("pub_test_2");
    tray.order(Command::GameFolder(pc.path("")));
    tray.shows("the first again", |view| {
        let sharing = view.sharing.as_ref();
        sharing.is_some_and(|s| {
            s.channel.as_deref() == Some("LIVE") && s.game == GameLink::NoPassphrase
        })
    })
    .await;
    assert_eq!((count("LIVE"), count("HOTFIX")), (1, 1));
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_game_found_by_searching_and_a_choice_that_is_away_are_said_once() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    pc.set_passphrase("LIVE", PASS);
    let (memory, away) = (pc.path(r"local\game-folder.txt"), pc.path("away"));
    fs::write(&memory, away.display().to_string()).expect("the choice");
    let root = pc.path("");
    let place = memory.clone();
    let installs = move || {
        let root = root.clone();
        Installs::searching(place.clone(), root.join("stock"), move || {
            vec![root.clone()]
        })
    };
    let tray = Tray::start_with(&pc, &hub, no_game(), installs, memory.clone());
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    let mut notices = tray.notices(3).await;
    notices.sort();
    let live = pc.path("LIVE");
    let missing = format!(
        "Star Citizen is not in the folder you chose ({}) right now. VerseTAK is checking the \
         usual install folders instead.",
        away.display()
    );
    let searched = format!(
        "VerseTAK found Star Citizen in {} and is using it. Right-click the icon › Find the game \
         folder… to change that.",
        live.display()
    );
    assert_eq!(notices, [STARTED, &missing, &searched]);
    tray.order(Command::CopyDiagnostics);
    assert_eq!(tray.notices(4).await.len(), 4);
    let copied = tray.screen.seen().copied[0].clone();
    assert!(copied.contains("found by searching"), "{copied}");
    assert!(
        copied.contains("The game is not in the chosen folder: "),
        "{copied}"
    );
    tray.stop().await;
    let kept = fs::read_to_string(&memory).expect("the choice");
    assert_eq!(kept, away.display().to_string());
    let log = log_text(&pc.path(r"local\versetak.log"));
    assert!(log.contains("old, found by searching)"), "{log}");
}

/// A PC with an old install in the stock root and one in a usual place that is running, and a tray
/// program on it.
fn two_drives(pc: &Pc, hub: &Hub, telemetry_port: u16) -> Tray {
    let root = pc.path("");
    let memory = pc.path("game-folder.txt");
    let place = memory.clone();
    let installs = move || {
        let usual = root.join("usual");
        Installs::searching(place.clone(), root.join("stock"), move || {
            vec![usual.clone()]
        })
    };
    Tray::start_with(pc, hub, telemetry_port, installs, memory)
}

fn move_game(pc: &Pc) {
    for name in ["stock", "usual"] {
        fs::create_dir(pc.path(name)).expect("folder");
    }
    pc.set_passphrase("LIVE", PASS);
    pc.add_channel("HOTFIX", "pub_test_hotfix", PASS);
    fs::rename(pc.path("LIVE"), pc.path(r"stock\LIVE")).expect("move");
    fs::rename(pc.path("HOTFIX"), pc.path(r"usual\HOTFIX")).expect("move");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_game_that_seems_to_run_elsewhere_is_asked_about_and_read_after_a_yes() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    move_game(&pc);
    pc.age_log(r"stock\LIVE", 13);
    let tray = two_drives(&pc, &hub, no_game());
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    let (other, trusted) = (pc.path(r"usual\HOTFIX"), pc.path(r"stock\LIVE"));
    eventually("the question", async || {
        let seen = tray.screen.seen();
        (seen.folders == [(other.clone(), trusted.clone())]).then_some(())
    })
    .await;
    // Until it is answered nothing changes.
    hub.member("the trusted one", |roster, _| roster["ch"] == "LIVE")
        .await;
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert_eq!(hub.op(CODE).expect("the op").roster["uid1"]["ch"], "LIVE");
    assert_eq!(tray.screen.seen().folders.len(), 1, "asked once");
    assert!(!pc.path("game-folder.txt").exists());

    tray.order(Command::FolderAnswer {
        dir: other.clone(),
        choice: FolderChoice::Use,
    });
    hub.member("the other one", |roster, _| roster["ch"] == "HOTFIX")
        .await;
    let choice = fs::read_to_string(pc.path("game-folder.txt")).expect("the choice");
    assert_eq!(choice, other.display().to_string());
    let notices = tray.screen.seen().notices.join("\n");
    assert!(notices.contains("Game folder set."), "{notices}");
    assert!(!notices.contains("VerseTAK is reading"), "it is chosen now");
    tray.stop().await;
    let log = log_text(&pc.path(r"local\versetak.log"));
    assert!(log.contains("the game seems to run from ") && log.contains(" instead? Use it"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_yes_counts_at_once_while_the_game_is_connected() {
    let (pc, hub, game) = (Pc::new(), Hub::with_op().await, game().await);
    // Both folders have the same passphrase, as after a copy.
    move_game(&pc);
    pc.age_log(r"stock\LIVE", 13);
    let tray = two_drives(&pc, &hub, game.addr().port());
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    hub.member("connected by way of the old folder", |roster, vitals| {
        roster["ch"] == "LIVE" && vitals["hp"] == 52
    })
    .await;
    eventually("the question", async || {
        (tray.screen.seen().folders.len() == 1).then_some(())
    })
    .await;
    let answered = Instant::now();
    tray.order(Command::FolderAnswer {
        dir: pc.path(r"usual\HOTFIX"),
        choice: FolderChoice::Use,
    });
    hub.member("connected by way of the chosen one", |roster, vitals| {
        let chosen = roster["ch"] == "HOTFIX" && roster["shard"] == "pub_test_hotfix";
        chosen && roster.get("gl").is_none() && vitals["hp"] == 52
    })
    .await;
    assert!(answered.elapsed() < Duration::from_secs(8), "at once");
    assert_eq!(game.counters().stream_opens, 2);
    // Choosing the same place again is no reason to end the connection.
    tray.order(Command::GameFolder(pc.path(r"usual\HOTFIX")));
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(game.counters().stream_opens, 2);
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn only_a_pressed_no_is_remembered_for_a_folder() {
    for choice in [FolderChoice::NotNow, FolderChoice::No] {
        let (pc, hub) = (Pc::new(), Hub::with_op().await);
        move_game(&pc);
        pc.age_log(r"stock\LIVE", 13);
        let other = pc.path(r"usual\HOTFIX");
        let link = format!("versetak://join/{CODE}");
        let trusted = async || {
            hub.member("the trusted one", |roster, _| roster["ch"] == "LIVE")
                .await;
        };

        let tray = two_drives(&pc, &hub, no_game());
        tray.link(&link, true).await;
        trusted().await;
        let asked = || tray.screen.seen().folders.len();
        eventually("the question", async || (asked() == 1).then_some(())).await;
        // Saved only after the notice.
        eventually("the settings", async || {
            (stored(&pc).last_op == OpCode::parse(OP)).then_some(())
        })
        .await;
        let kept = text(&pc.path(r"local\settings.json"));
        tray.order(Command::FolderAnswer {
            dir: other.clone(),
            choice,
        });
        // Past the next look, and in the next session of the same run.
        tokio::time::sleep(Duration::from_secs(3)).await;
        assert_eq!(asked(), 1, "{choice:?}");
        match choice {
            FolderChoice::No => assert_eq!(stored(&pc).declined, std::slice::from_ref(&other)),
            _ => assert_eq!(text(&pc.path(r"local\settings.json")), kept),
        }
        tray.order(Command::Leave);
        left(&hub, CODE).await;
        tray.link(&link, true).await;
        trusted().await;
        tokio::time::sleep(Duration::from_secs(3)).await;
        assert_eq!(asked(), 1, "{choice:?}");
        tray.stop().await;
        assert!(!pc.path("game-folder.txt").exists());
        tokio::time::sleep(Duration::from_millis(300)).await;

        let tray = two_drives(&pc, &hub, no_game());
        tray.link(&link, true).await;
        trusted().await;
        let asked = || tray.screen.seen().folders.len();
        if choice == FolderChoice::No {
            tokio::time::sleep(Duration::from_secs(3)).await;
            assert_eq!(asked(), 0);
        } else {
            eventually("the question again", async || (asked() == 1).then_some(())).await;
        }
        tray.stop().await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn using_the_other_folder_still_works() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    move_game(&pc);
    pc.age_log(r"stock\LIVE", 13);
    let other = pc.path(r"usual\HOTFIX");
    let link = format!("versetak://join/{CODE}");
    let tray = two_drives(&pc, &hub, no_game());
    tray.link(&link, true).await;
    eventually("the question", async || {
        (tray.screen.seen().folders.len() == 1).then_some(())
    })
    .await;
    tray.order(Command::FolderAnswer {
        dir: other.clone(),
        choice: FolderChoice::Use,
    });
    hub.member("the other one", |roster, _| roster["ch"] == "HOTFIX")
        .await;
    tray.stop().await;
    assert!(stored(&pc).declined.is_empty());
    tokio::time::sleep(Duration::from_millis(300)).await;

    // The next run reads it without a question.
    let tray = two_drives(&pc, &hub, no_game());
    tray.link(&link, true).await;
    hub.member("the chosen one", |roster, _| roster["ch"] == "HOTFIX")
        .await;
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert!(tray.screen.seen().folders.is_empty());
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn nobody_is_asked_while_the_trusted_install_is_in_use() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    move_game(&pc);
    pc.age_log(r"stock\LIVE", 11);
    let tray = two_drives(&pc, &hub, no_game());
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    hub.member("the trusted one", |roster, _| roster["ch"] == "LIVE")
        .await;
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert!(tray.screen.seen().folders.is_empty());
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn windows_shutting_down_is_told_apart_from_quitting() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let tray = Tray::start(&pc, &hub, no_game());
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    hub.member("a record", |_, _| true).await;
    tray.order(Command::WindowsEnds);
    left(&hub, CODE).await;
    tray.stop().await;
    let log = log_text(&pc.path(r"local\versetak.log"));
    assert!(log.contains("quit: Windows logs off") && !log.contains("menu: quit"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_identity_in_the_place_of_a_damaged_one_is_said() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    fs::write(pc.path(r"local\identity.json"), "").expect("an empty file");
    let tray = Tray::start(&pc, &hub, no_game());
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    let notices = tray.notices(2).await;
    let new = "VerseTAK had to start over with a new ID. You may show up twice on the board for a \
               few minutes.";
    assert!(notices.iter().any(|n| n == new), "{notices:?}");
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn recording_is_a_choice_that_is_kept() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let tray = Tray::start(&pc, &hub, no_game());
    tray.order(Command::ToggleRecord);
    tray.shows("the tick", |view| view.record).await;
    tray.stop().await;
    assert!(Settings::load(&pc.path(r"local\settings.json")).record);

    let tray = Tray::start(&pc, &hub, no_game());
    tray.shows("the tick", |view| view.record).await;
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    hub.member("a record", |_, _| true).await;
    tray.stop().await;
    let recordings = pc.files(r"local\recordings");
    assert_eq!(recordings.len(), 1);
    assert!(!text(&recordings[0]).contains(TOKEN));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_second_start_shows_a_notice_and_an_idle_program_sends_nothing() {
    let (pc, hub, game) = (Pc::new(), Hub::with_op().await, game().await);
    let tray = Tray::start(&pc, &hub, game.addr().port());
    for request in [
        Request::Again,
        Request::Link(Link::Leave),
        Request::Link(Link::Open),
    ] {
        assert!(tray.request(request, true).await.is_empty());
    }
    let running = "VerseTAK is already running in the tray";
    assert_eq!(tray.notices(1).await, [running]);
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(hub.data().accounts, 0);
    assert!(hub.data().seen.is_empty() && tray.screen.seen().pages.is_empty());
    assert_eq!(game.counters().stream_opens, 0);
    let files = ["tray-pipe.txt", "versetak.log"].map(|name| pc.path("local").join(name));
    assert_eq!(pc.files("local"), files, "and writes nothing else");
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_game_that_is_not_found_is_said_and_shown() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    fs::remove_dir_all(pc.path("LIVE")).expect("remove");
    let tray = Tray::start_as_is(&pc, &hub, no_game());
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    let notices = tray.notices(2).await;
    let told = |notice: &&String| notice.contains("could not find Star Citizen");
    assert_eq!(notices.iter().filter(told).count(), 1, "{notices:?}");
    tray.shows("not found", |view| {
        let menu = view.menu();
        let status = format!("Sharing: {OP} · Star Citizen not found");
        menu.first() == Some(&Item::Status(status))
    })
    .await;
    hub.member("no game", |roster, _| roster["gl"] == "nogame")
        .await;
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_chosen_game_folder_is_checked_and_used_at_once() {
    let (pc, hub, game) = (Pc::new(), Hub::with_op().await, game().await);
    pc.set_passphrase("LIVE", PASS);
    fs::create_dir(pc.path("elsewhere")).expect("folder");
    fs::rename(pc.path("LIVE"), pc.path(r"elsewhere\LIVE")).expect("move");
    let tray = Tray::start_as_is(&pc, &hub, game.addr().port());
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    tray.notices(2).await;
    tray.order(Command::GameFolder(pc.path("run")));
    assert_eq!(tray.notices(3).await[2], "not the game");
    // Into the pause after the third try, which comes after 6 s and before the next after 14 s.
    tokio::time::sleep(Duration::from_secs(7)).await;
    let started = Instant::now();
    tray.order(Command::GameFolder(pc.path("elsewhere")));
    let chosen = "Game folder set. VerseTAK follows whichever version of the game you start from \
                  there (LIVE, PTU, HOTFIX).";
    assert_eq!(tray.notices(4).await[3], chosen);
    hub.member("the game's values", |roster, vitals| {
        roster["ch"] == "LIVE" && vitals["hp"] == 52
    })
    .await;
    assert!(started.elapsed() < Duration::from_secs(4), "at once");
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_search_that_hangs_is_given_up_and_quit_works() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let (hold, held) = std::sync::mpsc::channel::<()>();
    let held = Mutex::new(held);
    let find = move || {
        let _ = held.lock().expect("held").recv();
        Vec::new()
    };
    let tray = Tray::start_finding(&pc, &hub, no_game(), find, pc.path("chosen.txt"));
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    tray.stop().await;
    drop(hold);
    assert_eq!(hub.data().accounts, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_request_whose_sender_has_gone_is_dropped() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let tray = Tray::start(&pc, &hub, no_game());
    let join = Join {
        op: OpCode::parse(OP).expect("a code"),
        nonce: None,
    };
    let agreed = Request::Agreed {
        leaving: None,
        join,
    };
    for request in [agreed, Request::Again] {
        let (sender, gone) = tokio::sync::oneshot::channel();
        drop(gone);
        tray.order(Command::Request(request, sender));
    }
    // Comes after them.
    tray.order(Command::ToggleRecord);
    tray.shows("the tick", |view| view.record).await;
    assert_eq!(tray.view().sharing, None);
    assert!(tray.screen.seen().notices.is_empty());
    assert_eq!(hub.data().accounts, 0);
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn it_is_joining_until_the_hub_has_the_first_record() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let tray = Tray::start(&pc, &hub, no_game());
    let joined =
        |wanted| move |view: &View| view.sharing.as_ref().is_some_and(|s| s.joined == wanted);
    hub.data().delay = Duration::from_millis(700);
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    tray.shows("joining", joined(false)).await;
    assert_eq!(tray.view().tooltip(), format!("VerseTAK: Joining {OP}…"));
    assert!(tray.screen.seen().notices.is_empty());
    tray.shows("sharing", joined(true)).await;
    assert_eq!(tray.notices(1).await, [STARTED]);
    assert_eq!(hub.op(CODE).expect("the op").roster.len(), 1);
    // A connection that fails later does not make it joining again.
    hub.data().delay = Duration::ZERO;
    hub.data().failing = true;
    pc.change_shard("pub_test_2");
    tray.shows("no connection", |view| {
        view.sharing
            .as_ref()
            .is_some_and(|s| s.hub == HubLink::Silent && s.joined)
    })
    .await;
    hub.data().failing = false;
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn failures_are_said_once_a_session() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let tray = Tray::start(&pc, &hub, no_game());
    // A file where the folder for recordings would be, and a folder where the settings would be.
    fs::write(pc.path("local").join("recordings"), "").expect("file");
    fs::create_dir(pc.path("local").join("settings.json")).expect("folder");
    let count = |part: &str| {
        let seen = tray.screen.seen();
        seen.notices.iter().filter(|n| n.contains(part)).count()
    };
    tray.order(Command::Welcome);
    tray.order(Command::ToggleRecord);
    tray.shows("the tick", |view| view.record).await;
    assert_eq!(count("could not save its settings"), 1);
    let log = log_text(&pc.path(r"local\versetak.log"));
    assert!(log.contains(" the settings could not be saved"), "{log}");
    assert_eq!(tray.screen.seen().boxes.len(), 1, "the first start's box");
    for session in 1..=2 {
        tray.order(Command::Join(Join {
            op: OpCode::parse(OP).expect("a code"),
            nonce: None,
        }));
        eventually("the notice", async || {
            (count("This session is not recorded") == session).then_some(())
        })
        .await;
        hub.member("sharing all the same", |_, _| true).await;
        tray.order(Command::BoardFailed);
        tray.order(Command::BoardFailed);
        if session == 1 {
            tray.order(Command::Leave);
        } else {
            hub.end(CODE);
            pc.change_shard("pub_test_2");
        }
        tray.shows("not sharing", |view| view.sharing.is_none())
            .await;
        assert_eq!(count("board could not be opened"), session);
        assert_eq!(count("This session is not recorded"), session);
    }
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_diagnostics_are_copied_with_the_log_and_no_secret() {
    let (pc, hub, game) = (Pc::new(), Hub::with_op().await, game().await);
    let tray = Tray::start(&pc, &hub, game.addr().port());
    tray.order(Command::CopyDiagnostics);
    let copied = "Diagnostics copied. Paste them to whoever is helping you.";
    assert_eq!(tray.notices(1).await, [copied]);
    tray.link(&format!("versetak://join/{CODE}?n=first-nonce"), true)
        .await;
    hub.member("the game's values", |_, vitals| vitals["hp"] == 52)
        .await;
    tray.shows("live", |view| {
        let sharing = view.sharing.as_ref();
        sharing.is_some_and(|sharing| sharing.game == GameLink::Live)
    })
    .await;
    tray.order(Command::CopyDiagnostics);
    assert_eq!(tray.notices(3).await[2], copied);
    let texts = tray.screen.seen().copied.clone();
    let [idle, sharing] = &texts[..] else {
        panic!("{texts:?}");
    };
    for line in ["Identity: none", "Sharing: not sharing", "<- active"] {
        assert!(idle.contains(line), "{line}: {idle}");
    }
    for line in [
        "Identity: uid1 (new in this session)",
        "Game: live",
        "Sharing: hub connected; install LIVE; telemetry: live",
        "another start asks: join op K7QM-****-****, and the person agreed",
        "menu: copy diagnostics",
        "LIVE: Game.log ",
        "<- read by this session",
        "install: LIVE is the active one; found ",
        "identity: there is no file",
        "hub: op K7QM-****-**** is open",
        "hub: takes the records",
        "telemetry: receiving from LIVE",
    ] {
        assert!(sharing.contains(line), "{line}: {sharing}");
    }
    tray.stop().await;
    let log = log_text(&pc.path(r"local\versetak.log"));
    assert!(
        log.contains("hub: left the op, the records are gone"),
        "{log}"
    );
    assert!(log.contains("sharing: ended: left"), "{log}");
    assert!(!log.contains("HTTP 200"), "no status that was not seen");
    assert!(
        log.contains("menu: quit") && log.ends_with("ended: left\n"),
        "{log}"
    );
    for secret in [
        PASS,
        TOKEN,
        "auth=",
        "first-nonce",
        OP,
        CODE,
        "web-key",
        "TESTPILOT",
    ] {
        assert!(
            !sharing.contains(secret) && !log.contains(secret),
            "{secret}"
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_identity_that_cannot_be_saved_is_said_once() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let tray = Tray::start(&pc, &hub, no_game());
    for name in ["identity.tmp", "identity.copy.tmp"] {
        fs::create_dir(pc.path("local").join(name)).expect("folder");
    }
    for joined in 1..=2 {
        tray.link(&format!("versetak://join/{CODE}"), true).await;
        hub.member("a record", |_, _| true).await;
        // One notice for each session, and one for the identity.
        tray.notices(joined + 1).await;
        tray.order(Command::Leave);
        left(&hub, CODE).await;
    }
    let unsaved =
        "VerseTAK could not save its ID. You may show up twice on the board after a restart.";
    let screen = tray.screen.clone();
    tray.stop().await;
    let seen = screen.seen();
    let count = seen.notices.iter().filter(|n| *n == unsaved).count();
    assert_eq!(count, 1, "{:?}", seen.notices);
}

/// A tray program that updates from `releases`. Its own file says "running". What it started comes
/// out of the receiver; `starts` says whether the new program can be started.
fn updating(
    pc: &Pc,
    hub: &Hub,
    releases: &Releases,
    starts: bool,
) -> (Tray, std::sync::mpsc::Receiver<Option<String>>) {
    let new = starts.then(NewProgram::default);
    updating_to(pc, hub, releases, new, Duration::from_millis(200))
}

const HOUR: Duration = Duration::from_secs(3600);

/// The same with this new program, if it can be started, which has to stay up for so long.
fn updating_to(
    pc: &Pc,
    hub: &Hub,
    releases: &Releases,
    new: Option<NewProgram>,
    stays_up: Duration,
) -> (Tray, std::sync::mpsc::Receiver<Option<String>>) {
    updating_after(pc, hub, releases, new, stays_up, HOUR)
}

/// The same with this time after a daily look that failed in which there is no other one.
fn updating_after(
    pc: &Pc,
    hub: &Hub,
    releases: &Releases,
    new: Option<NewProgram>,
    stays_up: Duration,
    again_after: Duration,
) -> (Tray, std::sync::mpsc::Receiver<Option<String>>) {
    updating_within(pc, hub, releases, new, stays_up, again_after, HOUR)
}

/// The same with this time after a look in which an agreement needs no other look.
fn updating_within(
    pc: &Pc,
    hub: &Hub,
    releases: &Releases,
    new: Option<NewProgram>,
    stays_up: Duration,
    again_after: Duration,
    agreed_within: Duration,
) -> (Tray, std::sync::mpsc::Receiver<Option<String>>) {
    let times = [stays_up, again_after, agreed_within, HOUR];
    updating_timed(pc, hub, releases, new, times)
}

/// The same with this time as the last after which the program from before the update goes.
fn updating_timed(
    pc: &Pc,
    hub: &Hub,
    releases: &Releases,
    new: Option<NewProgram>,
    [stays_up, again_after, agreed_within, keeps_old]: [Duration; 4],
) -> (Tray, std::sync::mpsc::Receiver<Option<String>>) {
    pc.set_passphrase("LIVE", PASS);
    let app = pc.path("app");
    fs::create_dir_all(&app).expect("folder");
    let exe = app.join("versetak.exe");
    if !exe.exists() {
        fs::write(&exe, "running").expect("file");
    }
    let (started, starting) = std::sync::mpsc::channel();
    let updates = Updates {
        source: releases.source(),
        exe,
        folder: pc.path(r"local\update"),
        start: Box::new(move |_, op| {
            let Some(new) = &new else {
                return Err(std::io::ErrorKind::PermissionDenied.into());
            };
            let running = new.start()?;
            let _ = started.send(op.map(OpCode::to_string));
            Ok(running)
        }),
        stays_up,
        again_after,
        agreed_within,
        keeps_old,
    };
    let installs = pc.installs();
    let tray = Tray::start_updating(
        pc,
        hub,
        no_game(),
        move || installs.clone(),
        pc.path("chosen.txt"),
        Some(updates),
    );
    (tray, starting)
}

/// What the program's file says; nothing in the moment of an update when there is no such file.
fn program(pc: &Pc) -> String {
    fs::read_to_string(pc.path(r"app\versetak.exe")).unwrap_or_default()
}

const OUT: &str = "VerseTAK 9.0.0 is out. Right-click the icon › Update to 9.0.0.";

#[tokio::test(flavor = "multi_thread")]
async fn an_update_is_offered_at_joining_and_takes_the_op_along() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let releases = Releases::with("9.0.0", b"new program").await;
    let (mut tray, starting) = updating(&pc, &hub, &releases, true);
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(releases.requests().await, 0, "an idle program asks nothing");

    tray.link(&format!("versetak://join/{CODE}"), true).await;
    assert_eq!(tray.notices(2).await, [STARTED, OUT]);
    tray.shows("the offer", |view| matches!(view.update, Update::Out(_)))
        .await;
    let asked = releases.requests().await;
    assert_eq!(asked, 2, "nothing is downloaded yet");
    assert_eq!(program(&pc), "running");

    tray.order(Command::Update);
    eventually("the question", async || {
        (tray.screen.seen().questions == 1).then_some(())
    })
    .await;
    assert_eq!(releases.requests().await, asked + 2, "only looked again");
    tray.order(Command::UpdateAnswer { agreed: true });
    let ended = tokio::time::timeout(Duration::from_secs(10), &mut tray.running);
    ended.await.expect("it ends").expect("a clean end");
    assert_eq!(starting.try_recv(), Ok(Some(OP.to_owned())));
    assert_eq!(members(&hub, CODE), 0, "it left first");
    assert_eq!(program(&pc), "new program");
    assert_eq!(text(&pc.path(r"app\versetak.old.exe")), "running");
    assert_eq!(pc.files("app").len(), 2);
    assert!(pc.files(r"local\update").is_empty());
    let log = log_text(&pc.path(r"local\versetak.log"));
    for line in [
        "update: asking for the newest version, as once a day",
        "update: 9.0.0 is out",
        "update: fetching 9.0.0",
        "update: 9.0.0 is checked and in place",
    ] {
        assert!(log.contains(line), "{line}: {log}");
    }
    assert!(!log.contains(CODE) && !log.contains(OP) && !log.contains("://"));

    // The new program goes back to the op, and does not ask again on the same day.
    drop(tray);
    // The pipe's place is free a moment after the program has ended.
    tokio::time::sleep(Duration::from_millis(300)).await;
    let requests = releases.requests().await;
    let (tray, _starting) = updating(&pc, &hub, &releases, true);
    tray.order(Command::Updated(OpCode::parse(OP)));
    hub.member("the rejoin", |_, _| true).await;
    let now = concat!("VerseTAK is now ", env!("CARGO_PKG_VERSION"), ".");
    assert_eq!(tray.notices(2).await, [now, STARTED]);
    assert_eq!(releases.requests().await, requests);
    assert_eq!(text(&pc.path(OLD)), "running", "there to go back to");
    tray.stop().await;
}

/// The program from before the last update.
const OLD: &str = r"app\versetak.old.exe";

/// Waits until the log says so.
async fn old_is_deleted(pc: &Pc) {
    eventually("the end of the old program", async || {
        let count = logged(pc, "update: the old program is deleted").await;
        (count > 0).then_some(())
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_old_program_goes_once_the_new_one_was_in_the_tray_for_a_while() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let releases = Releases::with("9.0.0", b"new program").await;
    fs::create_dir(pc.path("app")).expect("folder");
    fs::write(pc.path(OLD), "older").expect("file");
    let started = Instant::now();
    let keeps = Duration::from_secs(2);
    let times = [Duration::from_millis(200), HOUR, HOUR, keeps];
    let (tray, _starting) = updating_timed(&pc, &hub, &releases, None, times);
    tokio::time::sleep(Duration::from_millis(700)).await;
    if started.elapsed() < keeps {
        assert!(pc.path(OLD).exists(), "it goes too early");
    }
    old_is_deleted(&pc).await;
    assert!(started.elapsed() >= keeps);
    assert!(!pc.path(OLD).exists());
    assert_eq!(program(&pc), "running");
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn after_a_quit_the_old_program_s_time_starts_again_and_an_update_still_works() {
    for updates in [false, true] {
        let (pc, hub) = (Pc::new(), Hub::with_op().await);
        let releases = Releases::with("9.0.0", b"new program").await;
        fs::create_dir(pc.path("app")).expect("folder");
        fs::write(pc.path(OLD), "older").expect("file");
        let keeps = Duration::from_secs(2);
        let start = || {
            let new = Some(NewProgram::default());
            let times = [Duration::from_millis(200), HOUR, HOUR, keeps];
            updating_timed(&pc, &hub, &releases, new, times)
        };
        let (tray, _starting) = start();
        tokio::time::sleep(Duration::from_millis(500)).await;
        tray.stop().await;
        assert_eq!(text(&pc.path(OLD)), "older");
        // The pipe's place is free a moment after the program has ended.
        tokio::time::sleep(Duration::from_millis(300)).await;

        let started = Instant::now();
        let (mut tray, _starting) = start();
        if updates {
            tray.order(Command::Update);
            tray.notices(1).await;
            tray.order(Command::Update);
            ends(&mut tray).await;
            assert_eq!(program(&pc), "new program");
            assert_eq!(text(&pc.path(OLD)), "running");
        } else {
            old_is_deleted(&pc).await;
            assert!(started.elapsed() >= keeps, "counted from this start");
            assert!(!pc.path(OLD).exists());
            tray.stop().await;
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_update_while_the_older_program_is_still_there_takes_its_place() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let releases = Releases::with("9.0.0", b"new program").await;
    fs::create_dir(pc.path("app")).expect("folder");
    fs::write(pc.path(OLD), "older").expect("file");
    let (mut tray, _starting) = updating(&pc, &hub, &releases, true);
    tray.order(Command::Update);
    tray.notices(1).await;
    tray.order(Command::Update);
    ends(&mut tray).await;
    assert_eq!(program(&pc), "new program");
    assert_eq!(text(&pc.path(OLD)), "running", "the one from just before");
}

/// In the op, with 1.5 s in place of the minute after which the person is told of an outage.
async fn sharing_and_soon_told(pc: &Pc, hub: &Hub) -> Tray {
    pc.set_passphrase("LIVE", PASS);
    let installs = pc.installs();
    let (find, memory) = (move || installs.clone(), pc.path("chosen.txt"));
    let times = [Duration::from_secs(15), Duration::from_millis(1500)];
    let tray = Tray::start_timed(pc, hub, no_game(), find, memory, None, times);
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    tray.shows("sharing", View::is_live).await;
    tray
}

const REFUSES: &str = "The hub is not accepting your status right now, so the board may not show it. VerseTAK keeps trying. If this goes on, look for an update in VerseTAK's menu.";

/// Whatever the hub says no to, nobody is sent to look at their internet connection.
#[tokio::test(flavor = "multi_thread")]
async fn a_hub_that_refuses_the_status_or_the_account_is_told_apart_from_an_outage() {
    for account in [false, true] {
        let (pc, hub) = (Pc::new(), Hub::with_op().await);
        // Every write asks for a new token.
        hub.data().short_tokens = true;
        let tray = sharing_and_soon_told(&pc, &hub).await;
        let refuses = |on: bool| {
            let mut data = hub.data();
            if account {
                data.disabled = on;
            } else {
                data.refuses_records = on;
            }
        };
        refuses(true);
        pc.change_shard("pub_test_2");
        tray.shows("the refusal", |view| !view.is_live()).await;
        assert_eq!(
            tray.view().tooltip(),
            format!("VerseTAK: the hub is not accepting your status · {OP}")
        );
        let tries = || hub.data().refreshes;
        let before = tries();
        eventually("another try", async || (tries() > before + 1).then_some(())).await;
        assert_eq!(tray.notices(2).await, [STARTED, REFUSES], "{account}");
        refuses(false);
        tray.shows("the live icon", View::is_live).await;
        hub.member("the news", |roster, _| roster["shard"] == "pub_test_2")
            .await;
        tray.stop().await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_leave_by_link_offers_no_way_back_that_the_menu_does_not_have() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    hub.data().refuses_records = true;
    let tray = Tray::start(&pc, &hub, no_game());
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    tray.shows("the refusal", |view| {
        view.sharing
            .as_ref()
            .is_some_and(|s| s.hub == HubLink::Refusing)
    })
    .await;
    tray.link("versetak://leave", true).await;
    let told = "You left the op because a link asked VerseTAK to stop sharing. STOP SHARING on the \
                board does that.";
    assert_eq!(tray.notices(1).await, [told]);
    tray.shows("not sharing", |view| view.sharing.is_none())
        .await;
    assert_eq!(tray.view().last_op, None);
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_outage_of_the_hub_is_said_once_and_its_end_is_not() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let tray = sharing_and_soon_told(&pc, &hub).await;
    let unreached = format!("VerseTAK: cannot reach the hub · {OP}");
    let fails = |failing: bool| hub.data().failing = failing;
    for outage in 1..=2 {
        fails(true);
        pc.change_shard(&format!("pub_test_{outage}0"));
        tray.shows("no connection", |view| {
            view.sharing
                .as_ref()
                .is_some_and(|s| s.hub == HubLink::Silent)
        })
        .await;
        tray.shows("the idle icon", |view| !view.is_live()).await;
        assert_eq!(tray.view().tooltip(), unreached);
        // More writes fail meanwhile.
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert_eq!(tray.screen.seen().notices.len(), 1 + outage);
        fails(false);
        tray.shows("the live icon", View::is_live).await;
        assert_eq!(tray.view().tooltip(), format!("VerseTAK: sharing {OP}"));
    }
    let silent = "VerseTAK cannot reach the hub right now, so the board may not show your current \
                  status. It keeps trying. Check your internet connection.";
    assert_eq!(tray.notices(3).await, [STARTED, silent, silent]);
    tray.stop().await;
}

fn op() -> OpCode {
    OpCode::parse(OP).expect("a code")
}

/// A program that an update started with the op `started`, on settings with this handover, which
/// is not in the file when there is none.
async fn rejoins_after_an_update(started: Option<OpCode>, handover: Option<Handover>) -> bool {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let settings = pc.path(r"local\settings.json");
    if let Some(handover) = handover {
        let kept = Settings {
            last_op: Some(op()),
            ..Settings::default()
        };
        kept.save(&settings).expect("the last op");
        hand_over(&pc, handover);
    } else {
        // As 0.2.3 writes it.
        fs::create_dir_all(pc.path("local")).expect("folder");
        fs::write(&settings, json!({"last_op": OP}).to_string()).expect("file");
        assert_eq!(stored(&pc).handover, Handover::Unsaid);
    }
    let tray = Tray::start(&pc, &hub, no_game());
    tray.order(Command::Updated(started));
    // Done only after that.
    tray.order(Command::ToggleRecord);
    tray.shows("the choice", |view| view.record).await;
    let joins = tray.view().sharing.is_some();
    if joins {
        hub.member("the rejoin", |_, _| true).await;
    }
    assert_eq!(stored(&pc).handover, Handover::Nothing, "it is used up");
    assert_eq!(stored(&pc).last_op, Some(op()));
    tray.stop().await;
    assert_eq!(hub.data().accounts > 0, joins);
    joins
}

#[tokio::test(flavor = "multi_thread")]
async fn a_program_started_by_an_update_rejoins_only_the_op_that_it_was_given() {
    let other = OpCode::parse(OTHER);
    let given = || Some(Handover::Op(op()));
    assert!(rejoins_after_an_update(Some(op()), given()).await);
    assert!(rejoins_after_an_update(Some(op()), None).await, "by 0.2.3");
    assert!(!rejoins_after_an_update(Some(op()), Some(Handover::Nothing)).await);
    assert!(!rejoins_after_an_update(other.clone(), given()).await);
    assert!(!rejoins_after_an_update(other, None).await);
    assert!(!rejoins_after_an_update(None, given()).await);
    assert!(!rejoins_after_an_update(None, None).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_plain_start_forgets_a_handover_that_was_left() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let kept = Settings {
        last_op: Some(op()),
        welcomed: true,
        ..Settings::default()
    };
    let settings = pc.path(r"local\settings.json");
    kept.save(&settings).expect("the last op");
    hand_over(&pc, Handover::Op(op()));
    let tray = Tray::start(&pc, &hub, no_game());
    tray.order(Command::Welcome);
    eventually("the end of the handover", async || {
        (stored(&pc).handover == Handover::Nothing).then_some(())
    })
    .await;
    tray.stop().await;
    assert_eq!(stored(&pc).last_op, Some(op()));
    assert_eq!(hub.data().accounts, 0, "nothing is joined");
}

/// The start could not erase it, and the next thing that is saved does.
#[tokio::test(flavor = "multi_thread")]
async fn a_handover_that_a_start_could_not_erase_goes_with_the_next_save() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let kept = Settings {
        last_op: Some(op()),
        ..Settings::default()
    };
    let settings = pc.path(r"local\settings.json");
    kept.save(&settings).expect("the last op");
    hand_over(&pc, Handover::Op(op()));
    // Where the settings are written before they take the place of the old ones.
    let in_the_way = pc.path(r"local\settings.tmp");
    fs::create_dir(&in_the_way).expect("folder");
    let tray = Tray::start(&pc, &hub, no_game());
    let unsaved = "VerseTAK could not save its settings, so after you quit it will not remember \
                   your last op or whether Record sessions was on.";
    assert_eq!(tray.notices(1).await, [unsaved]);
    assert_eq!(stored(&pc).handover, Handover::Op(op()), "still there");

    fs::remove_dir(in_the_way).expect("remove");
    caught_up(&tray).await;
    assert_eq!(stored(&pc).handover, Handover::Nothing);
    assert_eq!(stored(&pc).last_op, Some(op()));
    tray.stop().await;
    assert_eq!(stored(&pc).handover, Handover::Nothing);
    assert_eq!(hub.data().accounts, 0, "nothing is joined");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_update_rejoins_only_the_op_it_was_in() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let releases = Releases::with("0.0.1", b"old").await;
    add_other(&hub);
    let settings = Settings {
        last_op: OpCode::parse(OTHER),
        ..Settings::default()
    };
    settings
        .save(&pc.path(r"local\settings.json"))
        .expect("the last op");
    let (tray, _starting) = updating(&pc, &hub, &releases, true);
    tray.order(Command::Updated(OpCode::parse(OP)));
    tray.order(Command::Updated(None));
    tray.notices(2).await;
    assert_eq!(tray.view().sharing, None);
    assert_eq!(hub.data().accounts, 0);
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_program_that_does_not_start_is_taken_back_and_the_op_joined_again() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let releases = Releases::with("9.0.0", b"new program").await;
    let (tray, _starting) = updating(&pc, &hub, &releases, false);
    tray.link(&format!("versetak://join/{CODE}?n=first-nonce"), true)
        .await;
    tray.notices(2).await;
    tray.order(Command::UpdateAnswer { agreed: true });
    let failed = "The update could not be installed. VerseTAK is still on the version you had. \
                  Try again, or get the new version from the download page.";
    eventually("the notice", async || {
        let seen = tray.screen.seen();
        seen.notices.iter().any(|n| n == failed).then_some(())
    })
    .await;
    hub.member("back in the op", |roster, _| roster["jn"] == "first-nonce")
        .await;
    assert_eq!(program(&pc), "running");
    assert_eq!(pc.files("app").len(), 1);
    assert!(matches!(tray.view().update, Update::Out(_)), "to try again");
    tray.stop().await;
}

/// A shared op whose update was agreed to, on a hub that takes the leave only at the third try: so
/// what comes meanwhile comes while the new program is in place and the op is being left.
async fn leaving_for_an_update(
    pc: &Pc,
    hub: &Hub,
    releases: &Releases,
) -> (Tray, std::sync::mpsc::Receiver<Option<String>>) {
    let (tray, starting) = updating(pc, hub, releases, true);
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    assert_eq!(tray.notices(2).await, [STARTED, OUT]);
    hub.data().failing_leaves = 3;
    tray.order(Command::UpdateAnswer { agreed: true });
    eventually("the new program is in place", async || {
        (program(pc) == "new program").then_some(())
    })
    .await;
    (tray, starting)
}

async fn ends(tray: &mut Tray) {
    let ended = tokio::time::timeout(Duration::from_secs(10), &mut tray.running);
    ended.await.expect("it ends").expect("a clean end");
}

#[tokio::test(flavor = "multi_thread")]
async fn quitting_during_an_update_starts_nothing() {
    let quits = [
        (Command::Quit, "menu: quit"),
        (Command::WindowsEnds, "quit: Windows logs off"),
    ];
    for (quit, logged) in quits {
        let (pc, hub) = (Pc::new(), Hub::with_op().await);
        let releases = Releases::with("9.0.0", b"new program").await;
        let (mut tray, starting) = leaving_for_an_update(&pc, &hub, &releases).await;
        tray.order(quit);
        ends(&mut tray).await;
        assert!(starting.try_recv().is_err(), "nothing is started");
        assert_eq!(members(&hub, CODE), 0);
        assert_eq!(program(&pc), "new program", "for the next start");
        assert_eq!(stored(&pc).handover, Handover::Nothing);
        assert_eq!(stored(&pc).last_op, OpCode::parse(OP), "to rejoin later");
        let log = log_text(&pc.path(r"local\versetak.log"));
        assert!(log.contains(logged), "{log}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn leaving_during_an_update_is_not_undone_by_the_new_program() {
    for by_link in [false, true] {
        let (pc, hub) = (Pc::new(), Hub::with_op().await);
        let releases = Releases::with("9.0.0", b"new program").await;
        let (mut tray, starting) = leaving_for_an_update(&pc, &hub, &releases).await;
        if by_link {
            assert!(tray.link("versetak://leave", true).await.is_empty());
        } else {
            tray.order(Command::Leave);
        }
        ends(&mut tray).await;
        let told = tray.screen.seen().notices.iter().any(|n| n == BY_LINK);
        assert_eq!(told, by_link);
        assert_eq!(starting.try_recv(), Ok(None), "started without an op");
        assert_eq!(members(&hub, CODE), 0);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_join_during_an_update_is_not_lost() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let releases = Releases::with("9.0.0", b"new program").await;
    let (mut tray, starting) = leaving_for_an_update(&pc, &hub, &releases).await;
    let pipe = tray.pipe.clone();
    let join = Join {
        op: OpCode::parse(OTHER).expect("a code"),
        nonce: None,
    };
    let mut request = Request::Link(Link::Join(join.clone()));
    let joining = tokio::spawn(async move { deliver(&pipe, &mut request, |_| true).await });
    ends(&mut tray).await;
    assert_eq!(starting.try_recv(), Ok(Some(OP.to_owned())));
    drop(tray);
    // It got no answer from the program that ended, so it goes on to whoever is there next; here
    // that is nobody, and the start that brought it is to join by itself.
    let delivered = joining.await.expect("no panic");
    assert_eq!(delivered, Delivery::Nobody(Some(join)));
}

/// An update that has just started its new program, which has yet to stay up for `stays_up`.
struct Proving {
    pc: Pc,
    hub: Hub,
    tray: Tray,
    new: NewProgram,
    starting: std::sync::mpsc::Receiver<Option<String>>,
    releases: Releases,
}

/// Longer than any test waits, so that the new program never has stayed up long enough.
const NEVER: Duration = Duration::from_secs(600);
const PUT_BACK: [&str; 2] = [
    "the old program is back in place",
    "failed: the new program, 9.0.0, did not stay up",
];

impl Proving {
    /// It shared with an op, and the new program is to go back to that.
    async fn start(stays_up: Duration) -> Proving {
        Proving::start_and(stays_up, None).await
    }

    /// The same, and this command is there before the proof begins.
    async fn start_and(stays_up: Duration, command: Option<Command>) -> Proving {
        let (pc, hub) = (Pc::new(), Hub::with_op().await);
        let releases = Releases::with("9.0.0", b"new program").await;
        let new = NewProgram::default();
        let (tray, starting) = updating_to(&pc, &hub, &releases, Some(new.clone()), stays_up);
        tray.link(&format!("versetak://join/{CODE}?n=first-nonce"), true)
            .await;
        assert_eq!(tray.notices(2).await, [STARTED, OUT]);
        if let Some(command) = command {
            let commands = tray.commands.clone();
            new.at_start(move || commands.send(command).expect("a running program"));
        }
        tray.order(Command::UpdateAnswer { agreed: true });
        let proving = Proving {
            pc,
            hub,
            tray,
            new,
            starting,
            releases,
        };
        assert_eq!(proving.started().await, Some(OP.to_owned()));
        assert_eq!(members(&proving.hub, CODE), 0, "it left first");
        assert_eq!(proving.app(), IN_PLACE);
        proving
    }

    /// The op that the new program is started with next.
    async fn started(&self) -> Option<String> {
        eventually("the start", async || self.starting.try_recv().ok()).await
    }

    fn app(&self) -> Vec<String> {
        app(&self.pc)
    }

    fn steps(&self) -> Vec<String> {
        steps(&self.pc)
    }

    /// The settings on the disk still hold the op that "Rejoin last op" goes back to, and this
    /// handover.
    fn keeps_the_op_and_gives(&self, handover: Handover) {
        let settings = stored(&self.pc);
        assert_eq!(settings.last_op, OpCode::parse(OP));
        assert_eq!(settings.last_nonce.as_deref(), Some("first-nonce"));
        assert_eq!(settings.handover, handover);
    }

    /// After the old program has ended: with the settings that it left, a program that was started
    /// with the op does not join it.
    async fn new_program_stays_out(self) {
        drop(self.tray);
        // The pipe's place is free a moment after the program has ended.
        tokio::time::sleep(Duration::from_millis(300)).await;
        let (tray, _starting) = updating(&self.pc, &self.hub, &self.releases, true);
        tray.order(Command::Updated(OpCode::parse(OP)));
        // Done only after that.
        tray.order(Command::ToggleRecord);
        tray.shows("the choice", |view| view.record).await;
        assert_eq!(tray.view().sharing, None, "nothing is joined");
        assert_eq!(tray.view().last_op, OpCode::parse(OP), "to rejoin");
        assert_eq!(members(&self.hub, CODE), 0);
        tray.stop().await;
    }

    async fn is_back_in_the_op(&self) {
        self.hub
            .member("back in the op", |roster, _| roster["jn"] == "first-nonce")
            .await;
    }
}

/// The files in the program's folder and what they say.
fn app(pc: &Pc) -> Vec<String> {
    let files = pc.files("app").into_iter();
    let mut files: Vec<_> = files
        .map(|file| {
            let name = file.file_name().expect("a name").to_string_lossy();
            format!("{name}: {}", text(&file))
        })
        .collect();
    files.sort();
    files
}

/// What the log says about the update since the new program is in place.
fn steps(pc: &Pc) -> Vec<String> {
    let log = log_text(&pc.path(r"local\versetak.log"));
    let steps = log.lines().filter_map(|line| line.split_once(" update: "));
    let steps = steps.map(|(_, step)| step.to_owned());
    steps
        .skip_while(|step| step != "9.0.0 is checked and in place")
        .skip(1)
        .collect()
}

const IN_PLACE: [&str; 2] = ["versetak.exe: new program", "versetak.old.exe: running"];
const AS_BEFORE: [&str; 1] = ["versetak.exe: running"];

fn stopped() -> String {
    format!(
        "VerseTAK 9.0.0 stopped right after it started, so {} is running again. Try the update \
         again, or get the new version from the download page.",
        env!("CARGO_PKG_VERSION")
    )
}

/// The program has its log alone while it adds a line, and it adds lines while a test reads it.
#[test]
fn a_log_that_is_being_written_is_read_after_the_line() {
    let pc = Pc::new();
    let path = pc.path("versetak.log");
    fs::write(&path, "one\n").expect("file");
    let mut writing = fs::OpenOptions::new()
        .read(true)
        .append(true)
        .open(&path)
        .expect("the log");
    writing.lock().expect("alone");
    let reading = std::thread::spawn(move || log_text(&path));
    // Time for it to come while the file is held. If it comes later, it finds the line all the same.
    std::thread::sleep(Duration::from_millis(200));
    std::io::Write::write_all(&mut writing, b"two\n").expect("a line");
    drop(writing);
    assert_eq!(reading.join().expect("it is read"), "one\ntwo\n");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_program_that_ends_at_once_is_undone_and_the_op_is_rejoined() {
    let mut update = Proving::start(NEVER).await;
    update.new.end();
    assert_eq!(update.tray.notices(3).await[2], stopped());
    update.is_back_in_the_op().await;
    assert_eq!(update.app(), AS_BEFORE);
    let ended = "the new program ended right after it started";
    assert_eq!(update.steps(), [&[ended][..], &PUT_BACK].concat());
    update
        .tray
        .shows("the offer again", |view| {
            matches!(view.update, Update::Out(_))
        })
        .await;
    assert!(update.tray.screen.seen().pages.is_empty(), "no download");
    assert!(update.starting.try_recv().is_err(), "started once");
    update.tray.order(Command::Quit);
    ends(&mut update.tray).await;
    update.keeps_the_op_and_gives(Handover::Nothing);
    update.new_program_stays_out().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_program_whose_file_vanishes_is_undone_and_the_op_is_rejoined() {
    let update = Proving::start(NEVER).await;
    fs::remove_file(update.pc.path(r"app\versetak.exe")).expect("remove");
    assert_eq!(update.tray.notices(3).await[2], stopped());
    update.is_back_in_the_op().await;
    assert_eq!(update.new.stops(), 1, "it was still running");
    assert_eq!(update.app(), AS_BEFORE);
    let gone = "the new program's file is gone right after it started";
    assert_eq!(update.steps(), [&[gone][..], &PUT_BACK].concat());
    assert!(update.tray.screen.seen().pages.is_empty(), "no download");
    update.tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_program_that_stays_up_lets_the_old_one_end() {
    let stays_up = Duration::from_millis(1500);
    let mut update = Proving::start(stays_up).await;
    ends(&mut update.tray).await;
    assert!(update.new.age() >= stays_up, "it waited");
    assert_eq!(update.new.stops(), 0);
    assert_eq!(members(&update.hub, CODE), 0, "the new one rejoins");
    assert_eq!(update.app(), IN_PLACE);
    assert_eq!(update.steps(), [""; 0]);
    assert_eq!(update.tray.screen.seen().notices, [STARTED, OUT]);
    update.keeps_the_op_and_gives(Handover::Op(op()));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_handover_that_cannot_be_saved_is_none() {
    // The proof never ends by itself. A new program that cannot be stopped is left to take over
    // when the person chooses another op than it was started with: here none, or the last one.
    for last in [Command::Leave, Command::Rejoin] {
        let mut update = Proving::start(NEVER).await;
        if matches!(last, Command::Rejoin) {
            update.tray.order(Command::Leave);
            assert_eq!(update.started().await, None);
        }
        update.new.linger();
        // Where the settings are written before they take the place of the old ones.
        let in_the_way = update.pc.path(r"local\settings.tmp");
        fs::create_dir(&in_the_way).expect("folder");
        update.tray.order(last);
        ends(&mut update.tray).await;
        assert!(update.starting.try_recv().is_err(), "not started again");
        let log = log_text(&update.pc.path(r"local\versetak.log"));
        assert!(log.contains("the settings could not be saved"), "{log}");
        fs::remove_dir(in_the_way).expect("remove");
        update.keeps_the_op_and_gives(Handover::Nothing);
        update.new_program_stays_out().await;
    }
}

/// It was started without the op, because the person left, and then wanted it back.
#[tokio::test(flavor = "multi_thread")]
async fn a_rejoin_while_the_new_program_cannot_be_stopped_hands_the_op_over() {
    let mut update = Proving::start(NEVER).await;
    update.tray.order(Command::Leave);
    assert_eq!(update.started().await, None);
    update.new.linger();
    update.tray.order(Command::Rejoin);
    ends(&mut update.tray).await;
    assert_eq!(update.new.stops(), 2);
    assert!(update.starting.try_recv().is_err(), "no third start");
    assert_eq!(update.app(), IN_PLACE);
    assert_eq!(update.steps(), ["the new program could not be stopped"]);
    assert_eq!(members(&update.hub, CODE), 0, "this one does not rejoin");
    assert_eq!(update.tray.screen.seen().notices, [STARTED, OUT]);
    update.keeps_the_op_and_gives(Handover::Op(op()));
}

/// Ends the program with `quit` while the new one proves itself.
async fn ends_while_the_new_program_proves_itself(quit: Command, logged: &str) {
    let mut update = Proving::start(NEVER).await;
    update.tray.order(quit);
    ends(&mut update.tray).await;
    assert_eq!(update.new.stops(), 1);
    assert!(update.starting.try_recv().is_err(), "not started again");
    update.keeps_the_op_and_gives(Handover::Nothing);
    assert_eq!(members(&update.hub, CODE), 0, "nothing rejoins");
    assert_eq!(update.app(), IN_PLACE, "for the next start");
    assert_eq!(update.steps(), [""; 0]);
    assert_eq!(update.tray.screen.seen().notices, [STARTED, OUT]);
    let log = log_text(&update.pc.path(r"local\versetak.log"));
    assert!(log.trim_end().ends_with(logged), "{log}");
}

#[tokio::test(flavor = "multi_thread")]
async fn quitting_while_the_new_program_proves_itself_stops_it_and_ends() {
    ends_while_the_new_program_proves_itself(Command::Quit, " quit").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn windows_ending_while_the_new_program_proves_itself_stops_it_and_ends() {
    let logged = " quit: Windows logs off or shuts down";
    ends_while_the_new_program_proves_itself(Command::WindowsEnds, logged).await;
}

/// Both ways to end the program, and the end of the log after each.
fn quits() -> [(Command, &'static str); 2] {
    [
        (Command::Quit, " quit"),
        (
            Command::WindowsEnds,
            " quit: Windows logs off or shuts down",
        ),
    ]
}

#[tokio::test(flavor = "multi_thread")]
async fn ending_before_the_start_puts_the_old_program_back_when_the_new_file_is_gone() {
    for (quit, logged) in quits() {
        let (pc, hub) = (Pc::new(), Hub::with_op().await);
        let releases = Releases::with("9.0.0", b"new program").await;
        let (mut tray, starting) = leaving_for_an_update(&pc, &hub, &releases).await;
        fs::remove_file(pc.path(r"app\versetak.exe")).expect("remove");
        tray.order(quit);
        ends(&mut tray).await;
        assert!(starting.try_recv().is_err(), "nothing is started");
        assert_eq!(app(&pc), AS_BEFORE);
        assert_eq!(steps(&pc), PUT_BACK[..1]);
        assert_eq!(stored(&pc).handover, Handover::Nothing);
        assert_eq!(stored(&pc).last_op, OpCode::parse(OP), "to rejoin later");
        assert_eq!(members(&hub, CODE), 0, "nothing rejoins");
        let log = log_text(&pc.path(r"local\versetak.log"));
        assert!(log.trim_end().ends_with(logged), "{log}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn ending_during_the_proof_puts_the_old_program_back_when_the_new_file_is_gone() {
    for (quit, logged) in quits() {
        let mut update = Proving::start(NEVER).await;
        let exe = update.pc.path(r"app\versetak.exe");
        update.new.vanish_when_stopped(exe);
        update.tray.order(quit);
        ends(&mut update.tray).await;
        assert!(update.starting.try_recv().is_err(), "not started again");
        assert_eq!(update.app(), AS_BEFORE);
        assert_eq!(update.steps(), PUT_BACK[..1]);
        update.keeps_the_op_and_gives(Handover::Nothing);
        assert_eq!(members(&update.hub, CODE), 0, "nothing rejoins");
        assert_eq!(update.tray.screen.seen().notices, [STARTED, OUT]);
        let log = log_text(&update.pc.path(r"local\versetak.log"));
        assert!(log.trim_end().ends_with(logged), "{log}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn no_second_program_is_started_beside_one_that_cannot_be_stopped() {
    for command in [Command::Leave, Command::Quit, Command::WindowsEnds] {
        let mut update = Proving::start(NEVER).await;
        update.new.linger();
        update.tray.order(command);
        ends(&mut update.tray).await;
        assert_eq!(update.new.stops(), 1);
        assert!(update.starting.try_recv().is_err(), "no second start");
        assert_eq!(update.app(), IN_PLACE);
        assert_eq!(update.steps(), ["the new program could not be stopped"]);
        update.keeps_the_op_and_gives(Handover::Nothing);
        assert_eq!(members(&update.hub, CODE), 0, "nothing rejoins");
        assert_eq!(update.tray.screen.seen().notices, [STARTED, OUT]);
    }
}

/// It was started with the op, and takes the tray although the person left or quit.
#[tokio::test(flavor = "multi_thread")]
async fn a_new_program_that_cannot_be_stopped_stays_out_of_the_op_that_was_left() {
    for command in [Command::Leave, Command::Quit, Command::WindowsEnds] {
        let mut update = Proving::start(NEVER).await;
        update.new.linger();
        update.tray.order(command);
        ends(&mut update.tray).await;
        update.new_program_stays_out().await;
    }
}

/// The new program's file is gone and its process goes on, so the old one is back in the op.
async fn left_behind() -> Proving {
    let update = Proving::start(NEVER).await;
    update.new.linger();
    fs::remove_file(update.pc.path(r"app\versetak.exe")).expect("remove");
    assert_eq!(update.tray.notices(3).await[2], stopped());
    update.is_back_in_the_op().await;
    assert_eq!(update.app(), AS_BEFORE);
    let left = [
        "the new program could not be stopped",
        "the new program's file is gone right after it started",
    ];
    assert_eq!(update.steps(), [left, PUT_BACK].concat());
    update
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_program_that_is_left_behind_stays_out_of_the_op_after_a_quit() {
    for command in [Command::Quit, Command::WindowsEnds] {
        let mut update = left_behind().await;
        update.tray.order(command);
        ends(&mut update.tray).await;
        update.keeps_the_op_and_gives(Handover::Nothing);
        update.new_program_stays_out().await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn another_start_during_the_proof_is_told_that_it_runs_already() {
    let update = Proving::start(NEVER).await;
    assert!(update.tray.request(Request::Again, true).await.is_empty());
    let running = "VerseTAK is already running in the tray";
    assert_eq!(update.tray.notices(3).await[2], running);
    assert_eq!(update.new.stops(), 0, "the proof goes on");
    update.tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_diagnostics_are_copied_during_the_proof() {
    let update = Proving::start(NEVER).await;
    update.tray.order(Command::CopyDiagnostics);
    let copied = "Diagnostics copied. Paste them to whoever is helping you.";
    assert_eq!(update.tray.notices(3).await[2], copied);
    assert_eq!(update.tray.screen.seen().copied.len(), 1);
    assert_eq!(update.new.stops(), 0, "the proof goes on");
    update.tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_last_board_opens_during_the_proof() {
    let update = Proving::start(NEVER).await;
    update.tray.order(Command::OpenLast);
    let pages = eventually("the page", async || {
        let pages = update.tray.screen.seen().pages.clone();
        (!pages.is_empty()).then_some(pages)
    })
    .await;
    assert_eq!(pages, [format!("http://view.test/#r={CODE}&me=uid1")]);
    assert_eq!(update.new.stops(), 0, "the proof goes on");
    update.tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_board_that_does_not_open_during_the_proof_is_said() {
    let update = Proving::start(NEVER).await;
    update.tray.order(Command::BoardFailed);
    let failed = "The board could not be opened in your browser. Try again.";
    assert_eq!(update.tray.notices(3).await[2], failed);
    assert_eq!(update.new.stops(), 0, "the proof goes on");
    update.tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_notice_is_shown_during_the_proof() {
    let update = Proving::start(NEVER).await;
    update.tray.order(Command::Notice("a notice of the window"));
    assert_eq!(update.tray.notices(3).await[2], "a notice of the window");
    assert_eq!(update.new.stops(), 0, "the proof goes on");
    update.tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_second_start_that_fails_after_a_leave_is_undone_without_the_op() {
    let update = Proving::start(NEVER).await;
    update.new.refuse();
    update.tray.order(Command::Leave);
    let blocked = "The update could not be installed. VerseTAK is still on the version you had. \
                   Try again, or get the new version from the download page.";
    assert_eq!(update.tray.notices(3).await[2], blocked);
    assert_eq!(update.new.stops(), 1);
    assert_eq!(update.app(), AS_BEFORE);
    let failed = "failed: the new program did not start: PermissionDenied, Windows error 5";
    assert_eq!(update.steps(), [PUT_BACK[0], failed]);
    assert_eq!(update.tray.view().sharing, None, "it was left");
    assert_eq!(members(&update.hub, CODE), 0);
    update.tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn leaving_while_the_new_program_proves_itself_starts_it_again_without_the_op() {
    for by_link in [false, true] {
        let (answer, answered) = tokio::sync::oneshot::channel();
        let leave = if by_link {
            Command::Request(Request::Link(Link::Leave), answer)
        } else {
            Command::Leave
        };
        let stays_up = Duration::from_millis(200);
        let mut update = Proving::start_and(stays_up, Some(leave)).await;
        assert_eq!(update.started().await, None);
        if by_link {
            assert!(matches!(answered.await, Ok(Answer::Done)));
        }
        ends(&mut update.tray).await;
        assert!(update.new.age() >= stays_up, "the second one proved itself");
        assert_eq!(update.new.stops(), 1, "the second one stays");
        assert_eq!(members(&update.hub, CODE), 0);
        assert_eq!(update.app(), IN_PLACE);
        assert_eq!(update.steps(), [""; 0]);
        let told: &[&str] = if by_link {
            &[STARTED, OUT, BY_LINK]
        } else {
            &[STARTED, OUT]
        };
        assert_eq!(update.tray.screen.seen().notices, told);
        update.keeps_the_op_and_gives(Handover::Nothing);
        update.new_program_stays_out().await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_last_word_during_the_proof_says_which_op_is_gone_back_to() {
    let update = Proving::start(NEVER).await;
    // Neither of these changes the op.
    update.tray.order(Command::Rejoin);
    update.tray.order(Command::ToggleRecord);
    update.tray.shows("the choice", |view| view.record).await;
    assert_eq!(update.new.stops(), 0);
    update.tray.order(Command::Leave);
    assert_eq!(update.started().await, None);
    update.tray.order(Command::Rejoin);
    assert_eq!(update.started().await, Some(OP.to_owned()));
    let asked = update.tray.link("versetak://leave", true).await;
    assert!(asked.is_empty());
    assert_eq!(update.started().await, None);
    assert_eq!(update.new.stops(), 3);

    update.new.end();
    assert_eq!(
        update.tray.notices(4).await[2..],
        [BY_LINK.to_owned(), stopped()]
    );
    assert_eq!(update.app(), AS_BEFORE);
    assert_eq!(update.tray.view().sharing, None, "it was left");
    assert_eq!(members(&update.hub, CODE), 0);
    update.tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_put_back_that_fails_after_the_new_program_stopped_says_so() {
    let update = Proving::start(NEVER).await;
    fs::remove_file(update.pc.path(r"app\versetak.old.exe")).expect("remove");
    update.new.end();
    let said = "The update failed and left VerseTAK without its versetak.exe. It keeps running \
                until you quit it. Download VerseTAK again from the download page.";
    assert_eq!(update.tray.notices(3).await[2], said);
    update.is_back_in_the_op().await;
    assert_eq!(update.app(), IN_PLACE[..1]);
    let steps = update.steps();
    let expected = [
        "the new program ended right after it started",
        "the old program could not be put back: NotFound, Windows error 2",
        "failed: the new program, 9.0.0, did not stay up",
        "failed: the program could not be put in place, and the old one not back: NotFound, \
         Windows error 2",
    ];
    assert_eq!(steps, expected);
    assert_eq!(update.tray.screen.seen().pages.len(), 1, "to download it");
    update.tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_quit_that_is_there_already_comes_before_the_download() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let releases = Releases::with("9.0.0", b"new program").await;
    let (mut tray, starting) = updating(&pc, &hub, &releases, true);
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    tray.notices(2).await;
    // A leave that takes its time, while the download arrives and the person quits.
    hub.data().failing_leaves = 3;
    tray.order(Command::UpdateAnswer { agreed: true });
    tray.order(Command::Leave);
    tray.order(Command::Quit);
    ends(&mut tray).await;
    assert!(starting.try_recv().is_err());
    assert_eq!(program(&pc), "running");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_op_joined_during_the_download_is_not_interrupted_unasked() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let releases = Releases::with("9.0.0", b"new program").await;
    let path = "/download/v9.0.0/versetak.exe";
    for agreed in [false, true] {
        releases.answer_late(path, b"new program", 3).await;
        let (mut tray, starting) = updating(&pc, &hub, &releases, true);
        tray.order(Command::Update);
        assert_eq!(tray.notices(1).await, [OUT]);
        tray.order(Command::Update);
        tray.shows("updating", |view| view.update == Update::Running)
            .await;
        assert_eq!(tray.screen.seen().questions, 0, "nothing was shared");
        tray.link(&format!("versetak://join/{CODE}"), true).await;
        hub.member("a record", |_, _| true).await;
        eventually("the question", async || {
            (tray.screen.seen().questions == 1).then_some(())
        })
        .await;
        assert_eq!(program(&pc), "running");
        assert_eq!(members(&hub, CODE), 2);
        tray.order(Command::UpdateAnswer { agreed });
        if agreed {
            ends(&mut tray).await;
            assert_eq!(starting.try_recv(), Ok(Some(OP.to_owned())));
            assert_eq!(program(&pc), "new program");
        } else {
            tray.shows("the offer again", |view| {
                matches!(view.update, Update::Out(_))
            })
            .await;
            assert!(pc.files(r"local\update").is_empty());
            assert_eq!(members(&hub, CODE), 2, "it goes on");
            tray.stop().await;
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_version_that_was_taken_back_is_not_installed() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let releases = Releases::with("9.0.0", b"new program").await;
    let (tray, starting) = updating(&pc, &hub, &releases, true);
    tray.order(Command::Update);
    assert_eq!(tray.notices(1).await, [OUT]);
    let own = env!("CARGO_PKG_VERSION");
    releases.publish(&support::describe(own, b"running")).await;
    tray.order(Command::Update);
    let newest = format!("VerseTAK {own} is the newest version.");
    assert_eq!(tray.notices(2).await[1], newest);
    tray.shows("no offer", |view| view.update == Update::Unknown)
        .await;
    assert_eq!(program(&pc), "running");
    assert!(starting.try_recv().is_err());
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn asking_for_updates_always_gets_an_answer() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let own = env!("CARGO_PKG_VERSION");
    let releases = Releases::with(own, b"new program").await;
    let (tray, starting) = updating(&pc, &hub, &releases, true);
    tray.order(Command::Update);
    let newest = format!("VerseTAK {own} is the newest version.");
    assert_eq!(tray.notices(1).await, [newest]);

    releases.answer(support::DESCRIPTION, 503, b"").await;
    tray.order(Command::Update);
    let trouble = "VerseTAK could not check for updates: the server answered with HTTP 503.";
    assert_eq!(tray.notices(2).await[1], trouble);

    // Not sharing, so nothing is asked before the update; but this folder is a game's.
    releases
        .publish(&support::describe("9.0.0", b"new program"))
        .await;
    tray.order(Command::Update);
    assert_eq!(tray.notices(3).await[2], OUT);
    fs::write(pc.path(r"app\Data.p4k"), "").expect("file");
    tray.order(Command::Update);
    let refused = "VerseTAK cannot update itself in this folder: it is part of the game folder. \
                   Get the new version from the download page.";
    assert_eq!(tray.notices(4).await[3], refused);
    let page = format!("{}/latest", releases.uri());
    assert_eq!(tray.screen.seen().pages, [page]);
    assert_eq!(program(&pc), "running");
    fs::remove_file(pc.path(r"app\Data.p4k")).expect("remove");

    // The program that comes is not the one described.
    releases
        .answer("/download/v9.0.0/versetak.exe", 200, b"bad program")
        .await;
    tray.order(Command::Update);
    let unverified = "The update could not be verified and was not installed.";
    assert_eq!(tray.notices(5).await[4], unverified);
    assert_eq!(program(&pc), "running");
    assert_eq!(pc.files("app").len(), 1);
    assert!(pc.files(r"local\update").is_empty());
    assert_eq!(tray.screen.seen().questions, 0);
    assert!(starting.try_recv().is_err(), "nothing was started");
    tray.stop().await;
}

/// How often the program's log has this line. Nobody can read the file while a line is written.
async fn logged(pc: &Pc, line: &str) -> usize {
    let log = eventually("the log", async || {
        fs::read_to_string(pc.path(r"local\versetak.log")).ok()
    })
    .await;
    log.lines().filter(|logged| logged.contains(line)).count()
}

const DAILY: &str = "update: asking for the newest version, as once a day";

/// Joins the op, waits until the program has said so and has decided whether to look for a newer
/// version, and leaves it.
async fn join_and_leave(tray: &Tray, hub: &Hub) {
    let count = tray.notices(0).await.len();
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    tray.notices(count + 1).await;
    // What came before it is done when it is.
    let record = tray.view().record;
    tray.order(Command::ToggleRecord);
    tray.shows("the choice", |view| view.record != record).await;
    tray.order(Command::Leave);
    left(hub, CODE).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_daily_look_that_fails_says_nothing_and_is_tried_again() {
    let failed = "update: failed: the server answered with HTTP 503";
    for (again_after, looks) in [(HOUR, 1), (Duration::ZERO, 2)] {
        let (pc, hub) = (Pc::new(), Hub::with_op().await);
        let releases = Releases::with("9.0.0", b"new program").await;
        releases.answer(support::DESCRIPTION, 503, b"").await;
        let stays_up = Duration::from_millis(200);
        let (tray, _starting) = updating_after(&pc, &hub, &releases, None, stays_up, again_after);
        for looks in [1, looks] {
            join_and_leave(&tray, &hub).await;
            assert_eq!(
                logged(&pc, DAILY).await,
                looks,
                "again after {again_after:?}"
            );
            eventually("the failure in the log", async || {
                (logged(&pc, failed).await == looks).then_some(())
            })
            .await;
        }
        assert_eq!(stored(&pc).update_checked, None, "it is still due");
        assert_eq!(tray.notices(2).await, [STARTED, STARTED]);
        assert!(tray.screen.seen().pages.is_empty());

        // Whoever asks is answered, however short ago the last try was.
        tray.order(Command::Update);
        let trouble = "VerseTAK could not check for updates: the server answered with HTTP 503.";
        assert_eq!(tray.notices(3).await[2], trouble);
        assert_eq!(stored(&pc).update_checked, None);
        tray.stop().await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn whoever_asks_during_a_daily_look_hears_that_it_failed() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let releases = Releases::with("9.0.0", b"new program").await;
    let look = hold(&releases, support::DESCRIPTION, b"not what was signed", 0).await;
    let (tray, _starting) = updating(&pc, &hub, &releases, true);
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    assert_eq!(tray.notices(1).await, [STARTED]);
    tray.order(Command::Update);
    caught_up(&tray).await;
    look.open();
    let unverified = "The update could not be verified and was not installed.";
    assert_eq!(tray.notices(2).await, [STARTED, unverified]);
    assert_eq!(logged(&pc, "update: asking").await, 1, "one look for both");

    // It was the daily one all the same.
    tray.order(Command::Leave);
    left(&hub, CODE).await;
    join_and_leave(&tray, &hub).await;
    assert_eq!(logged(&pc, DAILY).await, 1, "not again within the hour");
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_look_that_succeeded_is_what_counts_as_the_last_look() {
    let own = env!("CARGO_PKG_VERSION");
    let newest = format!("VerseTAK {own} is the newest version.");
    for (version, notice) in [("9.0.0", OUT), (own, &*newest)] {
        let (pc, hub) = (Pc::new(), Hub::with_op().await);
        let releases = Releases::with(version, b"new program").await;
        let description = support::describe(version, b"new program");
        let look = hold(&releases, support::DESCRIPTION, description.as_bytes(), 0).await;
        let (tray, _starting) = updating(&pc, &hub, &releases, true);
        tray.order(Command::Update);
        eventually("the look", async || {
            (releases.requests().await > 0).then_some(())
        })
        .await;
        assert_eq!(stored(&pc).update_checked, None, "it may still fail");
        look.open();
        assert_eq!(tray.notices(1).await, [notice]);
        eventually("the time of the look", async || stored(&pc).update_checked).await;

        // Asked for or not, it was today's.
        join_and_leave(&tray, &hub).await;
        assert_eq!(logged(&pc, DAILY).await, 0);
        assert_eq!(tray.notices(2).await, [notice, STARTED]);
        tray.stop().await;
    }
}

const FOUND: &str = "update: 9.0.0 is out";
const GIVEN_UP: &str = "update: the download of 9.0.0 is stopped and deleted";
const PROGRAM_PATH: &str = "/download/v9.0.0/versetak.exe";
const NEXT: &str = "VerseTAK 9.1.0 is out. Right-click the icon › Update to 9.1.0.";

fn newest() -> String {
    let own = env!("CARGO_PKG_VERSION");
    format!("VerseTAK {own} is the newest version.")
}

/// Waits until everything that was ordered before is done.
async fn caught_up(tray: &Tray) {
    let record = tray.view().record;
    tray.order(Command::ToggleRecord);
    tray.shows("the choice", |view| view.record != record).await;
}

async fn questions(tray: &Tray, count: usize) {
    eventually("the question", async || {
        (tray.screen.seen().questions == count).then_some(())
    })
    .await;
}

/// Shares with the op and has been asked whether to update to 9.0.0.
async fn asked(tray: &Tray) {
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    assert_eq!(tray.notices(2).await, [STARTED, OUT]);
    tray.order(Command::Update);
    questions(tray, 1).await;
}

/// From now on `version` is the newest one, which a look learns only after so many seconds.
async fn replace_late(releases: &Releases, version: &str, program: &[u8], seconds: u64) {
    let description = support::describe(version, program);
    releases.publish(&description).await;
    releases
        .answer_late(support::DESCRIPTION, description.as_bytes(), seconds)
        .await;
}

/// Chooses the update and waits until the look has asked the server.
async fn choose_again(tray: &Tray, releases: &Releases) {
    let requests = releases.requests().await;
    tray.order(Command::Update);
    eventually("the look", async || {
        (releases.requests().await > requests).then_some(())
    })
    .await;
}

/// The rest of an answer, which comes when this is opened.
struct Gate(tokio::sync::oneshot::Sender<()>);

impl Gate {
    fn open(self) {
        self.0.send(()).expect("somebody who waits");
    }
}

/// Answers the next request for `path` with this body, of which only the first bytes come before
/// the gate is opened.
async fn hold(releases: &Releases, path: &str, body: &[u8], first: usize) -> Gate {
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await;
    let listener = listener.expect("a port");
    let address = listener.local_addr().expect("the address");
    releases
        .redirect(path, &format!("http://{address}/held"))
        .await;
    let (open, opened) = tokio::sync::oneshot::channel();
    let body = body.to_vec();
    tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.expect("the request");
        let _ = stream.read(&mut [0; 4096]).await;
        let length = body.len();
        let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {length}\r\n\r\n");
        let _ = stream.write_all(head.as_bytes()).await;
        let _ = stream.write_all(&body[..first]).await;
        if opened.await.is_ok() {
            let _ = stream.write_all(&body[first..]).await;
            // Until the other side has read it.
            let _ = stream.read(&mut [0; 1]).await;
        }
    });
    Gate(open)
}

/// From now on `version` is the newest one, which the next look learns when the gate is opened.
async fn hold_look(releases: &Releases, version: &str, program: &[u8]) -> Gate {
    let description = support::describe(version, program);
    releases.publish(&description).await;
    hold(releases, support::DESCRIPTION, description.as_bytes(), 0).await
}

/// Waits until the download has begun to arrive.
async fn downloading(pc: &Pc) {
    eventually("the download", async || {
        (pc.files(r"local\update").len() == 1).then_some(())
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn choosing_update_twice_asks_once() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let releases = Releases::with("9.0.0", b"new program").await;
    let (mut tray, starting) = updating(&pc, &hub, &releases, true);
    asked(&tray).await;
    tray.order(Command::Update);
    eventually("the second look", async || {
        (logged(&pc, FOUND).await == 3).then_some(())
    })
    .await;
    caught_up(&tray).await;
    assert_eq!(tray.screen.seen().questions, 1);
    tray.order(Command::UpdateAnswer { agreed: true });
    ends(&mut tray).await;
    assert_eq!(starting.try_recv(), Ok(Some(OP.to_owned())));
    assert_eq!(tray.screen.seen().questions, 1);
    assert_eq!(tray.screen.seen().notices, [STARTED, OUT]);
}

/// The No is the answer to both choices.
#[tokio::test(flavor = "multi_thread")]
async fn a_no_after_choosing_twice_is_not_followed_by_another_question() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let releases = Releases::with("9.0.0", b"new program").await;
    let (tray, starting) = updating(&pc, &hub, &releases, true);
    asked(&tray).await;
    replace_late(&releases, "9.0.0", b"new program", 1).await;
    choose_again(&tray, &releases).await;
    tray.order(Command::UpdateAnswer { agreed: false });
    assert_eq!(tray.notices(3).await, [STARTED, OUT, OUT]);
    caught_up(&tray).await;
    assert_eq!(tray.screen.seen().questions, 1);
    assert!(starting.try_recv().is_err());

    // Whoever chooses it after that is asked.
    tray.order(Command::Update);
    questions(&tray, 2).await;
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failed_look_leaves_the_question_open() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let releases = Releases::with("9.0.0", b"new program").await;
    let (mut tray, starting) = updating(&pc, &hub, &releases, true);
    asked(&tray).await;
    releases.answer(support::DESCRIPTION, 503, b"").await;
    tray.order(Command::Update);
    let trouble = "VerseTAK could not check for updates: the server answered with HTTP 503.";
    assert_eq!(tray.notices(3).await[2], trouble);
    assert!(matches!(tray.view().update, Update::Out(_)));
    tray.order(Command::UpdateAnswer { agreed: true });
    ends(&mut tray).await;
    assert_eq!(starting.try_recv(), Ok(Some(OP.to_owned())));
    assert_eq!(tray.screen.seen().questions, 1);
}

/// Shares with the op and has been asked, and every agreement comes too late to count by itself.
async fn asked_long_ago(
    pc: &Pc,
    hub: &Hub,
    releases: &Releases,
) -> (Tray, std::sync::mpsc::Receiver<Option<String>>) {
    let (new, stays_up) = (Some(NewProgram::default()), Duration::from_millis(200));
    let (tray, starting) = updating_within(pc, hub, releases, new, stays_up, HOUR, Duration::ZERO);
    asked(&tray).await;
    (tray, starting)
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agreement_after_five_minutes_looks_again() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let releases = Releases::with("9.0.0", b"new program").await;
    let (mut tray, starting) = asked_long_ago(&pc, &hub, &releases).await;
    tray.order(Command::UpdateAnswer { agreed: true });
    ends(&mut tray).await;
    assert_eq!(logged(&pc, FOUND).await, 3, "it looked again");
    assert_eq!(starting.try_recv(), Ok(Some(OP.to_owned())));
    assert_eq!(program(&pc), "new program");
    assert_eq!(tray.screen.seen().questions, 1, "not asked again");
    assert_eq!(tray.screen.seen().notices, [STARTED, OUT]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_late_agreement_for_a_version_that_was_replaced_asks_again() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let releases = Releases::with("9.0.0", b"new program").await;
    let (mut tray, starting) = asked_long_ago(&pc, &hub, &releases).await;
    let next = b"next program";
    releases.publish(&support::describe("9.1.0", next)).await;
    let path = "/download/v9.1.0/versetak.exe";
    releases.answer(path, 200, next).await;
    tray.order(Command::UpdateAnswer { agreed: true });
    questions(&tray, 2).await;
    caught_up(&tray).await;
    assert!(matches!(tray.view().update, Update::Out(v) if v.to_string() == "9.1.0"));
    assert_eq!(logged(&pc, "update: fetching").await, 0);
    assert_eq!(members(&hub, CODE), 2, "it goes on");

    tray.order(Command::UpdateAnswer { agreed: true });
    ends(&mut tray).await;
    assert_eq!(starting.try_recv(), Ok(Some(OP.to_owned())));
    assert_eq!(program(&pc), "next program");
    assert_eq!(tray.screen.seen().questions, 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_late_agreement_for_a_version_that_was_taken_back_fetches_nothing() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let releases = Releases::with("9.0.0", b"new program").await;
    let (tray, starting) = asked_long_ago(&pc, &hub, &releases).await;
    let own = env!("CARGO_PKG_VERSION");
    releases.publish(&support::describe(own, b"running")).await;
    tray.order(Command::UpdateAnswer { agreed: true });
    assert_eq!(tray.notices(3).await[2], newest());
    tray.shows("no offer", |view| view.update == Update::Unknown)
        .await;
    assert_eq!(logged(&pc, "update: fetching").await, 0);
    assert_eq!(program(&pc), "running");
    assert_eq!(tray.screen.seen().questions, 1);
    assert!(starting.try_recv().is_err());
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_late_agreement_whose_look_fails_fetches_nothing() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let releases = Releases::with("9.0.0", b"new program").await;
    let (tray, _starting) = asked_long_ago(&pc, &hub, &releases).await;
    releases.answer(support::DESCRIPTION, 503, b"").await;
    tray.order(Command::UpdateAnswer { agreed: true });
    let trouble = "VerseTAK could not check for updates: the server answered with HTTP 503.";
    assert_eq!(tray.notices(3).await[2], trouble);
    caught_up(&tray).await;
    assert!(matches!(tray.view().update, Update::Out(_)), "to try again");
    assert_eq!(logged(&pc, "update: fetching").await, 0);
    tray.stop().await;
}

/// The question of a download that is there already, answered too late.
#[tokio::test(flavor = "multi_thread")]
async fn a_late_agreement_to_a_download_that_waits_looks_again_too() {
    for taken_back in [false, true] {
        let (pc, hub) = (Pc::new(), Hub::with_op().await);
        let releases = Releases::with("9.0.0", b"new program").await;
        releases.answer_late(PROGRAM_PATH, b"new program", 2).await;
        let (new, stays_up) = (Some(NewProgram::default()), Duration::from_millis(200));
        let (mut tray, starting) =
            updating_within(&pc, &hub, &releases, new, stays_up, HOUR, Duration::ZERO);
        tray.order(Command::Update);
        assert_eq!(tray.notices(1).await, [OUT]);
        tray.order(Command::Update);
        tray.shows("updating", |view| view.update == Update::Running)
            .await;
        tray.link(&format!("versetak://join/{CODE}"), true).await;
        questions(&tray, 1).await;
        if taken_back {
            let own = env!("CARGO_PKG_VERSION");
            releases.publish(&support::describe(own, b"running")).await;
        }
        tray.order(Command::UpdateAnswer { agreed: true });
        eventually("the end of the download in the log", async || {
            (logged(&pc, GIVEN_UP).await == 1).then_some(())
        })
        .await;
        if taken_back {
            assert_eq!(tray.notices(3).await[2], newest());
            tray.shows("no offer", |view| view.update == Update::Unknown)
                .await;
            assert!(pc.files(r"local\update").is_empty());
            assert_eq!(program(&pc), "running");
            assert!(starting.try_recv().is_err());
            assert_eq!(tray.screen.seen().questions, 1);
            tray.stop().await;
        } else {
            ends(&mut tray).await;
            assert_eq!(logged(&pc, FOUND).await, 3, "it looked again");
            assert_eq!(starting.try_recv(), Ok(Some(OP.to_owned())));
            assert_eq!(program(&pc), "new program");
            assert_eq!(tray.screen.seen().questions, 1);
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_look_that_finds_the_version_taken_back_stops_the_fetch() {
    let own = env!("CARGO_PKG_VERSION");
    for (version, notice) in [(own, &*newest()), ("9.1.0", NEXT)] {
        let (pc, hub) = (Pc::new(), Hub::with_op().await);
        let releases = Releases::with("9.0.0", b"new program").await;
        let (tray, starting) = updating(&pc, &hub, &releases, true);
        asked(&tray).await;
        let _download = hold(&releases, PROGRAM_PATH, b"new program", 3).await;
        let look = hold_look(&releases, version, b"another one").await;
        choose_again(&tray, &releases).await;
        tray.order(Command::UpdateAnswer { agreed: true });
        downloading(&pc).await;
        assert_eq!(tray.view().update, Update::Running);

        look.open();
        assert_eq!(tray.notices(3).await, [STARTED, OUT, notice]);
        tray.shows("what the look found", |view| match view.update {
            Update::Unknown => version == own,
            Update::Out(out) => out.to_string() == version,
            Update::Running => false,
        })
        .await;
        eventually("the end of the download", async || {
            pc.files(r"local\update").is_empty().then_some(())
        })
        .await;
        assert_eq!(logged(&pc, GIVEN_UP).await, 1);
        assert_eq!(tray.screen.seen().questions, 1);
        assert_eq!(program(&pc), "running");
        assert_eq!(members(&hub, CODE), 2, "it goes on");
        assert!(starting.try_recv().is_err());
        tray.stop().await;
    }
}

/// It was asked again when the download was there, and nobody has answered yet.
#[tokio::test(flavor = "multi_thread")]
async fn a_look_that_finds_the_version_taken_back_stops_a_download_that_waits() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let releases = Releases::with("9.0.0", b"new program").await;
    let download = hold(&releases, PROGRAM_PATH, b"new program", 3).await;
    let (tray, starting) = updating(&pc, &hub, &releases, true);
    asked(&tray).await;
    let own = env!("CARGO_PKG_VERSION");
    let look = hold_look(&releases, own, b"running").await;
    choose_again(&tray, &releases).await;
    // This program shows no box of its own, so the second answer is one to the same question.
    tray.order(Command::UpdateAnswer { agreed: true });
    tray.order(Command::UpdateAnswer { agreed: false });
    caught_up(&tray).await;
    download.open();
    questions(&tray, 2).await;
    assert_eq!(pc.files(r"local\update").len(), 1);
    assert_eq!(logged(&pc, GIVEN_UP).await, 0);

    look.open();
    assert_eq!(tray.notices(3).await[2], newest());
    // For the next look, which nothing holds.
    let description = support::describe(own, b"running");
    releases.publish(&description).await;
    tray.shows("no offer", |view| view.update == Update::Unknown)
        .await;
    assert!(pc.files(r"local\update").is_empty());
    assert_eq!(logged(&pc, GIVEN_UP).await, 1);
    // The box is still there, and an agreement in it is none to the version that is gone.
    tray.order(Command::UpdateAnswer { agreed: true });
    eventually("another look", async || {
        (logged(&pc, "update: this is the newest version").await == 2).then_some(())
    })
    .await;
    caught_up(&tray).await;
    assert_eq!(logged(&pc, "update: fetching").await, 1);
    assert_eq!(program(&pc), "running");
    assert!(starting.try_recv().is_err());
    tray.stop().await;
}

/// The person left the op with the question open and chose the update again, which needs no
/// question then. The box is still there when the next op is joined.
#[tokio::test(flavor = "multi_thread")]
async fn a_question_that_is_still_open_counts_for_the_download_too() {
    for agreed in [false, true] {
        let (pc, hub) = (Pc::new(), Hub::with_op().await);
        let releases = Releases::with("9.0.0", b"new program").await;
        releases.answer_late(PROGRAM_PATH, b"new program", 3).await;
        let (mut tray, starting) = updating(&pc, &hub, &releases, true);
        asked(&tray).await;
        tray.order(Command::Leave);
        left(&hub, CODE).await;
        tray.order(Command::Update);
        tray.shows("updating", |view| view.update == Update::Running)
            .await;
        tray.link(&format!("versetak://join/{CODE}"), true).await;
        eventually("the download", async || {
            let files = pc.files(r"local\update");
            files
                .iter()
                .any(|file| text(file) == "new program")
                .then_some(())
        })
        .await;
        caught_up(&tray).await;
        assert_eq!(tray.screen.seen().questions, 1, "one box");
        assert_eq!(program(&pc), "running");
        tray.order(Command::UpdateAnswer { agreed });
        if agreed {
            ends(&mut tray).await;
            assert_eq!(starting.try_recv(), Ok(Some(OP.to_owned())));
        } else {
            tray.shows("the offer again", |view| {
                matches!(view.update, Update::Out(_))
            })
            .await;
            assert!(pc.files(r"local\update").is_empty());
            tray.stop().await;
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn leaving_the_op_while_the_download_waits_for_the_answer_installs_it() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let releases = Releases::with("9.0.0", b"new program").await;
    releases.answer_late(PROGRAM_PATH, b"new program", 2).await;
    let (mut tray, starting) = updating(&pc, &hub, &releases, true);
    tray.order(Command::Update);
    assert_eq!(tray.notices(1).await, [OUT]);
    tray.order(Command::Update);
    tray.shows("updating", |view| view.update == Update::Running)
        .await;
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    questions(&tray, 1).await;
    tray.order(Command::Leave);
    ends(&mut tray).await;
    assert_eq!(
        starting.try_recv(),
        Ok(None),
        "there is nothing to interrupt"
    );
    assert_eq!(program(&pc), "new program");
}

/// The No is one to interrupting the op, which the person has left since. The update was chosen
/// after that.
#[tokio::test(flavor = "multi_thread")]
async fn a_no_during_a_download_that_interrupts_nothing_does_not_stop_it() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let releases = Releases::with("9.0.0", b"new program").await;
    releases.answer_late(PROGRAM_PATH, b"new program", 1).await;
    let (mut tray, starting) = updating(&pc, &hub, &releases, true);
    asked(&tray).await;
    tray.order(Command::Leave);
    left(&hub, CODE).await;
    tray.order(Command::Update);
    tray.shows("updating", |view| view.update == Update::Running)
        .await;
    tray.order(Command::UpdateAnswer { agreed: false });
    ends(&mut tray).await;
    assert_eq!(starting.try_recv(), Ok(None));
    assert_eq!(program(&pc), "new program");
}

/// An update whose new program has yet to stay up for so long, and a look that has found the version
/// taken back since that was started.
async fn swapped_during_a_look(
    pc: &Pc,
    hub: &Hub,
    new: &NewProgram,
    stays_up: Duration,
) -> (Tray, std::sync::mpsc::Receiver<Option<String>>) {
    let releases = Releases::with("9.0.0", b"new program").await;
    let (tray, starting) = updating_to(pc, hub, &releases, Some(new.clone()), stays_up);
    asked(&tray).await;
    let look = hold_look(&releases, env!("CARGO_PKG_VERSION"), b"running").await;
    choose_again(&tray, &releases).await;
    tray.order(Command::UpdateAnswer { agreed: true });
    let started = eventually("the start", async || starting.try_recv().ok()).await;
    assert_eq!(started, Some(OP.to_owned()));
    // It asks for the signature when it has the description.
    let requests = releases.requests().await;
    look.open();
    eventually("the end of the look", async || {
        (releases.requests().await > requests).then_some(())
    })
    .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    (tray, starting)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_look_during_the_swap_changes_nothing() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let new = NewProgram::default();
    let stays_up = Duration::from_secs(4);
    let (mut tray, starting) = swapped_during_a_look(&pc, &hub, &new, stays_up).await;
    assert_eq!(tray.view().update, Update::Running);
    assert_eq!(new.stops(), 0);
    ends(&mut tray).await;
    assert_eq!(new.stops(), 0);
    assert!(starting.try_recv().is_err(), "started once");
    assert_eq!(app(&pc), IN_PLACE);
    assert_eq!(steps(&pc), [""; 0]);
    assert_eq!(tray.screen.seen().notices, [STARTED, OUT]);
    assert_eq!(stored(&pc).handover, Handover::Op(op()));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_look_during_a_swap_that_fails_counts_after_it() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let new = NewProgram::default();
    let (tray, _starting) = swapped_during_a_look(&pc, &hub, &new, NEVER).await;
    new.end();
    let notices = tray.notices(4).await;
    assert_eq!(notices[2..4], [stopped(), newest()]);
    tray.shows("no offer", |view| view.update == Update::Unknown)
        .await;
    assert_eq!(app(&pc), AS_BEFORE);
    assert_eq!(tray.screen.seen().questions, 1);
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_look_that_finds_the_same_version_during_the_fetch_changes_nothing() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let releases = Releases::with("9.0.0", b"new program").await;
    let (mut tray, starting) = updating(&pc, &hub, &releases, true);
    asked(&tray).await;
    let download = hold(&releases, PROGRAM_PATH, b"new program", 3).await;
    let look = hold_look(&releases, "9.0.0", b"new program").await;
    choose_again(&tray, &releases).await;
    tray.order(Command::UpdateAnswer { agreed: true });
    downloading(&pc).await;
    look.open();
    eventually("the second look", async || {
        (logged(&pc, FOUND).await == 3).then_some(())
    })
    .await;
    caught_up(&tray).await;
    assert_eq!(tray.view().update, Update::Running);

    download.open();
    ends(&mut tray).await;
    assert_eq!(starting.try_recv(), Ok(Some(OP.to_owned())));
    assert_eq!(tray.screen.seen().questions, 1, "the yes still counts");
    assert_eq!(tray.screen.seen().notices, [STARTED, OUT]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_question_that_is_open_when_the_swap_fails_is_closed_by_that() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let releases = Releases::with("9.0.0", b"new program").await;
    let (tray, _starting) = updating(&pc, &hub, &releases, false);
    asked(&tray).await;
    // Nothing is shared any more, so the update needs no answer.
    tray.order(Command::Leave);
    left(&hub, CODE).await;
    tray.order(Command::Update);
    let failed = "The update could not be installed. VerseTAK is still on the version you had. \
                  Try again, or get the new version from the download page.";
    assert_eq!(tray.notices(3).await[2], failed);
    assert_eq!(app(&pc), AS_BEFORE);
    assert_eq!(tray.screen.seen().questions, 1);

    tray.link(&format!("versetak://join/{CODE}"), true).await;
    assert_eq!(tray.notices(4).await[3], STARTED);
    tray.order(Command::Update);
    questions(&tray, 2).await;
    tray.stop().await;
}

/// The question is only about leaving the op, and there is none to leave any more.
#[tokio::test(flavor = "multi_thread")]
async fn a_late_agreement_without_an_op_fetches_the_version_that_replaced_it() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let releases = Releases::with("9.0.0", b"new program").await;
    let (mut tray, starting) = asked_long_ago(&pc, &hub, &releases).await;
    tray.order(Command::Leave);
    left(&hub, CODE).await;
    let next = b"next program";
    releases.publish(&support::describe("9.1.0", next)).await;
    let path = "/download/v9.1.0/versetak.exe";
    releases.answer(path, 200, next).await;
    tray.order(Command::UpdateAnswer { agreed: true });
    ends(&mut tray).await;
    assert_eq!(starting.try_recv(), Ok(None));
    assert_eq!(program(&pc), "next program");
    assert_eq!(logged(&pc, "update: fetching 9.0.0").await, 0);
    assert_eq!(tray.screen.seen().questions, 1, "not asked again");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_first_start_s_box_is_shown_once() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    for _ in 0..2 {
        let tray = Tray::start(&pc, &hub, no_game());
        tray.order(Command::Welcome);
        tray.order(Command::ToggleRecord);
        tray.order(Command::Welcome);
        let screen = tray.screen.clone();
        tray.stop().await;
        let shown = screen.seen().boxes.len();
        assert_eq!(
            shown,
            usize::from(Settings::load(&pc.path(r"local\settings.json")).record)
        );
    }
}

/// Does what the overlay's window does while the program runs, which the stand-in for the screen
/// has none of.
struct Glass<'a> {
    tray: &'a Tray,
    pc: &'a Pc,
}

impl Glass<'_> {
    /// Waits until this has become of the window since the test began.
    async fn sees(&self, count: usize) -> Vec<Window> {
        eventually("the overlay", async || {
            let seen = self.tray.screen.seen().overlay.clone();
            (seen.len() >= count).then_some(seen)
        })
        .await
    }

    /// The address and the place of the overlay that is shown as this one of all that happened.
    async fn opened(&self, count: usize) -> Overlay {
        match self.sees(count).await.swap_remove(count - 1) {
            Window::Shown(overlay) => overlay,
            other => panic!("{other:?}"),
        }
    }

    fn report(&self, number: u64, news: OverlayNews) {
        self.tray.order(Command::Overlay { number, news });
    }

    async fn is(&self, on: bool, shown: bool, moving: bool) {
        let wanted = OverlayView { on, shown, moving };
        self.tray
            .shows("the overlay's lines", |view| view.overlay == wanted)
            .await;
    }

    fn stored(&self) -> OverlaySettings {
        stored(self.pc).overlay
    }

    /// The lines of the log about the overlay itself.
    fn logged(&self) -> Vec<String> {
        let log = log_text(&self.pc.path(r"local\versetak.log"));
        assert!(!log.contains(CODE) && !log.contains("uid1&") && !log.contains("://"));
        let lines = log.lines().filter_map(|line| line.split_once(" overlay: "));
        lines.map(|(_, what)| what.to_owned()).collect()
    }
}

/// Joins the op and waits until the program shares.
async fn share(tray: &Tray) {
    tray.link(&format!("versetak://join/{CODE}"), true).await;
    tray.shows("sharing", |view| {
        view.sharing.as_ref().is_some_and(|sharing| sharing.joined)
    })
    .await;
}

fn overlay_on(pc: &Pc, place: Option<Spot>) {
    let settings = Settings {
        overlay: OverlaySettings { on: true, place },
        ..Settings::default()
    };
    let saved = settings.save(&pc.path(r"local\settings.json"));
    saved.expect("the settings");
}

const OVERLAY_ON: &str = "Overlay on. To move it: right-click the icon › Move overlay.";
const PLACE: Spot = Spot { x: -40, y: 700 };

#[tokio::test(flavor = "multi_thread")]
async fn the_overlay_is_shown_moved_and_hidden_from_the_menu() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let tray = Tray::start(&pc, &hub, no_game());
    let glass = Glass {
        tray: &tray,
        pc: &pc,
    };
    tray.order(Command::ToggleOverlay);
    share(&tray).await;
    glass.is(false, false, false).await;
    assert!(glass.sees(0).await.is_empty(), "off, and not chosen before");
    tray.notices(1).await;

    tray.order(Command::ToggleOverlay);
    let overlay = Overlay {
        number: 1,
        link: format!("http://view.test/#r={CODE}&me=uid1&v=ov"),
        place: None,
        folder: pc.path(OVERLAY),
    };
    assert_eq!(glass.opened(1).await, overlay);
    glass.is(true, false, false).await;
    // Not on the screen yet, so there is nothing to move.
    tray.order(Command::ToggleMove);
    assert_eq!(tray.notices(0).await, [STARTED]);
    glass.report(1, OverlayNews::Shown);
    assert_eq!(tray.notices(2).await, [STARTED, OVERLAY_ON]);
    glass.is(true, true, false).await;
    assert!(glass.stored().on);

    tray.order(Command::ToggleMove);
    glass.is(true, true, true).await;
    for place in [Spot { x: 5, y: 6 }, PLACE] {
        glass.report(1, OverlayNews::Moved(place));
    }
    // What came before it is done when it is.
    tray.order(Command::Notice("moved"));
    tray.notices(3).await;
    assert_eq!(glass.stored().place, None, "it is not locked yet");
    tray.order(Command::ToggleMove);
    glass.is(true, true, false).await;
    assert_eq!(glass.stored().place, Some(PLACE));

    tray.order(Command::ToggleOverlay);
    glass.is(false, false, false).await;
    assert_eq!(
        glass.sees(4).await[1..],
        [Window::Moving(true), Window::Moving(false), Window::Hidden]
    );
    let off = OverlaySettings {
        on: false,
        place: Some(PLACE),
    };
    assert_eq!(glass.stored(), off, "the place is kept");
    assert_eq!(glass.logged(), ["shown", "moved to -40, 700", "hidden"]);
    // It comes back where it was.
    tray.order(Command::ToggleOverlay);
    let again = glass.opened(5).await;
    assert_eq!((again.number, again.place), (2, Some(PLACE)));
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_overlay_goes_with_the_op_and_comes_back_with_the_next() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    add_other(&hub);
    overlay_on(&pc, Some(PLACE));
    let tray = Tray::start(&pc, &hub, no_game());
    let glass = Glass {
        tray: &tray,
        pc: &pc,
    };
    glass.is(true, false, false).await;
    assert!(glass.sees(0).await.is_empty(), "nothing is shared");
    share(&tray).await;
    let first = glass.opened(1).await;
    assert_eq!((first.number, first.place), (1, Some(PLACE)));
    glass.report(1, OverlayNews::Shown);
    glass.is(true, true, false).await;
    assert_eq!(tray.notices(1).await, [STARTED], "nobody chose it just now");

    // Gone at once, though the hub takes its time.
    hub.data().delay = Duration::from_millis(700);
    tray.order(Command::Leave);
    assert_eq!(glass.sees(2).await[1], Window::Hidden);
    assert!(tray.view().sharing.is_some(), "it is still leaving");
    hub.data().delay = Duration::ZERO;
    left(&hub, CODE).await;
    glass.is(true, false, false).await;

    tray.order(Command::Rejoin);
    assert_eq!(glass.opened(3).await.number, 2);
    // What the window before says late counts for nothing.
    glass.report(1, OverlayNews::Failed(Trouble::Ended));
    glass.report(2, OverlayNews::Shown);
    glass.is(true, true, false).await;
    tray.link(&format!("versetak://join/{OTHER_CODE}"), true)
        .await;
    let other = glass.opened(5).await;
    assert_eq!(glass.sees(5).await[3], Window::Hidden);
    let link = format!("http://view.test/#r={OTHER_CODE}&me=uid1&v=ov");
    assert_eq!(other.link, link);
    glass.report(3, OverlayNews::Shown);
    glass.is(true, true, false).await;
    // The op ends for everybody.
    hub.end(OTHER_CODE);
    pc.change_shard("pub_test_2");
    assert_eq!(glass.sees(6).await[5], Window::Hidden);
    tray.stop().await;
    assert!(stored(&pc).overlay.on);
}

#[tokio::test(flavor = "multi_thread")]
async fn quitting_takes_the_overlay_away_and_keeps_where_it_was_dragged() {
    let quits = [Command::Quit, Command::WindowsEnds];
    for quit in quits {
        let (pc, hub) = (Pc::new(), Hub::with_op().await);
        overlay_on(&pc, None);
        let tray = Tray::start(&pc, &hub, no_game());
        let glass = Glass {
            tray: &tray,
            pc: &pc,
        };
        share(&tray).await;
        glass.opened(1).await;
        glass.report(1, OverlayNews::Shown);
        tray.order(Command::ToggleMove);
        glass.report(1, OverlayNews::Moved(PLACE));
        tray.order(quit);
        assert_eq!(glass.sees(3).await[2], Window::Hidden);
        let screen = tray.screen.clone();
        tray.stop().await;
        assert_eq!(screen.seen().overlay.len(), 3);
        let kept = OverlaySettings {
            on: true,
            place: Some(PLACE),
        };
        assert_eq!(stored(&pc).overlay, kept);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_overlay_that_cannot_be_shown_is_switched_off_and_said() {
    let no_runtime = "The overlay needs Microsoft Edge WebView2, which this PC does not have. \
                      Windows 11 has it built in. On Windows 10, install the WebView2 Runtime \
                      from Microsoft.";
    let other = "The overlay could not be shown. Try again.";
    for (trouble, notice, logged) in [
        (Trouble::NoRuntime, no_runtime, "this PC has no WebView2"),
        (Trouble::WebView(None), other, "no WebView"),
    ] {
        let (pc, hub) = (Pc::new(), Hub::with_op().await);
        let tray = Tray::start(&pc, &hub, no_game());
        let glass = Glass {
            tray: &tray,
            pc: &pc,
        };
        share(&tray).await;
        tray.notices(1).await;
        tray.order(Command::ToggleOverlay);
        glass.opened(1).await;
        glass.is(true, false, false).await;
        glass.report(1, OverlayNews::Failed(trouble));
        assert_eq!(tray.notices(2).await, [STARTED, notice]);
        glass.is(false, false, false).await;
        assert!(!glass.stored().on);
        let expected = format!("could not be shown: {logged}");
        assert_eq!(glass.logged(), [expected]);
        // Not tried again by itself, but when it is chosen again.
        tray.order(Command::Leave);
        left(&hub, CODE).await;
        tray.order(Command::Rejoin);
        tray.notices(3).await;
        assert_eq!(glass.sees(1).await.len(), 1);
        tray.order(Command::ToggleOverlay);
        assert_eq!(glass.opened(2).await.number, 2);
        // It can also fail later.
        glass.report(2, OverlayNews::Shown);
        glass.report(2, OverlayNews::Failed(Trouble::Ended));
        assert_eq!(tray.notices(5).await[3..], [OVERLAY_ON, other]);
        glass.is(false, false, false).await;
        tray.stop().await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_overlay_that_never_answers_is_given_up_and_can_be_tried_again() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    pc.set_passphrase("LIVE", PASS);
    let (installs, answers) = (pc.installs(), Duration::from_secs(1));
    let tray = Tray::start_waiting(
        &pc,
        &hub,
        no_game(),
        move || installs.clone(),
        pc.path("chosen.txt"),
        None,
        answers,
    );
    let glass = Glass {
        tray: &tray,
        pc: &pc,
    };
    share(&tray).await;
    tray.notices(1).await;
    let since = Instant::now();
    tray.order(Command::ToggleOverlay);
    glass.opened(1).await;
    let notice = "The overlay could not be shown. Try again.";
    assert_eq!(tray.notices(2).await, [STARTED, notice]);
    assert!(since.elapsed() >= answers);
    glass.is(false, false, false).await;
    assert!(!glass.stored().on);
    assert_eq!(glass.sees(2).await[1], Window::Hidden);
    let logged = "could not be shown: the WebView did not answer in time";
    assert_eq!(glass.logged(), [logged]);
    // Its answer comes too late.
    glass.report(1, OverlayNews::Shown);

    tray.order(Command::ToggleOverlay);
    assert_eq!(glass.opened(3).await.number, 2);
    glass.report(2, OverlayNews::Shown);
    glass.is(true, true, false).await;
    tokio::time::sleep(answers * 2).await;
    glass.is(true, true, false).await;
    assert_eq!(tray.notices(3).await, [STARTED, notice, OVERLAY_ON]);
    assert_eq!(glass.sees(3).await.len(), 3, "one that answered stays");
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_overlay_keeps_nothing_in_a_game_folder() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let around = pc.path(r"local\web\view");
    fs::create_dir_all(&around).expect("folder");
    fs::write(around.join("Data.p4k"), "").expect("file");
    let tray = Tray::start(&pc, &hub, no_game());
    let glass = Glass {
        tray: &tray,
        pc: &pc,
    };
    share(&tray).await;
    tray.notices(1).await;
    tray.order(Command::ToggleOverlay);
    let notice = "The overlay could not be shown. Try again.";
    assert_eq!(tray.notices(2).await, [STARTED, notice]);
    glass.is(false, false, false).await;
    assert!(glass.sees(0).await.is_empty(), "no window is made");
    let logged = glass.logged();
    assert!(logged[0].contains("in a game folder"), "{logged:?}");
    tray.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_update_takes_the_overlay_away_and_one_that_fails_brings_it_back() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    overlay_on(&pc, None);
    let releases = Releases::with("9.0.0", b"new program").await;
    let (tray, _starting) = updating(&pc, &hub, &releases, false);
    let glass = Glass {
        tray: &tray,
        pc: &pc,
    };
    share(&tray).await;
    glass.opened(1).await;
    glass.report(1, OverlayNews::Shown);
    tray.notices(2).await;
    tray.order(Command::Update);
    asked(&tray).await;
    tray.order(Command::UpdateAnswer { agreed: true });
    assert_eq!(glass.sees(2).await[1], Window::Hidden);
    // The new program does not start, so this one joins again.
    assert_eq!(glass.opened(3).await.number, 2);
    tray.stop().await;
}
