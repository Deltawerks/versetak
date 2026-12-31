//! The log that a person can copy from the tray and send to whoever helps them.
//!
//! A line is made from an [`Event`] and from nothing else. No event has room for a passphrase, a
//! token, a web address or a line of the game's log, and texts that other programs wrote are not
//! passed on: of an error only its code goes in.

use std::fmt;
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{self, Read as _, Seek as _, SeekFrom, Write as _};
use std::panic::Location;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime};

use vt_hub::{End, HubError, HubState, IdentityNews, IoCode, OpCode, OpState};
use vt_telemetry::ConnectError;

use crate::command::data_file_refusal;
use crate::game_dir::{Install, Look, from_the_future};
use crate::run::GameLink;
use crate::share::{EndReason, HubLink, ShareState};
use crate::telemetry::Loss;
use crate::text::escape_control;
use crate::tray::link::Link;
use crate::tray::overlay::{Spot, Trouble};
use crate::tray::pipe::{Delivery, Request};
use crate::tray::program::FolderChoice;
use crate::update::{UpdateError, Version};

/// The file never grows past this many bytes.
const LIMIT: usize = 512 * 1024;
/// How often a write tries to have the file alone, and how long it waits between two tries: about a
/// second in all.
const LOCK_TRIES: u32 = 20;
const LOCK_AGAIN: Duration = Duration::from_millis(50);
/// How many of the newest lines go into the diagnostics.
pub(crate) const COPIED_LINES: usize = 200;

/// One thing worth knowing afterwards.
pub(crate) enum Event<'a> {
    /// The program started, by this link or without one.
    Started {
        version: &'a str,
        link: Option<&'a Link>,
    },
    /// What came of looking for a VerseTAK that is running already.
    Delivered(&'a Delivery),
    /// A link asks nothing, because the question of another one is open.
    AskedAlready,
    /// The person answered the question whether to join.
    Answered {
        op: &'a OpCode,
        leaving: Option<&'a OpCode>,
        join: bool,
    },
    /// Another start of the program asked for this.
    Asked(&'a Request),
    /// A line of the tray menu was chosen.
    Chose(&'static str),
    /// The person picked a folder as the game's.
    Folder {
        dir: &'a Path,
        taken: bool,
    },
    /// The person was asked whether to read this folder, which was found by searching.
    Offered {
        dir: &'a Path,
        choice: FolderChoice,
    },
    Identity(&'a IdentityNews),
    /// The identity file would be where the program never writes.
    IdentityRefused,
    SignInFailed(&'a HubError),
    /// The hub's answer to the question about the op.
    Op {
        op: &'a OpCode,
        answer: &'a Result<OpState, HubError>,
    },
    Hub(&'a HubState),
    /// How leaving the op went.
    Left(End),
    /// The installs that were found, one of which is read from now on.
    Installs {
        look: &'a Look,
        /// The one that was read until now, except at joining.
        before: Option<Option<&'a Install>>,
    },
    /// The folders did not answer in time.
    FoldersHang,
    /// The first telemetry of a connection came.
    FirstFrame {
        install: Option<&'a Install>,
    },
    /// An attempt to reach the game failed, or the connection was lost.
    Lost {
        install: Option<&'a Install>,
        passphrase: bool,
        loss: &'a Loss,
    },
    State(&'a ShareState),
    /// What the program keeps, the op to go back to among it, is not on the disk.
    SettingsNotSaved,
    /// An error in the program, at this line of its source. What it said is left out, because that
    /// could be anything.
    Panicked {
        file: &'a str,
        line: u32,
    },
    /// The live loop could not go on.
    Broken(IoCode),
    /// The person ends the program.
    Quit,
    /// Windows ends it.
    WindowsEnds,
    Update(UpdateStep<'a>),
    Overlay(OverlayStep),
}

/// What became of the overlay.
pub(crate) enum OverlayStep {
    Shown,
    Hidden,
    /// The person put it here.
    Moved(Spot),
    Failed(Trouble),
}

/// How far an update is.
pub(crate) enum UpdateStep<'a> {
    /// `asked` when the person wants to know, not when joining an op made it due.
    Checking {
        asked: bool,
    },
    UpToDate,
    Found(Version),
    /// The person chose to update, or thought better of it.
    Chosen,
    Fetching(Version),
    /// The person did not want to interrupt the sharing when the download was there.
    Declined,
    /// The download of this version is not wanted any more, whether it was complete or not, because
    /// of what a look found or because the person agreed too late.
    GivenUp(Version),
    InPlace(Version),
    Failed(&'a UpdateError),
    /// The new program did not stay up. `gone` when its file was missing, not when it had ended.
    Stopped {
        gone: bool,
    },
    /// The new program was to be stopped and has not ended.
    Lingers,
    /// The old program is back after the new one did not start or stay up.
    PutBack(Result<(), IoCode>),
    /// This program was started by an update, and was in this op before.
    Arrived {
        op: Option<&'a OpCode>,
    },
    /// Whether the program from before is deleted.
    OldGone(bool),
}

/// Where events go: a file, or nowhere.
#[derive(Clone, Default)]
pub struct Log(Option<Arc<Place>>);

struct Place {
    path: PathBuf,
    attempts: Mutex<Attempts>,
}

/// The attempts to reach the game that end like the one before are counted, not written: there are
/// four a minute, and they would push everything else out of the log.
#[derive(Default)]
struct Attempts {
    /// The last line, if it is about an attempt.
    line: Option<String>,
    same: u32,
}

/// So many attempts get a line all the same, which shows about once an hour that the program runs.
const COUNTED: u32 = 240;

fn same_again(count: u32) -> String {
    format!("telemetry: the same {count} more times")
}

impl Log {
    /// A log in this file, or none when the program must not write there.
    pub fn at(path: PathBuf) -> Log {
        if let Some(reason) = data_file_refusal("the log", &path, None) {
            say!("{reason}");
            return Log::default();
        }
        let attempts = Mutex::default();
        Log(Some(Arc::new(Place { path, attempts })))
    }

    /// Adds a line. One that cannot be written is lost.
    pub(crate) fn note(&self, event: &Event) {
        let Some(place) = &self.0 else { return };
        // Names of folders are the only free text there is.
        let text = escape_control(&event.to_string()).into_owned();
        let mut attempts = place.lock();
        let mut lines = Vec::new();
        if matches!(event, Event::Lost { .. }) && attempts.line.as_ref() == Some(&text) {
            attempts.same += 1;
            if attempts.same < COUNTED {
                return;
            }
            lines.push(same_again(std::mem::take(&mut attempts.same)));
        } else {
            if attempts.same > 0 {
                lines.push(same_again(std::mem::take(&mut attempts.same)));
            }
            attempts.line = matches!(event, Event::Lost { .. }).then(|| text.clone());
            lines.push(text);
        }
        let time = chrono::Local::now().format("%Y-%m-%d %H:%M:%S");
        for line in lines {
            let _ = append(&place.path, &format!("{time} {line}\n"), LIMIT);
        }
    }

    /// Adds the line about a panic. Whoever panicked may hold the lock on the attempts, so this does
    /// without it.
    pub(crate) fn note_panic(&self, at: &Location) {
        let Some(place) = &self.0 else { return };
        let (file, line) = (at.file(), at.line());
        let event = Event::Panicked { file, line }.to_string();
        let time = chrono::Local::now().format("%Y-%m-%d %H:%M:%S");
        let line = format!("{time} {}\n", escape_control(&event));
        let _ = append(&place.path, &line, LIMIT);
    }

    /// The lines to copy, oldest first: the newest `count`, but always with what happened since the
    /// last start besides attempts to reach the game.
    pub(crate) fn last(&self, count: usize) -> Vec<String> {
        let Some(place) = &self.0 else {
            return Vec::new();
        };
        let attempts = place.lock();
        let text = fs::read(&place.path).unwrap_or_default();
        let text = String::from_utf8_lossy(&text);
        let mut lines = worth_copying(&text.lines().collect::<Vec<_>>(), count);
        if attempts.same > 0 {
            lines.push(format!("until now {}", same_again(attempts.same)));
        }
        lines
    }
}

impl Place {
    fn lock(&self) -> MutexGuard<'_, Attempts> {
        self.attempts.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Adds the line to the file. When that would make it larger than `limit`, only the newest half of
/// what is there stays. Another start of the program may write to the file too, so each line is
/// written, and the file cut, while this program alone has it.
fn append(path: &Path, line: &str, limit: usize) -> io::Result<()> {
    path.parent().map_or(Ok(()), fs::create_dir_all)?;
    let mut options = OpenOptions::new();
    let options = options.read(true).write(true).create(true).truncate(false);
    let mut file = options.open(path)?;
    // Released when the file is closed.
    lock(&file)?;
    let size = file.seek(SeekFrom::End(0))?;
    if size + line.len() as u64 > limit as u64 {
        let mut text = Vec::new();
        file.seek(SeekFrom::Start(0))?;
        file.read_to_end(&mut text)?;
        file.set_len(0)?;
        file.seek(SeekFrom::Start(0))?;
        file.write_all(newest(&text, limit / 2))?;
    }
    file.write_all(line.as_bytes())
}

/// Fails when another program keeps the file for too long, as one that hangs does.
fn lock(file: &File) -> io::Result<()> {
    for _ in 1..LOCK_TRIES {
        match file.try_lock() {
            Err(TryLockError::WouldBlock) => std::thread::sleep(LOCK_AGAIN),
            done => return done.map_err(io::Error::from),
        }
    }
    file.try_lock().map_err(io::Error::from)
}

/// The whole lines at the end of `text` that fit into `room` bytes.
fn newest(text: &[u8], room: usize) -> &[u8] {
    let Some(cut) = text.len().checked_sub(room).filter(|cut| *cut > 0) else {
        return text;
    };
    // From the byte before, so that a line that starts right at the cut stays.
    let end = text[cut - 1..].iter().position(|&byte| byte == b'\n');
    end.map_or(&[], |end| &text[cut + end..])
}

/// The newest `count` lines. When the last start is further back than that, up to half of them are
/// the lines since then that are not about attempts to reach the game.
fn worth_copying(lines: &[&str], count: usize) -> Vec<String> {
    let owned = |lines: &[&str]| lines.iter().map(|line| (*line).to_owned()).collect();
    let tail = lines.len().saturating_sub(count);
    let start = lines
        .iter()
        .rposition(|line| line.contains(" start: VerseTAK "));
    let Some(start) = start.filter(|start| *start < tail) else {
        return owned(&lines[tail..]);
    };
    let since = lines[start..].iter().copied();
    let mut first: Vec<&str> = since
        .filter(|line| !line.contains(" telemetry: "))
        .take(count / 2)
        .collect();
    let rest = lines.len() - (count - first.len());
    // What comes in both parts is copied once.
    let known = lines[start..rest.max(start)].to_vec();
    first.retain(|line| known.contains(line));
    let mut copied: Vec<String> = owned(&first);
    copied.push("(attempts to reach the game are left out here)".to_owned());
    copied.extend(owned(&lines[rest..]));
    copied
}

impl fmt::Display for Event<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Event::Started { version, link } => {
                write!(f, "start: VerseTAK {version}, ")?;
                match link {
                    None => f.write_str("without a link"),
                    Some(link) => write!(f, "by a link to {}", link_words(link)),
                }
            }
            Event::Delivered(delivery) => f.write_str(match delivery {
                Delivery::Done => {
                    "start: nothing more to do; a running VerseTAK has the request, if any"
                }
                Delivery::Nobody(_) => {
                    "start: no other VerseTAK runs, so this one stays in the tray"
                }
                Delivery::Silent => "start: the running VerseTAK does not answer",
                Delivery::Foreign => "start: the running VerseTAK is another Windows user's",
                Delivery::Denied => "start: Windows denies access to the running VerseTAK",
                Delivery::Blocked(_) => "start: the file with the pipe's name cannot be used",
            }),
            Event::Answered { op, leaving, join } if *leaving == Some(*op) => {
                let answer = if *join { "Yes" } else { "Cancel" };
                write!(f, "question: another page for op {}? {answer}", masked(op))
            }
            Event::Answered { op, leaving, join } => {
                write!(f, "question: join op {}", masked(op))?;
                if let Some(leaving) = leaving {
                    write!(f, " and leave {}", masked(leaving))?;
                }
                f.write_str(if *join { "? Join" } else { "? Cancel" })
            }
            Event::AskedAlready => {
                f.write_str("question: another one is open, so this link asks nothing")
            }
            Event::Asked(request) => {
                f.write_str("another start asks: ")?;
                match request {
                    Request::Again => f.write_str("nothing, it was started again without a link"),
                    Request::Link(link) => f.write_str(&link_words(link)),
                    Request::Agreed { join, .. } => {
                        write!(f, "join op {}, and the person agreed", masked(&join.op))
                    }
                }
            }
            Event::Chose(what) => write!(f, "menu: {what}"),
            Event::Folder { dir, taken } => {
                let taken = if *taken { "taken" } else { "not taken" };
                write!(f, "game folder picked: {}: {taken}", shown(dir))
            }
            Event::Offered { dir, choice } => {
                let answer = match choice {
                    FolderChoice::Use => "Use it",
                    FolderChoice::No => "No",
                    FolderChoice::NotNow => "Not now",
                };
                write!(f, "question: read {} instead? {answer}", shown(dir))
            }
            Event::Identity(news) => write!(f, "identity: {}", identity_words(news)),
            Event::IdentityRefused => f.write_str(
                "identity: its file would be in a game folder or in the current one, so nobody signs in",
            ),
            Event::SignInFailed(error) => write!(f, "hub: signing in failed: {}", hub_code(error)),
            Event::Op { op, answer } => {
                write!(f, "hub: op {} ", masked(op))?;
                match answer {
                    Ok(OpState::Open) => f.write_str("is open"),
                    Ok(OpState::Ended) => f.write_str("has ended"),
                    Ok(OpState::Missing) => f.write_str("does not exist"),
                    Err(error) => write!(f, "could not be asked for: {}", hub_code(error)),
                }
            }
            Event::Hub(HubState::Connected) => f.write_str("hub: takes the records"),
            Event::Hub(HubState::Retrying(error)) => {
                write!(f, "hub: a write failed: {}; retrying", hub_code(error))
            }
            Event::Hub(HubState::LeaveFailed(error)) => {
                write!(f, "hub: leaving failed: {}", hub_code(error))
            }
            Event::Left(end) => f.write_str(match end {
                End::Left => "hub: left the op, the records are gone",
                End::LeftUnconfirmed => {
                    "hub: the leave was not confirmed, the records may still be there"
                }
                End::OpEnded => "hub: the op has ended",
                End::NoSuchOp => "hub: there is no such op",
                End::SignedOut => "hub: the identity is gone, so nothing can be shared any more",
            }),
            Event::Installs { look, before } => {
                let chosen = &look.active();
                let name = |install: &Option<&Install>| install.map_or("none".to_owned(), channel);
                match before {
                    None => write!(f, "install: {} is the active one", name(chosen))?,
                    Some(before) if before.map(|i| &i.dir) == chosen.map(|i| &i.dir) => {
                        write!(f, "install: still {}", name(chosen))?;
                    }
                    Some(before) => {
                        write!(
                            f,
                            "install: switched from {} to {}",
                            name(before),
                            name(chosen)
                        )?;
                    }
                }
                f.write_str("; found ")?;
                if look.installs.is_empty() {
                    f.write_str("nothing")?;
                }
                let now = SystemTime::now();
                for (n, install) in look.installs.iter().enumerate() {
                    let gap = if n == 0 { "" } else { ", " };
                    let (dir, age) = (shown(&install.dir), log_age(install, now));
                    write!(f, "{gap}{dir} ({age}{})", origin(install))?;
                }
                if look.pinned {
                    f.write_str("; the folder is pinned")?;
                }
                if let Some(missing) = &look.missing {
                    write!(f, "; no game in the chosen {}", shown(missing))?;
                }
                if let Some(other) = &look.elsewhere {
                    write!(f, "; the game seems to run from {}", shown(other))?;
                }
                if look.searching {
                    f.write_str("; the drives are still being searched")?;
                }
                Ok(())
            }
            Event::FoldersHang => f.write_str("install: the game's folders do not answer"),
            Event::FirstFrame { install } => {
                let name = install.map_or("the game".to_owned(), channel);
                write!(f, "telemetry: receiving from {name}")
            }
            Event::Lost {
                install,
                passphrase,
                loss,
            } => {
                let name = install.map_or("no install".to_owned(), channel);
                let found = if *passphrase { "found" } else { "not found" };
                write!(
                    f,
                    "telemetry: {name}, passphrase {found}: {}",
                    loss_words(loss)
                )
            }
            Event::State(state) => write!(f, "sharing: {}", state_words(state)),
            Event::SettingsNotSaved => f.write_str("settings: the settings could not be saved"),
            Event::Panicked { file, line } => {
                write!(f, "error in the program: {}, line {line}", source(file))
            }
            Event::Broken(code) => write!(f, "sharing: cannot go on: {code}"),
            Event::Update(step) => write!(f, "update: {}", update_words(step)),
            Event::Overlay(step) => write!(f, "overlay: {}", overlay_words(step)),
            Event::Quit => f.write_str("quit"),
            Event::WindowsEnds => f.write_str("quit: Windows logs off or shuts down"),
        }
    }
}

/// The op's code as far as it may be read by others: whoever has the whole code can open the op.
fn masked(op: &OpCode) -> String {
    format!("{}-****-****", &op.as_str()[..4])
}

fn link_words(link: &Link) -> String {
    match link {
        Link::Join(join) => format!("join op {}", masked(&join.op)),
        Link::Leave => "leave the op".to_owned(),
        Link::Open => "open the board".to_owned(),
    }
}

fn update_words(step: &UpdateStep) -> String {
    match step {
        UpdateStep::Checking { asked: true } => "asking for the newest version".to_owned(),
        UpdateStep::Checking { asked: false } => {
            "asking for the newest version, as once a day".to_owned()
        }
        UpdateStep::UpToDate => "this is the newest version".to_owned(),
        UpdateStep::Found(version) => format!("{version} is out"),
        UpdateStep::Chosen => "chosen".to_owned(),
        UpdateStep::Fetching(version) => format!("fetching {version}"),
        UpdateStep::Declined => "not wanted now, the download is deleted".to_owned(),
        UpdateStep::GivenUp(version) => {
            format!("the download of {version} is stopped and deleted")
        }
        UpdateStep::InPlace(version) => format!("{version} is checked and in place"),
        UpdateStep::Failed(error) => format!("failed: {error}"),
        UpdateStep::Stopped { gone: true } => {
            "the new program's file is gone right after it started".to_owned()
        }
        UpdateStep::Stopped { gone: false } => {
            "the new program ended right after it started".to_owned()
        }
        UpdateStep::Lingers => "the new program could not be stopped".to_owned(),
        UpdateStep::PutBack(Ok(())) => "the old program is back in place".to_owned(),
        UpdateStep::PutBack(Err(code)) => {
            format!("the old program could not be put back: {code}")
        }
        UpdateStep::Arrived { op: None } => "started by the update".to_owned(),
        UpdateStep::Arrived { op: Some(op) } => {
            format!("started by the update, was in op {}", masked(op))
        }
        UpdateStep::OldGone(true) => "the old program is deleted".to_owned(),
        UpdateStep::OldGone(false) => "the old program could not be deleted".to_owned(),
    }
}

fn overlay_words(step: &OverlayStep) -> String {
    let why = match step {
        OverlayStep::Shown => return "shown".to_owned(),
        OverlayStep::Hidden => return "hidden".to_owned(),
        OverlayStep::Moved(Spot { x, y }) => return format!("moved to {x}, {y}"),
        OverlayStep::Failed(why) => why,
    };
    let why = match why {
        Trouble::NoRuntime => "this PC has no WebView2".to_owned(),
        Trouble::Folder => "its folder would be in a game folder or in the current one".to_owned(),
        Trouble::Window(code) => format!("no window: {code}"),
        Trouble::WebView(None) => "no WebView".to_owned(),
        Trouble::WebView(Some(code)) => format!("no WebView, Windows error {code:#010x}"),
        Trouble::Silent => "the WebView did not answer in time".to_owned(),
        Trouble::Ended => "the WebView's program ended".to_owned(),
    };
    format!("could not be shown: {why}")
}

fn identity_words(news: &IdentityNews) -> String {
    match news {
        IdentityNews::Found { uid } => format!("found in its file, uid {}", plain(uid)),
        IdentityNews::Missing => "there is no file".to_owned(),
        IdentityNews::Unreadable(code) => {
            format!("the file could not be read, but it is there: {code}")
        }
        IdentityNews::Broken => "the file holds no identity".to_owned(),
        IdentityNews::Refused { gone: true, error } => {
            format!("the hub says the stored one is gone: {}", hub_code(error))
        }
        IdentityNews::Refused { gone: false, error } => {
            format!("the hub refused the stored one: {}", hub_code(error))
        }
        IdentityNews::SignedUp { uid } => format!("signed up anew, uid {}", plain(uid)),
        IdentityNews::FoundCopy { uid } => format!("found in its copy, uid {}", plain(uid)),
        IdentityNews::Replaced => "it takes the place of one that was stored before".to_owned(),
        IdentityNews::Saved => "saved".to_owned(),
        IdentityNews::OnlyCopied(code) => format!("saved in its copy only: {code}"),
        IdentityNews::NotCopied(code) => format!("its copy could not be written: {code}"),
        IdentityNews::NotSaved(code) => format!("could not be saved: {code}"),
    }
}

/// An id as the hub makes them, and nothing that only pretends to be one.
pub(crate) fn plain(uid: &str) -> &str {
    let is_id = uid.len() <= 36 && uid.bytes().all(|b| b.is_ascii_alphanumeric());
    if is_id { uid } else { "(unusual)" }
}

/// The hub's error without any text that is not one of the program's own.
fn hub_code(error: &HubError) -> String {
    match error {
        HubError::Offline(reason) => match reason.as_str() {
            "could not connect" => "no connection".to_owned(),
            _ => "no connection, the request failed".to_owned(),
        },
        HubError::TimedOut => "no answer in time".to_owned(),
        HubError::Refused => "refused (HTTP 401)".to_owned(),
        HubError::NoIdentity(reason) if is_status(reason) => reason.clone(),
        HubError::NoIdentity(_) => "unreadable answer".to_owned(),
        HubError::SignedOut => "the stored identity is gone".to_owned(),
        HubError::IdentityUnreadable => {
            "the identity file cannot be read, so nobody signs in".to_owned()
        }
        HubError::BadConfig(_) => "this build has no hub configured".to_owned(),
        HubError::Server(status) => format!("HTTP {status}"),
        HubError::Unreadable => "unreadable answer".to_owned(),
    }
}

/// Whether the text is `HTTP 400` or `HTTP 400, SOME_CODE`.
fn is_status(text: &str) -> bool {
    let Some(rest) = text.strip_prefix("HTTP ") else {
        return false;
    };
    let (status, code) = rest.split_once(", ").unwrap_or((rest, "NONE"));
    let digits = status.len() == 3 && status.bytes().all(|b| b.is_ascii_digit());
    let is_code = code.len() <= 48 && code.bytes().all(|b| b.is_ascii_uppercase() || b == b'_');
    digits && is_code
}

fn loss_words(loss: &Loss) -> String {
    match loss {
        Loss::Looking => "the folders have not answered yet".to_owned(),
        Loss::Chosen => "the person chose another folder".to_owned(),
        Loss::NoGame => "there is no game folder".to_owned(),
        Loss::NoPassphrase => "nothing to connect with".to_owned(),
        Loss::Connect(ConnectError::NotRunning) => "nothing answers on the port".to_owned(),
        Loss::Connect(ConnectError::TelemetryOff) => "the game says telemetry is off".to_owned(),
        Loss::Connect(ConnectError::BadPassphrase) => "the game refused the passphrase".to_owned(),
        Loss::Connect(ConnectError::Other(text)) => format!("failed: {}", connect_code(text)),
        Loss::Ended => "the stream ended without a frame".to_owned(),
        Loss::Idle => "connected, but nothing comes any more".to_owned(),
        Loss::Dropped => "the connection dropped".to_owned(),
    }
}

/// What kind of failure the text tells: its start, which is the client's own, and the number that
/// Windows gave. What follows the start can come from the server.
fn connect_code(text: &str) -> String {
    let kind = text.split(':').next().unwrap_or_default();
    let known = ["transport error", "no telemetry received"].contains(&kind)
        || (text.contains(": ") && GRPC_CODES.contains(&kind));
    let kind = if known { kind } else { "other" };
    let number: String = text
        .split_once("os error ")
        .map(|(_, rest)| rest.chars().take_while(char::is_ascii_digit).take(5))
        .into_iter()
        .flatten()
        .collect();
    if number.is_empty() {
        kind.to_owned()
    } else {
        format!("{kind}, Windows error {number}")
    }
}

/// The names of the gRPC codes that have no case of their own.
const GRPC_CODES: [&str; 14] = [
    "Cancelled",
    "Unknown",
    "InvalidArgument",
    "DeadlineExceeded",
    "NotFound",
    "AlreadyExists",
    "PermissionDenied",
    "ResourceExhausted",
    "FailedPrecondition",
    "Aborted",
    "OutOfRange",
    "Unimplemented",
    "Internal",
    "DataLoss",
];

fn game_words(game: GameLink) -> &'static str {
    match game {
        GameLink::Live => "live",
        GameLink::Waiting => "waiting, nothing answers",
        GameLink::NoPassphrase => "Game Telemetry is off, or the game was not restarted since",
        GameLink::Refused => "the game refused the passphrase",
        GameLink::NoGame => "no game folder found",
    }
}

fn state_words(state: &ShareState) -> String {
    match state {
        ShareState::Starting => "joining".to_owned(),
        ShareState::Sharing { game, channel, hub } => {
            let channel = channel.as_deref().unwrap_or("none");
            let hub = match hub {
                HubLink::Taking => "connected",
                HubLink::Refusing => "refuses",
                HubLink::Silent => "not connected",
            };
            let game = game_words(*game);
            format!("hub {hub}; install {channel}; telemetry: {game}")
        }
        ShareState::Ended(reason) => match reason {
            EndReason::Left => "ended: left",
            EndReason::LeftUnconfirmed => "ended: left, not confirmed",
            EndReason::OpEnded => "ended: the op has ended",
            EndReason::NoSuchOp => "ended: no such op",
            // The sentence can quote an error's own text; its code has a line of its own.
            EndReason::Failed(_) => "ended: failed",
        }
        .to_owned(),
    }
}

fn channel(install: &Install) -> String {
    install.channel().unwrap_or_else(|| shown(&install.dir))
}

/// A file of the source without this PC's folders, which are in it when the build did not take them
/// out: from the library's own folder on, or only its name.
fn source(file: &str) -> &str {
    if !Path::new(file).is_absolute() {
        return file;
    }
    let is_gap = |c| c == '\\' || c == '/';
    let library = file
        .split_once(r"\registry\src\")
        .and_then(|(_, rest)| rest.split_once(is_gap))
        .map(|(_, rest)| rest);
    library.unwrap_or_else(|| file.rsplit(is_gap).next().unwrap_or_default())
}

/// The folder without the name of the person whose profile it may be in.
fn shown(path: &Path) -> String {
    let home = std::env::var_os("USERPROFILE").filter(|home| !home.is_empty());
    let below = home.and_then(|home| path.strip_prefix(home).ok());
    below.map_or_else(
        || path.display().to_string(),
        |below| format!(r"%USERPROFILE%\{}", below.display()),
    )
}

/// Says so when nobody named the folder that the install is in.
fn origin(install: &Install) -> &'static str {
    if install.searched {
        ", found by searching"
    } else {
        ""
    }
}

fn log_age(install: &Install, now: SystemTime) -> String {
    let Some(at) = install.log_at else {
        return "no Game.log".to_owned();
    };
    if from_the_future(at, now) {
        return "Game.log dated in the future".to_owned();
    }
    let age = now.duration_since(at).unwrap_or_default().as_secs();
    let (number, unit) = match age {
        0..120 => (age, "s"),
        120..7200 => (age / 60, "min"),
        7200..172_800 => (age / 3600, "h"),
        _ => (age / 86_400, "days"),
    };
    format!("Game.log {number} {unit} old")
}

/// What the diagnostics say above the log.
pub(crate) struct Diagnosis<'a> {
    pub version: &'a str,
    pub windows: &'a str,
    /// The present, as people write it, and for the ages.
    pub time: &'a str,
    pub now: SystemTime,
    /// The player's id and whether it is new in this session.
    pub identity: Option<(&'a str, bool)>,
    /// `None` when the folders did not answer.
    pub look: Option<&'a Look>,
    /// The channel folder that the session reads.
    pub reads: Option<&'a Path>,
    /// `None` when nothing is shared.
    pub state: Option<&'a ShareState>,
}

impl Diagnosis<'_> {
    /// The text for the clipboard: the header and then these lines of the log.
    pub(crate) fn text(&self, log: &[String]) -> String {
        let mut lines = vec![
            format!("VerseTAK {} diagnostics, {}", self.version, self.time),
            format!("Windows: {}", self.windows),
            match self.identity {
                None => "Identity: none".to_owned(),
                Some((uid, new)) => {
                    let new = if new { "new in this session" } else { "stored" };
                    format!("Identity: {} ({new})", plain(uid))
                }
            },
        ];
        match self.look {
            None => lines.push("Game folders: they do not answer".to_owned()),
            Some(look) => {
                if look.pinned {
                    lines.push(format!(
                        "The game folder is pinned by {}.",
                        crate::config::GAME_DIR_ENV
                    ));
                } else {
                    lines.push("Folders searched for installs:".to_owned());
                    lines.extend(look.roots.iter().map(|root| format!("  {}", shown(root))));
                }
                if let Some(missing) = &look.missing {
                    let missing = shown(missing);
                    lines.push(format!("The game is not in the chosen folder: {missing}"));
                }
                if let Some(other) = &look.elsewhere {
                    let other = shown(other);
                    lines.push(format!(
                        "The game seems to run from {other}, which is not read"
                    ));
                }
                if look.searching {
                    lines.push("The drives are still being searched.".to_owned());
                }
                lines.push("Installs:".to_owned());
                if look.installs.is_empty() {
                    lines.push("  none".to_owned());
                }
                for install in &look.installs {
                    let active = look.active() == Some(install);
                    let mark = match self.reads {
                        Some(dir) if dir == install.dir => " <- read by this session",
                        Some(_) if active => " <- would be read now, if it were not connected",
                        None if active => " <- active",
                        _ => "",
                    };
                    let (dir, age) = (shown(&install.dir), log_age(install, self.now));
                    lines.push(format!("  {dir}: {age}{}{mark}", origin(install)));
                }
            }
        }
        let game = match self.state {
            Some(ShareState::Sharing { game, .. }) => game_words(*game),
            Some(ShareState::Starting) => "not asked yet, still joining",
            _ => "not asked, because nothing is shared",
        };
        lines.push(format!("Game: {game}"));
        let state = self.state.map_or("not sharing".to_owned(), state_words);
        lines.push(format!("Sharing: {state}"));
        lines.push(format!("The last {} lines of the log:", log.len()));
        let header = lines.iter().map(|line| escape_control(line).into_owned());
        let all: Vec<String> = header.chain(log.iter().cloned()).collect();
        all.join("\r\n") + "\r\n"
    }
}

/// The version of Windows, such as `10.0.26100.4000 (24H2)`.
pub(crate) fn windows_version() -> String {
    const KEY: &str = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion";
    let Ok(key) = windows_registry::LOCAL_MACHINE.open(KEY) else {
        return "unknown".to_owned();
    };
    let number = |name| key.get_u32(name).unwrap_or(0);
    let text = |name| key.get_string(name).unwrap_or_else(|_| "?".to_owned());
    format!(
        "{}.{}.{}.{} ({})",
        number("CurrentMajorVersionNumber"),
        number("CurrentMinorVersionNumber"),
        text("CurrentBuildNumber"),
        number("UBR"),
        text("DisplayVersion")
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tray::link::Join;

    /// Invented for these tests.
    const PASSPHRASE: &str = "invented-canary-words";
    const TOKEN: &str = "eyJcanary.AMf-canary_token-0123456789";

    fn op() -> OpCode {
        OpCode::parse("K7QM2XPA9RTD").expect("a code")
    }

    fn log_in(dir: &tempfile::TempDir) -> (Log, PathBuf) {
        let path = dir.path().join("VerseTAK").join("versetak.log");
        (Log::at(path.clone()), path)
    }

    fn install(dir: &str, age: Option<u64>, now: SystemTime) -> Install {
        Install {
            dir: PathBuf::from(dir),
            log_at: age.map(|age| now - Duration::from_secs(age)),
            searched: false,
        }
    }

    /// Every event that takes a text from elsewhere gets one with secrets in it. A folder's name is
    /// the one text that is written as it is.
    #[test]
    fn no_event_lets_a_secret_in() {
        let dir = tempfile::tempdir().expect("temp dir");
        let (log, path) = log_in(&dir);
        let secret = || format!("{PASSPHRASE} https://hub.test/?auth={TOKEN}&key=web-key");
        let hub_errors = [
            HubError::Offline(secret()),
            HubError::NoIdentity(secret()),
            HubError::NoIdentity(format!("HTTP 400, {}", secret())),
            HubError::NoIdentity(format!("HTTP {}", secret())),
            HubError::BadConfig(secret()),
        ];
        for error in &hub_errors {
            let news = [
                IdentityNews::Refused {
                    gone: true,
                    error: error.clone(),
                },
                IdentityNews::Refused {
                    gone: false,
                    error: error.clone(),
                },
            ];
            log.note(&Event::Identity(&news[0]));
            log.note(&Event::Identity(&news[1]));
            log.note(&Event::SignInFailed(error));
            let (op, answer) = (&op(), &Err(error.clone()));
            log.note(&Event::Op { op, answer });
            log.note(&Event::Hub(&HubState::Retrying(error.clone())));
            log.note(&Event::Hub(&HubState::LeaveFailed(error.clone())));
        }
        for uid in [secret(), TOKEN.to_owned()] {
            log.note(&Event::Identity(&IdentityNews::Found { uid: uid.clone() }));
            log.note(&Event::Identity(&IdentityNews::FoundCopy {
                uid: uid.clone(),
            }));
            log.note(&Event::Identity(&IdentityNews::SignedUp { uid }));
        }
        let io = io::Error::new(io::ErrorKind::PermissionDenied, secret());
        let code = IoCode::from(&io);
        log.note(&Event::Identity(&IdentityNews::NotSaved(code)));
        log.note(&Event::Identity(&IdentityNews::Unreadable(code)));
        log.note(&Event::Identity(&IdentityNews::NotCopied(code)));
        log.note(&Event::Broken(code));
        for text in [
            secret(),
            format!("Internal: {}", secret()),
            format!("{PASSPHRASE}: x"),
        ] {
            log.note(&Event::Lost {
                install: None,
                passphrase: true,
                loss: &Loss::Connect(ConnectError::Other(text)),
            });
        }
        let ended = ShareState::Ended(EndReason::Failed(secret()));
        log.note(&Event::State(&ended));
        log.note(&Event::Delivered(&Delivery::Blocked(secret())));
        let join = Join {
            op: op(),
            nonce: Some("canary-nonce".to_owned()),
        };
        let link = Link::Join(join.clone());
        log.note(&Event::Started {
            version: "0.2.1",
            link: Some(&link),
        });
        log.note(&Event::Answered {
            op: &op(),
            leaving: OpCode::parse("AAAABBBBCCCC").as_ref(),
            join: true,
        });
        log.note(&Event::Answered {
            op: &op(),
            leaving: Some(&op()),
            join: false,
        });
        log.note(&Event::Asked(&Request::Link(link.clone())));
        log.note(&Event::Asked(&Request::Agreed {
            leaving: None,
            join,
        }));

        let now = SystemTime::now();
        let look = Look {
            installs: vec![install(r"D:\SC\LIVE", Some(5), now)],
            ..Look::default()
        };
        log.note(&Event::Installs {
            look: &look,
            before: Some(None),
        });
        let install = look.installs.first();
        log.note(&Event::FirstFrame { install });
        log.note(&Event::Folder {
            dir: Path::new(r"D:\SC"),
            taken: true,
        });

        log.note(&Event::Offered {
            dir: Path::new(r"D:\SC\PTU"),
            choice: FolderChoice::No,
        });
        log.note(&Event::Update(UpdateStep::Arrived { op: Some(&op()) }));

        let text = fs::read_to_string(&path).expect("the log");
        assert_eq!(text.lines().count(), 5 * 6 + 6 + 4 + 3 + 6 + 6);
        assert!(text.contains("started by the update, was in op K7QM-****-****"));
        for part in ["canary", "web-key", "auth=", "://", "2XPA", "9RTD"] {
            assert!(!text.contains(part), "{part} in {text}");
        }
        assert!(text.contains("another start asks: join op K7QM-****-****"));
        assert!(text.contains("question: join op K7QM-****-**** and leave AAAA-****-****? Join"));
        assert!(text.contains("question: another page for op K7QM-****-****? Cancel"));
        assert!(text.contains("telemetry: no install, passphrase found: failed: Internal"));
        assert!(text.contains("could not be saved: PermissionDenied"));
        let state = Diagnosis {
            state: Some(&ended),
            identity: Some((TOKEN, false)),
            ..diagnosis(SystemTime::now())
        };
        assert!(!state.text(&log.last(COPIED_LINES)).contains("canary"));
    }

    #[test]
    fn what_became_of_the_overlay_has_a_line() {
        let line = |step| Event::Overlay(step).to_string();
        assert_eq!(line(OverlayStep::Shown), "overlay: shown");
        assert_eq!(line(OverlayStep::Hidden), "overlay: hidden");
        let moved = OverlayStep::Moved(Spot { x: -1200, y: 360 });
        assert_eq!(line(moved), "overlay: moved to -1200, 360");
        let code = IoCode::from(&io::Error::from_raw_os_error(5));
        for (why, words) in [
            (Trouble::NoRuntime, "this PC has no WebView2"),
            (
                Trouble::Folder,
                "its folder would be in a game folder or in the current one",
            ),
            (
                Trouble::Window(code),
                "no window: PermissionDenied, Windows error 5",
            ),
            (Trouble::WebView(None), "no WebView"),
            (
                Trouble::WebView(Some(0x8007_0005_u32 as i32)),
                "no WebView, Windows error 0x80070005",
            ),
            (Trouble::Silent, "the WebView did not answer in time"),
            (Trouble::Ended, "the WebView's program ended"),
        ] {
            let expected = format!("overlay: could not be shown: {words}");
            assert_eq!(line(OverlayStep::Failed(why)), expected);
        }
    }

    #[test]
    fn codes_that_help_are_kept() {
        let gone = IdentityNews::Refused {
            gone: true,
            error: HubError::NoIdentity("HTTP 400, USER_NOT_FOUND".into()),
        };
        assert_eq!(
            Event::Identity(&gone).to_string(),
            "identity: the hub says the stored one is gone: HTTP 400, USER_NOT_FOUND"
        );
        assert_eq!(
            Event::Identity(&IdentityNews::Missing).to_string(),
            "identity: there is no file"
        );
        assert_eq!(hub_code(&HubError::Server(503)), "HTTP 503");
        assert_eq!(
            connect_code("transport error: tcp connect error: x (os error 10013)"),
            "transport error, Windows error 10013"
        );
        assert_eq!(
            connect_code("no telemetry received"),
            "no telemetry received"
        );
    }

    #[test]
    fn the_answers_about_another_folder_are_told_apart() {
        for (choice, answer) in [
            (FolderChoice::Use, "Use it"),
            (FolderChoice::No, "No"),
            (FolderChoice::NotNow, "Not now"),
        ] {
            let dir = Path::new(r"D:\SC\PTU");
            assert_eq!(
                Event::Offered { dir, choice }.to_string(),
                format!(r"question: read D:\SC\PTU instead? {answer}")
            );
        }
    }

    #[test]
    fn a_line_has_the_time_and_stays_one_line() {
        let dir = tempfile::tempdir().expect("temp dir");
        let (log, path) = log_in(&dir);
        log.note(&Event::Folder {
            dir: Path::new("D:\\a\nb"),
            taken: false,
        });
        let text = fs::read_to_string(path).expect("the log");
        let (time, rest) = text.split_at("2026-12-23 01:02:03".len());
        chrono::NaiveDateTime::parse_from_str(time, "%Y-%m-%d %H:%M:%S").expect("a time");
        assert_eq!(rest, " game folder picked: D:\\a\\nb: not taken\n");
    }

    #[test]
    fn an_install_decision_names_every_candidate() {
        let now = SystemTime::now();
        let look = Look {
            roots: vec![PathBuf::from(r"D:\SC")],
            installs: vec![
                install(r"D:\SC\LIVE", Some(7300), now),
                install(r"D:\SC\HOTFIX", Some(600), now),
                install(r"D:\SC\PTU", None, now),
            ],
            ..Look::default()
        }
        .decide(now);
        let line = |before| {
            Event::Installs {
                look: &look,
                before,
            }
            .to_string()
        };
        let found = r"found D:\SC\LIVE (Game.log 2 h old), D:\SC\HOTFIX (Game.log 10 min old), D:\SC\PTU (no Game.log)";
        assert_eq!(
            line(None),
            format!("install: HOTFIX is the active one; {found}")
        );
        assert_eq!(
            line(Some(look.installs.first())),
            format!("install: switched from LIVE to HOTFIX; {found}")
        );
        assert_eq!(
            line(Some(look.active())),
            format!("install: still HOTFIX; {found}")
        );
    }

    #[test]
    fn the_file_stays_below_the_limit_and_keeps_the_newest_half() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("small.log");
        for n in 0..1000 {
            append(&path, &format!("line {n:04}\n"), 1000).expect("append");
            assert!(fs::metadata(&path).expect("file").len() <= 1000);
        }
        let text = fs::read_to_string(&path).expect("the log");
        let lines: Vec<&str> = text.lines().collect();
        assert!(lines.len() >= 50 && lines.last() == Some(&"line 0999"));
        assert!(lines.iter().all(|line| line.len() == 9), "whole lines only");
        assert_eq!(fs::read_dir(dir.path()).expect("folder").count(), 1);

        assert_eq!(newest(b"aa\nbb\ncc\n", 6), b"bb\ncc\n");
        assert_eq!(newest(b"aa\nbb\ncc\n", 5), b"cc\n");
        assert_eq!(newest(b"aa\n", 6), b"aa\n");
        assert_eq!(newest(b"one long line\n", 5), b"");
        assert_eq!(LIMIT, 524_288);
    }

    #[test]
    fn a_log_that_cannot_be_written_is_no_trouble() {
        let dir = tempfile::tempdir().expect("temp dir");
        fs::write(dir.path().join("Data.p4k"), "").expect("file");
        let (log, path) = log_in(&dir);
        log.note(&Event::Quit);
        assert!(!path.exists() && !path.parent().expect("folder").exists());
        assert!(log.last(5).is_empty());

        fs::remove_file(dir.path().join("Data.p4k")).expect("remove");
        fs::create_dir_all(&path).expect("a folder in its place");
        let log = Log::at(path);
        log.note(&Event::Quit);
        assert!(log.last(5).is_empty());
        Log::default().note(&Event::Quit);
    }

    #[test]
    fn the_newest_lines_are_copied() {
        assert_eq!(worth_copying(&["1", "2", "3"], 2), ["2", "3"]);
        assert_eq!(worth_copying(&["1", "2", "3"], 9).len(), 3);
        assert!(worth_copying(&[], 2).is_empty());
    }

    #[test]
    fn how_the_program_started_is_copied_whatever_came_after() {
        let first = [
            "t start: VerseTAK 0.2.0, without a link",
            "t identity: an older run",
            "t start: VerseTAK 0.2.1, without a link",
            "t install: LIVE is the active one",
            "t identity: found in its file",
            "t sharing: joining",
        ];
        let attempts: Vec<String> = (0..500).map(|n| format!("t telemetry: {n}")).collect();
        let lines: Vec<&str> = first
            .into_iter()
            .chain(attempts.iter().map(String::as_str))
            .collect();
        let copied = worth_copying(&lines, COPIED_LINES);
        assert_eq!(copied[..4], first[2..]);
        assert_eq!(copied.len(), COPIED_LINES + 1);
        assert_eq!(copied.last().map(String::as_str), Some("t telemetry: 499"));
        let all: std::collections::BTreeSet<&String> = copied.iter().collect();
        assert_eq!(all.len(), copied.len(), "nothing twice");
    }

    #[test]
    fn attempts_that_end_alike_are_counted() {
        let dir = tempfile::tempdir().expect("temp dir");
        let (log, path) = log_in(&dir);
        let attempt = |loss| {
            log.note(&Event::Lost {
                install: None,
                passphrase: false,
                loss: &loss,
            });
        };
        for _ in 0..213 {
            attempt(Loss::NoGame);
        }
        let text = || fs::read_to_string(&path).expect("the log");
        assert_eq!(text().lines().count(), 1);
        let copied = log.last(9);
        assert_eq!(copied[1], "until now telemetry: the same 212 more times");
        attempt(Loss::NoPassphrase);
        let lines: Vec<String> = text().lines().map(|line| line[20..].to_owned()).collect();
        assert_eq!(lines[1], "telemetry: the same 212 more times");
        assert_eq!(lines.len(), 3);
        for _ in 0..2 * COUNTED {
            attempt(Loss::NoPassphrase);
        }
        assert_eq!(text().lines().count(), 5, "a sign of life now and then");
    }

    #[test]
    fn two_programs_that_cut_the_log_at_once_lose_nothing_new() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("shared.log");
        let write = |name: char| {
            let path = path.clone();
            move || {
                for n in 0..300 {
                    append(&path, &format!("{name}{n:04}\n"), 2000).expect("append");
                }
            }
        };
        let writers = [write('a'), write('b')].map(std::thread::spawn);
        for writer in writers {
            writer.join().expect("written");
        }
        let text = fs::read_to_string(&path).expect("the log");
        assert!((1000..=2000).contains(&text.len()), "{}", text.len());
        for name in ['a', 'b'] {
            let kept: Vec<&str> = text.lines().filter(|line| line.starts_with(name)).collect();
            assert!(kept.iter().all(|line| line.len() == 5), "whole lines");
            let numbers: Vec<u32> = kept.iter().filter_map(|l| l[1..].parse().ok()).collect();
            assert!(
                numbers.windows(2).all(|two| two[1] == two[0] + 1),
                "{numbers:?}"
            );
        }
    }

    #[test]
    fn a_held_lock_drops_the_line_after_a_second() {
        let dir = tempfile::tempdir().expect("temp dir");
        let (log, path) = log_in(&dir);
        log.note(&Event::Quit);
        // As another VerseTAK that hangs in the middle of a line.
        let held = OpenOptions::new().write(true).open(&path).expect("the log");
        held.lock().expect("the lock");
        let (done, waiting) = std::sync::mpsc::channel();
        let writer = log.clone();
        std::thread::spawn(move || {
            let started = std::time::Instant::now();
            writer.note(&Event::WindowsEnds);
            let _ = done.send(started.elapsed());
        });
        let waited = waiting.recv_timeout(Duration::from_secs(10));
        let waited = waited.expect("it gives up");
        assert!(waited >= Duration::from_millis(900), "{waited:?}");
        drop(held);

        log.note(&Event::SettingsNotSaved);
        let text = fs::read_to_string(&path).expect("the log");
        let lines: Vec<&str> = text.lines().map(|line| &line[20..]).collect();
        let saved = "settings: the settings could not be saved";
        assert_eq!(lines, ["quit", saved], "only that line is lost");
    }

    fn diagnosis(now: SystemTime) -> Diagnosis<'static> {
        Diagnosis {
            version: "0.2.1",
            windows: "10.0.1.2 (99H9)",
            time: "2026-12-23 01:02:03 +01:00",
            now,
            identity: None,
            look: None,
            reads: None,
            state: None,
        }
    }

    #[test]
    fn the_header_says_how_everything_is() {
        let now = SystemTime::now();
        let look = Look {
            roots: vec![PathBuf::from(r"D:\SC")],
            installs: vec![
                install(r"D:\SC\LIVE", Some(200_000), now),
                install(r"D:\SC\HOTFIX", Some(3), now),
            ],
            ..Look::default()
        }
        .decide(now);
        let state = ShareState::Sharing {
            game: GameLink::Refused,
            channel: Some("HOTFIX".to_owned()),
            hub: HubLink::Taking,
        };
        let full = Diagnosis {
            identity: Some(("uid1", true)),
            look: Some(&look),
            state: Some(&state),
            ..diagnosis(now)
        };
        let expected = [
            "VerseTAK 0.2.1 diagnostics, 2026-12-23 01:02:03 +01:00",
            "Windows: 10.0.1.2 (99H9)",
            "Identity: uid1 (new in this session)",
            "Folders searched for installs:",
            r"  D:\SC",
            "Installs:",
            r"  D:\SC\LIVE: Game.log 2 days old",
            r"  D:\SC\HOTFIX: Game.log 3 s old <- active",
            "Game: the game refused the passphrase",
            "Sharing: hub connected; install HOTFIX; telemetry: the game refused the passphrase",
            "The last 2 lines of the log:",
            "one",
            "two",
            "",
        ];
        let log = ["one".to_owned(), "two".to_owned()];
        assert_eq!(full.text(&log), expected.join("\r\n"));

        // Connected, a session stays with its install.
        let connected = Diagnosis {
            reads: Some(Path::new(r"D:\SC\LIVE")),
            look: Some(&look),
            ..diagnosis(now)
        }
        .text(&[]);
        assert!(connected.contains("LIVE: Game.log 2 days old <- read by this session"));
        assert!(connected.contains("HOTFIX: Game.log 3 s old <- would be read now"));

        let pinned = Look {
            pinned: true,
            ..Look::default()
        };
        let pinned = Diagnosis {
            look: Some(&pinned),
            state: Some(&ShareState::Starting),
            ..diagnosis(now)
        }
        .text(&[]);
        assert!(pinned.contains("The game folder is pinned by VERSETAK_GAME_DIR."));
        assert!(pinned.contains("Game: not asked yet, still joining"));

        let empty = diagnosis(now).text(&[]);
        for line in [
            "Identity: none",
            "Game folders: they do not answer",
            "Sharing: not sharing",
            "The last 0 lines of the log:",
        ] {
            assert!(empty.contains(line), "{line}: {empty}");
        }
        let nothing = Look::default();
        let nowhere = Diagnosis {
            look: Some(&nothing),
            ..diagnosis(now)
        };
        assert!(nowhere.text(&[]).contains("Installs:\r\n  none\r\n"));
    }

    #[test]
    fn a_panic_is_one_line_with_the_place_in_the_source_and_no_folder_of_this_pc() {
        for (file, named) in [
            (r"crates\versetak\src\run.rs", r"crates\versetak\src\run.rs"),
            (
                "/rustc/abc/library/core/src/option.rs",
                "/rustc/abc/library/core/src/option.rs",
            ),
            (
                r"cargo\registry\src\x\tokio-1\src\a.rs",
                r"cargo\registry\src\x\tokio-1\src\a.rs",
            ),
            (
                r"C:\Users\somebody\.cargo\registry\src\index-1\tokio-1.0.0\src\a.rs",
                r"tokio-1.0.0\src\a.rs",
            ),
            (r"C:\Users\somebody\code\src\main.rs", "main.rs"),
        ] {
            assert_eq!(source(file), named);
        }
        let dir = tempfile::tempdir().expect("temp dir");
        let (log, path) = log_in(&dir);
        // Also while the lock of an ordinary line is held.
        let held = log.0.as_ref().expect("a log").lock();
        let here = Location::caller();
        log.note_panic(here);
        drop(held);
        let text = fs::read_to_string(path).expect("the log");
        let line = format!(
            "error in the program: {}, line {}\n",
            source(here.file()),
            here.line()
        );
        assert_eq!(&text[20..], line);
    }

    #[test]
    fn the_person_s_name_is_not_in_a_folder_s_name() {
        let home = std::env::var("USERPROFILE").expect("a profile");
        let folder = Path::new(&home).join("SC").join("LIVE");
        assert_eq!(shown(&folder), r"%USERPROFILE%\SC\LIVE");
    }

    #[test]
    fn windows_has_a_version() {
        assert!(
            windows_version().starts_with("10.0."),
            "{}",
            windows_version()
        );
    }
}
