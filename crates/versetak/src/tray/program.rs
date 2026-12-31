//! What the tray program does, without its window: it starts and stops sharing sessions as it is
//! told and says what to show. While it shares nothing, it only waits for a [`Command`].

use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tokio::sync::oneshot::error::TryRecvError;
use tokio::sync::{Mutex, mpsc, oneshot, watch};
use vt_hub::{HubError, IdentityStore, IoCode, OpCode};

use super::link::{Join, Link};
use super::overlay::{Overlay, OverlayNews, Trouble, view_link};
use super::pipe::{Answer, Request};
use super::settings::{Handover, Settings};
use super::words::{self, OverlayView, Sharing, Update, View};
use crate::command::{data_file_refusal, hub_sentence};
use crate::game_dir::{self, Installs, Reading, on_disk};
use crate::log::{COPIED_LINES, Diagnosis, Event, Log, OverlayStep, UpdateStep, windows_version};
use crate::run::AGENT_VERSION;
use crate::share::{
    EndReason, GameLink, HubLink, IdentityTrouble, Share, ShareOptions, ShareSetup, ShareState,
};
use crate::update::{self, Release, Source, Swapped, UpdateError, Version};

/// The program looks for a newer version by itself after this many seconds, when it joins an op.
const UPDATE_INTERVAL: u64 = 24 * 60 * 60;
/// How long a new program has to stay up before this one ends.
const STAYS_UP: Duration = Duration::from_secs(5);
/// How often to look whether it still does.
const LOOK_AGAIN: Duration = Duration::from_millis(100);
/// How long after a look for a newer version that failed the program does not try by itself again.
const TRY_AGAIN: Duration = Duration::from_secs(60 * 60);
/// How long after a look that found a version an agreement to it counts without another look.
const AGREED_WITHIN: Duration = Duration::from_secs(5 * 60);

/// How long this program has to be in the tray before the one from before the update goes: until
/// then a person whose new version does not work can go back to it.
const KEEPS_OLD: Duration = Duration::from_secs(10 * 60);

/// How long nothing has to reach the hub before the person is told.
const CUT_OFF_AFTER: Duration = Duration::from_secs(60);
/// How much later than that the program may look. Beyond it the PC slept, and nothing could reach the
/// hub.
const LOOKS_LATE: Duration = Duration::from_secs(5);

pub(super) const LOG_FILE: &str = "versetak.log";

/// How long the overlay's WebView may take to answer.
const OVERLAY_ANSWERS: Duration = Duration::from_secs(15);

/// The answer to whether to read a folder that was found by searching.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FolderChoice {
    Use,
    /// Never ask about this folder again.
    No,
    /// Ask again the next time the program starts.
    NotNow,
}

/// What the person, or another start of the program, wants done.
#[derive(Debug)]
pub enum Command {
    /// Join without a question: it was asked already.
    Join(Join),
    Leave,
    Rejoin,
    OpenBoard,
    /// Opens the board of the last op, while the program is not sharing.
    OpenLast,
    CopyInvite,
    /// Turns the recording of sessions on or off, from the next session on.
    ToggleRecord,
    /// Switches the overlay on or off.
    ToggleOverlay,
    /// Lets the overlay be dragged, or locks it in place.
    ToggleMove,
    /// What the window of the overlay with this number reports.
    Overlay {
        number: u64,
        news: OverlayNews,
    },
    /// Shows the box of the very first start, unless it was shown before.
    Welcome,
    /// Looks for a newer version, or updates to the one that is known.
    Update,
    /// Whether the person agreed to interrupt the sharing for the update.
    UpdateAnswer {
        agreed: bool,
    },
    /// This is the program an update has started. It was in this op before.
    Updated(Option<OpCode>),
    /// Copies what somebody who helps needs to know.
    CopyDiagnostics,
    /// The folder picker opens.
    FindGame,
    /// The person chose this as the game's folder.
    GameFolder(PathBuf),
    /// The answer to whether to read this folder, which was found by searching.
    FolderAnswer {
        dir: PathBuf,
        choice: FolderChoice,
    },
    /// The browser could not be started with the board.
    BoardFailed,
    /// Shows a notice.
    Notice(&'static str),
    /// From another start of the program.
    Request(Request, oneshot::Sender<Answer>),
    /// Leave the op and end.
    Quit,
    /// The same, because Windows logs off or shuts down.
    WindowsEnds,
}

/// The program's side towards the person.
pub trait Desk: Send + Sync {
    /// Shows how things stand now, in the icon, its tooltip and the menu.
    fn show(&self, view: View);
    fn notice(&self, text: &str);
    /// Shows a text in a box, without waiting until it is read.
    fn show_box(&self, text: &'static str);
    /// Asks whether to update while sharing; [`Command::UpdateAnswer`] follows.
    fn ask_update(&self);
    /// Asks whether to read the folder `other` instead of `trusted`; [`Command::FolderAnswer`]
    /// follows. A box that is closed without a button is [`FolderChoice::NotNow`].
    fn ask_folder(&self, other: PathBuf, trusted: PathBuf);
    /// Opens a page. When that fails and it is the `board`, [`Command::BoardFailed`] follows.
    fn open_page(&self, link: &str, board: bool);
    /// Puts the text on the clipboard and then shows the notice `done`, if there is one.
    fn copy(&self, text: &str, done: Option<&'static str>);
    /// Shows this overlay in the place of any other. [`Command::Overlay`] follows with what came
    /// of it.
    fn show_overlay(&self, overlay: Overlay);
    fn hide_overlay(&self);
    /// Lets the overlay that is shown be dragged, with an outline, or locks it in place.
    fn move_overlay(&self, on: bool);
}

type FindGame = Box<dyn Fn() -> Installs + Send + Sync>;
type ChooseGame = Arc<dyn Fn(&Path) -> Result<(), String> + Send + Sync>;
type StartNew = Box<dyn Fn(&Path, Option<&OpCode>) -> io::Result<Box<dyn Started>> + Send + Sync>;
type FindHub = Box<dyn Fn() -> Result<ShareSetup, HubError> + Send + Sync>;

/// The new program after it was started.
pub trait Started: Send {
    fn has_ended(&mut self) -> bool;
    /// Ends its process, waits a few seconds for that and says whether it has ended.
    fn stop(&mut self) -> bool;
}

/// How the program updates itself.
pub struct Updates {
    pub source: Source,
    /// The running program's own file.
    pub exe: PathBuf,
    /// The folder for downloads.
    pub folder: PathBuf,
    /// Starts the new program, which waits for this one to end and then rejoins the op.
    pub start: StartNew,
    /// How long the new program has to stay up before this one ends.
    pub stays_up: Duration,
    /// How long after a daily look that failed there is no other one.
    pub again_after: Duration,
    /// How long after the look that found a version an agreement to it counts without another look.
    pub agreed_within: Duration,
    /// How long the program from before the last update stays beside this one.
    pub keeps_old: Duration,
}

/// Where the program keeps its files and finds the game and the hub.
pub struct Place {
    pub settings: PathBuf,
    /// The folder for recordings.
    pub recordings: PathBuf,
    pub identity: PathBuf,
    /// The folder for the data of the overlay's WebView.
    pub overlay: PathBuf,
    /// How long that may take to be on the screen before the program gives it up.
    pub overlay_answers: Duration,
    /// How long nothing has to reach the hub before the person is told.
    pub cut_off_after: Duration,
    pub log: Log,
    /// `None` when Windows does not say where the program is.
    pub updates: Option<Updates>,
    /// Says where to look for the game. Called when joining or for the diagnostics, and never
    /// before.
    pub installs: FindGame,
    /// Checks and remembers the game folder that the person chose. The error is a sentence.
    pub choose_game: ChooseGame,
    /// Called when joining or when the last board is opened, and never before.
    pub setup: FindHub,
}

impl Place {
    pub fn standard() -> Place {
        Place {
            settings: data_file("settings.json"),
            recordings: data_file("recordings"),
            identity: IdentityStore::default_path(),
            overlay: data_file("overlay"),
            overlay_answers: OVERLAY_ANSWERS,
            cut_off_after: CUT_OFF_AFTER,
            log: Log::at(data_file(LOG_FILE)),
            updates: std::env::current_exe().ok().map(|exe| Updates {
                source: Source::standard(),
                exe,
                folder: data_file("update"),
                start: Box::new(super::start_updated),
                stays_up: STAYS_UP,
                again_after: TRY_AGAIN,
                agreed_within: AGREED_WITHIN,
                keeps_old: KEEPS_OLD,
            }),
            installs: Box::new(|| Installs::standard(None)),
            choose_game: Arc::new(|dir| game_dir::choose(&game_dir::memory(), dir)),
            setup: Box::new(ShareSetup::standard),
        }
    }
}

/// A file or folder in `%LOCALAPPDATA%\VerseTAK`.
pub(super) fn data_file(name: &str) -> PathBuf {
    IdentityStore::default_path().with_file_name(name)
}

/// Runs until [`Command::Quit`], or until nobody can send commands any more, and leaves the op
/// before it returns, which takes 6 s at most, or 10 s while it is looking at folders.
pub async fn run(
    place: Place,
    desk: Arc<dyn Desk>,
    mut commands: mpsc::UnboundedReceiver<Command>,
) {
    let mut settings = Settings::load(&place.settings);
    let handed = std::mem::replace(&mut settings.handover, Handover::Nothing);
    // Used up by any start, so that one which nobody took cannot be taken later. Without an op in
    // the file there is nothing to use up.
    let uses_up = match &handed {
        Handover::Unsaid => settings.last_op.is_some(),
        Handover::Nothing => false,
        Handover::Op(_) => true,
    };
    let updates = place.updates.as_ref();
    let old_goes = updates.map(|updates| Instant::now() + updates.keeps_old);
    let mut program = Program {
        place,
        desk,
        settings,
        handed,
        session: None,
        unsaved_told: false,
        identity_told: false,
        last_identity: None,
        offered: Vec::new(),
        standing: Standing::Nothing,
        failed_daily: None,
        fetches: Arc::new(Mutex::new(())),
        begun: 0,
        update_news: mpsc::unbounded_channel(),
        overlay: None,
        overlays: 0,
        place_unsaved: false,
        old_goes,
    };
    program.show();
    if uses_up {
        program.save();
    }
    let why = loop {
        let (give_up, cut_off) = (program.gives_up_overlay(), program.tells_cut_off());
        let old_goes = program.old_goes;
        tokio::select! {
            biased;
            news = news(&mut program.session) => match news {
                News::State { more } => program.look(more),
                News::Recording => program.check_recording(),
                News::Identity => program.check_identity(),
                News::Reading => program.check_reading(),
            },
            command = commands.recv() => match command {
                None => break Event::Quit,
                Some(command @ Command::Quit) => {
                    program.note_choice(&command);
                    break Event::Quit;
                }
                Some(Command::WindowsEnds) => break Event::WindowsEnds,
                Some(command) => program.obey(command).await,
            },
            // After the commands: whoever quits while a download arrives wants no update.
            Some(news) = program.update_news.1.recv() => program.take_update(news),
            // Last, so that an answer which is there already counts.
            () = reached(give_up) => program.give_up_overlay(),
            () = reached(cut_off) => program.tell_cut_off(),
            () = reached(old_goes) => program.remove_old(),
        }
        // An update that is ready takes the commands that come while it is put in place.
        if program.swaps() {
            program.replace(&mut commands).await;
        }
        if let Standing::Ends(why) = &mut program.standing {
            break std::mem::replace(why, Event::Quit);
        }
    };
    program.place.log.note(&why);
    program.leave().await;
}

/// Resolves at this time, and never without one.
async fn reached(time: Option<Instant>) {
    match time {
        Some(time) => tokio::time::sleep_until(time.into()).await,
        None => std::future::pending().await,
    }
}

/// What a task of the update found.
enum UpdateNews {
    Checked {
        /// Whether the look started because it was due, even when the person asked meanwhile.
        daily: bool,
        result: Result<Option<Release>, UpdateError>,
    },
    /// The download with this number has ended. The new program is there and checked.
    Fetched(u64, Result<PathBuf, UpdateError>),
}

/// Whether the program's file is not there, or cannot be looked at.
fn is_gone(exe: &Path) -> bool {
    std::fs::metadata(exe).is_err()
}

/// What came of the time in which the new program has to stay up.
enum Trial {
    StayedUp,
    /// It did not. `gone` when its file is missing, not when it has ended.
    Stopped {
        gone: bool,
    },
    /// The person wants it to go back to this op, or to none.
    OtherOp(Option<OpCode>),
    /// This program is to end, and the new one not to stay.
    Ends(Event<'static>),
}

/// Why the program looks for a newer version. The later one counts when there are two.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Reason {
    /// It is due.
    Daily,
    /// The person wants to know.
    Asked,
    /// The person wants the version that was offered, if it is still the one to have.
    Chosen,
    /// The person agreed to this version, but too long after the look that found it.
    Agreed(Version),
}

impl Reason {
    /// What is left of it once the person has answered the question: that answer is the one to
    /// every choice before it, so the look only says what it finds.
    fn answered(self) -> Reason {
        self.min(Reason::Asked)
    }
}

/// A newer version that is out.
struct Known {
    release: Release,
    /// When a look found it last.
    seen: Instant,
}

/// Whether the person agreed that an update under way interrupts the sharing.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Consent {
    /// Nobody was asked, because nothing was shared, or the answer was no.
    None,
    /// The question is open. It was asked for this version.
    Open(Version),
    Given,
}

/// Where the update stands. A `look` is the reason for a look for a newer version that is under way
/// beside it; it never starts once something is fetched.
#[derive(Default)]
enum Standing {
    /// No newer version is known.
    #[default]
    Nothing,
    /// Nothing else is going on.
    Looking {
        known: Option<Known>,
        reason: Reason,
    },
    Out(Known),
    /// The question is open, and nothing is fetched before the answer. Its box cannot be taken back,
    /// so this lasts until it is answered, whatever is known by then.
    Question {
        /// What it was asked for.
        asked: Version,
        known: Option<Known>,
        look: Option<Reason>,
    },
    Fetching {
        known: Known,
        consent: Consent,
        look: Option<Reason>,
        /// Which download it is. One that was stopped can still have a result on its way.
        number: u64,
        /// Ends the download and deletes it.
        stop: oneshot::Sender<()>,
    },
    /// The new program is downloaded and checked, and waits for the answer.
    Downloaded {
        known: Known,
        part: PathBuf,
        consent: Consent,
        look: Option<Reason>,
    },
    /// The new program is put in place and proves itself. What a look finds waits until that has
    /// failed.
    InPlace {
        known: Known,
        look: Option<Reason>,
    },
    /// The update makes the program end.
    Ends(Event<'static>),
}

impl Standing {
    /// Nothing is fetched. `asked` when the question is open.
    fn resting(asked: Option<Version>, known: Option<Known>, look: Option<Reason>) -> Standing {
        match (asked, known, look) {
            (Some(asked), known, look) => Standing::Question { asked, known, look },
            (None, known, Some(reason)) => Standing::Looking { known, reason },
            (None, Some(known), None) => Standing::Out(known),
            (None, None, None) => Standing::Nothing,
        }
    }

    /// The same with nothing fetched any more, in the parts for [`Standing::resting`]. A download is
    /// stopped and deleted.
    fn stopped(self) -> (Option<Version>, Option<Known>, Option<Reason>) {
        let asked = self.question();
        match self {
            Standing::Nothing | Standing::Ends(_) => (None, None, None),
            Standing::Looking { known, reason } => (None, known, Some(reason)),
            Standing::Out(known) => (None, Some(known), None),
            Standing::Question { known, look, .. } => (asked, known, look),
            Standing::Fetching {
                known, look, stop, ..
            } => {
                let _ = stop.send(());
                (asked, Some(known), look)
            }
            Standing::Downloaded {
                known, part, look, ..
            } => {
                let _ = std::fs::remove_file(part);
                (asked, Some(known), look)
            }
            Standing::InPlace { known, look } => (None, Some(known), look),
        }
    }

    /// What the open question was asked for, if one is open.
    fn question(&self) -> Option<Version> {
        match self {
            Standing::Question { asked, .. }
            | Standing::Fetching {
                consent: Consent::Open(asked),
                ..
            }
            | Standing::Downloaded {
                consent: Consent::Open(asked),
                ..
            } => Some(*asked),
            _ => None,
        }
    }

    fn known(&self) -> Option<&Known> {
        match self {
            Standing::Looking { known, .. } | Standing::Question { known, .. } => known.as_ref(),
            Standing::Out(known)
            | Standing::Fetching { known, .. }
            | Standing::Downloaded { known, .. }
            | Standing::InPlace { known, .. } => Some(known),
            Standing::Nothing | Standing::Ends(_) => None,
        }
    }

    /// Whether an update is being fetched and put in place.
    fn is_updating(&self) -> bool {
        matches!(
            self,
            Standing::Fetching { .. }
                | Standing::Downloaded { .. }
                | Standing::InPlace { .. }
                | Standing::Ends(_)
        )
    }

    /// Why a look is under way, if one is.
    fn look(&mut self) -> Option<&mut Reason> {
        match self {
            Standing::Looking { reason, .. } => Some(reason),
            Standing::Question { look, .. }
            | Standing::Fetching { look, .. }
            | Standing::Downloaded { look, .. }
            | Standing::InPlace { look, .. } => look.as_mut(),
            Standing::Nothing | Standing::Out(_) | Standing::Ends(_) => None,
        }
    }

    fn view(&self) -> Update {
        match self.known() {
            _ if self.is_updating() => Update::Running,
            Some(known) => Update::Out(known.release.version),
            None => Update::Unknown,
        }
    }
}

/// Whether it is time to look for a newer version. A last time in the future counts for nothing.
fn is_due(last: Option<u64>, now: u64) -> bool {
    last.is_none_or(|last| last > now || now - last >= UPDATE_INTERVAL)
}

/// What is new about the session.
enum News {
    /// It has a new state, or will never have one again.
    State { more: bool },
    /// Its recording failed.
    Recording,
    /// Something is wrong with its identity.
    Identity,
    /// It reads another install.
    Reading,
}

fn unix_seconds() -> u64 {
    let since = SystemTime::now().duration_since(UNIX_EPOCH);
    since.map_or(0, |since| since.as_secs())
}

/// Resolves when there is news, and never without a session.
async fn news(session: &mut Option<Session>) -> News {
    let Some(session) = session else {
        return std::future::pending().await;
    };
    tokio::select! {
        biased;
        // Closed when nothing is recorded any more, which is no news.
        Ok(()) = session.recording.changed() => News::Recording,
        Ok(()) = session.identity_trouble.changed() => News::Identity,
        Ok(()) = session.reading.changed() => News::Reading,
        state = session.state.changed() => News::State { more: state.is_ok() },
    }
}

/// The words for a command that comes from the menu.
fn menu_choice(command: &Command) -> Option<&'static str> {
    Some(match command {
        Command::Leave => "leave the op",
        Command::Rejoin => "rejoin the last op",
        Command::OpenBoard => "open the board",
        Command::OpenLast => "open the last board",
        Command::CopyInvite => "copy the invite link",
        Command::ToggleRecord => "record sessions on or off",
        Command::ToggleOverlay => "overlay on or off",
        Command::ToggleMove => "move the overlay, or lock it",
        Command::CopyDiagnostics => "copy diagnostics",
        Command::FindGame => "find the game folder",
        Command::Update => "check for updates, or update",
        Command::Quit => "quit",
        Command::Join(_)
        | Command::Welcome
        | Command::UpdateAnswer { .. }
        | Command::Updated(_)
        | Command::GameFolder(_)
        | Command::FolderAnswer { .. }
        | Command::BoardFailed
        | Command::Overlay { .. }
        | Command::Notice(_)
        | Command::Request(..)
        | Command::WindowsEnds => return None,
    })
}

struct Session {
    share: Share,
    state: watch::Receiver<ShareState>,
    /// Gets a sentence when the recording fails.
    recording: watch::Receiver<Option<String>>,
    identity_trouble: watch::Receiver<IdentityTrouble>,
    reading: watch::Receiver<Reading>,
    /// Whether the person was told that the recording failed.
    recording_told: bool,
    /// Whether the person was told that the board could not be opened.
    board_told: bool,
    /// Whether the person was told that it shares.
    announced: bool,
    /// The installs in which the person was told to turn Game Telemetry on.
    advised: Vec<Option<String>>,
    /// Whether the person was told that the identity is new.
    new_identity_told: bool,
    /// Whether the person was told that the game was found by searching.
    searched_told: bool,
    /// Whether the person was told that the game is not in the folder they chose.
    missing_told: bool,
    /// Whether the person was told that there is no game folder.
    no_game_told: bool,
    /// There while nothing gets to the hub.
    cut_off: Option<CutOff>,
}

/// A time in which nothing gets to the hub.
struct CutOff {
    since: Instant,
    /// Whether the person was told.
    told: bool,
}

impl CutOff {
    /// Whether the person is to be told, at the time `now`, that it has lasted for `long`. When it is
    /// much later than that, the PC slept, and the time starts again.
    fn has_lasted(&mut self, long: Duration, now: Instant) -> bool {
        let lasted = now.saturating_duration_since(self.since);
        if lasted > long + LOOKS_LATE {
            self.since = now;
            return false;
        }
        self.told |= lasted >= long;
        self.told
    }
}

/// The overlay that the desk was told to show.
struct Shown {
    number: u64,
    /// When the desk was told.
    since: Instant,
    /// Whether the person just switched it on.
    asked: bool,
    /// Whether it is on the screen, which takes a moment.
    there: bool,
    moving: bool,
}

struct Program {
    place: Place,
    desk: Arc<dyn Desk>,
    settings: Settings,
    /// What the version before handed over, until [`Command::Updated`] has asked for it.
    handed: Handover,
    session: Option<Session>,
    /// Whether the person was told that the settings cannot be saved, in this session.
    unsaved_told: bool,
    /// Whether the person was told that the identity cannot be saved, since the program started.
    identity_told: bool,
    /// Who the player was in the last session, and whether that was new then.
    last_identity: Option<(String, bool)>,
    /// The folder that the person is, or was, asked about since the program started.
    offered: Vec<PathBuf>,
    standing: Standing,
    /// When the last look that started as a daily one failed.
    failed_daily: Option<Instant>,
    /// Held by the one download that runs, so that one which is stopped is cleared away before the
    /// next begins.
    fetches: Arc<Mutex<()>>,
    /// How many downloads were begun. The last one has this number.
    begun: u64,
    update_news: (
        mpsc::UnboundedSender<UpdateNews>,
        mpsc::UnboundedReceiver<UpdateNews>,
    ),
    overlay: Option<Shown>,
    /// How many overlays were shown. The last one has this number.
    overlays: u64,
    /// Whether the overlay has a place that is not saved yet.
    place_unsaved: bool,
    /// When the program from before the last update is removed, if there is one.
    old_goes: Option<Instant>,
}

impl Program {
    fn op(&self) -> Option<&OpCode> {
        self.session.as_ref().map(|session| session.share.op())
    }

    async fn obey(&mut self, command: Command) {
        self.note_choice(&command);
        match command {
            Command::Join(join) => self.join(join).await,
            Command::Leave => self.leave().await,
            Command::Rejoin => self.rejoin().await,
            Command::OpenBoard => self.open_board(),
            Command::OpenLast => self.open_last(),
            Command::CopyInvite => {
                let link = self.session.as_ref().and_then(|s| s.share.invite_link());
                if let Some(link) = link {
                    self.desk.copy(&link, None);
                }
            }
            Command::ToggleRecord => {
                self.settings.record = !self.settings.record;
                self.save();
                self.show();
            }
            Command::ToggleOverlay => self.toggle_overlay(),
            Command::ToggleMove => self.toggle_move(),
            Command::Overlay { number, news } => self.take_overlay(number, news),
            Command::Welcome => {
                if !self.settings.welcomed {
                    self.settings.welcomed = true;
                    self.save();
                    self.desk.show_box(words::WELCOME);
                }
            }
            Command::Update => self.choose_update(),
            Command::UpdateAnswer { agreed } => self.take_answer(agreed),
            Command::Updated(op) => {
                self.desk.notice(&words::updated());
                // The code came by the command line, which anybody on this PC can write, and the
                // person may have left the op since. So the version before has to hand it over.
                let handed = std::mem::replace(&mut self.handed, Handover::Nothing);
                let given = op.filter(|op| match &handed {
                    Handover::Op(handed) => handed == op,
                    // 0.2.3 hands nothing over.
                    Handover::Unsaid => self.settings.last_op.as_ref() == Some(op),
                    Handover::Nothing => false,
                });
                if let Some(op) = given {
                    self.join(self.again(op)).await;
                }
            }
            Command::CopyDiagnostics => self.copy_diagnostics().await,
            Command::GameFolder(dir) => {
                let taken = self.choose_folder(&dir).await;
                self.place.log.note(&Event::Folder { dir: &dir, taken });
            }
            Command::FolderAnswer { dir, choice } => {
                self.place.log.note(&Event::Offered { dir: &dir, choice });
                match choice {
                    FolderChoice::Use => {
                        self.choose_folder(&dir).await;
                    }
                    FolderChoice::No => {
                        self.settings.declined.push(dir);
                        self.save();
                    }
                    // `offered` keeps it from being asked about again in this run.
                    FolderChoice::NotNow => {}
                }
            }
            Command::BoardFailed => {
                let Some(session) = &mut self.session else {
                    self.desk.notice(words::NO_LAST_BOARD);
                    return;
                };
                if !std::mem::replace(&mut session.board_told, true) {
                    self.desk.notice(words::NO_BOARD);
                }
            }
            Command::Notice(text) => self.desk.notice(text),
            Command::Request(request, answer) => self.serve(request, answer).await,
            Command::FindGame | Command::Quit | Command::WindowsEnds => {}
        }
    }

    fn note_choice(&self, command: &Command) {
        if let Some(what) = menu_choice(command) {
            self.place.log.note(&Event::Chose(what));
        }
    }

    /// Makes this the folder that the person chose, says how that went, and has a running session
    /// use it at once. Returns whether it was taken.
    async fn choose_folder(&mut self, dir: &Path) -> bool {
        let (choose, picked) = (self.place.choose_game.clone(), dir.to_path_buf());
        let chosen = on_disk(move || choose(&picked)).await;
        let taken = matches!(chosen, Some(Ok(())));
        if taken && let Some(session) = &self.session {
            session.share.look_again();
        }
        self.desk.notice(match &chosen {
            Some(Ok(())) => words::GAME_CHOSEN,
            Some(Err(reason)) => reason,
            None => words::SLOW_FOLDER,
        });
        taken
    }

    async fn rejoin(&mut self) {
        if self.session.is_none()
            && let Some(op) = self.settings.last_op.clone()
        {
            self.join(self.again(op)).await;
        }
    }

    /// Joining an op again without a link: the browser it was joined from still counts.
    fn again(&self, op: OpCode) -> Join {
        let nonce = self.settings.last_nonce.clone();
        Join {
            nonce: nonce.filter(|_| self.settings.last_op.as_ref() == Some(&op)),
            op,
        }
    }

    /// Whether the player shares, and not only joins.
    fn is_sharing(&self) -> bool {
        self.session.as_ref().is_some_and(|s| s.announced)
    }

    fn toggle_overlay(&mut self) {
        if !self.is_sharing() {
            return;
        }
        self.settings.overlay.on = !self.settings.overlay.on;
        self.save();
        self.check_overlay(true);
        self.show();
    }

    fn toggle_move(&mut self) {
        let Some(shown) = self.overlay.as_mut().filter(|shown| shown.there) else {
            return;
        };
        shown.moving = !shown.moving;
        let moving = shown.moving;
        self.desk.move_overlay(moving);
        if !moving {
            self.keep_place();
        }
        self.show();
    }

    /// Shows the overlay or takes it away, whichever is right by now. `asked` when the person just
    /// chose it.
    fn check_overlay(&mut self, asked: bool) {
        let wanted = self.settings.overlay.on && self.is_sharing();
        let session = self.session.as_ref().filter(|_| wanted);
        let board = session.and_then(|session| session.share.board_link());
        match (board, &self.overlay) {
            (Some(board), None) => {
                let folder = self.place.overlay.clone();
                if let Some(reason) = data_file_refusal("the overlay's folder", &folder, None) {
                    say!("{reason}");
                    return self.overlay_failed(Trouble::Folder);
                }
                self.overlays += 1;
                let number = self.overlays;
                self.overlay = Some(Shown {
                    number,
                    since: Instant::now(),
                    asked,
                    there: false,
                    moving: false,
                });
                self.desk.show_overlay(Overlay {
                    number,
                    link: view_link(&board),
                    place: self.settings.overlay.place,
                    folder,
                });
            }
            (None, Some(shown)) => {
                let there = shown.there;
                self.overlay = None;
                self.desk.hide_overlay();
                self.keep_place();
                if there {
                    self.note_overlay(OverlayStep::Hidden);
                }
            }
            _ => {}
        }
    }

    /// When the program stops waiting for the overlay, if it waits for one.
    fn gives_up_overlay(&self) -> Option<Instant> {
        let waits = self.overlay.as_ref().filter(|shown| !shown.there)?;
        Some(waits.since + self.place.overlay_answers)
    }

    /// When the person is told that nothing reaches the hub, if that goes on.
    fn tells_cut_off(&self) -> Option<Instant> {
        let cut_off = self.session.as_ref()?.cut_off.as_ref()?;
        (!cut_off.told).then(|| cut_off.since + self.place.cut_off_after)
    }

    fn tell_cut_off(&mut self) {
        let Some(session) = &mut self.session else {
            return;
        };
        let hub = match &*session.state.borrow() {
            ShareState::Sharing { hub, .. } => *hub,
            _ => return,
        };
        let long = self.place.cut_off_after;
        let cut_off = session.cut_off.as_mut();
        if cut_off.is_some_and(|cut_off| cut_off.has_lasted(long, Instant::now())) {
            self.desk.notice(match hub {
                HubLink::Refusing => words::HUB_REFUSES,
                HubLink::Silent | HubLink::Taking => words::HUB_SILENT,
            });
            self.show();
        }
    }

    /// Removes the program from before the last update, beside the rest of the work.
    fn remove_old(&mut self) {
        self.old_goes = None;
        if let Some(updates) = &self.place.updates {
            let (exe, log) = (updates.exe.clone(), self.place.log.clone());
            std::thread::spawn(move || super::clear_old(&exe, &log));
        }
    }

    /// The overlay's window has not answered.
    fn give_up_overlay(&mut self) {
        self.overlay = None;
        self.desk.hide_overlay();
        self.overlay_failed(Trouble::Silent);
        self.show();
    }

    fn take_overlay(&mut self, number: u64, news: OverlayNews) {
        if let OverlayNews::Moved(place) = news {
            self.settings.overlay.place = Some(place);
            self.place_unsaved = true;
            // Until it is locked it may be dragged on.
            if !self.overlay.as_ref().is_some_and(|shown| shown.moving) {
                self.keep_place();
            }
            return;
        }
        let shown = self.overlay.as_mut();
        let Some(shown) = shown.filter(|shown| shown.number == number) else {
            return;
        };
        match news {
            OverlayNews::Shown => {
                shown.there = true;
                let asked = shown.asked;
                self.note_overlay(OverlayStep::Shown);
                if asked {
                    self.desk.notice(words::OVERLAY_ON);
                }
            }
            OverlayNews::Failed(trouble) => {
                self.overlay = None;
                self.keep_place();
                self.overlay_failed(trouble);
            }
            OverlayNews::Moved(_) => {}
        }
        self.show();
    }

    /// Switches the overlay off, because it cannot be shown, and says so.
    fn overlay_failed(&mut self, trouble: Trouble) {
        self.note_overlay(OverlayStep::Failed(trouble));
        self.settings.overlay.on = false;
        self.save();
        self.desk.notice(words::overlay_failed(trouble));
    }

    /// Saves where the person has dragged the overlay to, if they did.
    fn keep_place(&mut self) {
        if std::mem::take(&mut self.place_unsaved)
            && let Some(place) = self.settings.overlay.place
        {
            self.save();
            self.note_overlay(OverlayStep::Moved(place));
        }
    }

    fn note_overlay(&self, step: OverlayStep) {
        self.place.log.note(&Event::Overlay(step));
    }

    fn note_update(&self, step: UpdateStep) {
        self.place.log.note(&Event::Update(step));
    }

    /// Takes where the update stands, as [`Standing::stopped`] gives it, and notes it when that
    /// stops a download.
    fn give_up(&mut self) -> (Option<Version>, Option<Known>, Option<Reason>) {
        if let Standing::Fetching { known, .. } | Standing::Downloaded { known, .. } =
            &self.standing
        {
            self.note_update(UpdateStep::GivenUp(known.release.version));
        }
        std::mem::take(&mut self.standing).stopped()
    }

    fn check_for_update(&mut self, reason: Reason) {
        if self.standing.is_updating() {
            return;
        }
        if let Some(already) = self.standing.look() {
            *already = reason.max(*already);
            return;
        }
        let asked = reason != Reason::Daily;
        let (Some(updates), Some(own)) = (&self.place.updates, Version::own()) else {
            if asked {
                self.update_failed(&UpdateError::Unknown, false);
            }
            return;
        };
        self.note_update(UpdateStep::Checking { asked });
        let (source, folder) = (updates.source.clone(), updates.folder.clone());
        let news = self.update_news.0.clone();
        tokio::spawn(async move {
            let result = source.check(own, &folder).await;
            let daily = !asked;
            let _ = news.send(UpdateNews::Checked { daily, result });
        });
        let (asked, known, _) = std::mem::take(&mut self.standing).stopped();
        self.standing = Standing::resting(asked, known, Some(reason));
    }

    /// Whether the program looks for a newer version by itself now.
    fn is_look_due(&self) -> bool {
        let Some(updates) = &self.place.updates else {
            return false;
        };
        let failed = self.failed_daily;
        is_due(self.settings.update_checked, unix_seconds())
            && failed.is_none_or(|at| at.elapsed() >= updates.again_after)
    }

    /// The line of the menu: updates to the newer version, or looks for one. Before the update it
    /// looks too, because the version that was offered may have been taken back since.
    fn choose_update(&mut self) {
        self.check_for_update(if self.standing.known().is_some() {
            Reason::Chosen
        } else {
            Reason::Asked
        });
    }

    fn take_answer(&mut self, agreed: bool) {
        if agreed {
            self.agree();
        } else {
            self.decline();
        }
        self.show();
    }

    /// Goes on with the version that was agreed to while the look that found it still counts, and
    /// looks again first when it does not.
    fn agree(&mut self) {
        let within = self.place.updates.as_ref().map(|u| u.agreed_within);
        let known = self.standing.known();
        let version = known.map(|known| known.release.version);
        let (Some(within), Some(asked)) = (within, self.standing.question().or(version)) else {
            return;
        };
        let counts = version == Some(asked) && known.is_some_and(|k| k.seen.elapsed() < within);
        match &mut self.standing {
            Standing::InPlace { .. }
            | Standing::Fetching {
                consent: Consent::Given,
                ..
            }
            | Standing::Downloaded {
                consent: Consent::Given,
                ..
            } => {}
            Standing::Fetching { consent, .. } | Standing::Downloaded { consent, .. } if counts => {
                *consent = Consent::Given;
            }
            _ if counts => self.fetch_update(Consent::Given),
            _ => {
                let (_, known, look) = self.give_up();
                self.standing = Standing::resting(None, known, look);
                self.check_for_update(Reason::Agreed(asked));
            }
        }
    }

    fn decline(&mut self) {
        match &mut self.standing {
            // Goes on: when it is there and something is shared by then, the question is asked.
            Standing::Fetching { consent, .. } => *consent = Consent::None,
            Standing::InPlace { .. } | Standing::Ends(_) => {}
            standing => {
                // Asked when the download was there.
                let downloaded = matches!(standing, Standing::Downloaded { .. });
                let (_, known, look) = std::mem::take(standing).stopped();
                *standing = Standing::resting(None, known, look.map(Reason::answered));
                if downloaded {
                    self.note_update(UpdateStep::Declined);
                }
            }
        }
    }

    /// Fetches the version that is known, unless an update is under way. A question that is open
    /// stays so unless this is the answer to it.
    fn fetch_update(&mut self, consent: Consent) {
        let Some(updates) = &self.place.updates else {
            return;
        };
        if self.standing.is_updating() {
            return;
        }
        let (asked, known, look) = std::mem::take(&mut self.standing).stopped();
        let Some(known) = known else {
            self.standing = Standing::resting(asked, None, look);
            return;
        };
        let release = known.release.clone();
        self.note_update(UpdateStep::Chosen);
        self.note_update(UpdateStep::Fetching(release.version));
        let (stop, mut stopped) = oneshot::channel();
        self.begun += 1;
        let number = self.begun;
        self.standing = Standing::Fetching {
            known,
            consent: match (consent, asked) {
                (Consent::None, Some(asked)) => Consent::Open(asked),
                (consent, _) => consent,
            },
            look: look.map(Reason::answered),
            number,
            stop,
        };
        let (source, folder) = (updates.source.clone(), updates.folder.clone());
        let exe = updates.exe.clone();
        let news = self.update_news.0.clone();
        let fetches = self.fetches.clone();
        tokio::spawn(async move {
            let _only_one = fetches.lock().await;
            // It may have been stopped while it waited for the one before.
            if stopped.try_recv() != Err(TryRecvError::Empty) {
                return;
            }
            let checked = tokio::task::spawn_blocking(move || update::check_place(&exe)).await;
            let fetched = match checked.unwrap_or(Err(UpdateError::Crashed)) {
                Ok(()) => {
                    // The download comes first: it has refused a folder that it must not write to
                    // before it waits for anything, and so before anything is deleted there.
                    let fetched = tokio::select! {
                        biased;
                        fetched = source.download(&release, &folder) => Some(fetched),
                        _ = &mut stopped => None,
                    };
                    match fetched {
                        // It was stopped in the moment in which it was done.
                        Some(Ok(part)) if stopped.try_recv() != Err(TryRecvError::Empty) => {
                            let _ = std::fs::remove_file(part);
                            return;
                        }
                        Some(fetched) => fetched,
                        None => {
                            let part = folder.join(update::part_name(release.version));
                            let _ = std::fs::remove_file(part);
                            return;
                        }
                    }
                }
                Err(error) => Err(error),
            };
            let _ = news.send(UpdateNews::Fetched(number, fetched));
        });
        self.show();
    }

    fn take_update(&mut self, news: UpdateNews) {
        match news {
            UpdateNews::Checked { daily, result } => self.take_look(daily, result),
            UpdateNews::Fetched(number, fetched) => self.take_download(number, fetched),
        }
        self.show();
    }

    fn take_look(&mut self, daily: bool, result: Result<Option<Release>, UpdateError>) {
        let reason = self.standing.look().map_or(Reason::Daily, |look| *look);
        if result.is_ok() {
            self.settings.update_checked = Some(unix_seconds());
            self.save();
        } else if daily {
            self.failed_daily = Some(Instant::now());
        }
        match result {
            Ok(Some(release)) => self.take_found(release, reason),
            Ok(None) => {
                let stops = self.standing.is_updating();
                self.note_update(UpdateStep::UpToDate);
                let (asked, ..) = self.give_up();
                self.standing = Standing::resting(asked, None, None);
                // Nobody needs to hear that every day.
                if reason != Reason::Daily || stops {
                    self.desk.notice(&words::newest());
                }
            }
            Err(error) => {
                self.end_look();
                if reason == Reason::Daily {
                    // Nobody asked, so nobody is told.
                    self.note_update(UpdateStep::Failed(&error));
                } else {
                    self.update_failed(&error, false);
                }
            }
        }
    }

    /// No look is under way any more. The rest stays.
    fn end_look(&mut self) {
        match &mut self.standing {
            Standing::Looking { known, .. } => {
                self.standing = Standing::resting(None, known.take(), None);
            }
            Standing::Question { look, .. }
            | Standing::Fetching { look, .. }
            | Standing::Downloaded { look, .. }
            | Standing::InPlace { look, .. } => *look = None,
            Standing::Nothing | Standing::Out(_) | Standing::Ends(_) => {}
        }
    }

    /// A look has found this version. An update to another one is stopped.
    fn take_found(&mut self, release: Release, reason: Reason) {
        let (version, seen) = (release.version, Instant::now());
        self.note_update(UpdateStep::Found(version));
        if let Standing::Fetching { known, look, .. } | Standing::Downloaded { known, look, .. } =
            &mut self.standing
            && known.release == release
        {
            known.seen = seen;
            *look = None;
            return;
        }
        let (asked, ..) = self.give_up();
        self.standing = Standing::resting(asked, Some(Known { release, seen }), None);
        match reason {
            Reason::Daily | Reason::Asked => self.desk.notice(&words::newer(version)),
            Reason::Agreed(agreed) if agreed == version => self.fetch_update(Consent::Given),
            Reason::Chosen | Reason::Agreed(_) if self.session.is_none() => {
                self.fetch_update(Consent::None);
            }
            Reason::Chosen | Reason::Agreed(_) => self.ask_update(),
        }
    }

    /// Asks whether to update to the version that is out, unless a question is open already.
    fn ask_update(&mut self) {
        if let Standing::Out(_) = &self.standing
            && let Standing::Out(known) = std::mem::take(&mut self.standing)
        {
            self.standing = Standing::resting(Some(known.release.version), Some(known), None);
            self.desk.ask_update();
        }
    }

    fn take_download(&mut self, download: u64, fetched: Result<PathBuf, UpdateError>) {
        let is_wanted = matches!(&self.standing,
            Standing::Fetching { number, .. } if *number == download);
        if !is_wanted {
            // It was stopped when it was there already. The one that runs now writes over a file of
            // the same name, which is its own by now.
            let is_reused = |part: &Path| {
                matches!(&self.standing, Standing::Fetching { known, .. }
                    if part.ends_with(update::part_name(known.release.version)))
            };
            if let Ok(part) = fetched
                && !is_reused(&part)
            {
                let _ = std::fs::remove_file(part);
            }
            return;
        }
        match (std::mem::take(&mut self.standing), fetched) {
            (
                Standing::Fetching {
                    known,
                    mut consent,
                    look,
                    ..
                },
                Ok(part),
            ) => {
                if self.session.is_some() && consent == Consent::None {
                    // It shares only since the update was chosen.
                    consent = Consent::Open(known.release.version);
                    self.desk.ask_update();
                }
                self.standing = Standing::Downloaded {
                    known,
                    part,
                    consent,
                    look,
                };
            }
            (standing, Err(error)) => {
                let (asked, known, look) = standing.stopped();
                self.standing = Standing::resting(asked, known, look);
                self.update_failed(&error, true);
            }
            (standing, Ok(_)) => self.standing = standing,
        }
    }

    /// Whether the new program is to be put in place now.
    fn swaps(&self) -> bool {
        matches!(&self.standing, Standing::Downloaded { consent, .. }
            if *consent == Consent::Given || self.session.is_none())
    }

    /// Puts the new program in place, leaves the op and starts it. When it does not start or stay
    /// up, the old program is put back and joins again.
    async fn replace(&mut self, commands: &mut mpsc::UnboundedReceiver<Command>) {
        let (known, part, look) = match std::mem::take(&mut self.standing) {
            Standing::Downloaded {
                known, part, look, ..
            } => (known, part, look),
            standing => {
                self.standing = standing;
                return;
            }
        };
        let release = known.release.clone();
        self.standing = Standing::InPlace { known, look };
        // From here on the file with that name is this very program, or about to be.
        self.old_goes = None;
        if let Err(error) = self.try_replace(&release, part, commands).await {
            // A question that was still open may have been answered meanwhile, to nobody. So it
            // counts as closed: waiting for its answer could keep every other one from being asked.
            let (_, known, look) = std::mem::take(&mut self.standing).stopped();
            self.standing = Standing::resting(None, known, look);
            self.update_failed(&error, true);
            self.show();
        }
    }

    async fn try_replace(
        &mut self,
        release: &Release,
        part: PathBuf,
        commands: &mut mpsc::UnboundedReceiver<Command>,
    ) -> Result<(), UpdateError> {
        let Some(updates) = &self.place.updates else {
            return Err(UpdateError::Unknown);
        };
        let (exe, stays_up) = (updates.exe.clone(), updates.stays_up);
        let (running, wanted) = (exe.clone(), release.clone());
        let swapping = tokio::task::spawn_blocking(move || update::swap(&part, &wanted, &running));
        let swapped = swapping.await.map_err(|_| UpdateError::Crashed)??;
        self.note_update(UpdateStep::InPlace(release.version));

        let op = self.op().cloned();
        if let Some(session) = &self.session {
            // What the new program goes back to.
            let nonce = session.share.nonce();
            self.remember(op.clone(), nonce);
        }
        self.leave().await;
        let mut op = match self.catch_up(op, commands).await {
            Ok(op) => op,
            Err(why) => {
                self.end_updated(why, swapped, &exe).await;
                return Ok(());
            }
        };
        let ended = loop {
            let started = match &self.place.updates {
                Some(updates) => (updates.start)(&exe, op.as_ref()),
                None => Err(io::ErrorKind::NotFound.into()),
            };
            let mut new = match started {
                Ok(new) => new,
                Err(error) => break Err(UpdateError::Start(IoCode::from(&error))),
            };
            let trial = self.try_out(&mut *new, &exe, stays_up, &op, commands).await;
            let mut lingers = false;
            if !matches!(trial, Trial::StayedUp) {
                let stopped = tokio::task::spawn_blocking(move || new.stop()).await;
                lingers = !stopped.unwrap_or(false);
            }
            if lingers {
                self.note_update(UpdateStep::Lingers);
            }
            match trial {
                Trial::StayedUp => break Ok(op.clone()),
                // A second one beside it could lose the tray to it, so it is left to take over.
                Trial::OtherOp(other) if lingers => break Ok(other),
                Trial::OtherOp(other) => op = other,
                Trial::Ends(why) => {
                    self.end_updated(why, swapped, &exe).await;
                    return Ok(());
                }
                Trial::Stopped { gone } => {
                    self.note_update(UpdateStep::Stopped { gone });
                    break Err(UpdateError::Stopped(release.version));
                }
            }
        };
        let failed = match ended {
            Ok(op) => {
                self.end_updated(Event::Quit, swapped, &exe).await;
                // The one place that does this, and the last thing before this program ends.
                self.settings.handover = op.map_or(Handover::Nothing, Handover::Op);
                self.save();
                return Ok(());
            }
            Err(error) => error,
        };
        let undone = self.put_back(swapped).await;
        if let Some(op) = op {
            self.join(self.again(op)).await;
        }
        match undone {
            Ok(()) => Err(failed),
            Err(code) => {
                self.note_update(UpdateStep::Failed(&failed));
                Err(UpdateError::NotPutBack(code))
            }
        }
    }

    /// Ends this program with the new one in place for the next start. When its file `exe` is gone
    /// by now, the old one gets its name back, so that there is a program to start.
    async fn end_updated(&mut self, why: Event<'static>, swapped: Swapped, exe: &Path) {
        if is_gone(exe) {
            // How it went is in the log. Nobody would see a notice any more.
            let _ = self.put_back(swapped).await;
        }
        self.standing = Standing::Ends(why);
    }

    async fn put_back(&self, swapped: Swapped) -> Result<(), IoCode> {
        let undone = tokio::task::spawn_blocking(move || swapped.undo()).await;
        let undone = undone.unwrap_or_else(|_| Err(io::ErrorKind::Other.into()));
        let undone = undone.map_err(|error| IoCode::from(&error));
        self.note_update(UpdateStep::PutBack(undone));
        undone
    }

    /// Waits until the `new` program, whose file is `exe`, has stayed up for so long, or until it
    /// has not, or until the person wants something else than that it goes back to `op`.
    async fn try_out(
        &mut self,
        new: &mut dyn Started,
        exe: &Path,
        stays_up: Duration,
        op: &Option<OpCode>,
        commands: &mut mpsc::UnboundedReceiver<Command>,
    ) -> Trial {
        let started = Instant::now();
        loop {
            // Taken first, so that the last look, at what was asked for too, is after all of it.
            let waited = started.elapsed();
            match self.catch_up(op.clone(), commands).await {
                Err(why) => return Trial::Ends(why),
                Ok(other) if other != *op => return Trial::OtherOp(other),
                Ok(_) => {}
            }
            let gone = is_gone(exe);
            if gone || new.has_ended() {
                return Trial::Stopped { gone };
            }
            if waited >= stays_up {
                return Trial::StayedUp;
            }
            tokio::time::sleep(LOOK_AGAIN.min(stays_up - waited)).await;
        }
    }

    /// Does what the person asked for while the new program was put in place and `op` was left, or
    /// while the new program has yet to stay up. Returns the op that the new program goes back to,
    /// or why it is not to be started, or not to stay.
    async fn catch_up(
        &mut self,
        mut op: Option<OpCode>,
        commands: &mut mpsc::UnboundedReceiver<Command>,
    ) -> Result<Option<OpCode>, Event<'static>> {
        while let Ok(command) = commands.try_recv() {
            match command {
                Command::Quit => {
                    self.note_choice(&command);
                    return Err(Event::Quit);
                }
                Command::WindowsEnds => return Err(Event::WindowsEnds),
                Command::Leave => {
                    self.note_choice(&command);
                    op = None;
                }
                Command::Request(request @ Request::Link(Link::Leave), answer) => {
                    self.serve(request, answer).await;
                    // Then it was left already, and would have come back.
                    if op.take().is_some() {
                        self.desk.notice(&words::left_by_link(true));
                    }
                }
                Command::Rejoin => {
                    self.note_choice(&command);
                    op = self.settings.last_op.clone();
                }
                Command::ToggleRecord
                | Command::GameFolder(_)
                | Command::FolderAnswer { .. }
                | Command::CopyDiagnostics
                | Command::OpenLast
                | Command::BoardFailed
                | Command::Overlay { .. }
                | Command::Notice(_) => self.obey(command).await,
                // Its sender would try again for seconds, and could take the tray before the new
                // program does.
                Command::Request(request @ Request::Again, answer) => {
                    self.serve(request, answer).await
                }
                // Another request without an answer is brought to the new program by whoever sent
                // it. The rest has no meaning any more.
                _ => {}
            }
        }
        Ok(op)
    }

    /// Says why there is no update, and opens the page to get it from when it can only be got
    /// there.
    fn update_failed(&self, error: &UpdateError, fetching: bool) {
        self.note_update(UpdateStep::Failed(error));
        self.desk.notice(&words::update_failed(error, fetching));
        if error.needs_download() {
            self.open_downloads();
        }
    }

    fn open_downloads(&self) {
        let updates = self.place.updates.as_ref();
        let source = updates.map_or_else(Source::standard, |updates| updates.source.clone());
        self.desk.open_page(&source.page(), false);
    }

    /// Does what another start of the program asks for. The answer goes out before the work, so
    /// that the other one does not wait for the hub. A request whose sender has given up is
    /// dropped: the person was told that nothing came of it.
    async fn serve(&mut self, request: Request, answer: oneshot::Sender<Answer>) {
        // Whether the sender is still there to hear it.
        let reply = |reply| answer.send(reply).is_ok();
        self.place.log.note(&Event::Asked(&request));
        let current = self.op().cloned();
        match request {
            Request::Again => {
                if reply(Answer::Done) {
                    self.desk.notice(words::ALREADY_RUNNING);
                }
            }
            Request::Link(Link::Leave) => {
                if reply(Answer::Done) {
                    if let Some(session) = &self.session {
                        self.desk.notice(&words::left_by_link(session.announced));
                    }
                    self.leave().await;
                }
            }
            Request::Link(Link::Open) => {
                if reply(Answer::Done) {
                    self.open_board();
                }
            }
            // Nobody has been asked yet. Any web page can offer a link, so none may put its own
            // browser in the place of the one the person joined with.
            Request::Link(Link::Join(join)) if !self.is_joined(&join) => {
                reply(Answer::Ask { leaving: current });
            }
            // The person agreed to something else than what would happen now.
            Request::Agreed { leaving, join } if leaving != current && !self.is_joined(&join) => {
                reply(Answer::Ask { leaving: current });
            }
            Request::Link(Link::Join(join)) | Request::Agreed { join, .. } => {
                if reply(Answer::Done) {
                    self.join(join).await;
                }
            }
        }
    }

    /// Whether it shares with this op already, and the link comes from the browser that the person
    /// joined with, or does not say which it comes from.
    fn is_joined(&self, join: &Join) -> bool {
        self.session.as_ref().is_some_and(|session| {
            let same_browser = join.nonce.is_none() || join.nonce == session.share.nonce();
            *session.share.op() == join.op && same_browser
        })
    }

    /// Shares with an op, leaving another one first. For the op it shares with already, only the
    /// nonce can be new, and then the person has agreed to it.
    async fn join(&mut self, join: Join) {
        if let Some(session) = &self.session
            && *session.share.op() == join.op
        {
            if let Some(nonce) = join.nonce {
                session.share.set_nonce(nonce.clone());
                if self.settings.last_op.as_ref() == Some(&join.op) {
                    self.remember(Some(join.op), Some(nonce));
                }
            }
            return;
        }
        // Waits for the end: a leave still under way could remove the new session's records.
        self.leave().await;
        self.unsaved_told = false;
        let record = self.settings.record;
        let options = ShareOptions {
            op: join.op,
            nonce: join.nonce,
            installs: (self.place.installs)(),
            passphrase: None,
            record: record.then(|| self.place.recordings.clone()),
            log: self.place.log.clone(),
        };
        let runtime = tokio::runtime::Handle::current();
        let share = Share::begin(&runtime, options, (self.place.setup)());
        self.session = Some(Session {
            state: share.state(),
            recording: share.recording_trouble(),
            identity_trouble: share.identity_trouble(),
            reading: share.reading(),
            recording_told: false,
            board_told: false,
            share,
            announced: false,
            advised: Vec::new(),
            new_identity_told: false,
            searched_told: false,
            missing_told: false,
            no_game_told: false,
            cut_off: None,
        });
        self.show();
    }

    /// Stops sharing, if it shares, and waits until the op is left.
    async fn leave(&mut self) {
        self.note_identity();
        let Some(session) = self.session.take() else {
            return;
        };
        // At once: leaving can take seconds.
        self.check_overlay(false);
        let Session {
            share,
            state,
            recording,
            recording_told,
            ..
        } = session;
        let (op, nonce) = (share.op().clone(), share.nonce());
        share.stop().await;
        // Its end is written only now.
        if !recording_told && let Some(sentence) = &*recording.borrow() {
            self.desk.notice(sentence);
        }
        let last = state.borrow().clone();
        if let ShareState::Ended(reason) = last {
            self.ended(op, nonce, &reason);
        }
        self.show();
    }

    /// Says once a session that the recording failed, if it did.
    fn check_recording(&mut self) {
        if let Some(session) = &mut self.session
            && !session.recording_told
            && let Some(sentence) = &*session.recording.borrow_and_update()
        {
            session.recording_told = true;
            self.desk.notice(sentence);
        }
    }

    /// Says once that the identity could not be saved, and once a session that it had to be new.
    fn check_identity(&mut self) {
        let Some(session) = &mut self.session else {
            return;
        };
        let trouble = *session.identity_trouble.borrow_and_update();
        if trouble.unsaved && !std::mem::replace(&mut self.identity_told, true) {
            self.desk.notice(words::IDENTITY_UNSAVED);
        }
        if trouble.replaced && !std::mem::replace(&mut session.new_identity_told, true) {
            self.desk.notice(words::IDENTITY_NEW);
        }
    }

    /// Says once a session that the game is not where the person chose, and that it is read from
    /// a folder that nobody named.
    fn check_reading(&mut self) {
        let Some(session) = &mut self.session else {
            return;
        };
        let reading = session.reading.borrow_and_update().clone();
        if let Some(chosen) = &reading.missing
            && !std::mem::replace(&mut session.missing_told, true)
        {
            self.desk.notice(&words::not_where_chosen(chosen));
        }
        if let (Some(other), Some(trusted)) = (reading.elsewhere, &reading.dir)
            && !self.offered.contains(&other)
            && !self.settings.declined.contains(&other)
        {
            self.offered.push(other.clone());
            self.desk.ask_folder(other, trusted.clone());
        }
        if let Some(dir) = reading.dir.filter(|_| reading.searched)
            && !std::mem::replace(&mut session.searched_told, true)
        {
            self.desk.notice(&words::found_by_searching(&dir));
        }
    }

    /// Keeps who the player is in this session, for the diagnostics.
    fn note_identity(&mut self) {
        let session = self.session.as_ref();
        if let Some((uid, new)) = session.and_then(|session| session.share.identity()) {
            self.last_identity = Some((uid.to_owned(), new));
        }
    }

    async fn copy_diagnostics(&mut self) {
        self.note_identity();
        let (installs, file) = ((self.place.installs)(), self.place.identity.clone());
        let last = self.last_identity.clone();
        let looked = on_disk(move || {
            let stored = || IdentityStore::at(file).uid().map(|uid| (uid, false));
            (installs.look(), last.or_else(stored))
        });
        let (look, identity) = looked.await.unzip();
        let identity = identity.flatten().or_else(|| self.last_identity.clone());
        let state = self.session.as_ref().map(|s| s.state.borrow().clone());
        let session = self.session.as_ref();
        let reads = session.and_then(|s| s.reading.borrow().dir.clone());
        let time = chrono::Local::now().format("%Y-%m-%d %H:%M:%S %:z");
        let diagnosis = Diagnosis {
            version: AGENT_VERSION,
            windows: &windows_version(),
            time: &time.to_string(),
            now: SystemTime::now(),
            identity: identity.as_ref().map(|(uid, new)| (&**uid, *new)),
            look: look.as_ref(),
            reads: reads.as_deref(),
            state: state.as_ref(),
        };
        let text = diagnosis.text(&self.place.log.last(COPIED_LINES));
        self.desk.copy(&text, Some(words::COPIED));
    }

    /// Takes in the session's newest state, which is the last one unless there may be `more`.
    fn look(&mut self, more: bool) {
        let Some(session) = &mut self.session else {
            return;
        };
        let state = session.state.borrow_and_update().clone();
        let (op, nonce) = (session.share.op().clone(), session.share.nonce());
        let ended = match state {
            ShareState::Ended(reason) => Some(reason),
            _ if !more => Some(EndReason::Failed(
                "VerseTAK stopped sharing for an unknown reason.".to_owned(),
            )),
            ShareState::Starting => None,
            ShareState::Sharing { game, channel, hub } => {
                let hub_ok = hub == HubLink::Taking;
                session.cut_off = match session.cut_off.take() {
                    _ if hub_ok => None,
                    None => Some(CutOff {
                        since: Instant::now(),
                        told: false,
                    }),
                    already => already,
                };
                let announce = hub_ok && !session.announced;
                session.announced |= announce;
                let advise = game == GameLink::NoPassphrase && !session.advised.contains(&channel);
                if advise {
                    session.advised.push(channel.clone());
                }
                let no_game = game == GameLink::NoGame && !session.no_game_told;
                session.no_game_told |= no_game;
                if announce {
                    self.desk.notice(&words::now_sharing(&op));
                    self.remember(Some(op.clone()), nonce.clone());
                    if self.is_look_due() {
                        self.check_for_update(Reason::Daily);
                    }
                }
                if advise {
                    self.desk.notice(&words::telemetry_off(channel.as_deref()));
                }
                if no_game {
                    self.desk.notice(words::NO_GAME);
                }
                None
            }
        };
        if let Some(reason) = ended {
            self.check_recording();
            self.check_identity();
            self.note_identity();
            self.session = None;
            self.ended(op, nonce, &reason);
        }
        self.check_overlay(false);
        self.show();
    }

    /// After a session: says why it ended, unless that was all in order, and keeps its op to go
    /// back to, unless there is no such op any more.
    fn ended(&mut self, op: OpCode, nonce: Option<String>, reason: &EndReason) {
        match reason {
            EndReason::Left => return,
            EndReason::OpEnded | EndReason::NoSuchOp => {
                if self.settings.last_op.as_ref() == Some(&op) {
                    self.remember(None, None);
                }
            }
            EndReason::LeftUnconfirmed | EndReason::Failed(_) => self.remember(Some(op), nonce),
        }
        self.desk.notice(&reason.to_string());
    }

    /// Keeps the op to go back to, and the nonce of the link it was joined with.
    fn remember(&mut self, op: Option<OpCode>, nonce: Option<String>) {
        if self.settings.last_op != op || self.settings.last_nonce != nonce {
            self.settings.last_op = op;
            self.settings.last_nonce = nonce;
            self.save();
        }
    }

    fn save(&mut self) {
        let path: &Path = &self.place.settings;
        if let Err(error) = self.settings.save(path) {
            say!("cannot save the settings: {error}");
            self.place.log.note(&Event::SettingsNotSaved);
            if !std::mem::replace(&mut self.unsaved_told, true) {
                self.desk.notice(words::UNSAVED);
            }
        }
    }

    fn open_board(&self) {
        let link = self.session.as_ref().and_then(|s| s.share.board_link());
        if let Some(link) = link {
            self.desk.open_page(&link, true);
        }
    }

    /// Opens the last op's board, with the player marked as "me" when the program knows who that
    /// is. Nothing is sent by the program itself.
    fn open_last(&self) {
        let (None, Some(op)) = (&self.session, &self.settings.last_op) else {
            return;
        };
        let hub = match (self.place.setup)() {
            Ok(setup) => setup.hub,
            Err(error) => return self.desk.notice(&hub_sentence(&error)),
        };
        let last = self.last_identity.as_ref().map(|(uid, _)| uid.clone());
        let uid = last.or_else(|| IdentityStore::at(&self.place.identity).uid());
        let link = match uid {
            Some(uid) => hub.board_link(op, &uid),
            None => hub.invite_link(op),
        };
        self.desk.open_page(&link, true);
    }

    fn show(&self) {
        let sharing = self.session.as_ref().map(|session| {
            // Until the session knows better there is nothing to complain about.
            let (game, channel, hub) = match &*session.state.borrow() {
                ShareState::Sharing { game, channel, hub } => (*game, channel.clone(), *hub),
                _ => (GameLink::Live, None, HubLink::Taking),
            };
            Sharing {
                op: session.share.op().clone(),
                joined: session.announced,
                game,
                channel,
                hub,
                cut_off: session.cut_off.as_ref().is_some_and(|c| c.told),
                links: session.share.invite_link().is_some(),
            }
        });
        self.desk.show(View {
            sharing,
            last_op: self.settings.last_op.clone(),
            record: self.settings.record,
            overlay: OverlayView {
                on: self.settings.overlay.on,
                shown: self.overlay.as_ref().is_some_and(|shown| shown.there),
                moving: self.overlay.as_ref().is_some_and(|shown| shown.moving),
            },
            update: self.standing.view(),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn updates_are_looked_for_once_a_day_at_most() {
        let now = 1_766_000_000;
        assert!(is_due(None, now));
        assert!(!is_due(Some(now), now));
        assert!(!is_due(Some(now - UPDATE_INTERVAL + 1), now));
        assert!(is_due(Some(now - UPDATE_INTERVAL), now));
        assert!(is_due(Some(now + 5), now), "the clock was wrong then");
    }

    #[test]
    fn the_overlay_s_data_is_beside_the_program_s_other_files() {
        let place = Place::standard();
        assert_eq!(place.overlay, place.settings.with_file_name("overlay"));
        assert!(place.overlay.ends_with(r"VerseTAK\overlay"));
        assert_eq!(place.overlay_answers, Duration::from_secs(15));
    }

    #[test]
    fn an_agreement_counts_for_five_minutes_in_the_program_people_have() {
        let updates = Place::standard().updates.expect("the program's file");
        assert_eq!(updates.agreed_within, Duration::from_secs(300));
    }

    #[test]
    fn an_outage_is_said_after_a_minute_and_a_sleep_starts_it_again() {
        let long = Duration::from_secs(60);
        let start = Instant::now();
        let mut cut_off = CutOff {
            since: start,
            told: false,
        };
        let mut looked = |seconds| {
            let now = start + Duration::from_secs(seconds);
            cut_off.has_lasted(long, now)
        };
        assert!(!looked(59));
        assert!(!looked(3600), "the PC slept");
        assert!(!looked(3659), "from its waking on");
        assert!(looked(3662), "a little late is no sleep");
    }

    struct Nobody;

    impl Desk for Nobody {
        fn show(&self, _: View) {}
        fn notice(&self, _: &str) {}
        fn show_box(&self, _: &'static str) {}
        fn ask_update(&self) {}
        fn ask_folder(&self, _: PathBuf, _: PathBuf) {}
        fn open_page(&self, _: &str, _: bool) {}
        fn copy(&self, _: &str, _: Option<&'static str>) {}
        fn show_overlay(&self, _: Overlay) {}
        fn hide_overlay(&self) {}
        fn move_overlay(&self, _: bool) {}
    }

    /// A program that shares nothing and has 9.0.0 to update to, which says "new program".
    async fn with_an_update(dir: &Path) -> (Program, wiremock::MockServer) {
        use ed25519_dalek::{Signer as _, SigningKey};
        use sha2::{Digest as _, Sha256};

        let server = wiremock::MockServer::start().await;
        let key = SigningKey::from_bytes(&[42; 32]);
        let new = b"new program";
        let sha256 = update::to_hex(&Sha256::digest(new));
        let description = serde_json::json!({
            "version": "9.0.0", "exe": "versetak.exe", "size": new.len(), "sha256": sha256,
        });
        let description = description.to_string().into_bytes();
        let signature = update::to_hex(&key.sign(&description).to_bytes()).into_bytes();
        for (path, body) in [
            ("/latest/download/update.json", description),
            ("/latest/download/update.json.sig", signature),
            ("/download/v9.0.0/versetak.exe", new.to_vec()),
        ] {
            wiremock::Mock::given(wiremock::matchers::path(path))
                .respond_with(wiremock::ResponseTemplate::new(200).set_body_bytes(body))
                .mount(&server)
                .await;
        }
        let program = Program {
            place: Place {
                settings: dir.join("settings.json"),
                recordings: dir.join("recordings"),
                identity: dir.join("identity.json"),
                overlay: dir.join("overlay"),
                overlay_answers: OVERLAY_ANSWERS,
                cut_off_after: CUT_OFF_AFTER,
                log: Log::default(),
                updates: Some(Updates {
                    source: Source::at(server.uri(), key.verifying_key().to_bytes()),
                    exe: dir.join("versetak.exe"),
                    folder: dir.join("update"),
                    start: Box::new(|_, _| Err(io::ErrorKind::PermissionDenied.into())),
                    stays_up: Duration::ZERO,
                    again_after: Duration::ZERO,
                    // Every agreement comes too late to count by itself.
                    agreed_within: Duration::ZERO,
                    keeps_old: KEEPS_OLD,
                }),
                installs: Box::new(|| Installs::among(Vec::new)),
                choose_game: Arc::new(|_| Ok(())),
                setup: Box::new(ShareSetup::standard),
            },
            desk: Arc::new(Nobody),
            settings: Settings::default(),
            handed: Handover::Nothing,
            session: None,
            unsaved_told: false,
            identity_told: false,
            last_identity: None,
            offered: Vec::new(),
            standing: Standing::Nothing,
            failed_daily: None,
            fetches: Arc::new(Mutex::new(())),
            begun: 0,
            update_news: mpsc::unbounded_channel(),
            overlay: None,
            overlays: 0,
            place_unsaved: false,
            old_goes: None,
        };
        (program, server)
    }

    async fn next_news(program: &mut Program) -> UpdateNews {
        let news = tokio::time::timeout(Duration::from_secs(20), program.update_news.1.recv());
        news.await.expect("in time").expect("news")
    }

    #[tokio::test]
    async fn the_result_of_a_stopped_download_is_not_taken_for_the_next_one_s() {
        let dir = tempfile::tempdir().expect("temp dir");
        let (mut program, _server) = with_an_update(dir.path()).await;
        // No download gets further than its place in the queue.
        let held = program.fetches.clone().lock_owned().await;
        program.check_for_update(Reason::Chosen);
        let news = next_news(&mut program).await;
        program.take_update(news);
        assert!(matches!(
            &program.standing,
            Standing::Fetching { number: 1, .. }
        ));

        // The late yes stops it, and the look that follows finds the same version.
        program.take_answer(true);
        assert!(matches!(&program.standing, Standing::Looking { .. }));
        let news = next_news(&mut program).await;
        program.take_update(news);
        assert!(matches!(
            &program.standing,
            Standing::Fetching { number: 2, .. }
        ));

        let part = dir.path().join("update").join("versetak-9.0.0.exe.part");
        std::fs::create_dir_all(dir.path().join("update")).expect("folder");
        std::fs::write(&part, "new program").expect("file");
        program.take_update(UpdateNews::Fetched(1, Ok(part.clone())));
        assert!(!program.swaps(), "the second one has yet to come");
        assert!(matches!(
            &program.standing,
            Standing::Fetching { number: 2, .. }
        ));
        assert!(part.exists(), "the name is the second one's by now");
        program.take_update(UpdateNews::Fetched(1, Err(UpdateError::Offline)));
        assert!(matches!(
            &program.standing,
            Standing::Fetching { number: 2, .. }
        ));

        drop(held);
        let news = next_news(&mut program).await;
        assert!(
            matches!(&news, UpdateNews::Fetched(2, Ok(_))),
            "only the second one"
        );
        program.take_update(news);
        assert!(program.swaps());
    }
}
