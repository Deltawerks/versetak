//! `versetak.exe`: a sensor that sits in the tray. A start without a link becomes the tray
//! program, a `versetak://` link asks to join an op, and nothing is shared before the person said
//! yes to that.
//!
//! [`program`] is all of it but the window, so tests can drive it.

use std::ffi::OsString;
use std::io;
use std::path::Path;
use std::process::{Child, ExitCode};
use std::time::{Duration, Instant};

use tokio::runtime::Runtime;
use vt_hub::OpCode;

mod boxes;
pub mod link;
pub mod overlay;
mod overlay_window;
mod picker;
pub mod pipe;
pub mod program;
mod registration;
pub mod settings;
mod switches;
mod window;
pub mod words;

use link::{Link, strict_code};
use pipe::{Delivery, Door, Request, deliver};
use program::{Command, Place, Started};

use crate::console;
use crate::log::{Event, Log, UpdateStep};
use crate::run::AGENT_VERSION;
use crate::update;

/// How often to look again when another start of the program gets in between.
const TRIES: u32 = 40;
const PIPE_FILE: &str = "tray-pipe.txt";
/// Held by the start that asks whether to join.
const QUESTION_FILE: &str = "tray-question.txt";
const TRY_AGAIN: Duration = Duration::from_millis(50);

/// How long the version before may take to leave its op and end.
const TAKEOVER_LIMIT: Duration = Duration::from_secs(25);
/// How long a new program may take to end when it is stopped, and how often to look.
const STOP_LIMIT: Duration = Duration::from_secs(3);
const STOP_LOOK: Duration = Duration::from_millis(100);
/// The argument of a start by an update. The op's code may follow.
const UPDATED: &str = "updated";

/// Starts the program that an update has put in place.
pub(crate) fn start_updated(exe: &Path, op: Option<&OpCode>) -> io::Result<Box<dyn Started>> {
    let mut start = std::process::Command::new(exe);
    start.arg(UPDATED).args(op.map(OpCode::as_str));
    Ok(Box::new(NewProgram(start.spawn()?)))
}

/// The process of a program that an update has started. It goes on when this is dropped.
struct NewProgram(Child);

impl Started for NewProgram {
    fn has_ended(&mut self) -> bool {
        matches!(self.0.try_wait(), Ok(Some(_)))
    }

    fn stop(&mut self) -> bool {
        let _ = self.0.kill();
        let since = Instant::now();
        while !self.has_ended() {
            if since.elapsed() >= STOP_LIMIT {
                return false;
            }
            std::thread::sleep(STOP_LOOK);
        }
        true
    }
}

/// What the command line asks for.
#[derive(Debug, PartialEq, Eq)]
enum Start {
    Plain,
    Link(Link),
    Unregister,
    Version,
    /// By the version before, which updated to this one while it shared with this op.
    Updated(Option<OpCode>),
    /// Anything else.
    Refused,
}

impl Start {
    fn read(args: &[OsString]) -> Start {
        let args: Vec<Option<&str>> = args.iter().map(|arg| arg.to_str()).collect();
        match args[..] {
            [] => Start::Plain,
            [Some("unregister")] => Start::Unregister,
            [Some("--version")] => Start::Version,
            [Some(UPDATED)] => Start::Updated(None),
            [Some(UPDATED), code] => Start::Updated(code.and_then(strict_code)),
            [Some(link)] => Link::parse(link).map_or(Start::Refused, Start::Link),
            _ => Start::Refused,
        }
    }
}

/// Makes every panic leave one line in the log: where it was, and never what it said.
pub fn log_panics(log: Log) {
    let before = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |panic| {
        if let Some(at) = panic.location() {
            log.note_panic(at);
        }
        before(panic);
    }));
}

/// The whole program.
pub fn start() -> ExitCode {
    log_panics(Log::at(program::data_file(program::LOG_FILE)));
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    let result = match Start::read(&args) {
        Start::Plain => run(Request::Again),
        Start::Link(link) => run(Request::Link(link)),
        Start::Updated(op) => take_over(op),
        Start::Unregister => match registration::remove() {
            Ok(()) => {
                boxes::show(words::UNREGISTERED);
                Ok(())
            }
            Err(error) => Err(format!("The VerseTAK links could not be removed: {error}")),
        },
        Start::Version => {
            boxes::show(&format!("VerseTAK {AGENT_VERSION}"));
            Ok(())
        }
        Start::Refused => Err(words::NOT_A_LINK.to_owned()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(sentence) => {
            boxes::show(&sentence);
            ExitCode::FAILURE
        }
    }
}

/// Hands the request to the program in the tray, or becomes that program.
fn run(mut request: Request) -> Result<(), String> {
    let runtime = runtime()?;
    let file = program::data_file(PIPE_FILE);
    let place = Place::standard();
    let log = place.log.clone();
    log.note(&Event::Started {
        version: AGENT_VERSION,
        link: match &request {
            Request::Link(link) => Some(link),
            _ => None,
        },
    });
    let question_file = program::data_file(QUESTION_FILE);
    let ask = |question: &words::Question| {
        let Some(join) = pipe::ask_alone(&question_file, || boxes::ask(question)) else {
            log.note(&Event::AskedAlready);
            return false;
        };
        log.note(&Event::Answered {
            op: &question.op,
            leaving: question.leaving.as_ref(),
            join,
        });
        join
    };
    let mut tries = 0;
    let (door, join) = loop {
        let delivery = runtime.block_on(deliver(&file, &mut request, ask));
        log.note(&Event::Delivered(&delivery));
        let join = match delivery {
            Delivery::Done => return Ok(()),
            Delivery::Silent => return Err(words::NO_ANSWER.to_owned()),
            Delivery::Foreign => return Err(words::FOREIGN.to_owned()),
            Delivery::Denied => return Err(words::DENIED.to_owned()),
            Delivery::Blocked(reason) => {
                return Err(format!("VerseTAK cannot use one of its files. {reason}"));
            }
            Delivery::Nobody(join) => join,
        };
        let _runtime = runtime.enter();
        match Door::open(&file) {
            Ok(door) => break (door, join),
            // Another start was faster, or is only looking.
            Err(error) if pipe::is_taken(&error) && tries < TRIES => {
                tries += 1;
                std::thread::sleep(TRY_AGAIN);
            }
            Err(error) => return Err(failed(error)),
        }
    };
    stay(
        runtime,
        door,
        place,
        join.map_or(Command::Welcome, Command::Join),
    )
}

/// Becomes the program in the tray after an update, once the version before has ended.
fn take_over(op: Option<OpCode>) -> Result<(), String> {
    let runtime = runtime()?;
    let place = Place::standard();
    let log = place.log.clone();
    log.note(&Event::Started {
        version: AGENT_VERSION,
        link: None,
    });
    let arrived = UpdateStep::Arrived { op: op.as_ref() };
    log.note(&Event::Update(arrived));
    let file = program::data_file(PIPE_FILE);
    let started = Instant::now();
    let door = loop {
        let _runtime = runtime.enter();
        match Door::open(&file) {
            Ok(door) => break door,
            Err(error) if pipe::is_taken(&error) => {
                if started.elapsed() > TAKEOVER_LIMIT {
                    return Err(words::NO_ANSWER.to_owned());
                }
                std::thread::sleep(TRY_AGAIN);
            }
            Err(error) => return Err(failed(error)),
        }
    };
    stay(runtime, door, place, Command::Updated(op))
}

fn failed(error: io::Error) -> String {
    format!("VerseTAK cannot start: {error}")
}

fn runtime() -> Result<Runtime, String> {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .map_err(failed)
}

/// Removes the program that an update left beside `exe`, if there is one.
pub(crate) fn clear_old(exe: &Path, log: &Log) {
    if let Some(gone) = update::remove_old(exe) {
        log.note(&Event::Update(UpdateStep::OldGone(gone)));
    }
}

/// Is the program in the tray until it is told to quit, beginning with `begin`.
fn stay(runtime: Runtime, door: Door, place: Place, begin: Command) -> Result<(), String> {
    console::no_disk_questions();
    let mut first = Vec::new();
    let registered = switches::leaves_links_alone()
        || std::env::current_exe().is_ok_and(|exe| registration::add(&exe));
    if !registered {
        first.push(Command::Notice(words::NOT_REGISTERED));
    }
    first.push(begin);
    window::show(&runtime, door, place, first).map_err(failed)?;
    // Without waiting for work it left behind, such as a name lookup that hangs.
    runtime.shutdown_background();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_old_program_is_removed_and_said_only_when_there_was_one() {
        let dir = tempfile::tempdir().expect("temp dir");
        let at = |name: &str| dir.path().join(name);
        let (exe, old) = (at("versetak.exe"), at("versetak.old.exe"));
        for file in [&exe, &old] {
            std::fs::write(file, "a program").expect("file");
        }
        let log = Log::at(at("versetak.log"));
        clear_old(&exe, &log);
        assert!(exe.exists() && !old.exists());
        clear_old(&exe, &log);
        let lines = std::fs::read_to_string(at("versetak.log")).expect("the log");
        assert_eq!(lines.lines().count(), 1, "{lines}");
        assert!(lines.ends_with("update: the old program is deleted\n"));
    }

    #[test]
    fn the_started_program_is_seen_to_end_and_can_be_stopped() {
        use std::os::windows::process::CommandExt as _;
        use std::process::{Command, Stdio};
        use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

        // Reads its input until that ends.
        let start = || {
            let mut start = Command::new("findstr.exe");
            start.arg("x").stdin(Stdio::piped()).stdout(Stdio::null());
            let started = start.creation_flags(CREATE_NO_WINDOW).spawn();
            NewProgram(started.expect("findstr"))
        };
        let mut stopped = start();
        assert!(!stopped.has_ended());
        assert!(stopped.stop());
        assert!(stopped.has_ended());

        let mut ends = start();
        drop(ends.0.stdin.take());
        let since = Instant::now();
        while !ends.has_ended() {
            assert!(since.elapsed() < Duration::from_secs(20), "it never ended");
            std::thread::sleep(TRY_AGAIN);
        }
        // One that has ended already is no trouble.
        assert!(ends.stop());
    }

    #[test]
    fn at_most_one_argument_of_the_known_kinds() {
        let read = |args: &[&str]| {
            let args: Vec<OsString> = args.iter().map(OsString::from).collect();
            Start::read(&args)
        };
        assert_eq!(read(&[]), Start::Plain);
        assert_eq!(read(&["unregister"]), Start::Unregister);
        assert_eq!(read(&["--version"]), Start::Version);
        assert_eq!(read(&["versetak://leave"]), Start::Link(Link::Leave));
        assert_eq!(read(&["updated"]), Start::Updated(None));
        let op = OpCode::parse("K7QM2XPA9RTD");
        assert_eq!(read(&["updated", "K7QM2XPA9RTD"]), Start::Updated(op));
        for no_op in ["", "k7qm 2xpa 9rtd", "K7QM2XPA9RT", "versetak://leave"] {
            assert_eq!(read(&["updated", no_op]), Start::Updated(None), "{no_op}");
        }
        for args in [
            &[""][..],
            &["--help"],
            &["join"],
            &["Unregister"],
            &["versetak://quit"],
            &["versetak://leave", "unregister"],
            &["versetak://leave", "versetak://leave"],
            &["versetak://join/K7QM2XPA9RTD", "--record"],
            &["unregister", "versetak://leave"],
            &["", "versetak://leave"],
            &["updated", "K7QM2XPA9RTD", "unregister"],
            &["Updated"],
            &["versetak://leave", "updated"],
        ] {
            assert_eq!(read(args), Start::Refused, "{args:?}");
        }
    }
}
