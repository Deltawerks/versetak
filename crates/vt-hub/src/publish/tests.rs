//! The upload loop against an in-memory hub on paused time.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;
use tokio::time::sleep;
use vt_core::{
    Alarms, ContractEnd, ControlledVehicle, CrewRole, DropReadings, EndedContract, Gear,
    Locomotion, PlayerState, QuantumState, VehicleKind,
};

use super::*;
use crate::record::changes;

#[derive(Debug, Clone, PartialEq)]
enum Call {
    /// Whole.
    Roster(Value),
    Vitals(Value),
    /// Only what changed.
    RosterChange(Value),
    VitalsChange(Value),
    TouchRoster,
    TouchVitals,
    Ask,
    Leave,
}

type Answer = (Duration, Result<(), HubError>);

/// What the fake hub was asked, and how it is to answer.
struct Book {
    /// Each call with the time it was made, in ms since the start.
    calls: Vec<(u64, Call)>,
    /// Answers to the next requests for each record, each after a delay; then every one succeeds
    /// at once.
    roster: VecDeque<Answer>,
    vitals: VecDeque<Answer>,
    /// How long after it was given up each write that times out lands all the same.
    late: Option<Duration>,
    /// What the hub holds for the player.
    board: Board,
    op: (Duration, Result<OpState, HubError>),
    /// Answers to the next leaves; then every one succeeds at once.
    leaves: VecDeque<Answer>,
    states: Vec<HubState>,
    /// The writes of the usage record that were begun, with the time, apart from the other calls.
    notes: Vec<(u64, Note)>,
    /// Answers to the next of them; then every one succeeds at once.
    note_answers: VecDeque<Answer>,
    /// The writes of the brief record that were begun, with the time, apart from the other calls.
    briefs: Vec<(u64, BriefWrite)>,
    /// Answers to the next of them; then every one succeeds at once.
    brief_answers: VecDeque<Answer>,
    /// Whether the hub's rules do not know the brief record.
    knows_no_brief: bool,
    /// For each leave, whether it was to remove the brief record too.
    leaves_brief: Vec<bool>,
}

#[derive(Default)]
struct Board {
    roster: Option<Value>,
    vitals: Option<Value>,
    brief: Option<Value>,
}

impl Board {
    fn hold_brief(&mut self, write: &BriefWrite) {
        match write {
            BriefWrite::Whole(record) => self.brief = Some(json!(record)),
            BriefWrite::Change(changes) => patch(&mut self.brief, &json!(changes)),
        }
    }

    fn hold(&mut self, call: &Call) {
        match call {
            Call::Roster(record) => self.roster = Some(record.clone()),
            Call::Vitals(record) => self.vitals = Some(record.clone()),
            Call::RosterChange(changes) => patch(&mut self.roster, changes),
            Call::VitalsChange(changes) => patch(&mut self.vitals, changes),
            Call::Leave => (self.roster, self.vitals) = (None, None),
            Call::TouchRoster | Call::TouchVitals | Call::Ask => {}
        }
    }
}

/// Replaces or removes the fields that `changes` names, as the hub does.
fn patch(record: &mut Option<Value>, changes: &Value) {
    let record = record.get_or_insert(json!({})).as_object_mut().unwrap();
    for (name, value) in changes.as_object().unwrap() {
        if value.is_null() {
            record.remove(name);
        } else {
            record.insert(name.clone(), value.clone());
        }
    }
}

struct FakeHub {
    book: Arc<Mutex<Book>>,
    start: Instant,
}

impl FakeHub {
    fn note(&mut self, call: Call) {
        let at = ms_since(self.start);
        self.book.lock().unwrap().calls.push((at, call));
    }

    async fn give(&mut self, call: Call, answer: Option<Answer>) -> Result<(), HubError> {
        let (delay, result) = answer.unwrap_or((Duration::ZERO, Ok(())));
        let late = self.book.lock().unwrap().late;
        if let Some(late) = late.filter(|_| result == Err(HubError::TimedOut)) {
            // The request is out of the program's hands, so this goes on without it.
            let (book, call) = (self.book.clone(), call.clone());
            tokio::spawn(async move {
                sleep(delay + late).await;
                book.lock().unwrap().board.hold(&call);
            });
        }
        sleep(delay).await;
        if result.is_ok() {
            self.book.lock().unwrap().board.hold(&call);
        }
        result
    }

    async fn roster(&mut self, call: Call) -> Result<(), HubError> {
        self.note(call.clone());
        let answer = self.book.lock().unwrap().roster.pop_front();
        self.give(call, answer).await
    }

    async fn vitals(&mut self, call: Call) -> Result<(), HubError> {
        self.note(call.clone());
        let answer = self.book.lock().unwrap().vitals.pop_front();
        self.give(call, answer).await
    }
}

struct FakeScribe {
    book: Arc<Mutex<Book>>,
    start: Instant,
}

impl Scribe for FakeScribe {
    async fn write(self, note: Note) -> Result<(), HubError> {
        let answer = {
            let mut book = self.book.lock().unwrap();
            book.notes.push((ms_since(self.start), note));
            book.note_answers.pop_front()
        };
        let (delay, result) = answer.unwrap_or((Duration::ZERO, Ok(())));
        sleep(delay).await;
        result
    }
}

impl Hub for FakeHub {
    async fn put_roster(&mut self, record: &RosterRecord) -> Result<(), HubError> {
        let record = serde_json::to_value(record).unwrap();
        self.roster(Call::Roster(record)).await
    }

    async fn put_vitals(&mut self, record: &VitalsRecord) -> Result<(), HubError> {
        let record = serde_json::to_value(record).unwrap();
        self.vitals(Call::Vitals(record)).await
    }

    async fn change_roster(
        &mut self,
        held: &RosterRecord,
        record: &RosterRecord,
    ) -> Result<(), HubError> {
        let changes = json!(changes(held, record));
        self.roster(Call::RosterChange(changes)).await
    }

    async fn change_vitals(
        &mut self,
        held: &VitalsRecord,
        record: &VitalsRecord,
    ) -> Result<(), HubError> {
        let changes = json!(changes(held, record));
        self.vitals(Call::VitalsChange(changes)).await
    }

    async fn touch_roster(&mut self) -> Result<(), HubError> {
        self.roster(Call::TouchRoster).await
    }

    async fn touch_vitals(&mut self) -> Result<(), HubError> {
        self.vitals(Call::TouchVitals).await
    }

    async fn op_state(&mut self) -> Result<OpState, HubError> {
        self.note(Call::Ask);
        let (delay, state) = self.book.lock().unwrap().op.clone();
        sleep(delay).await;
        state
    }

    async fn leave(&mut self, brief: bool) -> Result<(), HubError> {
        self.note(Call::Leave);
        let answer = {
            let mut book = self.book.lock().unwrap();
            book.leaves_brief.push(brief);
            if brief && book.knows_no_brief {
                return Err(HubError::Refused);
            }
            book.leaves.pop_front()
        };
        let result = self.give(Call::Leave, answer).await;
        if result.is_ok() && brief {
            self.book.lock().unwrap().board.brief = None;
        }
        result
    }

    fn write_brief(
        &self,
        write: BriefWrite,
    ) -> impl Future<Output = Result<(), HubError>> + Send + 'static + use<> {
        let (book, at) = (self.book.clone(), ms_since(self.start));
        async move {
            let answer = {
                let mut book = book.lock().unwrap();
                book.briefs.push((at, write.clone()));
                // Changes alone are no record.
                let missing = matches!(write, BriefWrite::Change(_)) && book.board.brief.is_none();
                // And without a slow record the hub takes none.
                if book.knows_no_brief || missing || book.board.roster.is_none() {
                    return Err(HubError::Refused);
                }
                book.brief_answers.pop_front()
            };
            let (delay, result) = answer.unwrap_or((Duration::ZERO, Ok(())));
            sleep(delay).await;
            if result.is_ok() {
                book.lock().unwrap().board.hold_brief(&write);
            }
            result
        }
    }

    fn scribe(&self) -> impl Scribe + use<> {
        FakeScribe {
            book: self.book.clone(),
            start: self.start,
        }
    }
}

fn ms_since(start: Instant) -> u64 {
    u64::try_from(start.elapsed().as_millis()).unwrap()
}

/// A running loop. Its clock reads 0 at the start.
struct Rig {
    book: Arc<Mutex<Book>>,
    status: Option<watch::Sender<Status>>,
    about: watch::Sender<About>,
    stop: Option<oneshot::Sender<()>>,
    task: JoinHandle<End>,
    start: Instant,
}

impl Rig {
    fn start() -> Rig {
        Rig::with(vec![], vec![])
    }

    fn with(roster: Vec<Answer>, vitals: Vec<Answer>) -> Rig {
        Rig::scattering(roster, vitals, |wait| wait)
    }

    /// With this in place of chance.
    fn scattering(roster: Vec<Answer>, vitals: Vec<Answer>, scatter: Scatter) -> Rig {
        let start = Instant::now();
        let book = Arc::new(Mutex::new(Book {
            calls: vec![],
            roster: roster.into(),
            vitals: vitals.into(),
            op: (Duration::ZERO, Ok(OpState::Open)),
            late: None,
            board: Board::default(),
            leaves: VecDeque::new(),
            states: vec![],
            notes: vec![],
            note_answers: VecDeque::new(),
            briefs: vec![],
            brief_answers: VecDeque::new(),
            knows_no_brief: false,
            leaves_brief: vec![],
        }));
        let hub = FakeHub {
            book: book.clone(),
            start,
        };
        let (status, receiver) = watch::channel(up(100));
        let (about, abouts) = watch::channel(About::default());
        let (stop, stopped) = oneshot::channel::<()>();
        let states = book.clone();
        let latest = Latest::new(receiver, abouts, "0.2.1", move || ms_since(start));
        let task = tokio::spawn(async move {
            let stop = pin!(async move {
                if stopped.await.is_err() {
                    std::future::pending::<()>().await;
                }
            });
            let told = move |state| states.lock().unwrap().states.push(state);
            run(hub, latest, stop, told, scatter).await
        });
        Rig {
            book,
            status: Some(status),
            about,
            stop: Some(stop),
            task,
            start,
        }
    }

    fn send(&self, status: Status) {
        self.status.as_ref().unwrap().send(status).unwrap();
    }

    fn calls(&self) -> Vec<(u64, Call)> {
        self.book.lock().unwrap().calls.clone()
    }

    /// The writes of the slow record so far, whole or not: when, and the value of `key` in the
    /// record that was to be the hub's then.
    fn rosters(&self, key: &str) -> Vec<(u64, Value)> {
        let is_write = |call: &Call| matches!(call, Call::Roster(_) | Call::RosterChange(_));
        self.records(is_write, |board| {
            board.roster.as_ref().unwrap()[key].clone()
        })
    }

    /// The same for the fast record.
    fn vitals(&self, key: &str) -> Vec<(u64, Value)> {
        let is_write = |call: &Call| matches!(call, Call::Vitals(_) | Call::VitalsChange(_));
        self.records(is_write, |board| {
            board.vitals.as_ref().unwrap()[key].clone()
        })
    }

    fn records(
        &self,
        is_write: impl Fn(&Call) -> bool,
        pick: impl Fn(&Board) -> Value,
    ) -> Vec<(u64, Value)> {
        let mut board = Board::default();
        let mut records = vec![];
        for (at, call) in self.calls().iter().filter(|(_, call)| is_write(call)) {
            board.hold(call);
            records.push((*at, pick(&board)));
        }
        records
    }

    /// The writes of the fast record so far, without the heartbeats: when, and whether it was whole.
    fn whole_vitals(&self) -> Vec<(u64, bool)> {
        let calls = self.calls().into_iter();
        let whole = |(at, call)| match call {
            Call::Vitals(_) => Some((at, true)),
            Call::VitalsChange(_) => Some((at, false)),
            _ => None,
        };
        calls.filter_map(whole).collect()
    }

    /// When this call was made.
    fn times(&self, wanted: &Call) -> Vec<u64> {
        times_of(&self.calls(), wanted)
    }

    /// The level and the health the hub holds.
    fn board(&self) -> (Value, Value) {
        let book = self.book.lock().unwrap();
        let get = |record: &Option<Value>, key: &str| record.as_ref().map(|r| r[key].clone());
        (
            get(&book.board.roster, "lvl").unwrap_or_default(),
            get(&book.board.vitals, "hp").unwrap_or_default(),
        )
    }

    fn states(&self) -> Vec<HubState> {
        self.book.lock().unwrap().states.clone()
    }

    /// Waits for the loop to end by itself, which it has to do within ten minutes.
    async fn end(self) -> End {
        let ended = timeout(600 * SECOND, self.task).await;
        ended.expect("the loop goes on").unwrap()
    }

    /// Stops the loop and returns how long that took, in ms, with every call made.
    async fn stop(self) -> (u64, Vec<(u64, Call)>) {
        self.stop_with(End::Left).await
    }

    async fn stop_with(mut self, end: End) -> (u64, Vec<(u64, Call)>) {
        let before = ms_since(self.start);
        self.stop.take().unwrap().send(()).unwrap();
        assert_eq!((&mut self.task).await.unwrap(), end);
        let took = ms_since(self.start) - before;
        // Nothing may follow, however long one waits.
        sleep(200 * SECOND).await;
        (took, self.calls())
    }
}

fn up(health: u8) -> Status {
    Status {
        handle: Some("TESTPILOT".into()),
        health_pct: Some(health),
        state: PlayerState::Up,
        in_game: true,
        ..Status::default()
    }
}

/// Up at full health with this heart rate.
fn beating(bpm: u16) -> Status {
    Status {
        heart_rate_bpm: Some(bpm),
        ..up(100)
    }
}

/// Up at full health in this place.
fn at(place: &str) -> Status {
    Status {
        place: vec![place.into()],
        ..up(100)
    }
}

/// Up at full health in this place, having quit this contract then.
fn quit(title: &str, at_ms: u64, place: &str) -> Status {
    Status {
        ended_contract: Some(EndedContract {
            title: title.into(),
            how: ContractEnd::Quit,
            at_ms,
        }),
        ..at(place)
    }
}

fn down() -> Status {
    Status {
        state: PlayerState::Down,
        ..up(0)
    }
}

fn offline() -> HubError {
    HubError::Offline("could not connect".into())
}

/// The connection broke after the request was sent.
fn broken() -> HubError {
    HubError::Offline("request failed".into())
}

fn at_once(result: Result<(), HubError>) -> Answer {
    (Duration::ZERO, result)
}

/// What the session answers when the hub does not.
fn stuck() -> Answer {
    (REQUEST_LIMIT, Err(HubError::TimedOut))
}

fn times_of(calls: &[(u64, Call)], wanted: &Call) -> Vec<u64> {
    let same = calls.iter().filter(|(_, call)| call == wanted);
    same.map(|(at, _)| *at).collect()
}

fn times(records: &[(u64, Value)]) -> Vec<u64> {
    records.iter().map(|(at, _)| *at).collect()
}

const SECOND: Duration = Duration::from_secs(1);
const MOMENT: Duration = Duration::from_millis(10);

#[tokio::test(start_paused = true)]
async fn joining_writes_the_slow_record_and_then_the_fast_one() {
    let rig = Rig::with(vec![(SECOND, Ok(()))], vec![]);
    sleep(2 * SECOND).await;
    let calls = rig.calls();
    assert!(matches!(calls[0], (0, Call::Roster(_))), "{calls:?}");
    assert!(matches!(calls[1], (1000, Call::Vitals(_))), "{calls:?}");
    assert_eq!(calls.len(), 2);
    assert_eq!(rig.states(), [HubState::Connected]);
}

#[tokio::test(start_paused = true)]
async fn no_fast_record_or_heartbeat_goes_out_before_the_slow_one_is_accepted() {
    let failed = || at_once(Err(offline()));
    let rig = Rig::with(vec![failed(), failed(), stuck(), failed()], vec![]);
    for health in 0..22 {
        rig.send(up(100 - health));
        sleep(SECOND).await;
    }
    let calls = rig.calls();
    let first = calls
        .iter()
        .position(|(_, call)| matches!(call, Call::Vitals(_)))
        .expect("a fast record");
    assert_eq!(first, 5, "{calls:?}");
    assert!(
        calls[..5].iter().all(|(_, c)| matches!(c, Call::Roster(_))),
        "{calls:?}"
    );
}

#[tokio::test(start_paused = true)]
async fn a_contract_that_was_quit_goes_out_once_and_again_only_when_it_changes_or_is_gone() {
    let rig = Rig::start();
    for status in [
        at("Lorville"),
        quit("Test Haul", 7, "Lorville"),
        quit("Test Haul", 7, "Area18"),
        quit("Test Hunt", 9, "Area18"),
        // The game's log started over.
        at("Area18"),
    ] {
        sleep(5 * SECOND).await;
        rig.send(status);
    }
    sleep(4 * SECOND).await;
    let calls = rig.calls();
    let changes: Vec<_> = calls
        .iter()
        .filter_map(|(_, call)| match call {
            Call::RosterChange(changes) => Some(changes.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(
        changes,
        [
            json!({"place": ["Lorville"]}),
            json!({"cq": {"t": "Test Haul", "h": "q", "at": 7}}),
            json!({"place": ["Area18"]}),
            json!({"cq": {"t": "Test Hunt", "h": "q", "at": 9}}),
            json!({"cq": null}),
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn a_contract_that_was_quit_is_in_the_whole_record_that_goes_out_once_in_a_while() {
    let rig = Rig::start();
    sleep(5 * SECOND).await;
    rig.send(quit("Test Haul", 7, "Lorville"));
    sleep(ROSTER_WHOLE + ROSTER_HEARTBEAT).await;
    let calls = rig.calls();
    let whole: Vec<_> = calls
        .iter()
        .filter_map(|(_, call)| match call {
            Call::Roster(record) => Some(record.get("cq").cloned()),
            _ => None,
        })
        .collect();
    let cq = json!({"t": "Test Haul", "h": "q", "at": 7});
    assert_eq!(whole, [None, Some(cq)]);
}

#[tokio::test(start_paused = true)]
async fn a_change_names_only_the_fields_that_differ_and_the_next_one_builds_on_it() {
    let rig = Rig::start();
    let steps = [
        Status {
            heart_rate_bpm: Some(90),
            ..at("Lorville")
        },
        Status {
            heart_rate_bpm: Some(90),
            oxygen_pct: Some(50),
            ship_channel: Some("Test Cutter".into()),
            ..at("Lorville")
        },
        Status {
            oxygen_pct: Some(50),
            ..up(70)
        },
        up(100),
    ];
    for status in steps {
        sleep(5 * SECOND).await;
        rig.send(status);
    }
    sleep(4 * SECOND).await;
    let slow = |at, changes| (at, Call::RosterChange(changes));
    let fast = |at, changes| (at, Call::VitalsChange(changes));
    let mut calls = rig.calls();
    // Which record goes first is not what this is about.
    calls.sort_by_key(|(at, call)| (*at, !matches!(call, Call::RosterChange(_))));
    let whole = &calls[..2];
    assert!(whole.contains(&(0, Call::Vitals(json!({"hp": 100})))));
    assert!(matches!(
        whole,
        [(0, Call::Roster(_)), _] | [_, (0, Call::Roster(_))]
    ));
    assert_eq!(
        calls[2..],
        [
            slow(5000, json!({"place": ["Lorville"]})),
            fast(5000, json!({"hr": 90})),
            slow(10_000, json!({"ship": "Test Cutter"})),
            fast(10_000, json!({"o2": 50})),
            slow(15_000, json!({"hb": 4, "place": null, "ship": null})),
            fast(15_000, json!({"hp": 70, "hr": null})),
            slow(20_000, json!({"hb": 5})),
            fast(20_000, json!({"hp": 100, "o2": null})),
        ]
    );
}

/// Whatever fails in between, the hub ends up with the newest records.
#[tokio::test(start_paused = true)]
async fn the_hub_holds_the_newest_records_after_any_run_of_changes_and_failures() {
    let answers = |failures: [Result<(), HubError>; 3]| {
        let mut answers: Vec<Answer> = vec![];
        for failure in failures {
            answers.extend([at_once(Ok(())), at_once(Ok(())), at_once(failure)]);
        }
        answers
    };
    let refused = || Err(HubError::Refused);
    let rig = Rig::with(
        answers([Err(offline()), refused(), Err(HubError::Server(503))]),
        answers([refused(), Err(HubError::Server(500)), Err(offline())]),
    );
    let mut status = up(100);
    for step in 0..60_u8 {
        status = Status {
            health_pct: Some(100 - step),
            heart_rate_bpm: (step % 3 != 0).then_some(60 + u16::from(step)),
            oxygen_pct: (step % 7 < 4).then_some(step),
            place: vec!["P".into(); usize::from(step % 4)],
            seat: (step % 5 == 0).then(|| format!("Seat {step}")),
            ..up(100)
        };
        rig.send(status.clone());
        sleep(SECOND / 2).await;
    }
    sleep(5 * SECOND).await;
    let about = About::default();
    let slow = json!(RosterRecord::from_status(&status, 0, 0, "0.2.1", &about));
    let fast = json!(VitalsRecord::from_status(&status));
    let book = rig.book.lock().unwrap();
    assert!(book.roster.is_empty() && book.vitals.is_empty());
    assert_eq!(book.board.roster, Some(slow));
    assert_eq!(book.board.vitals, Some(fast));
}

#[tokio::test(start_paused = true)]
async fn after_a_failed_write_the_next_is_whole_and_the_one_after_it_is_not() {
    // None of these can have written anything.
    for error in [offline(), HubError::Server(400), HubError::Refused] {
        let rig = Rig::with(vec![], vec![at_once(Ok(())), at_once(Err(error.clone()))]);
        for bpm in 80..84 {
            sleep(4 * SECOND).await;
            rig.send(beating(bpm));
        }
        sleep(SECOND).await;
        assert_eq!(
            rig.whole_vitals(),
            [
                (0, true),
                (4000, false),
                (5000, true),
                (8000, false),
                (12_000, false),
                (16_000, false)
            ],
            "{error}"
        );
    }
}

#[tokio::test(start_paused = true)]
async fn after_an_unknown_outcome_a_record_that_never_rests_is_whole_until_that_is_settled() {
    // Given up after 4 s or failed at once, and tried again a second later.
    for (answer, again) in [
        (stuck(), 7000),
        (at_once(Err(broken())), 3000),
        (at_once(Err(HubError::Server(500))), 3000),
        (at_once(Err(HubError::Server(503))), 3000),
    ] {
        let rig = Rig::with(vec![], vec![at_once(Ok(())), answer.clone()]);
        for step in 0..100 {
            sleep(SECOND / 2).await;
            rig.send(beating(60 + step));
        }
        let writes = rig.whole_vitals();
        let whole: Vec<u64> = writes.iter().filter(|w| w.1).map(|w| w.0).collect();
        assert_eq!(writes[1], (2000, false));
        // As long as with a record that rests.
        let expected: Vec<u64> = [0]
            .into_iter()
            .chain((again..=again + 20_000).step_by(2000))
            .collect();
        assert_eq!(whole, expected, "{answer:?}");
        assert!(writes.last().unwrap().0 > 45_000);
    }
}

#[tokio::test(start_paused = true)]
async fn a_write_that_may_land_late_is_followed_by_a_second_leave() {
    for (error, leaves) in [
        (broken(), vec![3000, 4000]),
        (HubError::Server(503), vec![3000, 4000]),
        (offline(), vec![3000]),
    ] {
        let rig = Rig::with(vec![], vec![at_once(Ok(())), at_once(Err(error.clone()))]);
        sleep(2 * SECOND + SECOND / 2).await;
        rig.send(beating(90));
        sleep(SECOND / 2).await;
        let (_, calls) = rig.stop().await;
        assert_eq!(times_of(&calls, &Call::Leave), leaves, "{error}");
    }
}

/// The hub loses both records 5 s after the start and then answers the slow one so. `ask` is what
/// it says, once, about the op. Whether anything of the fast one changes or not, the board has all
/// of it again after its next write.
async fn loses_both(answers: Vec<Answer>, ask: Option<(Duration, HubError)>) {
    for bpm in [None, Some(90)] {
        let rig = Rig::with(answers.clone(), vec![]);
        sleep(5 * SECOND).await;
        {
            let mut book = rig.book.lock().unwrap();
            book.board = Board::default();
            if let Some((delay, error)) = &ask {
                book.op = (*delay, Err(error.clone()));
            }
        }
        rig.send(at("Lorville"));
        sleep(SECOND / 2).await;
        rig.book.lock().unwrap().op = (Duration::ZERO, Ok(OpState::Open));
        sleep(6 * SECOND).await;
        let last = Status {
            heart_rate_bpm: bpm,
            ..at("Lorville")
        };
        rig.send(last.clone());
        sleep(10 * SECOND).await;

        let calls = rig.calls();
        let mut later = calls.iter().filter(|(at, _)| *at >= 5000).map(|(_, c)| c);
        assert!(later.any(|call| matches!(call, Call::Roster(_))));
        let fast = later.find(|call| {
            use Call::{TouchVitals, Vitals, VitalsChange};
            matches!(call, Vitals(_) | VitalsChange(_) | TouchVitals)
        });
        assert!(matches!(fast, Some(Call::Vitals(_))), "{calls:?}");
        let vitals = json!(VitalsRecord::from_status(&last));
        assert_eq!(rig.book.lock().unwrap().board.vitals, Some(vitals));
    }
}

#[tokio::test(start_paused = true)]
async fn both_are_whole_after_a_refused_slow_record_that_could_not_be_explained() {
    let answers = || vec![at_once(Ok(())), at_once(Err(HubError::Refused))];
    for ask in [
        (Duration::ZERO, offline()),
        (REQUEST_LIMIT, HubError::TimedOut),
    ] {
        loses_both(answers(), Some(ask)).await;
    }
}

#[tokio::test(start_paused = true)]
async fn both_are_whole_after_a_refused_slow_record_whose_answer_was_lost() {
    for answer in [stuck(), at_once(Err(broken()))] {
        loses_both(vec![at_once(Ok(())), answer], None).await;
    }
}

#[tokio::test(start_paused = true)]
async fn both_are_whole_when_the_slow_record_was_to_be_whole_anyway() {
    // Never sent, and whole at the second try.
    loses_both(vec![at_once(Ok(())), at_once(Err(offline()))], None).await;
    // Still whole for a doubt from before the loss.
    let doubtful = vec![at_once(Err(broken()))];
    loses_both(doubtful, None).await;
}

#[tokio::test(start_paused = true)]
async fn a_record_that_rests_is_whole_when_its_time_is_up_and_not_before() {
    let rig = Rig::start();
    sleep(610 * SECOND).await;
    let minutes: Vec<_> = (0..=10).map(|n| (n * 60_000, true)).collect();
    assert_eq!(rig.whole_vitals(), minutes);
    assert_eq!(times(&rig.rosters("lvl")), [0, 300_000, 600_000]);
    let calls = rig.calls();
    let changes =
        |(_, call): &(u64, Call)| matches!(call, Call::RosterChange(_) | Call::VitalsChange(_));
    assert!(!calls.iter().any(changes), "the rest are heartbeats");
    assert_eq!(rig.times(&Call::TouchRoster).len(), 8);
    assert_eq!(rig.times(&Call::TouchVitals).len(), 60 - 10);
}

#[tokio::test(start_paused = true)]
async fn a_record_that_never_rests_is_whole_when_its_time_is_up_and_not_before() {
    let rig = Rig::start();
    for step in 1..=610_u64 {
        sleep(SECOND).await;
        rig.send(Status {
            oxygen_pct: Some(u8::try_from(step % 100).unwrap()),
            ..at(&format!("P{step}"))
        });
    }
    sleep(MOMENT).await;
    let whole: Vec<u64> = rig
        .whole_vitals()
        .iter()
        .filter(|w| w.1)
        .map(|w| w.0)
        .collect();
    // The fast one was first at 300 s and is whole once more after the whole slow one.
    let minutes = (0..=5).map(|n| n * 60_000);
    let expected: Vec<u64> = minutes
        .chain((0..=5).map(|n| 301_000 + n * 60_000))
        .collect();
    assert_eq!(whole, expected);
    assert_eq!(rig.whole_vitals().len(), 611);
    let calls = rig.calls();
    let slow = calls
        .iter()
        .filter(|(_, call)| matches!(call, Call::Roster(_)));
    assert_eq!(
        slow.map(|(at, _)| *at).collect::<Vec<_>>(),
        [0, 300_000, 600_000]
    );
    assert_eq!(rig.rosters("place").len(), 611);
}

#[tokio::test(start_paused = true)]
async fn after_a_refused_slow_record_both_are_whole() {
    let refused = at_once(Err(HubError::Refused));
    let rig = Rig::with(vec![at_once(Ok(())), refused], vec![]);
    sleep(5 * SECOND).await;
    rig.send(at("Lorville"));
    sleep(SECOND / 10).await;
    rig.send(Status {
        heart_rate_bpm: Some(90),
        ..at("Lorville")
    });
    sleep(3 * SECOND).await;
    let calls = rig.calls();
    assert_eq!(
        calls[2].1,
        Call::RosterChange(json!({"place": ["Lorville"]}))
    );
    assert_eq!(calls[3].1, Call::Ask);
    assert!(matches!(calls[4], (6000, Call::Roster(_))), "{calls:?}");
    let fast = Call::Vitals(json!({"hp": 100, "hr": 90}));
    assert_eq!(calls[5..], [(6000, fast)]);
}

#[tokio::test(start_paused = true)]
async fn a_burst_of_place_changes_becomes_two_slow_records_a_second_apart() {
    let rig = Rig::start();
    sleep(5 * SECOND).await;
    for n in 1..=10 {
        rig.send(at(&format!("P{n}")));
        sleep(MOMENT).await;
    }
    sleep(5 * SECOND).await;
    let places = rig.rosters("place");
    assert_eq!(
        places[1..],
        [(5000, json!(["P1"])), (6000, json!(["P10"]))],
        "the first change at once, the last one after the pause"
    );
    assert_eq!(rig.vitals("hp").len(), 1, "the fast record did not change");
}

#[tokio::test(start_paused = true)]
async fn health_goes_out_every_half_second_at_most() {
    let rig = Rig::start();
    for step in 0..100 {
        sleep(5 * MOMENT).await;
        rig.send(up(100 - step / 2));
    }
    let times = times(&rig.vitals("hp"));
    assert!((9..=11).contains(&times.len()), "{times:?}");
    assert!(times.windows(2).all(|p| p[1] - p[0] >= 500), "{times:?}");
    let steps: Vec<_> = rig.rosters("hb").into_iter().map(|(_, v)| v).collect();
    assert_eq!(steps, [5, 4, 3], "a slow record for each fifth");
}

#[tokio::test(start_paused = true)]
async fn oxygen_and_intoxication_are_as_urgent_as_health() {
    let rig = Rig::start();
    sleep(SECOND).await;
    let mut status = beating(80);
    status.oxygen_pct = Some(90);
    rig.send(status.clone());
    sleep(SECOND / 10).await;
    status.intoxication = Some(2);
    rig.send(status);
    sleep(SECOND).await;
    assert_eq!(times(&rig.vitals("o2")), [0, 1000, 1500]);
}

/// In control of a vehicle with these warning lights.
fn alarmed(alarms: Alarms) -> Status {
    Status {
        vehicle: Some(ControlledVehicle {
            name: "Test Cutter".into(),
            alarms,
            ..ControlledVehicle::default()
        }),
        ..up(100)
    }
}

#[tokio::test(start_paused = true)]
async fn an_alarm_and_its_end_are_as_urgent_as_health() {
    let rig = Rig::start();
    let missile = || Alarms {
        missile: true,
        ..Alarms::default()
    };
    rig.send(alarmed(Alarms::default()));
    sleep(3 * SECOND).await;
    rig.send(alarmed(missile()));
    sleep(SECOND / 10).await;
    rig.send(alarmed(Alarms {
        hit: true,
        ..missile()
    }));
    sleep(SECOND).await;
    rig.send(alarmed(Alarms::default()));
    sleep(SECOND).await;
    let alarms = rig.vitals("al");
    assert_eq!(times(&alarms)[1..], [3000, 3500, 4100]);
    assert_eq!(alarms[2].1, json!({"m": 1, "h": 1}));
    assert_eq!(alarms[3].1, Value::Null);
}

/// The pilot of a ship with these readings.
fn piloting(drop: DropReadings) -> Status {
    Status {
        crew_role: Some(CrewRole::Pilot),
        locomotion: Locomotion::Seated,
        seated_vehicle: Some(VehicleKind::Spaceship),
        vehicle: Some(ControlledVehicle {
            name: "Test Cutter".into(),
            landed: drop.landed,
            drop: Some(drop),
            ..ControlledVehicle::default()
        }),
        ..up(100)
    }
}

/// In the air at this height and speed, with the gear up.
fn flying(alt: u16, speed: u16) -> DropReadings {
    DropReadings {
        landed: false,
        alt: Some(alt),
        speed: Some(speed),
        vsi: Some(-6),
        gear: Some(Gear::Up),
        open: Some(false),
    }
}

#[tokio::test(start_paused = true)]
async fn height_and_speed_are_urgent_only_close_to_the_ground() {
    for (alt, pace) in [(200, 500), (201, 2000), (1500, 2000)] {
        let rig = Rig::start();
        for step in 0..100 {
            rig.send(piloting(flying(alt, 200 - step)));
            sleep(10 * MOMENT).await;
        }
        let times = times(&rig.vitals("drop"));
        // The first write is the joining one.
        let gaps: Vec<_> = times[1..].windows(2).map(|p| p[1] - p[0]).collect();
        assert!(gaps.len() > 2, "{alt} m: {times:?}");
        assert!(gaps.iter().all(|gap| *gap == pace), "{alt} m: {times:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn gear_doors_touchdown_and_the_block_itself_are_urgent_at_any_height() {
    let high = flying(1500, 60);
    let gear = DropReadings {
        gear: Some(Gear::Lowering),
        ..high
    };
    let open = DropReadings {
        open: Some(true),
        ..high
    };
    let landed = DropReadings {
        landed: true,
        alt: None,
        speed: None,
        vsi: None,
        ..high
    };
    let on_foot = Status {
        locomotion: Locomotion::OnFoot,
        ..piloting(high)
    };
    let slower = piloting(flying(1500, 59));
    // Another write gets through a second before the change, so a calm one has a second to wait.
    for (what, from, to, wait) in [
        ("gear", piloting(high), piloting(gear), 0),
        ("doors", piloting(high), piloting(open), 0),
        ("touchdown", piloting(high), piloting(landed), 0),
        ("it goes", piloting(high), on_foot.clone(), 0),
        ("it appears", on_foot, piloting(high), 0),
        ("speed", piloting(high), slower, 1000),
    ] {
        let rig = Rig::start();
        rig.send(from.clone());
        sleep(5 * SECOND).await;
        rig.send(Status {
            heart_rate_bpm: Some(80),
            ..from
        });
        sleep(SECOND).await;
        rig.send(Status {
            heart_rate_bpm: Some(80),
            ..to
        });
        sleep(3 * SECOND).await;
        let times = times(&rig.vitals("drop"));
        assert_eq!(times.last(), Some(&(6000 + wait)), "{what}: {times:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn surroundings_and_server_statistics_wait_two_seconds() {
    let rig = Rig::start();
    for step in 0..50 {
        sleep(20 * MOMENT).await;
        rig.send(Status {
            outside_temp_c: Some(step),
            server_fps: Some(step as u16),
            ..up(100)
        });
    }
    sleep(MOMENT).await;
    let all = [0, 2000, 4000, 6000, 8000, 10_000];
    assert_eq!(times(&rig.vitals("xt")), all);
}

#[tokio::test(start_paused = true)]
async fn a_heart_rate_that_never_rests_goes_out_every_two_seconds() {
    let rig = Rig::start();
    for step in 0..50 {
        sleep(20 * MOMENT).await;
        rig.send(beating(60 + step));
    }
    sleep(MOMENT).await;
    // Ten seconds of a new value every 200 ms: no heartbeat besides.
    assert_eq!(
        times(&rig.vitals("hr")),
        [0, 2000, 4000, 6000, 8000, 10_000]
    );
    assert!(rig.times(&Call::TouchVitals).is_empty());
}

#[tokio::test(start_paused = true)]
async fn health_does_not_wait_for_the_heart_rate() {
    let rig = Rig::start();
    sleep(3 * SECOND).await;
    rig.send(beating(90));
    sleep(SECOND / 10).await;
    rig.send(beating(95));
    sleep(SECOND / 10).await;
    rig.send(Status {
        heart_rate_bpm: Some(150),
        ..down()
    });
    sleep(SECOND).await;
    assert_eq!(
        rig.vitals("hr")[1..],
        [(3000, 90.into()), (3500, 150.into())]
    );
    assert_eq!(rig.rosters("lvl")[1..], [(3200, "down".into())]);
}

#[tokio::test(start_paused = true)]
async fn with_no_change_each_record_has_its_own_heartbeat() {
    let rig = Rig::start();
    sleep(35 * SECOND).await;
    // The same status again is no change.
    rig.send(up(100));
    sleep(90 * SECOND).await;
    let mut tens: Vec<u64> = (1..=12).map(|n| n * 10_000).collect();
    // Once a minute the fast one is written whole instead.
    tens.retain(|at| at % 60_000 != 0);
    assert_eq!(rig.times(&Call::TouchVitals), tens);
    assert_eq!(rig.times(&Call::TouchRoster), [60_000, 120_000]);
    assert_eq!(rig.calls().len(), 2 + 12 + 2);
}

#[tokio::test(start_paused = true)]
async fn a_failing_hub_is_retried_ever_more_slowly_with_the_newest_state() {
    let mut answers = vec![at_once(Ok(())), at_once(Err(offline()))];
    answers.extend((0..6).map(|_| at_once(Err(HubError::Server(503)))));
    let rig = Rig::with(vec![], answers);
    sleep(SECOND).await;
    rig.send(up(76));
    sleep(50 * SECOND).await;
    assert_eq!(
        rig.states(),
        [HubState::Connected, HubState::Retrying(offline())],
        "said once, whatever the later failures are"
    );
    rig.send(up(71));
    sleep(20 * SECOND).await;

    let puts = rig.vitals("hp");
    let expected = [0, 1, 2, 4, 8, 16, 31, 46, 61].map(|s| s * 1000);
    assert_eq!(times(&puts), expected);
    assert_eq!(puts.last().unwrap().1, 71);
    assert_eq!(
        rig.states()[1..],
        [HubState::Retrying(offline()), HubState::Connected]
    );
}

#[tokio::test(start_paused = true)]
async fn the_wait_starts_small_again_after_a_success() {
    let failed = || at_once(Err(offline()));
    let ok = || at_once(Ok(()));
    let rig = Rig::with(vec![failed(), failed(), ok(), failed(), ok()], vec![]);
    sleep(5 * SECOND).await;
    rig.send(at("Lorville"));
    sleep(5 * SECOND).await;
    assert_eq!(times(&rig.rosters("lvl")), [0, 1000, 3000, 5000, 6000]);
    assert_eq!(rig.states().len(), 4);
}

#[tokio::test(start_paused = true)]
async fn a_lost_heartbeat_ends_in_a_whole_record() {
    let lost = || vec![at_once(Ok(())), at_once(Err(offline()))];
    let rig = Rig::with(lost(), lost());
    sleep(62 * SECOND).await;
    // The last one goes with the whole slow record.
    assert_eq!(times(&rig.vitals("hp")), [0, 11_000, 61_000]);
    assert_eq!(times(&rig.rosters("lvl")), [0, 61_000]);
}

#[tokio::test(start_paused = true)]
async fn a_stuck_request_holds_a_change_no_longer_than_its_limit() {
    // The heart rate gets stuck; then the player goes down.
    let rig = Rig::with(vec![], vec![at_once(Ok(())), stuck()]);
    sleep(3 * SECOND).await;
    rig.send(beating(62));
    sleep(SECOND / 10).await;
    rig.send(down());
    sleep(8 * SECOND).await;
    assert_eq!(
        rig.vitals("hp")[1..],
        [(3000, 100.into()), (8000, 0.into())],
        "the retry is a second later and has the newest state"
    );
    assert_eq!(rig.rosters("lvl")[1..], [(7000, "down".into())]);
    assert_eq!(
        rig.rosters("st_at")[1..],
        [(7000, 3100.into())],
        "when it happened, not when it was sent"
    );
}

#[tokio::test(start_paused = true)]
async fn one_record_in_trouble_holds_the_other_up_by_one_request_at_most() {
    let mut answers = vec![at_once(Ok(()))];
    answers.extend((0..50).map(|_| stuck()));
    let rig = Rig::with(answers, vec![]);
    sleep(2 * SECOND).await;
    rig.send(at("Lorville"));
    for step in 0..40 {
        sleep(SECOND).await;
        rig.send(Status {
            health_pct: Some(100 - step),
            ..at("Lorville")
        });
    }
    let times = times(&rig.vitals("hp"));
    assert!(times.len() >= 9, "{times:?}");
    let limit = u64::try_from(REQUEST_LIMIT.as_millis()).unwrap();
    assert!(
        times[1..].windows(2).all(|p| p[1] - p[0] <= limit + 500),
        "{times:?}"
    );
}

#[tokio::test(start_paused = true)]
async fn a_refused_fast_record_is_followed_by_both_records_anew() {
    let refused = at_once(Err(HubError::Refused));
    let rig = Rig::with(vec![], vec![at_once(Ok(())), refused]);
    sleep(12 * SECOND).await;
    let calls = rig.calls();
    assert_eq!(
        calls[2..4],
        [(10_000, Call::TouchVitals), (10_000, Call::Ask)]
    );
    assert!(matches!(calls[4], (10_000, Call::Roster(_))), "{calls:?}");
    assert!(matches!(calls[5], (11_000, Call::Vitals(_))), "{calls:?}");
    assert_eq!(calls.len(), 6);
}

#[tokio::test(start_paused = true)]
async fn an_op_that_is_gone_ends_the_loop_without_a_leave() {
    for (state, end) in [
        (OpState::Ended, End::OpEnded),
        (OpState::Missing, End::NoSuchOp),
    ] {
        let rig = Rig::with(
            vec![],
            vec![at_once(Ok(())), at_once(Err(HubError::Refused))],
        );
        rig.book.lock().unwrap().op = (Duration::ZERO, Ok(state));
        let book = rig.book.clone();
        assert_eq!(rig.end().await, end);
        let calls = book.lock().unwrap().calls.clone();
        assert_eq!(calls.last(), Some(&(10_000, Call::Ask)));
    }
}

#[tokio::test(start_paused = true)]
async fn a_new_nonce_goes_out_with_the_next_slow_record() {
    let rig = Rig::start();
    sleep(5 * SECOND).await;
    let renew = |nonce: &str| {
        rig.about
            .send_modify(|about| about.nonce = Some(nonce.into()))
    };
    renew("nonce-0001");
    sleep(SECOND / 10).await;
    renew("nonce-0002");
    sleep(5 * SECOND).await;
    assert_eq!(
        rig.rosters("jn"),
        [
            (0, Value::Null),
            (5000, "nonce-0001".into()),
            (6000, "nonce-0002".into())
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn an_arrival_time_that_has_passed_is_taken_out() {
    let rig = Rig::start();
    rig.send(Status {
        vehicle: Some(ControlledVehicle {
            name: "Anvil Valkyrie".into(),
            quantum: QuantumState::Traveling,
            quantum_eta_ms: Some(30_000),
            ..ControlledVehicle::default()
        }),
        ..up(100)
    });
    sleep(61 * SECOND).await;
    let eta: Vec<_> = rig.rosters("qt").into_iter().map(|(_, v)| v).collect();
    assert_eq!(eta.first().unwrap()["eta"], 30_000);
    assert_eq!(eta.last().unwrap().get("eta"), None);
}

#[tokio::test(start_paused = true)]
async fn stopping_leaves_once_and_nothing_follows() {
    let rig = Rig::start();
    sleep(SECOND).await;
    rig.send(up(50));
    let (_, calls) = rig.stop().await;
    assert_eq!(calls[2..], [(1000, Call::Leave)]);
}

#[tokio::test(start_paused = true)]
async fn stopping_while_retrying_still_leaves() {
    let rig = Rig::with(vec![at_once(Err(offline()))], vec![]);
    sleep(MOMENT).await;
    let (_, calls) = rig.stop().await;
    assert_eq!(calls[1..], [(10, Call::Leave)]);
}

#[tokio::test(start_paused = true)]
async fn a_write_under_way_finishes_before_the_leave() {
    let rig = Rig::with(vec![(SECOND / 2, Ok(()))], vec![]);
    sleep(SECOND / 10).await;
    let (_, calls) = rig.stop().await;
    assert_eq!(calls[1..], [(500, Call::Leave)]);
}

#[tokio::test(start_paused = true)]
async fn stopping_takes_three_seconds_at_most_and_says_when_it_is_not_confirmed() {
    let rig = Rig::with(vec![stuck()], vec![]);
    let never = || (100 * SECOND, Ok(()));
    rig.book.lock().unwrap().leaves = [never(), never(), never()].into();
    sleep(SECOND).await;
    let (took, calls) = rig.stop_with(End::LeftUnconfirmed).await;
    assert_eq!(calls[1..], [(2000, Call::Leave), (3750, Call::Leave)]);
    assert!((2990..=3010).contains(&took), "{took}");
}

#[tokio::test(start_paused = true)]
async fn a_failed_leave_is_tried_again_until_the_time_is_up() {
    let failed = || at_once(Err(HubError::Server(503)));
    let rig = Rig::start();
    rig.book.lock().unwrap().leaves = [failed(), failed()].into();
    sleep(SECOND).await;
    let (_, calls) = rig.stop().await;
    let tries = [1000, 1250, 1500].map(|at| (at, Call::Leave));
    assert_eq!(calls[2..], tries);

    let rig = Rig::start();
    rig.book.lock().unwrap().leaves = (0..99).map(|_| failed()).collect();
    sleep(SECOND).await;
    let (took, _) = rig.stop_with(End::LeftUnconfirmed).await;
    assert!((2500..=3010).contains(&took), "{took}");
}

#[tokio::test(start_paused = true)]
async fn each_try_at_leaving_that_fails_is_told() {
    let rig = Rig::start();
    let error = HubError::Server(503);
    rig.book.lock().unwrap().leaves = [at_once(Err(error.clone()))].into();
    sleep(SECOND).await;
    let book = rig.book.clone();
    rig.stop().await;
    let states = book.lock().unwrap().states.clone();
    assert_eq!(states, [HubState::Connected, HubState::LeaveFailed(error)]);
}

#[tokio::test(start_paused = true)]
async fn leaving_an_op_that_was_just_ended_is_a_clean_leave() {
    let rig = Rig::start();
    sleep(SECOND).await;
    {
        let mut book = rig.book.lock().unwrap();
        // With the brief record and then without it.
        let refused = || at_once(Err(HubError::Refused));
        book.leaves = [refused(), refused()].into();
        book.op.1 = Ok(OpState::Ended);
    }
    let (_, calls) = rig.stop().await;
    let expected = [Call::Leave, Call::Leave, Call::Ask].map(|call| (1000, call));
    assert_eq!(calls[2..], expected);
}

#[tokio::test(start_paused = true)]
async fn a_write_that_lands_during_the_leave_does_not_bring_the_member_back() {
    // Given up a moment before the stop, and landing between the two leaves.
    let rig = Rig::with(vec![at_once(Ok(())), stuck()], vec![]);
    rig.book.lock().unwrap().late = Some(SECOND / 2);
    sleep(2 * SECOND).await;
    rig.send(down());
    sleep(4 * SECOND + MOMENT).await;
    let book = rig.book.clone();
    let (took, calls) = rig.stop().await;
    assert!(took <= 3000, "{took}");
    assert_eq!(times_of(&calls, &Call::Leave), [6010, 7010]);
    let board = &book.lock().unwrap().board;
    assert!(board.roster.is_none() && board.vitals.is_none());
}

#[tokio::test(start_paused = true)]
async fn an_old_slow_record_that_lands_late_is_corrected_in_ten_seconds() {
    let rig = Rig::with(vec![at_once(Ok(())), stuck()], vec![]);
    rig.book.lock().unwrap().late = Some(3 * SECOND);
    sleep(2 * SECOND).await;
    rig.send(down());
    sleep(3 * SECOND).await;
    rig.send(up(100));
    sleep(2 * SECOND + SECOND / 2).await;
    assert_eq!(rig.board().0, "up", "the newer write came first");
    sleep(3 * SECOND).await;
    assert_eq!(rig.board().0, "down", "the abandoned one landed at 9 s");
    sleep(7 * SECOND).await;
    assert_eq!(rig.board().0, "up");

    // Two whole records instead of heartbeats, and then heartbeats again.
    sleep(80 * SECOND).await;
    let whole = times(&rig.rosters("lvl"));
    assert_eq!(whole, [0, 2000, 7000, 17_000, 27_000]);
    assert_eq!(rig.times(&Call::TouchRoster), [87_000]);
}

#[tokio::test(start_paused = true)]
async fn an_old_fast_record_that_lands_late_is_corrected_in_ten_seconds() {
    let rig = Rig::with(vec![], vec![at_once(Ok(())), stuck()]);
    rig.book.lock().unwrap().late = Some(3 * SECOND);
    sleep(2 * SECOND).await;
    rig.send(up(41));
    sleep(3 * SECOND).await;
    rig.send(up(90));
    sleep(5 * SECOND).await;
    assert_eq!(rig.board().1, 41, "the abandoned one landed at 9 s");
    sleep(8 * SECOND).await;
    assert_eq!(rig.board().1, 90);
    sleep(30 * SECOND).await;
    let whole = times(&rig.vitals("hp"));
    assert_eq!(whole, [0, 2000, 7000, 17_000, 27_000]);
    assert_eq!(rig.times(&Call::TouchVitals), [37_000, 47_000]);
}

#[tokio::test(start_paused = true)]
async fn an_ended_op_is_recognised_when_a_refusal_leaves_no_time_to_ask() {
    let refused = (3 * SECOND, Err(HubError::Refused));
    let rig = Rig::with(vec![at_once(Ok(())), refused], vec![]);
    rig.book.lock().unwrap().op = (2 * SECOND, Ok(OpState::Ended));
    sleep(SECOND).await;
    rig.send(at("Lorville"));
    let book = rig.book.clone();
    assert_eq!(rig.end().await, End::OpEnded);
    let calls = book.lock().unwrap().calls.clone();
    assert_eq!(times_of(&calls, &Call::Ask), [4000, 6000]);
    assert_eq!(calls.len(), 5, "no second write: {calls:?}");
}

#[tokio::test(start_paused = true)]
async fn an_ended_op_is_recognised_when_every_write_times_out() {
    let rig = Rig::with(vec![at_once(Ok(())), stuck(), stuck(), stuck()], vec![]);
    rig.book.lock().unwrap().op = (2 * SECOND, Ok(OpState::Ended));
    sleep(SECOND).await;
    rig.send(at("Lorville"));
    assert_eq!(rig.end().await, End::OpEnded);
}

#[tokio::test(start_paused = true)]
async fn st_at_moves_only_with_the_state() {
    let rig = Rig::start();
    sleep(2 * SECOND).await;
    rig.send(up(30));
    sleep(2 * SECOND).await;
    rig.send(down());
    sleep(2 * SECOND).await;
    rig.send(Status {
        place: vec!["Lorville".into()],
        ..down()
    });
    sleep(2 * SECOND).await;
    let values: Vec<_> = rig.rosters("st_at").into_iter().map(|(_, v)| v).collect();
    assert_eq!(values, [0, 0, 4000, 4000]);
}

#[tokio::test(start_paused = true)]
async fn the_records_are_kept_alive_when_the_sender_is_gone() {
    let mut rig = Rig::start();
    sleep(SECOND).await;
    rig.send(up(50));
    rig.status = None;
    sleep(20 * SECOND + MOMENT).await;
    assert_eq!(rig.vitals("hp").last().unwrap(), &(1000, 50.into()));
    assert_eq!(rig.times(&Call::TouchVitals), [11_000, 21_000]);
}

/// The usage record's writes as `(when, whether whole)`.
fn notes(book: &Mutex<Book>) -> Vec<(u64, bool)> {
    let notes = &book.lock().unwrap().notes;
    let brief = |(at, note): &(u64, Note)| (*at, matches!(note, Note::Whole { .. }));
    notes.iter().map(brief).collect()
}

/// A loop whose usage record is answered so.
fn noted(answers: Vec<Answer>) -> Rig {
    let rig = Rig::start();
    rig.book.lock().unwrap().note_answers = answers.into();
    rig
}

#[tokio::test(start_paused = true)]
async fn the_usage_record_is_made_when_sharing_starts_and_changed_every_five_minutes() {
    let rig = Rig::with(vec![at_once(Err(offline())), (SECOND, Ok(()))], vec![]);
    sleep(SECOND + SECOND / 2).await;
    assert_eq!(notes(&rig.book), [], "the hub has no slow record yet");
    sleep(700 * SECOND).await;
    assert_eq!(
        notes(&rig.book),
        [(2000, true), (302_000, false), (602_000, false)]
    );
    let first = rig.book.lock().unwrap().notes[0].1.clone();
    let whole = Note::Whole {
        callsign: "TESTPILOT".into(),
        version: "0.2.1".into(),
    };
    assert_eq!(first, whole);
}

#[tokio::test(start_paused = true)]
async fn leaving_writes_the_usage_record_once_more() {
    let rig = Rig::start();
    sleep(20 * SECOND).await;
    let book = rig.book.clone();
    let (took, calls) = rig.stop().await;
    assert_eq!(times_of(&calls, &Call::Leave), [20_000]);
    assert_eq!(notes(&book), [(0, true), (20_000, false)]);
    assert_eq!(took, 0);

    // Nothing was shared, so there is nothing to note.
    let rig = Rig::with(vec![at_once(Err(offline()))], vec![]);
    sleep(MOMENT).await;
    let book = rig.book.clone();
    rig.stop().await;
    assert_eq!(notes(&book), []);
}

#[tokio::test(start_paused = true)]
async fn the_usage_record_is_written_once_more_when_the_op_has_ended() {
    let refused = at_once(Err(HubError::Refused));
    let rig = Rig::with(vec![], vec![at_once(Ok(())), refused]);
    rig.book.lock().unwrap().op = (Duration::ZERO, Ok(OpState::Ended));
    let book = rig.book.clone();
    assert_eq!(rig.end().await, End::OpEnded);
    assert_eq!(notes(&book), [(0, true), (10_000, false)]);
}

#[tokio::test(start_paused = true)]
async fn a_refused_usage_record_is_not_written_again_and_sharing_goes_on() {
    // At the first write, and at a later one.
    for (before, expected) in [
        (vec![], vec![(0, true)]),
        (vec![at_once(Ok(()))], vec![(0, true), (300_000, false)]),
    ] {
        let mut answers = before;
        answers.push(at_once(Err(HubError::Refused)));
        let (rig, plain) = (noted(answers), Rig::start());
        sleep(1000 * SECOND).await;
        assert_eq!(rig.states(), [HubState::Connected]);
        assert_eq!(rig.calls(), plain.calls(), "sharing is as without it");
        let book = rig.book.clone();
        rig.stop().await;
        assert_eq!(notes(&book), expected, "not when leaving either");
    }
}

#[tokio::test(start_paused = true)]
async fn a_failed_usage_record_waits_for_its_next_turn_and_sharing_goes_on() {
    let refused = || at_once(Err(HubError::Refused));
    for (answers, expected) in [
        // It cannot have arrived: whole again.
        (vec![at_once(Err(offline()))], [true, true, false]),
        (
            vec![at_once(Err(HubError::Server(401)))],
            [true, true, false],
        ),
        // It may have, and it had.
        (vec![stuck()], [true, false, false]),
        // It may have, and it had not.
        (vec![at_once(Err(broken())), refused()], [true, false, true]),
        // The hub held it before.
        (vec![at_once(Ok(())), stuck()], [true, false, false]),
    ] {
        let (rig, plain) = (noted(answers.clone()), Rig::start());
        sleep(610 * SECOND).await;
        let turns: Vec<_> = [0, 300_000, 600_000].into_iter().zip(expected).collect();
        assert_eq!(notes(&rig.book), turns, "{answers:?}");
        assert_eq!(rig.states(), [HubState::Connected]);
        assert_eq!(rig.calls(), plain.calls(), "{answers:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_usage_record_that_hangs_holds_up_neither_a_change_nor_the_leave() {
    let rig = noted(vec![(100 * SECOND, Ok(()))]);
    sleep(2 * SECOND).await;
    rig.send(down());
    sleep(2 * SECOND).await;
    assert_eq!(rig.vitals("hp").last(), Some(&(2000, 0.into())));
    let book = rig.book.clone();
    let (took, calls) = rig.stop().await;
    assert_eq!(times_of(&calls, &Call::Leave), [4000]);
    assert_eq!(took, 1000);
    assert_eq!(notes(&book), [(0, true)], "one write at a time");

    // With a leave that takes long, all of it together takes no longer than the leave may.
    let rig = noted(vec![at_once(Ok(())), (100 * SECOND, Ok(()))]);
    let slow = (SECOND + SECOND / 4, Ok(()));
    let failed = (SECOND + SECOND / 4, Err(HubError::Server(503)));
    rig.book.lock().unwrap().leaves = [failed, slow].into();
    sleep(SECOND).await;
    let (took, _) = rig.stop().await;
    assert_eq!(took, 3000);
}

/// The callsign in each write of the usage record so far.
fn callsigns(rig: &Rig) -> Vec<Option<String>> {
    let notes = &rig.book.lock().unwrap().notes;
    let callsign = |(_, note): &(u64, Note)| match note {
        Note::Whole { callsign, .. } => Some(callsign.clone()),
        Note::Change { callsign } => callsign.clone(),
    };
    notes.iter().map(callsign).collect()
}

fn named(handle: Option<&str>) -> Status {
    Status {
        handle: handle.map(str::to_owned),
        ..up(100)
    }
}

#[tokio::test(start_paused = true)]
async fn a_callsign_that_is_known_later_goes_out_once_with_the_next_usage_write() {
    let rig = Rig::start();
    rig.send(named(None));
    sleep(100 * SECOND).await;
    rig.send(named(Some("TESTPILOT")));
    sleep(100 * SECOND).await;
    assert_eq!(callsigns(&rig), [Some("?".into())], "not before its turn");
    sleep(800 * SECOND).await;
    let expected = [Some("?".into()), Some("TESTPILOT".into()), None, None];
    assert_eq!(callsigns(&rig), expected);
}

#[tokio::test(start_paused = true)]
async fn a_callsign_that_is_known_just_before_leaving_goes_out_with_the_last_usage_write() {
    let rig = Rig::start();
    rig.send(named(None));
    sleep(10 * SECOND).await;
    rig.send(named(Some("TESTPILOT")));
    sleep(10 * SECOND).await;
    let book = rig.book.clone();
    rig.stop().await;
    let last = book.lock().unwrap().notes.last().cloned();
    let callsign = Some("TESTPILOT".into());
    assert_eq!(last, Some((20_000, Note::Change { callsign })));
}

#[tokio::test(start_paused = true)]
async fn a_callsign_that_stays_is_never_sent_again() {
    let rig = Rig::start();
    sleep(1000 * SECOND).await;
    let expected = [Some("TESTPILOT".into()), None, None, None];
    assert_eq!(callsigns(&rig), expected);
}

#[tokio::test(start_paused = true)]
async fn a_new_callsign_whose_write_failed_goes_out_again() {
    for answer in [at_once(Err(offline())), at_once(Err(broken())), stuck()] {
        let rig = noted(vec![at_once(Ok(())), answer.clone()]);
        rig.send(named(None));
        sleep(SECOND).await;
        rig.send(named(Some("TESTPILOT")));
        sleep(1000 * SECOND).await;
        let new = || Some("TESTPILOT".to_owned());
        let expected = [Some("?".into()), new(), new(), None];
        assert_eq!(callsigns(&rig), expected, "{answer:?}");
    }

    // The hub may hold the new one, so the old one has to be said again too.
    let rig = noted(vec![at_once(Ok(())), stuck()]);
    sleep(SECOND).await;
    rig.send(named(Some("OTHER")));
    sleep(400 * SECOND).await;
    rig.send(named(Some("TESTPILOT")));
    sleep(600 * SECOND).await;
    let expected = ["TESTPILOT", "OTHER", "TESTPILOT"].map(|name| Some(name.to_owned()));
    assert_eq!(callsigns(&rig)[..3], expected);
    assert_eq!(callsigns(&rig)[3..], [None]);
}

/// A loop whose brief record is answered so.
fn briefed(answers: Vec<Answer>) -> Rig {
    let rig = Rig::start();
    rig.book.lock().unwrap().brief_answers = answers.into();
    rig
}

fn briefs(rig: &Rig) -> Vec<(u64, BriefWrite)> {
    rig.book.lock().unwrap().briefs.clone()
}

/// The brief record's writes as `(when, whether whole)`.
fn whole_briefs(rig: &Rig) -> Vec<(u64, bool)> {
    let whole = |(at, write)| (at, matches!(write, BriefWrite::Whole(_)));
    briefs(rig).into_iter().map(whole).collect()
}

/// Up at full health in this seat, which only the slow record says.
fn seated(seat: &str) -> Status {
    Status {
        seat: Some(seat.into()),
        ..up(100)
    }
}

/// The brief record that belongs to this slow one.
fn brief_of(slow: &Value) -> Value {
    let names = [
        "handle", "lvl", "hb", "st_at", "in_game", "gs", "shard", "jn", "id", "ship", "crew",
        "loco",
    ];
    let mut fields = slow.as_object().unwrap().clone();
    let last = fields
        .get("place")
        .and_then(|place| place.as_array()?.last().cloned());
    fields.retain(|name, _| names.contains(&name.as_str()));
    fields.extend(last.map(|last| ("pl".to_owned(), last)));
    Value::Object(fields)
}

#[tokio::test(start_paused = true)]
async fn the_first_brief_record_is_whole_and_follows_the_slow_one() {
    let rig = Rig::with(vec![at_once(Err(offline())), (SECOND, Ok(()))], vec![]);
    sleep(SECOND + SECOND / 2).await;
    assert_eq!(briefs(&rig), [], "the hub has no slow record yet");
    sleep(SECOND).await;
    let [(2000, BriefWrite::Whole(brief))] = &briefs(&rig)[..] else {
        panic!("{:?}", briefs(&rig));
    };
    let slow = rig.book.lock().unwrap().board.roster.clone().unwrap();
    assert_eq!(json!(brief), brief_of(&slow));
}

#[tokio::test(start_paused = true)]
async fn the_brief_record_is_written_when_one_of_its_fields_changes_and_then_only_that() {
    let rig = Rig::start();
    sleep(5 * SECOND).await;
    rig.send(seated("Test Seat"));
    sleep(5 * SECOND).await;
    assert_eq!(rig.rosters("seat").len(), 2);
    assert_eq!(briefs(&rig).len(), 1, "a seat is the slow record's alone");

    rig.send(up(70));
    sleep(5 * SECOND).await;
    rig.send(Status {
        out_of_game: Some(vt_core::OutOfGame::Loading),
        ..down()
    });
    sleep(5 * SECOND).await;
    rig.send(down());
    sleep(5 * SECOND).await;
    let change = |at, fields: Value| {
        let fields = fields.as_object().unwrap().clone();
        (at, BriefWrite::Change(fields))
    };
    assert_eq!(
        briefs(&rig)[1..],
        [
            change(10_000, json!({"hb": 4})),
            change(
                15_000,
                json!({"lvl": "down", "hb": 0, "st_at": 15_000, "gs": "load"})
            ),
            change(20_000, json!({"gs": null})),
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn the_brief_record_follows_the_last_name_of_the_place_and_no_other() {
    let rig = Rig::start();
    let places: [&[&str]; 5] = [
        &["Stanton", "Daymar"],
        // An earlier name changes, and one more comes before the last.
        &["Pyro", "Daymar"],
        &["Pyro", "Orbit", "Daymar"],
        &["Pyro", "Orbit"],
        &[],
    ];
    for place in places {
        sleep(5 * SECOND).await;
        rig.send(Status {
            place: place.iter().map(|name| (*name).to_owned()).collect(),
            ..up(100)
        });
    }
    sleep(5 * SECOND).await;
    assert_eq!(rig.rosters("place").len(), 6);
    let change = |at, pl: Value| {
        let fields = json!({ "pl": pl }).as_object().unwrap().clone();
        (at, BriefWrite::Change(fields))
    };
    assert_eq!(
        briefs(&rig)[1..],
        [
            change(5000, "Daymar".into()),
            change(20_000, "Orbit".into()),
            change(25_000, Value::Null),
        ]
    );
}

#[tokio::test(start_paused = true)]
async fn the_ship_the_crew_role_and_the_locomotion_go_out_with_the_brief_record() {
    let rig = Rig::start();
    sleep(5 * SECOND).await;
    rig.send(Status {
        ship_channel: Some("Test Cutter".into()),
        crew_role: Some(vt_core::CrewRole::Gunner),
        ..up(100)
    });
    sleep(5 * SECOND).await;
    let fields = json!({"ship": "Test Cutter", "crew": "gunner"});
    let change = |fields: Value| BriefWrite::Change(fields.as_object().unwrap().clone());
    assert_eq!(briefs(&rig)[1..], [(5000, change(fields))]);

    // Out of the ship, beside which the game still names it.
    rig.send(Status {
        ship_channel: Some("Test Cutter".into()),
        locomotion: vt_core::Locomotion::Eva,
        ..up(100)
    });
    sleep(5 * SECOND).await;
    let fields = json!({"crew": null, "loco": "eva"});
    assert_eq!(briefs(&rig)[2..], [(10_000, change(fields))]);
}

#[tokio::test(start_paused = true)]
async fn a_brief_record_that_rests_has_a_heartbeat_and_is_whole_every_five_minutes() {
    let rig = Rig::start();
    sleep(610 * SECOND).await;
    let expected: Vec<_> = (0..=10).map(|n| (n * 60_000, n % 5 == 0)).collect();
    assert_eq!(whole_briefs(&rig), expected);
    let beat = BriefWrite::Change(Map::new());
    let beats = briefs(&rig).iter().filter(|(_, w)| *w == beat).count();
    assert_eq!(beats, 8);
}

#[tokio::test(start_paused = true)]
async fn a_brief_record_that_never_rests_is_whole_every_five_minutes_too() {
    let rig = Rig::start();
    for step in 1..=610_u32 {
        sleep(SECOND).await;
        rig.send(up(if step % 2 == 0 { 100 } else { 70 }));
    }
    sleep(MOMENT).await;
    let writes = whole_briefs(&rig);
    let whole: Vec<u64> = writes.iter().filter(|w| w.1).map(|w| w.0).collect();
    assert_eq!(whole, [0, 300_000, 600_000]);
    assert_eq!(writes.len(), 611);
}

#[tokio::test(start_paused = true)]
async fn a_failed_brief_record_is_tried_again_whole_and_the_others_go_on() {
    let ok = || at_once(Ok(()));
    for (answer, whole) in [
        // It cannot have arrived.
        (at_once(Err(offline())), vec![0, 3000]),
        (at_once(Err(HubError::Server(400))), vec![0, 3000]),
        // It may have: whole until that is settled.
        (at_once(Err(broken())), vec![0, 3000, 13_000, 23_000]),
        (
            at_once(Err(HubError::Server(503))),
            vec![0, 3000, 13_000, 23_000],
        ),
        (stuck(), vec![0, 7000, 17_000, 27_000]),
    ] {
        let (rig, plain) = (briefed(vec![ok(), answer.clone()]), Rig::start());
        for rig in [&rig, &plain] {
            sleep_until(rig.start + 2 * SECOND).await;
            rig.send(up(70));
        }
        for step in 0..60_u8 {
            sleep(SECOND).await;
            for rig in [&rig, &plain] {
                rig.send(Status {
                    oxygen_pct: Some(step),
                    seat: Some(format!("Seat {step}")),
                    ..up(70)
                });
            }
        }
        let writes = whole_briefs(&rig);
        let found: Vec<u64> = writes.iter().filter(|w| w.1).map(|w| w.0).collect();
        assert_eq!(found, whole, "{answer:?}");
        assert_eq!(rig.calls(), plain.calls(), "{answer:?}");
        let told = HubState::Retrying(answer.1.unwrap_err());
        let connected = HubState::Connected;
        assert_eq!(rig.states(), [connected.clone(), told, connected]);
    }
}

#[tokio::test(start_paused = true)]
async fn a_hub_that_refuses_the_brief_record_is_asked_every_five_minutes_and_sharing_goes_on() {
    let (rig, plain) = (Rig::start(), Rig::start());
    rig.book.lock().unwrap().knows_no_brief = true;
    for step in 1..=1000_u32 {
        sleep(SECOND).await;
        for rig in [&rig, &plain] {
            rig.send(up(if step % 2 == 0 { 100 } else { 70 }));
        }
    }
    let expected = [0, 300_000, 600_000, 900_000].map(|at| (at, true));
    assert_eq!(whole_briefs(&rig), expected);
    assert_eq!(rig.calls(), plain.calls(), "sharing is as without it");
    assert_eq!(rig.states(), [HubState::Connected]);

    let book = rig.book.clone();
    let (_, calls) = rig.stop().await;
    assert_eq!(times_of(&calls, &Call::Leave), [1_000_000]);
    assert_eq!(book.lock().unwrap().leaves_brief, [false], "not refused");
}

#[tokio::test(start_paused = true)]
async fn a_hub_that_knows_the_brief_record_later_gets_it_with_the_next_try() {
    let rig = Rig::start();
    rig.book.lock().unwrap().knows_no_brief = true;
    sleep(100 * SECOND).await;
    rig.book.lock().unwrap().knows_no_brief = false;
    sleep(300 * SECOND).await;
    let expected = [(0, true), (300_000, true), (360_000, false)];
    assert_eq!(whole_briefs(&rig), expected);
}

#[tokio::test(start_paused = true)]
async fn a_refusal_ends_the_trouble_with_the_brief_record() {
    let refused = at_once(Err(HubError::Refused));
    let rig = briefed(vec![at_once(Err(offline())), refused]);
    sleep(10 * SECOND).await;
    let expected = [
        HubState::Connected,
        HubState::Retrying(offline()),
        HubState::Connected,
    ];
    assert_eq!(rig.states(), expected);
    assert_eq!(briefs(&rig).len(), 2);
}

#[tokio::test(start_paused = true)]
async fn the_brief_record_is_whole_again_when_the_hub_had_lost_the_slow_one() {
    let refused = at_once(Err(HubError::Refused));
    let rig = Rig::with(vec![at_once(Ok(())), refused], vec![]);
    sleep(5 * SECOND).await;
    rig.book.lock().unwrap().board = Board::default();
    rig.send(seated("Test Seat"));
    sleep(5 * SECOND).await;
    rig.send(up(70));
    sleep(5 * SECOND).await;
    assert_eq!(whole_briefs(&rig), [(0, true), (10_000, true)]);
}

#[tokio::test(start_paused = true)]
async fn leaving_removes_the_brief_record() {
    let rig = Rig::start();
    sleep(5 * SECOND).await;
    let book = rig.book.clone();
    assert!(book.lock().unwrap().board.brief.is_some());
    rig.stop().await;
    let book = book.lock().unwrap();
    assert_eq!(book.leaves_brief, [true]);
    let board = &book.board;
    assert!(board.roster.is_none() && board.vitals.is_none() && board.brief.is_none());
}

#[tokio::test(start_paused = true)]
async fn a_leave_that_is_refused_for_the_brief_record_removes_the_others_at_once() {
    let rig = Rig::start();
    sleep(5 * SECOND).await;
    let book = rig.book.clone();
    book.lock().unwrap().knows_no_brief = true;
    let (took, _) = rig.stop().await;
    let book = book.lock().unwrap();
    assert_eq!(book.leaves_brief, [true, false]);
    assert!(book.board.roster.is_none() && book.board.vitals.is_none());
    assert_eq!(took, 0);
    assert_eq!(book.states, [HubState::Connected], "told to nobody");
}

#[tokio::test(start_paused = true)]
async fn a_brief_record_under_way_finishes_before_the_leave_or_is_followed_by_a_second_one() {
    let rig = briefed(vec![(SECOND / 2, Ok(()))]);
    sleep(SECOND / 10).await;
    let book = rig.book.clone();
    let (_, calls) = rig.stop().await;
    assert_eq!(times_of(&calls, &Call::Leave), [500]);
    assert!(book.lock().unwrap().board.brief.is_none());

    let rig = briefed(vec![stuck()]);
    sleep(SECOND / 10).await;
    let book = rig.book.clone();
    let (took, calls) = rig.stop().await;
    assert_eq!(times_of(&calls, &Call::Leave), [1100, 2100]);
    assert_eq!(book.lock().unwrap().leaves_brief, [true, true]);
    assert!(took <= 3000, "{took}");
}

#[tokio::test(start_paused = true)]
async fn a_refused_change_of_the_brief_record_is_followed_at_once_by_a_whole_one() {
    // The hub loses the member's records, and what changes next is the brief one's.
    for next in [down(), up(70)] {
        let rig = Rig::start();
        sleep(5 * SECOND).await;
        rig.send(seated("Test Seat"));
        sleep(SECOND / 2).await;
        rig.book.lock().unwrap().board.brief = None;
        rig.send(next);
        sleep(SECOND / 10).await;
        let expected = [(0, true), (5500, false), (5500, true)];
        assert_eq!(whole_briefs(&rig), expected);
        assert!(rig.book.lock().unwrap().board.brief.is_some());
        assert_eq!(rig.states(), [HubState::Connected], "told to nobody");
    }
}

#[tokio::test(start_paused = true)]
async fn a_hub_that_lost_every_record_has_the_brief_one_again_right_after_the_slow_one() {
    // The brief record's change is due first, and without a slow record the hub takes neither that
    // nor a whole one.
    let refused = at_once(Err(HubError::Refused));
    let rig = Rig::with(vec![at_once(Ok(())), at_once(Ok(())), refused], vec![]);
    sleep(5 * SECOND).await;
    rig.send(seated("Test Seat"));
    sleep(SECOND / 2).await;
    rig.book.lock().unwrap().board = Board::default();
    rig.send(down());
    sleep(5 * SECOND).await;
    let expected = [(0, true), (5500, false), (5500, true), (7000, true)];
    assert_eq!(whole_briefs(&rig), expected);
    assert_eq!(rig.rosters("lvl").last().unwrap().0, 7000);
    let book = rig.book.lock().unwrap();
    let slow = book.board.roster.as_ref().unwrap();
    assert_eq!(book.board.brief, Some(brief_of(slow)));
}

#[tokio::test(start_paused = true)]
async fn a_brief_record_that_was_left_without_its_slow_one_is_removed_when_leaving() {
    // An older program that left with the same identity took the other two records along.
    let rig = Rig::start();
    sleep(5 * SECOND).await;
    rig.send(seated("Test Seat"));
    sleep(SECOND / 2).await;
    {
        let mut book = rig.book.lock().unwrap();
        (book.board.roster, book.board.vitals) = (None, None);
    }
    rig.send(down());
    sleep(SECOND / 10).await;
    assert_eq!(whole_briefs(&rig)[1..], [(5500, false), (5500, true)]);
    let book = rig.book.clone();
    rig.stop().await;
    let book = book.lock().unwrap();
    assert_eq!(book.leaves_brief, [true]);
    assert!(book.board.brief.is_none());
}

#[tokio::test(start_paused = true)]
async fn a_brief_record_left_from_an_earlier_time_is_removed_even_before_the_first_write() {
    let rig = Rig::with(vec![(SECOND, Ok(()))], vec![]);
    rig.book.lock().unwrap().board.brief = Some(json!({"handle": "TESTPILOT"}));
    sleep(SECOND / 2).await;
    let book = rig.book.clone();
    let (_, calls) = rig.stop().await;
    assert_eq!(times_of(&calls, &Call::Leave), [1000]);
    let book = book.lock().unwrap();
    assert_eq!(book.leaves_brief, [true]);
    assert_eq!(book.briefs, []);
    assert!(book.board.roster.is_none() && book.board.brief.is_none());
}

#[tokio::test(start_paused = true)]
async fn a_hub_that_stops_taking_the_brief_record_is_asked_every_five_minutes_from_then_on() {
    let rig = Rig::start();
    sleep(5 * SECOND).await;
    rig.book.lock().unwrap().knows_no_brief = true;
    for step in 0..700_u32 {
        rig.send(up(if step % 2 == 0 { 70 } else { 100 }));
        sleep(SECOND).await;
    }
    let refused = [
        (5000, false),
        (5000, true),
        // With the next whole slow record, in case that was what the hub missed.
        (300_000, true),
        (600_000, true),
    ];
    assert_eq!(whole_briefs(&rig)[1..], refused);
    let book = rig.book.clone();
    rig.stop().await;
    assert_eq!(book.lock().unwrap().leaves_brief, [false]);
}

#[tokio::test(start_paused = true)]
async fn a_refusal_settles_a_brief_record_whose_outcome_was_not_known() {
    let refused = at_once(Err(HubError::Refused));
    let rig = briefed(vec![at_once(Err(broken())), refused]);
    sleep(5 * SECOND).await;
    let book = rig.book.clone();
    let (_, calls) = rig.stop().await;
    assert_eq!(times_of(&calls, &Call::Leave), [5000], "once is enough");
    assert_eq!(book.lock().unwrap().leaves_brief, [false]);
}

/// Whatever fails, the two records agree soon after, though nothing changes any more.
#[tokio::test(start_paused = true)]
async fn the_hub_holds_the_slow_record_s_values_in_the_brief_one_after_a_failure_of_the_last_write()
{
    for failure in [
        at_once(Err(offline())),
        at_once(Err(broken())),
        at_once(Err(HubError::Server(400))),
        at_once(Err(HubError::Server(503))),
        at_once(Err(HubError::Refused)),
        stuck(),
    ] {
        let rig = Rig::start();
        for step in 0..20_u8 {
            rig.send(Status {
                handle: (step % 9 != 0).then(|| format!("PILOT {step}")),
                shard: (step % 4 != 0).then(|| format!("shard_{step}")),
                in_game: step % 5 != 0,
                ..up(100 - step)
            });
            sleep(SECOND / 2).await;
        }
        sleep(5 * SECOND).await;
        rig.book.lock().unwrap().brief_answers = [failure.clone()].into();
        rig.about
            .send_modify(|about| about.nonce = Some("nonce-0001".into()));
        rig.send(Status {
            shard: None,
            place: vec!["Stanton".into(), "Daymar".into()],
            ..down()
        });
        sleep(10 * SECOND).await;
        let book = rig.book.lock().unwrap();
        assert!(book.brief_answers.is_empty());
        let slow = book.board.roster.as_ref().unwrap();
        assert_eq!(
            (&slow["lvl"], &slow["jn"]),
            (&json!("down"), &json!("nonce-0001"))
        );
        assert_eq!(book.board.brief, Some(brief_of(slow)), "{failure:?}");
    }
}

#[test]
fn a_wait_grows_by_half_of_it_at_most_and_not_always_alike() {
    let waits: Vec<Duration> = (0..200).map(|_| scattered(10 * SECOND)).collect();
    let (least, most) = (waits.iter().min().unwrap(), waits.iter().max().unwrap());
    assert!(*least >= 10 * SECOND && *most <= 15 * SECOND, "{waits:?}");
    assert!(*most - *least > SECOND, "{waits:?}");
}

#[tokio::test(start_paused = true)]
async fn chance_is_in_every_wait() {
    let failed = || at_once(Err(offline()));
    let rig = Rig::scattering(vec![failed(), failed()], vec![], |wait| wait + wait / 2);
    sleep(10 * SECOND).await;
    assert_eq!(times(&rig.rosters("lvl")), [0, 1500, 4500]);
}

#[tokio::test(start_paused = true)]
async fn writes_that_time_out_wait_ever_longer_too() {
    let rig = Rig::with((0..6).map(|_| stuck()).collect(), vec![]);
    sleep(80 * SECOND).await;
    let waits = [1, 2, 4, 8, 15, 15].map(|wait| 4000 + wait * 1000);
    let mut at = 0;
    let mut expected = vec![0];
    for wait in waits {
        at += wait;
        expected.push(at);
    }
    // Every second one is followed by the question how the op stands, which takes no time here.
    assert_eq!(times(&rig.rosters("lvl"))[..7], expected);
}

#[tokio::test(start_paused = true)]
async fn a_hub_that_goes_on_refusing_is_asked_every_minute_in_the_end() {
    let refused = || at_once(Err(HubError::Refused));
    let rig = Rig::with((0..16).map(|_| refused()).collect(), vec![]);
    sleep(2400 * SECOND).await;
    let tries = times(&rig.rosters("lvl"));
    let waits: Vec<u64> = tries
        .windows(2)
        .map(|two| (two[1] - two[0]) / 1000)
        .collect();
    let expected = [1, 2, 4, 8, 15, 15, 15, 15, 15, 15, 30, 60, 60, 60, 60, 60];
    assert_eq!(waits[..16], expected);
    assert_eq!(rig.states().last(), Some(&HubState::Connected));
}

#[tokio::test(start_paused = true)]
async fn another_record_than_the_refused_one_does_not_wait_long() {
    let refused = || at_once(Err(HubError::Refused));
    for (slow, fast) in [(12, 0), (0, 12)] {
        let answers = |count| (0..count).map(|_| refused()).collect();
        let rig = Rig::with(answers(slow), answers(fast));
        // The twelfth refusal is at 135 s, and the same record would wait until 195 s.
        sleep(140 * SECOND).await;
        let good = Status {
            health_pct: Some(50),
            ..at("Lorville")
        };
        rig.send(good.clone());
        sleep(9 * SECOND).await;
        assert_ne!(rig.board().1, 50, "the short wait holds");
        sleep(SECOND + 10 * MOMENT).await;
        assert_eq!(rig.board().1, 50);
        let slow = &rig.book.lock().unwrap().board.roster.clone().unwrap();
        assert_eq!(slow["place"], json!(["Lorville"]));
        assert_eq!(rig.states().last(), Some(&HubState::Connected));
    }
}

#[tokio::test(start_paused = true)]
async fn only_refusals_by_the_rules_make_the_wait_grow_long() {
    for error in [
        HubError::Server(429),
        HubError::Server(408),
        HubError::Server(402),
        HubError::NoIdentity("HTTP 400, USER_DISABLED".into()),
    ] {
        let rig = Rig::with(
            (0..20).map(|_| at_once(Err(error.clone()))).collect(),
            vec![],
        );
        sleep(300 * SECOND).await;
        let tries = times(&rig.rosters("lvl"));
        let longest = tries.windows(2).map(|two| two[1] - two[0]).take(20).max();
        assert_eq!(longest, Some(15_000), "{error}");
        assert_eq!(
            rig.states(),
            [HubState::Retrying(error), HubState::Connected]
        );
    }
}

#[tokio::test(start_paused = true)]
async fn a_no_of_the_hub_after_an_outage_is_told_and_the_other_way_round() {
    let failed = |error: HubError| at_once(Err(error));
    let (refused, busy) = (HubError::Refused, HubError::Server(503));
    let answers = [
        failed(offline()),
        failed(busy),
        failed(refused.clone()),
        failed(refused.clone()),
        failed(offline()),
    ];
    let rig = Rig::with(answers.into(), vec![]);
    sleep(60 * SECOND).await;
    let expected = [
        HubState::Retrying(offline()),
        HubState::Retrying(refused),
        HubState::Retrying(offline()),
        HubState::Connected,
    ];
    assert_eq!(rig.states(), expected);
}

/// As when the PC slept for so long that a board removed the records.
#[tokio::test(start_paused = true)]
async fn a_change_to_a_record_that_is_gone_is_followed_by_the_whole_one_without_a_long_wait() {
    let refused = || at_once(Err(HubError::Refused));
    // The hub loses the record again and again, and refuses only what is not whole.
    let answers = (0..30).flat_map(|_| [at_once(Ok(())), refused()]);
    let rig = Rig::with(answers.collect(), vec![]);
    for step in 0..30_u64 {
        sleep(4 * SECOND).await;
        rig.book.lock().unwrap().board = Board::default();
        rig.send(at(&format!("P{step}")));
        sleep(SECOND + MOMENT).await;
        let changed = (4 + 5 * step) * 1000 + step * 10;
        let calls = rig.calls();
        let slow = calls.iter().filter(|(at, _)| *at >= changed);
        let slow: Vec<&(u64, Call)> = slow
            .filter(|(_, call)| matches!(call, Call::Roster(_) | Call::RosterChange(_)))
            .collect();
        let [(first, Call::RosterChange(_)), (second, Call::Roster(_))] = slow[..] else {
            panic!("{slow:?}");
        };
        assert_eq!((*first, *second), (changed, changed + 1000));
        assert_eq!(rig.states().last(), Some(&HubState::Connected));
        assert_eq!(rig.board().0, "up");
    }
    sleep(10 * SECOND).await;
    assert_eq!(rig.board(), ("up".into(), 100.into()), "the fast one too");

    // Nor does it make the wait of a whole one longer that is refused after it.
    let answers = [at_once(Ok(())), refused(), refused(), refused()];
    let rig = Rig::with(answers.into(), vec![]);
    sleep(4 * SECOND).await;
    rig.send(at("Lorville"));
    sleep(10 * SECOND).await;
    assert_eq!(times(&rig.rosters("lvl")), [0, 4000, 5000, 6000, 8000]);
}

#[tokio::test(start_paused = true)]
async fn an_identity_that_is_gone_ends_the_loop() {
    let gone = || at_once(Err(HubError::SignedOut));
    for (roster, vitals) in [
        (vec![at_once(Ok(())), gone()], vec![]),
        (vec![], vec![at_once(Ok(())), gone()]),
    ] {
        let rig = Rig::with(roster, vitals);
        let book = rig.book.clone();
        assert_eq!(rig.end().await, End::SignedOut);
        assert!(times_of(&book.lock().unwrap().calls, &Call::Leave).is_empty());
    }
}
