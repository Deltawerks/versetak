//! `sim` and `sim-op`: simulated members, for testing and showing the board without players.

use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};
use tokio::runtime::Runtime;
use tokio::sync::{Semaphore, watch};
use tokio::task::JoinSet;
use tokio::time::Instant;
use vt_hub::{
    About, Assign, End, HubConfig, HubError, HubState, IdentityStore, Lead, NoGame, OpCode, OpPlan,
    OpState, Role, Session, Unit, UnitKind, publish,
};

use crate::command::{
    Fatal, SIGNED_OUT, check_stored, existing_op, finish, hub_sentence, identity_refusal, named_or,
    sign_in_with, with_runtime,
};
use crate::join::LEAVING;
use crate::ops::CreateOptions;
use crate::run::{AGENT_VERSION, AbortOnDrop};
use crate::script::{Actor, LOOP_SECONDS, Part, Plan};
use crate::share::hub_line;
use crate::terminal::Stop;

const STEP: Duration = Duration::from_millis(250);
/// How long after a failed assignment the next try comes.
const ASSIGN_RETRY: Duration = Duration::from_secs(2);
/// How many refusals of an assignment are enough to give it up.
const ASSIGN_TRIES: usize = 3;
const END_TRIES: usize = 3;
const END_RETRY: Duration = Duration::from_secs(1);
/// How many members sign in at the same time.
const SIGN_INS: usize = 8;
/// How long after each other the members join, so that a company does not arrive as one burst.
const JOIN_GAP: Duration = Duration::from_millis(40);
/// Firebase allows about 100 new anonymous accounts an hour from one address.
const MOST_SIGN_UPS: usize = 60;
/// Everything simulated is named so, on every board.
const PREFIX: &str = "SIM";
/// What stands in for the name of an install.
const CHANNEL: &str = "SIM";

const CALLSIGNS: [&str; 64] = [
    "KESTREL", "ANVIL", "BISON", "COBALT", "DRIFTER", "EMBER", "FALCON", "GRANITE", "HARRIER",
    "IRONSIDE", "JACKAL", "KODIAK", "LANTERN", "MAKO", "NOMAD", "OSPREY", "PYTHON", "QUARRY",
    "RAVEN", "SABLE", "TALON", "UMBER", "VIPER", "WARDEN", "YONDER", "ZEPHYR", "ARGON", "BASALT",
    "CINDER", "DAGGER", "ECLIPSE", "FLINT", "GALLOWS", "HATCHET", "INDIGO", "JUNIPER", "KEEL",
    "LODESTAR", "MERIDIAN", "NIMBUS", "ONYX", "PALISADE", "QUILL", "RAMPART", "SEXTANT", "TUNDRA",
    "ULTRA", "VECTOR", "WYVERN", "ZENITH", "ASPEN", "BRAMBLE", "CONDOR", "DYNAMO", "FERAL",
    "GAUNTLET", "HOLLOW", "IBEX", "JAVELIN", "LYNX", "MANTIS", "NEEDLE", "OXIDE", "PIKE",
];

/// The script of a single simulated member.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Script {
    /// Goes down and is revived.
    Grunt,
    Pilot,
    Gunner,
}

/// What the command line of `sim` asked for.
pub struct Options {
    pub op: OpCode,
    pub name: String,
    pub assign: Assign,
    pub script: Script,
    /// Seconds into the script to start at.
    pub offset: u64,
    pub identity: Option<PathBuf>,
}

/// What the command line of `sim-op` asked for.
pub struct OpOptions {
    pub target: Target,
    /// In each squad.
    pub members: usize,
    /// The folder with one identity file for each member.
    pub identities: Option<PathBuf>,
}

/// The op to fill.
pub enum Target {
    /// A new one, ended again when the members have left.
    New(CreateOptions),
    Existing(OpCode),
}

/// The `sim` command.
pub fn sim(options: Options) -> ExitCode {
    finish(with_runtime(|runtime| {
        let handle = format!("{PREFIX} {}", options.name);
        let identity = named_or(options.identity, || default_identity(&options.name))?;
        let mut session = sign_in_with(runtime, &identity)?;
        runtime.block_on(existing_op(&mut session, &options.op))?;
        let stop = Stop::on_signal(runtime, Some(LEAVING));
        say!("{handle} joins op {}. Ctrl+C to leave.", options.op);
        let member = Member {
            creator: session.clone(),
            actor: Actor {
                handle,
                part: match options.script {
                    Script::Grunt => Part::Heavy,
                    Script::Pilot => Part::Pilot,
                    Script::Gunner => Part::Gunner,
                },
                plan: Plan::Ride,
                theme: 0,
                // The same for everybody, so that several of them share one ship.
                ship_owner: format!("{PREFIX} LEAD"),
                offset: options.offset,
                own_contract: false,
                other_shard: false,
                not_in_game: false,
            },
            assign: options.assign,
            session,
        };
        match runtime.block_on(play(member, options.op, Clock::start(), stop)) {
            End::Left => Ok(()),
            End::LeftUnconfirmed => {
                say!("The hub did not confirm the leave.");
                Ok(())
            }
            End::OpEnded | End::NoSuchOp => Err(Fatal::failure("The op has ended.")),
            End::SignedOut => Err(Fatal::failure(SIGNED_OUT)),
        }
    }))
}

/// `sim-<name>.json` next to the player's own identity file.
fn default_identity(name: &str) -> PathBuf {
    let safe = |c: char| if c.is_alphanumeric() { c } else { '_' };
    let name: String = name.chars().map(safe).collect();
    IdentityStore::default_path().with_file_name(format!("sim-{name}.json"))
}

/// When the simulation started, by the PC's clock and by one that never jumps.
#[derive(Clone, Copy)]
struct Clock {
    start_ms: u64,
    start: Instant,
}

impl Clock {
    fn start() -> Clock {
        let since = SystemTime::now().duration_since(UNIX_EPOCH);
        Clock {
            start_ms: since.map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX)),
            start: Instant::now(),
        }
    }
}

/// A simulated member who has signed in.
struct Member {
    actor: Actor,
    assign: Assign,
    session: Session,
    /// Who sets the member's squad and lead, if the op is theirs: only its owner makes leaders.
    creator: Session,
}

/// Joins the op, sees to the member's assignment and plays the script until `stop`, then
/// leaves.
async fn play(member: Member, op: OpCode, clock: Clock, stop: Stop) -> End {
    let Member {
        actor,
        mut assign,
        session,
        mut creator,
    } = member;
    let handle = actor.handle.clone();
    let about = about(&actor, session.uid(), session.is_new());
    let status_now = move || actor.status(clock.start_ms, clock.start.elapsed().as_secs());
    let (status_tx, status) = watch::channel(status_now());
    let _playing = AbortOnDrop(tokio::spawn(async move {
        let mut timer = tokio::time::interval(STEP);
        loop {
            timer.tick().await;
            let next = status_now();
            status_tx.send_if_modified(|status| {
                let changed = *status != next;
                *status = next;
                changed
            });
        }
    }));

    // The hub takes all of this only beside a slow record, which is the first write.
    let (joined_tx, mut joined) = watch::channel(false);
    let mut assigning_session = session.clone();
    let assigning = async {
        if joined.wait_for(|joined| *joined).await.is_err() {
            return;
        }
        let uid = assigning_session.uid().to_owned();
        let nonce = nonce(&uid);
        let mut tries = Tries::new(&handle);
        while let Err(error) = assigning_session.be_own_page(&op, &nonce).await {
            if tries.are_over(&error).await {
                say!("{handle}: the hub does not take its claim, so it cannot be assigned");
                return;
            }
        }
        let place = Assign {
            role: None,
            ..assign.clone()
        };
        if !place.is_empty() {
            let mut tries = Tries::new(&handle);
            while let Err(error) = creator.set_assign(&op, &uid, &place).await {
                // The op is somebody else's, or the member has a role from an earlier run.
                if error == HubError::Refused {
                    break;
                }
                tries.are_over(&error).await;
            }
        }
        // The member adds its role, beside what is there by now.
        let mut tries = Tries::new(&handle);
        while !assign.is_empty() {
            let Err(error) = assigning_session.set_assign(&op, &uid, &assign).await else {
                return;
            };
            if error == HubError::Refused && assign.lead.take().is_some() {
                say!("{handle}: {}", refusal(true));
            } else if tries.are_over(&error).await {
                say!("{handle}: {}", refusal(false));
                return;
            }
        }
    };
    let (_about, about) = watch::channel(about);
    let report = |state: HubState| {
        if state == HubState::Connected {
            joined_tx.send_replace(true);
        }
        say!("{handle}: {}", hub_line(&state));
    };
    let publishing = publish(
        session,
        op.clone(),
        status,
        about,
        AGENT_VERSION,
        stop.wait(),
        report,
    );
    tokio::pin!(publishing);
    tokio::select! {
        end = &mut publishing => return end,
        () = assigning => {}
    }
    publishing.await
}

/// The failures of one write about a member, which is tried again after each.
struct Tries<'a> {
    handle: &'a str,
    refusals: usize,
}

impl Tries<'_> {
    fn new(handle: &str) -> Tries<'_> {
        Tries {
            handle,
            refusals: 0,
        }
    }

    /// Notes a failure. `true` when the hub has refused the write often enough, otherwise `false`
    /// when it is time for the next try.
    async fn are_over(&mut self, error: &HubError) -> bool {
        self.refusals += usize::from(*error == HubError::Refused);
        if self.refusals == ASSIGN_TRIES {
            return true;
        }
        say!("{}: cannot be assigned: {error}; retrying", self.handle);
        tokio::time::sleep(ASSIGN_RETRY).await;
        false
    }
}

/// What the console says when the hub refuses an assignment with a lead, or one without.
fn refusal(with_lead: bool) -> &'static str {
    if with_lead {
        "only the op's owner can make somebody a leader, and only one without a role from an \
         earlier run"
    } else {
        "the hub does not take the assignment; there is no such squad, or the op's owner has made \
         it a leader since"
    }
}

/// The nonce of a member's join link, in the form a board gives it. It is the same in every run,
/// because the hub keeps a claim for good and a page has only so many.
fn nonce(uid: &str) -> String {
    const SYMBOLS: &[u8; 62] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let digest = Sha256::digest(uid.as_bytes());
    let symbol = |byte: &u8| char::from(SYMBOLS[usize::from(*byte) % SYMBOLS.len()]);
    let suffix: String = digest[..16].iter().map(symbol).collect();
    format!("c-{suffix}")
}

/// What a simulated member's record says about the program.
fn about(actor: &Actor, uid: &str, new_identity: bool) -> About {
    About {
        // Its own identity stands in for that of a browser, so it may set its own role, and an op
        // that is handed over to a simulated member still has somebody who can end it.
        nonce: Some(nonce(uid)),
        no_game: actor.not_in_game.then_some(NoGame::TelemetryOff),
        channel: Some(CHANNEL.to_owned()),
        new_identity,
    }
}

/// The `sim-op` command.
pub fn sim_op(options: OpOptions) -> ExitCode {
    finish(with_runtime(|runtime| {
        let default = || IdentityStore::default_path().with_file_name("sim");
        let folder = named_or(options.identities, default)?;
        fill(runtime, options.target, options.members, &folder)
    }))
}

/// Fills an op with members until the stop signal, and ends it if it is a new one.
fn fill(runtime: &Runtime, target: Target, members: usize, folder: &Path) -> Result<(), Fatal> {
    let hub = HubConfig::embedded()?;
    let plan = match &target {
        Target::New(options) => Some(options.plan()?),
        Target::Existing(_) => None,
    };
    let first = identity_file(folder, 0);
    if let Some(reason) = identity_refusal(&first, None) {
        return Err(Fatal::setup(reason));
    }

    // An op that exists is asked for its squads by the first member.
    let (existing, units, known) = match (&target, &plan) {
        (Target::Existing(op), _) => {
            let mut known = runtime.block_on(first_member(&hub, &first))?;
            runtime.block_on(existing_op(&mut known.session, op))?;
            let units = runtime.block_on(known.session.units(op))?;
            (Some(op.clone()), units, Some(known))
        }
        (Target::New(_), plan) => {
            let units = plan.as_ref().map(planned_units).unwrap_or_default();
            (None, units, None)
        }
    };
    let cast = cast(&units, members);
    if cast.is_empty() {
        return Err(Fatal::setup("The op has no squads to fill."));
    }

    let stop = Stop::on_signal(runtime, Some(LEAVING));
    say!("Signing in {} simulated members…", cast.len());
    let sessions = runtime.block_on(sign_in_all(&hub, folder, cast.len(), known, &stop))?;
    // `None` when it was stopped meanwhile.
    let Some(sessions) = sessions else {
        return Ok(());
    };
    let mut creator = sessions[0].clone();
    let op = match (&existing, &plan) {
        (Some(op), _) => op.clone(),
        (None, Some(plan)) => runtime.block_on(creator.create_op(plan))?,
        (None, None) => return Err(Fatal::setup("There is no op to fill.")),
    };
    // From here on nothing may return before a new op has been ended.
    tell!("{op}");
    tell!("{}", creator.invite_link(&op));
    say!("Ctrl+C makes everyone leave.");

    let there = runtime.block_on(play_all(cast, sessions, &op, &stop));
    if !there {
        return Err(Fatal::failure("The op has ended."));
    }
    if existing.is_none() {
        runtime
            .block_on(end_created(&mut creator, &op))
            .map_err(|error| {
                Fatal::failure(format!(
                    "{}\nThe op is still there. End it with: op-end {op} --identity \"{}\"",
                    hub_sentence(&error),
                    first.display()
                ))
            })?;
        say!("Op {op} has ended.");
    }
    Ok(())
}

/// Ends the op that this run created, in a few tries.
async fn end_created(creator: &mut Session, op: &OpCode) -> Result<(), HubError> {
    let mut tries = 0;
    loop {
        tries += 1;
        match creator.end_op(op).await {
            Ok(()) => return Ok(()),
            // An earlier try may have got through without an answer.
            Err(HubError::Refused) if creator.op_state(op).await == Ok(OpState::Ended) => {
                return Ok(());
            }
            Err(error) if tries == END_TRIES => return Err(error),
            Err(_) => tokio::time::sleep(END_RETRY).await,
        }
    }
}

/// Everyone plays until the stop signal; `false` when the op was gone before it.
async fn play_all(
    cast: Vec<(Actor, Assign)>,
    sessions: Vec<Session>,
    op: &OpCode,
    stop: &Stop,
) -> bool {
    let clock = Clock::start();
    let mut playing = JoinSet::new();
    let mut wait = Duration::ZERO;
    let creator = sessions.first().cloned();
    for ((actor, assign), session) in cast.into_iter().zip(sessions) {
        let member = Member {
            actor,
            assign,
            creator: creator.clone().unwrap_or_else(|| session.clone()),
            session,
        };
        let (op, stop, turn) = (op.clone(), stop.clone(), clock.start + wait);
        wait += JOIN_GAP;
        playing.spawn(async move {
            tokio::select! {
                biased;
                () = stop.clone().wait() => return End::Left,
                () = tokio::time::sleep_until(turn) => {}
            }
            play(member, op, clock, stop).await
        });
    }
    op_outlives(playing).await
}

/// Waits until everyone has stopped playing and says whether the op is still there. A member
/// whose task failed is only reported: the others play on, and the op still has to be ended.
async fn op_outlives(mut playing: JoinSet<End>) -> bool {
    let mut there = true;
    while let Some(end) = playing.join_next().await {
        match end {
            Ok(End::Left | End::LeftUnconfirmed | End::SignedOut) => {}
            Ok(End::OpEnded | End::NoSuchOp) => there = false,
            Err(error) => say!("a simulated member failed: {error}"),
        }
    }
    there
}

/// The first member, who signed in ahead of the others.
struct Known {
    session: Session,
    /// Whether that took a new account.
    new: bool,
}

async fn first_member(hub: &HubConfig, file: &Path) -> Result<Known, HubError> {
    let store = IdentityStore::at(file);
    if let Some(session) = Session::resume(hub.clone(), &store).await? {
        return Ok(Known {
            session,
            new: false,
        });
    }
    let session = Session::sign_up(hub.clone(), &store).await?;
    check_stored(&store);
    Ok(Known { session, new: true })
}

/// Signs everyone in, in the order of their files. `None` when stopped.
///
/// First everybody whose account still exists, whatever the files hold; only then is it known
/// how many new accounts it takes, and the run is refused before the first of them if they are
/// too many.
async fn sign_in_all(
    hub: &HubConfig,
    folder: &Path,
    count: usize,
    known: Option<Known>,
    stop: &Stop,
) -> Result<Option<Vec<Session>>, Fatal> {
    let used = usize::from(known.as_ref().is_some_and(|known| known.new));
    let mut sessions: Vec<Option<Session>> = vec![None; count];
    sessions[0] = known.map(|known| known.session);

    let missing = |sessions: &[Option<Session>]| -> Vec<usize> {
        let numbers = sessions.iter().enumerate();
        numbers
            .filter(|(_, s)| s.is_none())
            .map(|(n, _)| n)
            .collect()
    };
    let resumed = each(missing(&sessions), stop, |number| {
        let (hub, file) = (hub.clone(), identity_file(folder, number));
        async move { Session::resume(hub, &IdentityStore::at(file)).await }
    });
    let Some(resumed) = resumed.await? else {
        return Ok(None);
    };
    for (number, session) in resumed {
        sessions[number] = session?;
    }

    let new = missing(&sessions);
    check_sign_ups(folder, used + new.len())?;
    let signed_up = each(new, stop, |number| {
        let (hub, file) = (hub.clone(), identity_file(folder, number));
        async move {
            let store = IdentityStore::at(file);
            let session = Session::sign_up(hub, &store).await;
            if session.is_ok() {
                check_stored(&store);
            }
            session
        }
    });
    let Some(signed_up) = signed_up.await? else {
        return Ok(None);
    };
    for (number, session) in signed_up {
        sessions[number] = Some(session?);
    }
    let everyone: Option<Vec<Session>> = sessions.into_iter().collect();
    everyone
        .map(Some)
        .ok_or_else(|| Fatal::failure("Not every simulated member could sign in."))
}

/// Runs `job` for each number, a few at a time, and returns every result with its number. `None`
/// when stopped; an error when a job failed without a result.
async fn each<T: Send + 'static, J: Future<Output = T> + Send + 'static>(
    numbers: Vec<usize>,
    stop: &Stop,
    job: impl Fn(usize) -> J,
) -> Result<Option<Vec<(usize, T)>>, Fatal> {
    let turns = Arc::new(Semaphore::new(SIGN_INS));
    let mut running = JoinSet::new();
    for number in numbers {
        let (job, turns) = (job(number), turns.clone());
        running.spawn(async move {
            // The semaphore is never closed.
            let _turn = turns.acquire().await;
            (number, job.await)
        });
    }
    let mut results = Vec::new();
    loop {
        let next = tokio::select! {
            biased;
            () = stop.clone().wait() => return Ok(None),
            next = running.join_next() => next,
        };
        match next {
            Some(Ok(result)) => results.push(result),
            Some(Err(error)) => {
                return Err(Fatal::failure(format!("Signing in failed: {error}.")));
            }
            None => return Ok(Some(results)),
        }
    }
}

/// `sim-001.json` and so on. The numbers do not depend on how many there are, so a larger run
/// uses the identities of a smaller one.
fn identity_file(folder: &Path, number: usize) -> PathBuf {
    folder.join(format!("sim-{:03}.json", number + 1))
}

/// Refuses a run that would sign up more new members than the hub's provider lets one address.
fn check_sign_ups(folder: &Path, new: usize) -> Result<(), Fatal> {
    if new > MOST_SIGN_UPS {
        return Err(Fatal::setup(format!(
            "refusing to start: this would sign up {new} new simulated members, and Firebase \
             allows about 100 an hour from one address, so {MOST_SIGN_UPS} is the most in one \
             run. Start with fewer (--members), and again with more an hour later: the identities \
             in {} are kept and used again.",
            folder.display()
        )));
    }
    Ok(())
}

/// A plan's units in board order.
fn planned_units(plan: &OpPlan) -> Vec<(String, Unit)> {
    let number = |id: &str| id[1..].parse::<u8>().unwrap_or(0);
    let mut units: Vec<_> = plan.units.clone().into_iter().collect();
    units.sort_by_key(|(id, unit)| (unit.kind == UnitKind::Squad, number(id)));
    units
}

/// Who fills these units, squad by squad, `members` in each.
pub fn cast(units: &[(String, Unit)], members: usize) -> Vec<(Actor, Assign)> {
    let squads: Vec<&(String, Unit)> = units
        .iter()
        .filter(|(_, unit)| unit.kind == UnitKind::Squad)
        .collect();
    let everyone = squads.len() * members;
    // The last two members of a full squad only sit and watch, so they can be the odd ones.
    let last = |back: usize| (members >= 5 + back).then(|| everyone - back);
    let (absent, elsewhere) = (last(1), last(2));

    let mut cast = Vec::with_capacity(everyone);
    for (s, (id, _)) in squads.iter().enumerate() {
        let pilot = if members > 3 { 3 } else { 0 };
        for m in 0..members {
            let number = s * members + m;
            let actor = Actor {
                handle: callsign(number),
                part: Part::of(m),
                // Not the last squad: the odd ones are there. A single squad does everything.
                plan: if s % 3 == 0 && s + 1 < squads.len() {
                    Plan::Split
                } else {
                    Plan::Ride
                },
                theme: s,
                ship_owner: callsign(s * members + pilot),
                offset: s as u64 * LOOP_SECONDS / squads.len() as u64,
                own_contract: m == 3,
                other_shard: Some(number) == elsewhere,
                not_in_game: Some(number) == absent,
            };
            let assign = Assign {
                unit: Some(id.clone()),
                role: Some(role(m)),
                lead: None,
            };
            cast.push((actor, assign));
        }
    }
    let squads: Vec<Option<&str>> = squads
        .iter()
        .map(|(_, unit)| unit.parent.as_deref())
        .collect();
    for (number, lead) in leads(&squads, members) {
        cast[number].1.lead = Some(lead);
    }
    cast
}

/// Which members lead the company, a platoon or a squad, one thing each. `squads` holds each squad's platoon.
fn leads(squads: &[Option<&str>], members: usize) -> Vec<(usize, Lead)> {
    let mut platoons: Vec<&str> = squads.iter().copied().flatten().collect();
    platoons.dedup();
    let mut leads = Vec::new();
    if platoons.len() > 1 && members > 0 {
        leads.push((0, Lead::Company));
    }
    for platoon in platoons {
        // The first of each of the platoon's squads, then the rest of its members.
        let candidates = (0..members).flat_map(|m| {
            let own = squads.iter().enumerate();
            own.filter(|(_, parent)| **parent == Some(platoon))
                .map(move |(s, _)| s * members + m)
        });
        let taken = |number: &usize| leads.iter().any(|(n, _)| n == number);
        let free = candidates.into_iter().find(|number| !taken(number));
        if let Some(number) = free {
            leads.push((number, Lead::Platoon));
        }
    }
    for s in 0..squads.len() {
        // The first member, or the next one when that one leads more than the squad.
        let mut own = s * members..(s + 1) * members;
        let free = own.find(|number| leads.iter().all(|(n, _)| n != number));
        if let Some(number) = free {
            leads.push((number, Lead::Squad));
        }
    }
    leads
}

fn role(member: usize) -> Role {
    match member {
        0 => Role::Marine,
        1 => Role::Medic,
        2 => Role::Heavy,
        3 => Role::Sniper,
        6 => Role::Miner,
        _ => Role::Member,
    }
}

fn callsign(number: usize) -> String {
    let name = CALLSIGNS[number % CALLSIGNS.len()];
    match number / CALLSIGNS.len() {
        0 => format!("{PREFIX} {name}"),
        round => format!("{PREFIX} {name} {}", round + 1),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_cannot_lead_the_identity_file_elsewhere() {
        let path = default_identity(r"..\WING/MATE:1");
        assert!(path.ends_with(r"VerseTAK\sim-___WING_MATE_1.json"));
    }

    #[test]
    fn only_the_member_who_is_not_in_the_game_says_why() {
        let units =
            planned_units(&OpPlan::new(vt_hub::Shape::Squad, None, None, None).expect("a plan"));
        let mut reasons = Vec::new();
        for (actor, _) in cast(&units, 8) {
            let about = about(&actor, "uid7", false);
            assert_eq!(about.channel.as_deref(), Some("SIM"));
            let nonce = about.nonce.expect("a nonce");
            let suffix = nonce.strip_prefix("c-").expect("the form of a board's");
            assert!(suffix.len() == 16 && suffix.bytes().all(|b| b.is_ascii_alphanumeric()));
            assert_ne!(super::nonce("uid8"), nonce, "one of its own");
            assert_eq!(about.no_game.is_some(), actor.not_in_game);
            reasons.extend(about.no_game);
        }
        assert_eq!(reasons, [NoGame::TelemetryOff]);
    }

    #[test]
    fn a_refusal_names_every_reason_it_can_have() {
        // The owner's own write is refused too while the member has another role from an earlier run.
        for reason in ["only the op's owner", "a role from an earlier run"] {
            assert!(refusal(true).contains(reason), "{reason}");
        }
        for reason in ["no such squad", "has made it a leader since"] {
            assert!(refusal(false).contains(reason), "{reason}");
        }
    }

    #[test]
    fn sixty_new_members_are_the_most() {
        let folder = Path::new("sim");
        assert!(check_sign_ups(folder, 60).is_ok());
        let fatal = check_sign_ups(folder, 61).expect_err("too many");
        assert!(fatal.message.contains("61 new"), "{}", fatal.message);
    }

    #[tokio::test]
    async fn a_member_who_fails_does_not_hide_that_the_op_is_still_there() {
        let mut playing = JoinSet::new();
        playing.spawn(async { panic!("invented for this test") });
        playing.spawn(async { End::Left });
        assert!(op_outlives(playing).await);

        let mut playing = JoinSet::new();
        playing.spawn(async { End::OpEnded });
        assert!(!op_outlives(playing).await);
    }

    #[tokio::test]
    async fn a_sign_in_that_fails_without_a_result_is_an_error() {
        let stop = Stop::new();
        let all = each(vec![4, 5], &stop, |number| async move { number * 2 }).await;
        let mut all = all.expect("no failure").expect("not stopped");
        all.sort_unstable();
        assert_eq!(all, [(4, 8), (5, 10)]);
        let failed = each(vec![0, 1, 2], &stop, |number| async move {
            assert_ne!(number, 1, "invented for this test");
        });
        assert!(failed.await.is_err());
        stop.now();
        let stopped = each(vec![1], &stop, |_| async {}).await;
        assert!(stopped.is_ok_and(|results| results.is_none()));
    }
}
