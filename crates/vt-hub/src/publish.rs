//! The upload loop: writes the player's records at their own limited rates, keeps them alive in
//! between, retries when the hub cannot be reached, and leaves the op at the end.
//!
//! Of the slow and the fast record one request is under way at a time, and each gives up after the
//! session's limit, so trouble with one record holds the other up by one request at most: whichever
//! has waited longest goes next. The fast record is only ever sent while the hub is known to hold the
//! slow one.
//!
//! The brief record is a copy of some of the slow one's fields, which a hub may not know. Its writes
//! run beside those of the other two, so that nothing that happens to them holds those up.
//!
//! Every board of the op downloads every write, so a change names only the fields that differ from
//! what the hub is known to hold. Whenever that is in doubt, the whole record is written, and also
//! once in a while without any doubt.

use std::pin::{Pin, pin};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::Map;
use tokio::sync::watch;
use tokio::task::JoinSet;
use tokio::time::{Instant, sleep, sleep_until, timeout, timeout_at};
use vt_core::Status;

use crate::client::{HubError, OpState, REQUEST_LIMIT, Session};
use crate::code::OpCode;
use crate::record::{About, BriefRecord, BriefWrite, RosterRecord, VitalsRecord, changes};
use crate::usage::{Note, Scribe, Usage, UsageId};

/// The shortest time between two writes of the slow record.
const ROSTER_INTERVAL: Duration = Duration::from_secs(1);
/// How long the slow record may go without a write before a heartbeat is sent.
const ROSTER_HEARTBEAT: Duration = Duration::from_secs(60);
/// The shortest time between two writes of the fast record when health, oxygen, intoxication or an
/// alarm changed, a ship touched down or took off, its gear or doors moved, its approach readings
/// came or went, or their numbers changed close to the ground.
const VITALS_INTERVAL: Duration = Duration::from_millis(500);
/// The same for any other change. The heart rate changes about every second, the height and speed of a
/// ship higher up all the time, and every write is downloaded by every page that shows it.
const VITALS_CALM_INTERVAL: Duration = Duration::from_secs(2);
const VITALS_HEARTBEAT: Duration = Duration::from_secs(10);
/// The longest a record goes without being written whole, so that nothing the hub holds wrongly
/// stays: the first write that is due after this is whole.
const ROSTER_WHOLE: Duration = Duration::from_secs(5 * 60);
const VITALS_WHOLE: Duration = Duration::from_secs(60);
/// How long the brief record waits after the hub refused a whole one, most likely because its rules
/// do not know it.
const BRIEF_REFUSED_WAIT: Duration = Duration::from_secs(5 * 60);
const FIRST_RETRY: Duration = Duration::from_secs(1);
const LONGEST_RETRY: Duration = Duration::from_secs(15);
/// After this many refusals of a record in a row its wait grows beyond [`LONGEST_RETRY`], up to
/// [`LONGEST_REFUSED`], as long as there is nothing else to write than what was refused.
const PATIENT_REFUSALS: u32 = 10;
const LONGEST_REFUSED: Duration = Duration::from_secs(60);
/// The longest that stopping may take.
const LEAVE_LIMIT: Duration = Duration::from_secs(3);
/// The part of [`LEAVE_LIMIT`] that a request already under way may use.
const FINISH_LIMIT: Duration = Duration::from_secs(1);
/// How long one try at leaving may take, so that there is time for another.
const LEAVE_TRY: Duration = Duration::from_millis(1500);
const LEAVE_RETRY: Duration = Duration::from_millis(250);
/// How long after a leave that got through it is repeated, when a write that was given up could
/// still land and bring the member back.
const LEAVE_REPEAT: Duration = Duration::from_secs(1);
/// How long the last write of the usage record may go on after everything else has ended.
const USAGE_LIMIT: Duration = Duration::from_secs(1);
/// After a write whose outcome is not known, how many times a record is written whole again once a write got
/// through, and how long each waits; until then every change is written whole too. The first
/// write can land after a newer one and put an old state back.
const REWRITES: u8 = 2;
const REWRITE_INTERVAL: Duration = Duration::from_secs(10);

/// Whether what is shared reaches the hub.
#[derive(Debug, Clone, PartialEq)]
pub enum HubState {
    Connected,
    /// Writes are failing and being retried. Holds the first failure. Told again when the hub begins
    /// to say no after it could not be reached, or the other way round; see
    /// [`HubError::is_rejection`].
    Retrying(HubError),
    /// One try at leaving the op failed. Another follows if there is time.
    LeaveFailed(HubError),
}

/// Why publishing ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum End {
    /// It was asked to stop, and the player's records are gone.
    Left,
    /// It was asked to stop, and the hub did not confirm that it removed the player's records.
    LeftUnconfirmed,
    /// The op's creator ended it.
    OpEnded,
    /// There is no op with this code.
    NoSuchOp,
    /// The player's identity is gone and cannot be renewed, so nothing can be written or removed
    /// any more.
    SignedOut,
}

/// What the loop needs from the hub.
trait Hub {
    async fn put_roster(&mut self, record: &RosterRecord) -> Result<(), HubError>;
    async fn put_vitals(&mut self, record: &VitalsRecord) -> Result<(), HubError>;
    async fn change_roster(
        &mut self,
        held: &RosterRecord,
        record: &RosterRecord,
    ) -> Result<(), HubError>;
    async fn change_vitals(
        &mut self,
        held: &VitalsRecord,
        record: &VitalsRecord,
    ) -> Result<(), HubError>;
    async fn touch_roster(&mut self) -> Result<(), HubError>;
    async fn touch_vitals(&mut self) -> Result<(), HubError>;
    async fn op_state(&mut self) -> Result<OpState, HubError>;
    /// Removes the player's records, the brief one only if `brief`.
    async fn leave(&mut self, brief: bool) -> Result<(), HubError>;
    /// One write of the brief record, beside whatever else is under way.
    fn write_brief(
        &self,
        write: BriefWrite,
    ) -> impl Future<Output = Result<(), HubError>> + Send + 'static + use<Self>;
    /// For one write of the usage record, beside whatever else is under way.
    fn scribe(&self) -> impl Scribe + use<Self>;
}

struct Member {
    session: Session,
    op: OpCode,
    usage: UsageId,
}

/// A member as of now, whose token is good for one more write.
struct MemberScribe {
    session: Session,
    op: OpCode,
    usage: UsageId,
}

impl Scribe for MemberScribe {
    async fn write(self, note: Note) -> Result<(), HubError> {
        self.session.note_usage(&self.usage, &self.op, note).await
    }
}

impl Hub for Member {
    async fn put_roster(&mut self, record: &RosterRecord) -> Result<(), HubError> {
        self.session.put_roster(&self.op, record).await
    }

    async fn put_vitals(&mut self, record: &VitalsRecord) -> Result<(), HubError> {
        self.session.put_vitals(&self.op, record).await
    }

    async fn change_roster(
        &mut self,
        held: &RosterRecord,
        record: &RosterRecord,
    ) -> Result<(), HubError> {
        self.session.change_roster(&self.op, held, record).await
    }

    async fn change_vitals(
        &mut self,
        held: &VitalsRecord,
        record: &VitalsRecord,
    ) -> Result<(), HubError> {
        self.session.change_vitals(&self.op, held, record).await
    }

    async fn touch_roster(&mut self) -> Result<(), HubError> {
        self.session.touch_roster(&self.op).await
    }

    async fn touch_vitals(&mut self) -> Result<(), HubError> {
        self.session.touch_vitals(&self.op).await
    }

    async fn op_state(&mut self) -> Result<OpState, HubError> {
        self.session.op_state(&self.op).await
    }

    async fn leave(&mut self, brief: bool) -> Result<(), HubError> {
        self.session.remove(&self.op, brief).await
    }

    fn write_brief(
        &self,
        write: BriefWrite,
    ) -> impl Future<Output = Result<(), HubError>> + Send + 'static + use<> {
        let (session, op) = (self.session.clone(), self.op.clone());
        async move { session.write_brief(&op, write).await }
    }

    fn scribe(&self) -> impl Scribe + use<> {
        MemberScribe {
            session: self.session.clone(),
            op: self.op.clone(),
            usage: self.usage.clone(),
        }
    }
}

/// Shares `status` with the op until `stop` resolves, then leaves (trying for 3 s), or until
/// the hub says the op is gone. If the status sender goes away, the last status is kept alive
/// until `stop`.
///
/// A new value of `about` goes out with the next write of the slow record. `on_state` is called with
/// the outcome of the first write, which is the slow record's, then on each change between
/// connected and retrying, and at the end for each try at leaving that failed.
///
/// Beside that it keeps the usage record of this time of sharing, of which nothing is told.
pub async fn publish(
    session: Session,
    op: OpCode,
    status: watch::Receiver<Status>,
    about: watch::Receiver<About>,
    version: &'static str,
    stop: impl Future<Output = ()>,
    on_state: impl FnMut(HubState),
) -> End {
    let hub = Member {
        session,
        op,
        usage: UsageId::new(),
    };
    let latest = Latest::new(status, about, version, unix_ms);
    run(hub, latest, pin!(stop), on_state, scattered).await
}

fn unix_ms() -> u64 {
    let since = SystemTime::now().duration_since(UNIX_EPOCH);
    since.map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// What there is to share, as last seen on the channels.
struct Latest<C> {
    status: watch::Receiver<Status>,
    about: watch::Receiver<About>,
    version: &'static str,
    now_ms: C,
    current: Status,
    state_at_ms: u64,
}

impl<C: Fn() -> u64> Latest<C> {
    fn new(
        mut status: watch::Receiver<Status>,
        about: watch::Receiver<About>,
        version: &'static str,
        now_ms: C,
    ) -> Self {
        let current = status.borrow_and_update().clone();
        Latest {
            status,
            about,
            version,
            state_at_ms: now_ms(),
            now_ms,
            current,
        }
    }

    /// Waits for something new and takes it. Never resolves once both senders are gone.
    async fn changed(&mut self) {
        tokio::select! {
            () = news(&mut self.status) => {
                let next = self.status.borrow_and_update().clone();
                if next.state != self.current.state {
                    self.state_at_ms = (self.now_ms)();
                }
                self.current = next;
            }
            () = news(&mut self.about) => {
                self.about.borrow_and_update();
            }
        }
    }

    fn roster(&self) -> RosterRecord {
        let now_ms = (self.now_ms)();
        RosterRecord::from_status(
            &self.current,
            self.state_at_ms,
            now_ms,
            self.version,
            &self.about.borrow(),
        )
    }

    fn vitals(&self) -> VitalsRecord {
        VitalsRecord::from_status(&self.current)
    }
}

/// Resolves when the channel has a new value; never when its sender is gone.
async fn news<T>(channel: &mut watch::Receiver<T>) {
    if channel.changed().await.is_err() {
        std::future::pending::<()>().await;
    }
}

/// One of the records and how its writes are going.
struct Track<R> {
    /// What the last write that got through left the hub with; `None` when the last one did not.
    written: Option<R>,
    /// Whether the hub may have lost the record since.
    lost: bool,
    /// When the last whole write that got through was started, and how long that is enough.
    whole: Option<Instant>,
    whole_for: Duration,
    /// How many more times the record has to be written whole, because a write whose outcome is
    /// not known may replace what the hub holds.
    rewrites: u8,
    /// When the last write that counts for `rewrites` was started.
    rewritten: Option<Instant>,
    pace: Pace,
    /// The record that the hub refused last, and when any other may be written.
    refused: Option<(R, Instant)>,
}

/// How a record is brought to the hub.
enum Write<'a, R> {
    Whole,
    /// What differs from this record, which the hub holds.
    Changes(&'a R),
    /// The hub holds this very record, so a heartbeat is enough.
    Touch,
}

#[derive(Clone, Copy)]
enum Pace {
    /// The last request got through and was started then.
    Since(Instant),
    /// Nothing got through yet, or the last request did not: the next is due then.
    At(Instant),
}

impl<R: PartialEq> Track<R> {
    fn new(now: Instant, whole_for: Duration) -> Self {
        Track {
            written: None,
            lost: false,
            whole: None,
            whole_for,
            rewrites: 0,
            rewritten: None,
            pace: Pace::At(now),
            refused: None,
        }
    }

    /// When the next request for this record is due. `interval` says how long after the one
    /// before it a change from the record the hub holds may be written.
    fn due(&self, record: &R, heartbeat: Duration, interval: impl Fn(&R) -> Duration) -> Instant {
        if let (Pace::At(at), Some((refused, other_at))) = (self.pace, &self.refused)
            && refused != record
        {
            return at.min(*other_at);
        }
        match (self.pace, &self.written) {
            (Pace::At(at), _) => at,
            (Pace::Since(last), Some(written)) if written != record => last + interval(written),
            (Pace::Since(last), _) if self.rewrites > 0 => last + heartbeat.min(REWRITE_INTERVAL),
            (Pace::Since(last), _) => last + heartbeat,
        }
    }

    /// How `record` has to be written now: whole unless the hub is sure to hold the one before it
    /// and was sent a whole one lately.
    fn write(&self, record: &R, now: Instant) -> Write<'_, R> {
        let lately = self.whole.is_some_and(|whole| now < whole + self.whole_for);
        match &self.written {
            Some(written) if lately && self.rewrites == 0 && !self.lost => {
                if written == record {
                    Write::Touch
                } else {
                    Write::Changes(written)
                }
            }
            _ => Write::Whole,
        }
    }

    /// Notes that `record` got through and returns whether it was written whole.
    fn accepted(&mut self, record: R, started: Instant) -> bool {
        let whole = matches!(self.write(&record, started), Write::Whole);
        if whole {
            self.whole = Some(started);
        }
        // Until `rewrites` is 0 every write is whole. Those that follow one another too fast count
        // as one, so that a record that never rests is settled as late as one that does.
        if self.rewrites > 0 {
            match self.rewritten {
                Some(last) if started < last + REWRITE_INTERVAL => {}
                Some(_) => {
                    self.rewrites -= 1;
                    self.rewritten = Some(started);
                }
                None => self.rewritten = Some(started),
            }
        }
        self.lost = false;
        self.refused = None;
        self.written = Some(record);
        self.pace = Pace::Since(started);
        whole
    }

    /// Notes that a request failed, whether it may have written the record all the same, and when
    /// the next one is due.
    fn failed(&mut self, unsure: bool, next: Instant) {
        if unsure {
            self.rewrites = REWRITES;
        }
        self.rewritten = None;
        self.written = None;
        self.refused = None;
        self.pace = Pace::At(next);
    }

    /// Notes that the hub refused the whole `record`, and when to try again with it and with another.
    fn refused(&mut self, record: R, next: Instant, other: Instant) {
        self.failed(false, next);
        self.refused = Some((record, other));
    }
}

/// What becomes of a wait before the next try.
type Scatter = fn(Duration) -> Duration;

/// Adds up to half of the wait by chance, so that programs which lost the hub together do not all
/// come back in the same moment.
fn scattered(wait: Duration) -> Duration {
    let mut random = [0];
    // Without a random number the wait is as good as any.
    let _ = getrandom::fill(&mut random);
    wait + wait * u32::from(random[0]) / (2 * u32::from(u8::MAX))
}

/// A record's run of failures.
struct Trouble {
    first: Option<HubError>,
    wait: Option<Duration>,
    timeouts: u32,
    refusals: u32,
    scatter: Scatter,
}

impl Trouble {
    fn none(scatter: Scatter) -> Trouble {
        Trouble {
            first: None,
            wait: None,
            timeouts: 0,
            refusals: 0,
            scatter,
        }
    }

    /// Notes that a request got through.
    fn over(&mut self) {
        *self = Trouble::none(self.scatter);
    }

    /// Notes that the hub refused some changed fields, or a heartbeat, and returns when to write the
    /// whole record. The hub has most likely lost the one before, as after a long sleep of the PC, so
    /// this says nothing about how it takes a whole one, and makes no later wait longer.
    fn part_refused(&mut self) -> Instant {
        self.note(HubError::Refused);
        Instant::now() + (self.scatter)(FIRST_RETRY)
    }

    /// Notes a failure and returns when to try again.
    fn failed(&mut self, error: HubError) -> Instant {
        self.timeouts += u32::from(error == HubError::TimedOut);
        let refused = error == HubError::Refused;
        self.refusals = if refused { self.refusals + 1 } else { 0 };
        self.note(error);
        let longest = if self.refusals > PATIENT_REFUSALS {
            LONGEST_REFUSED
        } else {
            LONGEST_RETRY
        };
        let wait = self
            .wait
            .map_or(FIRST_RETRY, |wait| (wait * 2).min(longest));
        self.wait = Some(wait);
        Instant::now() + (self.scatter)(wait)
    }

    /// Notes that the hub's rules refused a whole record. Returns when to try again with it, and when
    /// with another one, which the hub may well take.
    fn refused(&mut self) -> (Instant, Instant) {
        let same = self.failed(HubError::Refused);
        let short = self.wait.unwrap_or(FIRST_RETRY).min(LONGEST_RETRY);
        (same, same.min(Instant::now() + (self.scatter)(short)))
    }

    /// Keeps the first error of each kind.
    fn note(&mut self, error: HubError) {
        let is_same = |first: &HubError| first.is_rejection() == error.is_rejection();
        if !self.first.as_ref().is_some_and(is_same) {
            self.first = Some(error);
        }
    }
}

/// The brief record and its writes, one at a time beside those of the other two.
struct Brief {
    track: Track<BriefRecord>,
    trouble: Trouble,
    /// The write under way, if any. It ends with this.
    writing: JoinSet<Result<(), HubError>>,
    sent: Option<Sent>,
    /// Whether the hub may have lost the record during that write.
    lost_meanwhile: bool,
    /// Whether the hub may hold the record, so that it has to be removed. At first an earlier time of
    /// sharing may have left one.
    held: bool,
    /// Whether the hub took the record since it last refused a whole one.
    taken: bool,
    /// Whether the next whole slow record ends the wait after a refusal. The hub takes this record
    /// only beside a slow one, and one that took it before may just have lost that.
    waits_for_slow: bool,
}

/// A write of the brief record that is under way.
struct Sent {
    /// What it brings to the hub.
    record: BriefRecord,
    whole: bool,
    started: Instant,
}

impl Brief {
    fn new(now: Instant, scatter: Scatter) -> Brief {
        Brief {
            track: Track::new(now, ROSTER_WHOLE),
            trouble: Trouble::none(scatter),
            writing: JoinSet::new(),
            sent: None,
            lost_meanwhile: false,
            held: true,
            taken: false,
            waits_for_slow: false,
        }
    }

    /// When the next write is due; `None` while one is under way. Its pace is the slow record's.
    fn due(&self, record: &BriefRecord) -> Option<Instant> {
        let due = |_: &BriefRecord| ROSTER_INTERVAL;
        (self.sent.is_none()).then(|| self.track.due(record, ROSTER_HEARTBEAT, due))
    }

    /// Starts the write that is due.
    fn write(&mut self, hub: &impl Hub, record: BriefRecord) {
        let started = Instant::now();
        let write = match self.track.write(&record, started) {
            Write::Whole => BriefWrite::Whole(record.clone()),
            Write::Changes(held) => BriefWrite::Change(changes(held, &record)),
            Write::Touch => BriefWrite::Change(Map::new()),
        };
        self.sent = Some(Sent {
            record,
            whole: matches!(write, BriefWrite::Whole(_)),
            started,
        });
        self.writing.spawn(hub.write_brief(write));
    }

    /// Notes that the slow record was written whole, so that the hub may have lost this one.
    fn lose(&mut self) {
        if self.sent.is_some() {
            self.lost_meanwhile = true;
            return;
        }
        self.track.lost = true;
        if std::mem::take(&mut self.waits_for_slow) {
            self.track.pace = Pace::At(Instant::now());
        }
    }

    /// Resolves when the write under way has ended; never when there is none. Can be dropped and
    /// called again at any time.
    async fn ended(&mut self) {
        let Some(result) = self.writing.join_next().await else {
            return std::future::pending().await;
        };
        let lost = std::mem::take(&mut self.lost_meanwhile);
        let Some(sent) = self.sent.take() else {
            return;
        };
        // A write that broke off says nothing about the hub.
        match result.unwrap_or(Err(HubError::Unreadable)) {
            Ok(()) => {
                (self.held, self.taken) = (true, true);
                self.trouble.over();
                self.track.accepted(sent.record, sent.started);
                self.track.lost = lost;
            }
            // A hub that took the record before has most likely lost it: whole again, at once.
            Err(HubError::Refused) if !sent.whole => {
                self.track.failed(false, Instant::now());
            }
            // The hub does not take the record. That is told to nobody, and the others go on. If it
            // took one before, the slow record may be what is missing: one more try beside a new one,
            // and the brief one may still be there. If not, it holds none, and one whose outcome was
            // not known has not got there either.
            Err(HubError::Refused) => {
                self.trouble.over();
                let taken = std::mem::take(&mut self.taken);
                if !taken {
                    self.held = false;
                    self.track.rewrites = 0;
                }
                let wait = if taken && lost {
                    Duration::ZERO
                } else {
                    BRIEF_REFUSED_WAIT
                };
                self.waits_for_slow = taken && !lost;
                self.track.failed(false, Instant::now() + wait);
            }
            Err(error) => {
                let unsure = error.may_have_arrived();
                self.held |= unsure;
                self.track.failed(unsure, self.trouble.failed(error));
            }
        }
    }

    /// Lets the write under way finish, but not beyond `limit`. Returns whether it is not known what
    /// became of a write.
    async fn finish(&mut self, limit: Instant) -> bool {
        while self.sent.is_some() {
            if timeout_at(limit, self.ended()).await.is_err() {
                self.writing.abort_all();
                self.held = true;
                return true;
            }
        }
        self.track.rewrites > 0
    }
}

/// A request's record, as it is sent.
enum Request {
    Roster(Box<RosterRecord>),
    Vitals(VitalsRecord),
}

/// How a request ended.
enum Outcome {
    /// The hub answered the write or did not.
    Written(Result<(), HubError>),
    /// The hub refused the write and could not be asked why.
    Unexplained(HubError),
    /// The hub said how the op stands, and nothing was written.
    Op(OpState),
}

async fn run<H: Hub, C: Fn() -> u64>(
    mut hub: H,
    mut latest: Latest<C>,
    mut stop: Pin<&mut impl Future<Output = ()>>,
    mut on_state: impl FnMut(HubState),
    scatter: Scatter,
) -> End {
    let start = Instant::now();
    let mut roster: Track<RosterRecord> = Track::new(start, ROSTER_WHOLE);
    let mut vitals: Track<VitalsRecord> = Track::new(start, VITALS_WHOLE);
    let (mut roster_trouble, mut vitals_trouble) = (Trouble::none(scatter), Trouble::none(scatter));
    let mut brief = Brief::new(start, scatter);
    // Whether the hub took the slow record and nothing since says that it lost it.
    let mut joined = false;
    // Whether the next request only asks how the op stands. On a slow link there is no time for
    // that after a refusal, and an op that is gone refuses every write.
    let mut ask_first = false;
    // What was told last: whether writes fail, and if so, whether the hub says no to them.
    let mut told: Option<Option<bool>> = None;
    let mut tried = false;
    let mut usage = Usage::new();

    let stopping = loop {
        let troubles = [&roster_trouble, &vitals_trouble, &brief.trouble];
        let firsts = troubles.into_iter().filter_map(|t| t.first.as_ref());
        // The hub is only said to refuse when nothing else is wrong.
        let trouble = firsts.min_by_key(|error| error.is_rejection());
        let now = trouble.map(HubError::is_rejection);
        // Nothing is told before the first request has ended.
        if tried && told != Some(now) {
            told = Some(now);
            on_state(trouble.map_or(HubState::Connected, |e| HubState::Retrying(e.clone())));
        }

        // Wait until something is due.
        let (roster_now, vitals_now) = (latest.roster(), latest.vitals());
        let roster_due = roster.due(&roster_now, ROSTER_HEARTBEAT, |_| ROSTER_INTERVAL);
        let vitals_due = vitals.due(&vitals_now, VITALS_HEARTBEAT, |written| {
            if vitals_now.urgently_differs(written) {
                VITALS_INTERVAL
            } else {
                VITALS_CALM_INTERVAL
            }
        });
        let vitals_first = joined && vitals_due < roster_due;
        let due = if vitals_first { vitals_due } else { roster_due };
        let brief_due = brief.due(&roster_now.brief()).filter(|_| joined);
        let brief_first = brief_due.filter(|brief_due| *brief_due < due);
        tokio::select! {
            biased;
            () = &mut stop => break Stopping::now(),
            () = latest.changed() => continue,
            () = usage.due() => {
                usage.write(hub.scribe(), &roster_now);
                continue;
            }
            () = brief.ended() => continue,
            () = sleep_until(brief_first.unwrap_or(due)) => {}
        }
        if brief_first.is_some() {
            brief.write(&hub, latest.roster().brief());
            continue;
        }

        // Send it. The record is built now, because time passed while waiting.
        let request = if vitals_first {
            Request::Vitals(latest.vitals())
        } else {
            Request::Roster(Box::new(latest.roster()))
        };
        let started = Instant::now();
        let whole = match &request {
            Request::Roster(record) => matches!(roster.write(record, started), Write::Whole),
            Request::Vitals(record) => matches!(vitals.write(record, started), Write::Whole),
        };
        let call = async {
            if ask_first {
                return hub
                    .op_state()
                    .await
                    .map_or_else(Outcome::Unexplained, Outcome::Op);
            }
            let result = match &request {
                Request::Roster(record) => match roster.write(record, started) {
                    Write::Whole => hub.put_roster(record).await,
                    Write::Changes(held) => hub.change_roster(held, record).await,
                    Write::Touch => hub.touch_roster().await,
                },
                Request::Vitals(record) => match vitals.write(record, started) {
                    Write::Whole => hub.put_vitals(record).await,
                    Write::Changes(held) => hub.change_vitals(held, record).await,
                    Write::Touch => hub.touch_vitals().await,
                },
            };
            if result != Err(HubError::Refused) {
                return Outcome::Written(result);
            }
            // Refused is what an op that is gone looks like. Asking counts as part of the
            // request, so that the other record does not wait for two.
            match timeout_at(started + REQUEST_LIMIT, hub.op_state()).await {
                Ok(Ok(OpState::Open)) => Outcome::Written(result),
                Ok(Ok(gone)) => Outcome::Op(gone),
                Ok(Err(error)) => Outcome::Unexplained(error),
                Err(_) => Outcome::Unexplained(HubError::TimedOut),
            }
        };
        let outcome = match attend(call, stop.as_mut(), &mut latest).await {
            Ok(outcome) => outcome,
            Err(stopping) => break stopping,
        };
        let (result, wrote) = match outcome {
            Outcome::Op(gone @ (OpState::Ended | OpState::Missing)) => {
                let last = usage.finish(hub.scribe(), latest.roster());
                let _ = timeout(USAGE_LIMIT, last).await;
                return match gone {
                    OpState::Ended => End::OpEnded,
                    _ => End::NoSuchOp,
                };
            }
            // The write is still due.
            Outcome::Op(OpState::Open) => {
                ask_first = false;
                continue;
            }
            Outcome::Written(result) => (result, true),
            Outcome::Unexplained(error) => {
                ask_first = true;
                (Err(error), false)
            }
        };
        // Every later try would fail too, the leave as well.
        if result == Err(HubError::SignedOut) {
            return End::SignedOut;
        }

        tried = true;
        let abandoned = wrote && result == Err(HubError::TimedOut);
        let unsure = wrote && result.as_ref().is_err_and(HubError::may_have_arrived);
        match (request, result) {
            (Request::Roster(record), Ok(())) => {
                joined = true;
                usage.sharing();
                roster_trouble.over();
                // A whole one may have replaced one that the hub had lost, and then it has lost the
                // fast one too. That one's changes alone would be taken as a record of their own. The
                // same goes for the brief one.
                if roster.accepted(*record, started) {
                    vitals.lost = true;
                    brief.lose();
                }
            }
            (Request::Vitals(record), Ok(())) => {
                vitals_trouble.over();
                vitals.accepted(record, started);
            }
            (Request::Roster(record), Err(error)) => {
                // Refused in an op that is there: the hub may not hold the record any more.
                joined &= error != HubError::Refused;
                note_failure(
                    &mut roster,
                    &mut roster_trouble,
                    *record,
                    error,
                    whole,
                    unsure,
                );
            }
            (Request::Vitals(record), Err(error)) => {
                if error == HubError::Refused {
                    // The slow record is missing: write it anew, and this one after it.
                    joined = false;
                    roster.failed(false, Instant::now());
                }
                note_failure(
                    &mut vitals,
                    &mut vitals_trouble,
                    record,
                    error,
                    whole,
                    unsure,
                );
            }
        }
        // Writes that keep timing out may each be a refusal whose second try did not fit in.
        let timeouts = roster_trouble.timeouts + vitals_trouble.timeouts;
        ask_first |= abandoned && timeouts.is_multiple_of(2);
    };
    let brief_unsure = brief.finish(stopping.finish_by).await;
    let unsure = stopping.cut_off || brief_unsure || roster.rewrites > 0 || vitals.rewrites > 0;
    let last = usage.finish(hub.scribe(), latest.roster());
    let leaving = leave(&mut hub, brief.held, stopping.leave_by, unsure, on_state);
    beside(leaving, last, stopping.leave_by).await
}

/// Notes that the write of `record`, `whole` or not, failed so, and `unsure` whether it arrived.
fn note_failure<R: PartialEq>(
    track: &mut Track<R>,
    trouble: &mut Trouble,
    record: R,
    error: HubError,
    whole: bool,
    unsure: bool,
) {
    if error != HubError::Refused {
        track.failed(unsure, trouble.failed(error));
    } else if whole {
        let (next, other) = trouble.refused();
        track.refused(record, next, other);
    } else {
        track.failed(unsure, trouble.part_refused());
    }
}

/// Runs `leaving` and the last write of the usage record side by side. That write gets a moment more
/// when the leave is done first, but not beyond `leave_by`.
async fn beside(
    leaving: impl Future<Output = End>,
    last: impl Future<Output = ()>,
    leave_by: Instant,
) -> End {
    let (mut leaving, mut last) = (pin!(leaving), pin!(last));
    tokio::select! {
        biased;
        end = &mut leaving => {
            let _ = timeout_at((Instant::now() + USAGE_LIMIT).min(leave_by), last).await;
            end
        }
        () = &mut last => leaving.await,
    }
}

/// How much time there is for leaving, and whether a write was cut off for it.
struct Stopping {
    /// Until when a request already under way may go on.
    finish_by: Instant,
    leave_by: Instant,
    cut_off: bool,
}

impl Stopping {
    fn now() -> Stopping {
        let now = Instant::now();
        Stopping {
            finish_by: now + FINISH_LIMIT,
            leave_by: now + LEAVE_LIMIT,
            cut_off: false,
        }
    }
}

/// Removes the player's records, trying until the hub confirms it or the time is up. When it
/// is `unsure` what became of a write, it leaves once more after a moment, in case that write landed
/// in between. `brief` says whether there may be a brief record to remove.
async fn leave<H: Hub>(
    hub: &mut H,
    mut brief: bool,
    leave_by: Instant,
    unsure: bool,
    mut on_state: impl FnMut(HubState),
) -> End {
    let mut confirmed = false;
    loop {
        let limit = (Instant::now() + LEAVE_TRY).min(leave_by);
        let pause = match timeout_at(limit, hub.leave(brief)).await {
            Ok(Ok(())) if confirmed || !unsure => return End::Left,
            Ok(Ok(())) => {
                confirmed = true;
                LEAVE_REPEAT
            }
            // A brief record that the hub does not know may not keep the others there.
            Ok(Err(HubError::Refused)) if brief => {
                brief = false;
                continue;
            }
            // An op that is gone took the records with it.
            Ok(Err(HubError::Refused)) => match timeout_at(leave_by, hub.op_state()).await {
                Ok(Ok(OpState::Ended | OpState::Missing)) => return End::Left,
                _ => {
                    on_state(HubState::LeaveFailed(HubError::Refused));
                    LEAVE_RETRY
                }
            },
            Ok(Err(error)) => {
                on_state(HubState::LeaveFailed(error));
                LEAVE_RETRY
            }
            Err(_) => {
                on_state(HubState::LeaveFailed(HubError::TimedOut));
                LEAVE_RETRY
            }
        };
        if Instant::now() + pause >= leave_by {
            return if confirmed {
                End::Left
            } else {
                End::LeftUnconfirmed
            };
        }
        sleep(pause).await;
    }
}

/// Runs `call` to its end while still watching what there is to share, so that `st_at` is when
/// the state really changed. The error is that `stop` came first.
async fn attend<T, C: Fn() -> u64>(
    call: impl Future<Output = T>,
    mut stop: Pin<&mut impl Future<Output = ()>>,
    latest: &mut Latest<C>,
) -> Result<T, Stopping> {
    let mut call = pin!(call);
    loop {
        tokio::select! {
            biased;
            () = &mut stop => {
                // Let the request finish first: cut off, it could still land after the leave
                // and bring the member back.
                let mut stopping = Stopping::now();
                stopping.cut_off = timeout_at(stopping.finish_by, call).await.is_err();
                return Err(stopping);
            }
            () = latest.changed() => {}
            outcome = &mut call => return Ok(outcome),
        }
    }
}

#[cfg(test)]
mod tests;
