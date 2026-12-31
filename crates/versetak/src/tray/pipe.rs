//! How a second start of the program reaches the one in the tray: a named pipe that only the same
//! Windows user can open and that refuses other computers. Each connection carries one line and
//! its answer, and both ends read what they get as strictly as a link.
//!
//! Pipe names are shared by everyone on the PC, so a name that others can guess could be taken
//! before the program starts. That is why each tray program makes up a new one and writes it into
//! a file among the user's own data, which other users cannot open. It keeps that file open for
//! as long as it runs, and whether somebody does is how a start finds out that there is a tray
//! program. Nobody else's pipe can make it look so.

use std::fmt;
use std::fs::{File, OpenOptions};
use std::io::{self, Write as _};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::{AsRawHandle, RawHandle};
use std::path::Path;
use std::ptr::null_mut;
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeServer, ServerOptions};
use tokio::sync::{mpsc, oneshot};
use tokio::time::{Instant, sleep, timeout, timeout_at};
use vt_hub::OpCode;
use windows_sys::Win32::Foundation::HANDLE;
use windows_sys::Win32::Security::Authorization::{GetSecurityInfo, SE_KERNEL_OBJECT};
use windows_sys::Win32::Security::{OWNER_SECURITY_INFORMATION, PSID, SECURITY_ATTRIBUTES};
use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;

use super::link::{Join, Link, strict_code};
use super::program::Command;
use super::words::Question;
use crate::access::{Descriptor, sid_text, user};
use crate::command::data_file_refusal;

/// Longer than any request or answer.
const LONGEST_LINE: u64 = 200;
/// How long a connection may take to say its line, and to go away after the answer.
const PATIENCE: Duration = Duration::from_secs(2);
/// How long to try to get an answer. The other one may be leaving an op and looking for the game,
/// which takes 10 s at most.
const ANSWER_LIMIT: Duration = Duration::from_secs(12);
const RETRY: Duration = Duration::from_millis(50);
/// How often a start looks again whether the question of another one is still open: for a second.
const QUESTION_TRIES: u32 = 20;
const ACCESS_DENIED: i32 = 5;
const SHARING_VIOLATION: i32 = 32;
const PREFIX: &str = r"\\.\pipe\VerseTAK-";

/// What a start of the program asks of the one in the tray.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Request {
    /// It was started again without a link.
    Again,
    /// It was started by this link, and nobody has been asked anything.
    Link(Link),
    /// The person agreed to join, and to leave the op `leaving` for it. When that is the op to
    /// join, the person agreed that this link's browser takes the place of the one before.
    Agreed { leaving: Option<OpCode>, join: Join },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Answer {
    /// Nothing more to do.
    Done,
    /// The person has to agree first, and to leave the op `leaving` too. When that is the op of the
    /// request, it is about another page for it.
    Ask { leaving: Option<OpCode> },
}

impl Request {
    pub fn parse(line: &str) -> Option<Request> {
        if line == "again" {
            return Some(Request::Again);
        }
        let Some(rest) = line.strip_prefix("agreed ") else {
            return Link::parse(line).map(Request::Link);
        };
        let (leaving, link) = match rest.split_once(' ') {
            Some((code, link)) => (Some(strict_code(code)?), link),
            None => (None, rest),
        };
        match Link::parse(link)? {
            Link::Join(join) => Some(Request::Agreed { leaving, join }),
            Link::Leave | Link::Open => None,
        }
    }
}

impl fmt::Display for Request {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Request::Again => f.write_str("again"),
            Request::Link(link) => link.fmt(f),
            Request::Agreed { leaving, join } => {
                f.write_str("agreed ")?;
                if let Some(op) = leaving {
                    write!(f, "{} ", op.as_str())?;
                }
                Link::Join(join.clone()).fmt(f)
            }
        }
    }
}

impl Answer {
    fn parse(line: &str) -> Option<Answer> {
        match line {
            "done" => Some(Answer::Done),
            "ask" => Some(Answer::Ask { leaving: None }),
            _ => {
                let leaving = Some(strict_code(line.strip_prefix("ask ")?)?);
                Some(Answer::Ask { leaving })
            }
        }
    }
}

impl fmt::Display for Answer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Answer::Done => f.write_str("done"),
            Answer::Ask { leaving: None } => f.write_str("ask"),
            Answer::Ask { leaving: Some(op) } => write!(f, "ask {}", op.as_str()),
        }
    }
}

/// A new pipe name that nobody can guess: two codes make 120 random bits.
fn new_name() -> String {
    let (one, two) = (OpCode::generate(), OpCode::generate());
    format!("{PREFIX}{}{}", one.as_str(), two.as_str())
}

/// Whether the text is a name as [`new_name`] makes them.
fn is_name(text: &str) -> bool {
    text.strip_prefix(PREFIX)
        .and_then(|random| random.split_at_checked(12))
        .is_some_and(|(one, two)| {
            let is_code = |half: &str| !half.contains('-') && strict_code(half).is_some();
            is_code(one) && is_code(two)
        })
}

/// Opens `file` in the way that only one program at a time can.
fn hold(options: &mut OpenOptions, file: &Path) -> io::Result<File> {
    options.write(true).share_mode(FILE_SHARE_READ).open(file)
}

/// Whether a tray program holds `file`. It may do so only a moment longer.
fn is_held(file: &Path) -> io::Result<bool> {
    match hold(&mut OpenOptions::new(), file) {
        Ok(_) => Ok(false),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) if is_taken(&error) => Ok(true),
        Err(error) => Err(error),
    }
}

/// Whether [`Door::open`] failed because another start of the program was faster.
pub(super) fn is_taken(error: &io::Error) -> bool {
    error.raw_os_error() == Some(SHARING_VIOLATION)
}

/// The tray program's end of the pipe. There can be only one for each file, which is also what
/// keeps a second tray program from starting.
pub struct Door {
    name: String,
    next: NamedPipeServer,
    /// Held as long as the door is there.
    _file: File,
}

impl Door {
    /// Makes a pipe and writes its name into `file`. Has to be called on a runtime.
    pub fn open(file: &Path) -> io::Result<Door> {
        if let Some(reason) = data_file_refusal("the name of its pipe", file, None) {
            return Err(io::Error::other(reason));
        }
        file.parent().map_or(Ok(()), std::fs::create_dir_all)?;
        let mut held = hold(OpenOptions::new().create(true).truncate(false), file)?;
        let name = new_name();
        let next = instance(&name, true, &own_access(&user()?))?;
        held.set_len(0)?;
        held.write_all(name.as_bytes())?;
        Ok(Door {
            name,
            next,
            _file: held,
        })
    }

    /// Passes every valid request on as a command, until it is dropped.
    pub async fn serve(mut self, commands: mpsc::UnboundedSender<Command>) {
        loop {
            let connected = self.next.connect().await.is_ok();
            // The next one is there before this one goes, so the pipe never disappears.
            let next = loop {
                let made = user().and_then(|me| instance(&self.name, false, &own_access(&me)));
                match made {
                    Ok(next) => break next,
                    Err(_) => sleep(PATIENCE).await,
                }
            };
            let current = std::mem::replace(&mut self.next, next);
            if connected {
                tokio::spawn(attend(current, commands.clone()));
            } else {
                sleep(RETRY).await;
            }
        }
    }
}

/// Reads one request, passes it on and writes the answer. Anything else than a valid request
/// gets none.
async fn attend(mut pipe: NamedPipeServer, commands: mpsc::UnboundedSender<Command>) {
    let line = timeout(PATIENCE, read_line(&mut pipe)).await.ok().flatten();
    let Some(request) = line.as_deref().and_then(Request::parse) else {
        return;
    };
    let (sender, answer) = oneshot::channel();
    if commands.send(Command::Request(request, sender)).is_err() {
        return;
    }
    let mut more = [0];
    let answer = tokio::select! {
        answer = answer => answer,
        // The other end has given up, or says more than it should. Dropping `answer` tells the
        // program.
        _ = pipe.read(&mut more) => return,
    };
    let Ok(answer) = answer else {
        return;
    };
    if pipe
        .write_all(format!("{answer}\n").as_bytes())
        .await
        .is_ok()
    {
        // Closing the pipe could throw away an answer that is not read yet.
        let _ = timeout(PATIENCE, pipe.read(&mut [0])).await;
    }
}

/// The text up to the first line end; `None` when there is none within the limit.
async fn read_line(pipe: &mut (impl AsyncRead + Unpin)) -> Option<String> {
    let mut line = Vec::new();
    let mut reader = BufReader::new(pipe).take(LONGEST_LINE);
    reader.read_until(b'\n', &mut line).await.ok()?;
    line.pop_if(|last| *last == b'\n')?;
    String::from_utf8(line).ok()
}

/// Calls `ask` while no other start of the program does so with the same `file`; `None` when one
/// does. A link that comes while the question of another is open would only cover it with a second
/// one. Another program may hold the file for a moment, so that is concluded only after about a second.
/// Without the file the question is asked all the same.
pub fn ask_alone(file: &Path, ask: impl FnOnce() -> bool) -> Option<bool> {
    let refused = data_file_refusal("the mark of an open question", file, None).is_some();
    let take = || {
        file.parent().map_or(Ok(()), std::fs::create_dir_all)?;
        // Windows lets go of it when this program ends, however that comes.
        hold(OpenOptions::new().create(true).truncate(false), file)
    };
    let mut held = (!refused).then(take);
    for _ in 0..QUESTION_TRIES {
        if !matches!(&held, Some(Err(error)) if is_taken(error)) {
            break;
        }
        std::thread::sleep(RETRY);
        held = Some(take());
    }
    match &held {
        Some(Err(error)) if is_taken(error) => None,
        _ => Some(ask()),
    }
}

/// How a start of the program goes on after it looked for the one in the tray.
#[derive(Debug, PartialEq, Eq)]
pub enum Delivery {
    /// The other one took it, or there is nothing to do.
    Done,
    /// There is no other one, so this one is to be the tray program, and to join this op if there
    /// is one: the person has agreed.
    Nobody(Option<Join>),
    /// The other one does not answer.
    Silent,
    /// The pipe belongs to another Windows user, who was told nothing.
    Foreign,
    /// Windows does not let this one open the pipe.
    Denied,
    /// The file with the pipe's name cannot be used. Holds the reason.
    Blocked(String),
}

/// Brings `request` to the tray program that holds `file`. `ask` puts the question to the
/// person when there is one to answer. `request` becomes what was agreed to, so that calling this
/// again asks nothing twice.
pub async fn deliver(
    file: &Path,
    request: &mut Request,
    ask: impl Fn(&Question) -> bool,
) -> Delivery {
    let me = match user() {
        Ok(me) => me,
        Err(error) => return Delivery::Blocked(error.to_string()),
    };
    loop {
        let leaving = match send(file, &me, request).await {
            Sent::Answer(Answer::Done) => return Delivery::Done,
            Sent::Answer(Answer::Ask { leaving }) => leaving,
            Sent::Failed(delivery) => return delivery,
            Sent::Nobody => match request {
                Request::Again => return Delivery::Nobody(None),
                // That was about the browser of an op that is left by now, and no yes to sharing.
                Request::Agreed { leaving, join } if leaving.as_ref() == Some(&join.op) => None,
                Request::Agreed { join, .. } => return Delivery::Nobody(Some(join.clone())),
                // Nothing is shared.
                Request::Link(Link::Leave | Link::Open) => return Delivery::Done,
                Request::Link(Link::Join(_)) => None,
            },
        };
        let (Request::Link(Link::Join(join)) | Request::Agreed { join, .. }) = &*request else {
            // It asks about something that needs no question.
            return Delivery::Silent;
        };
        if !ask(&Question::new(join, leaving.as_ref())) {
            return Delivery::Done;
        }
        let join = join.clone();
        *request = Request::Agreed { leaving, join };
    }
}

enum Sent {
    Answer(Answer),
    Nobody,
    Failed(Delivery),
}

/// Sends the request, as the user `me`, to the tray program that holds `file`.
async fn send(file: &Path, me: &str, request: &Request) -> Sent {
    let deadline = Instant::now() + ANSWER_LIMIT;
    while Instant::now() < deadline {
        match is_held(file) {
            Ok(true) => {}
            Ok(false) => return Sent::Nobody,
            Err(error) => {
                let reason = format!("{}: {error}", file.display());
                return Sent::Failed(Delivery::Blocked(reason));
            }
        }
        // The other end can find out who this is, but not act as this user: tokio's default.
        let name = std::fs::read_to_string(file).unwrap_or_default();
        match is_name(&name).then(|| ClientOptions::new().open(&name)) {
            Some(Ok(mut pipe)) => {
                if !belongs_to(pipe.as_raw_handle(), me) {
                    return Sent::Failed(Delivery::Foreign);
                }
                let exchange = async {
                    let line = format!("{request}\n");
                    pipe.write_all(line.as_bytes()).await.ok()?;
                    Answer::parse(&read_line(&mut pipe).await?)
                };
                if let Ok(Some(answer)) = timeout_at(deadline, exchange).await {
                    return Sent::Answer(answer);
                }
                // No answer: it is just quitting, and then lets go of the file.
            }
            Some(Err(error)) if error.raw_os_error() == Some(ACCESS_DENIED) => {
                return Sent::Failed(Delivery::Denied);
            }
            // It is just starting or quitting, or all its instances are taken for the moment.
            Some(Err(_)) | None => {}
        }
        sleep(RETRY).await;
    }
    Sent::Failed(Delivery::Silent)
}

/// The security descriptor of a pipe that belongs to `user` and that nobody else can open.
fn own_access(user: &str) -> String {
    format!("O:{user}D:P(A;;GA;;;{user})")
}

/// Creates an instance of the pipe with this security descriptor.
fn instance(name: &str, first: bool, access: &str) -> io::Result<NamedPipeServer> {
    let descriptor = Descriptor::parse(access)?;
    let mut attributes = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: descriptor.0,
        bInheritHandle: 0,
    };
    let mut options = ServerOptions::new();
    options
        .first_pipe_instance(first)
        .reject_remote_clients(true);
    // SAFETY: the attributes and the descriptor they point to are valid until after the call.
    unsafe { options.create_with_security_attributes_raw(name, (&raw mut attributes).cast()) }
}

/// Whether the pipe at the other end of this handle belongs to `user`.
fn belongs_to(pipe: RawHandle, user: &str) -> bool {
    let mut owner: PSID = null_mut();
    let mut descriptor = null_mut();
    // SAFETY: the handle is open, the places to write to are valid, and the rest may be null.
    let error = unsafe {
        GetSecurityInfo(
            pipe as HANDLE,
            SE_KERNEL_OBJECT,
            OWNER_SECURITY_INFORMATION,
            &raw mut owner,
            null_mut(),
            null_mut(),
            null_mut(),
            &raw mut descriptor,
        )
    };
    // `owner` points into it.
    let _descriptor = Descriptor(descriptor);
    // SAFETY: after success `owner` is a valid SID for as long as the descriptor lives.
    error == 0 && unsafe { sid_text(owner) }.is_ok_and(|owner| owner == user)
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::access::access_list;
    use windows_sys::Win32::Security::DACL_SECURITY_INFORMATION;

    /// The file for a door, in a folder of its own.
    fn place() -> (tempfile::TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().expect("temp dir");
        let file = dir.path().join("VerseTAK").join("pipe.txt");
        (dir, file)
    }

    /// A pipe with this security descriptor, in place of the one that the holder of `file` made.
    fn impostor(file: &Path, access: &str) -> (File, NamedPipeServer) {
        std::fs::create_dir_all(file.parent().expect("folder")).expect("folder");
        let mut held = hold(OpenOptions::new().create(true).truncate(true), file).expect("hold");
        let name = new_name();
        held.write_all(name.as_bytes()).expect("name");
        (held, instance(&name, true, access).expect("the pipe"))
    }

    fn code(text: &str) -> OpCode {
        OpCode::parse(text).expect("a code")
    }

    #[test]
    fn requests_and_answers_are_read_as_they_are_written() {
        let join = |nonce: Option<&str>| Join {
            op: code("K7QM2XPA9RTD"),
            nonce: nonce.map(str::to_owned),
        };
        let leaving = || Some(code("AAAABBBBCCCC"));
        for request in [
            Request::Again,
            Request::Link(Link::Leave),
            Request::Link(Link::Open),
            Request::Link(Link::Join(join(Some("nonce-12")))),
            Request::Agreed {
                leaving: None,
                join: join(Some("nonce-12")),
            },
            Request::Agreed {
                leaving: leaving(),
                join: join(None),
            },
        ] {
            let line = request.to_string();
            assert!(line.len() < LONGEST_LINE as usize);
            assert_eq!(Request::parse(&line), Some(request), "{line}");
        }
        for answer in [
            Answer::Done,
            Answer::Ask { leaving: None },
            Answer::Ask { leaving: leaving() },
        ] {
            assert_eq!(Answer::parse(&answer.to_string()), Some(answer));
        }
    }

    #[test]
    fn anything_else_is_no_request_and_no_answer() {
        for line in [
            "",
            "quit",
            "Again",
            "again ",
            "agreed",
            "agreed ",
            "agreed versetak://leave",
            "agreed AAAABBBBCCCC versetak://open",
            "agreed aaaabbbbcccc versetak://join/K7QM2XPA9RTD",
            "agreed AAAABBBBCCCC  versetak://join/K7QM2XPA9RTD",
            "agreed AAAABBBBCCCC versetak://join/K7QM2XPA9RTD x",
            "versetak://join/K7QM2XPA9RTD x",
            "C:\\Windows\\notepad.exe",
        ] {
            assert_eq!(Request::parse(line), None, "{line:?}");
        }
        for line in ["", "Done", "ask ", "ask x", "ask K7QM2XPA9RTD x", "again"] {
            assert_eq!(Answer::parse(line), None, "{line:?}");
        }
    }

    #[test]
    fn a_name_is_new_each_time_and_nothing_else_is_a_name() {
        let name = new_name();
        assert!(is_name(&name), "{name}");
        assert_eq!(name.len(), PREFIX.len() + 24);
        assert_ne!(name, new_name());
        for other in [
            "",
            PREFIX,
            r"\\.\pipe\lsass",
            &name[..name.len() - 1],
            &format!("{name}0"),
            &format!("{name}\n"),
            &name.to_lowercase(),
            &name.replace(r"\\.\", r"\\server\"),
            &format!("{PREFIX}{}", "-".repeat(24)),
            &format!(r"{PREFIX}..\..\{}", "0".repeat(18)),
        ] {
            assert!(!is_name(other), "{other:?}");
        }
    }

    #[tokio::test]
    async fn only_this_user_gets_in_and_only_one_door_opens() {
        let (_dir, file) = place();
        assert!(!is_held(&file).expect("no file yet"));
        let door = Door::open(&file).expect("the first");
        assert!(is_held(&file).expect("held"));
        let second = Door::open(&file).err().expect("no second one");
        assert!(is_taken(&second), "{second}");
        let name = std::fs::read_to_string(&file).expect("others of this user can read it");
        assert_eq!(name, door.name);
        let client = ClientOptions::new().open(&name).expect("the same user");
        let user = user().expect("the user");
        assert!(belongs_to(client.as_raw_handle(), &user));

        let (mut dacl, mut descriptor) = (null_mut(), null_mut());
        // SAFETY: the handle is open and every place to write to is valid.
        let error = unsafe {
            GetSecurityInfo(
                client.as_raw_handle() as HANDLE,
                SE_KERNEL_OBJECT,
                DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                &raw mut dacl,
                null_mut(),
                &raw mut descriptor,
            )
        };
        assert_eq!(error, 0);
        let shown = access_list(&Descriptor(descriptor)).expect("the descriptor as text");
        assert!(shown.starts_with("D:P(A;;"), "{shown}");
        assert!(shown.ends_with(&format!(";;;{user})")), "{shown}");
        assert_eq!(shown.matches('(').count(), 1, "one entry only: {shown}");

        drop((client, door));
        assert!(
            !is_held(&file).expect("free again"),
            "the old name is no sign of life"
        );
        Door::open(&file).expect("open again");
        assert_ne!(std::fs::read_to_string(&file).expect("name"), name);
    }

    #[test]
    fn one_question_at_a_time() {
        let (_dir, file) = place();
        let answer = ask_alone(&file, || {
            let second = ask_alone(&file, || panic!("a second question"));
            assert_eq!(second, None);
            true
        });
        assert_eq!(answer, Some(true), "the open one is left alone");
        assert_eq!(ask_alone(&file, || false), Some(false), "free again");
        // Something else that has it for a moment is no question.
        let other = hold(&mut OpenOptions::new(), &file).expect("the file");
        let scanner = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            drop(other);
        });
        assert_eq!(ask_alone(&file, || true), Some(true));
        scanner.join().expect("released");
        // A mark that cannot be made keeps nobody from being asked.
        std::fs::remove_file(&file).expect("remove");
        std::fs::create_dir(&file).expect("a folder in its place");
        assert_eq!(ask_alone(&file, || true), Some(true));
    }

    #[tokio::test]
    async fn no_door_in_a_game_folder_or_in_the_current_one() {
        let dir = tempfile::tempdir().expect("temp dir");
        std::fs::write(dir.path().join("Data.p4k"), "").expect("file");
        let folder = dir.path().join("VerseTAK");
        assert!(Door::open(&folder.join("pipe.txt")).is_err());
        assert!(!folder.exists());
        assert!(Door::open(Path::new("pipe.txt")).is_err());
        assert!(!Path::new("pipe.txt").exists());
    }

    /// Another user is played by the system account: the pipe is this user's, and the request is
    /// sent as if by that account.
    #[tokio::test]
    async fn a_strangers_pipe_is_told_nothing() {
        let (_dir, file) = place();
        let me = user().expect("the user");
        let (_held, mut pipe) = impostor(&file, &own_access(&me));
        let sent = send(&file, "S-1-5-18", &Request::Again).await;
        assert!(matches!(sent, Sent::Failed(Delivery::Foreign)));
        let _ = pipe.connect().await;
        let mut heard = Vec::new();
        let _ = pipe.read_to_end(&mut heard).await;
        assert!(heard.is_empty(), "{heard:?}");
    }

    #[tokio::test]
    async fn a_pipe_that_cannot_be_opened_is_said_at_once() {
        let (_dir, file) = place();
        let me = user().expect("the user");
        // Belongs to this user, but lets nobody in.
        let _impostor = impostor(&file, &format!("O:{me}D:P(D;;GA;;;WD)"));
        let started = Instant::now();
        let delivery = deliver(&file, &mut Request::Again, |_| false).await;
        assert_eq!(delivery, Delivery::Denied);
        assert!(started.elapsed() < PATIENCE);
    }

    #[tokio::test]
    async fn a_line_is_read_up_to_the_limit_and_no_further() {
        let limit = LONGEST_LINE as usize;
        for (length, read) in [(limit - 1, true), (limit, false), (5000, false)] {
            let line = format!("{}\n", "a".repeat(length));
            let text = read_line(&mut line.as_bytes()).await;
            assert_eq!(text.is_some(), read, "{length}");
        }
    }

    #[tokio::test]
    async fn a_client_that_says_nothing_is_shut_out() {
        let (_dir, file) = place();
        let (sender, mut commands) = mpsc::unbounded_channel();
        let door = Door::open(&file).expect("open");
        let mut client = ClientOptions::new().open(&door.name).expect("connect");
        let serving = tokio::spawn(door.serve(sender));
        let shut = timeout(2 * PATIENCE, client.read(&mut [0])).await;
        assert!(!matches!(shut.expect("within the limit"), Ok(1)));
        assert!(commands.try_recv().is_err());
        serving.abort();
    }

    #[tokio::test]
    async fn a_client_that_gives_up_takes_its_request_with_it() {
        let (_dir, file) = place();
        let (sender, mut commands) = mpsc::unbounded_channel();
        let door = Door::open(&file).expect("open");
        let mut client = ClientOptions::new().open(&door.name).expect("connect");
        let serving = tokio::spawn(door.serve(sender));
        client.write_all(b"again\n").await.expect("write");
        let Some(Command::Request(_, mut answer)) = commands.recv().await else {
            panic!("no request");
        };
        assert!(!answer.is_closed(), "it waits");
        drop(client);
        let gone = timeout(PATIENCE, answer.closed()).await;
        gone.expect("the program finds out");
        serving.abort();
    }

    #[tokio::test]
    async fn a_line_that_is_no_request_reaches_nobody_and_the_door_stays_open() {
        let (_dir, file) = place();
        let (sender, mut commands) = mpsc::unbounded_channel();
        let door = Door::open(&file).expect("open");
        let name = door.name.clone();
        let serving = tokio::spawn(door.serve(sender));
        let long = "a".repeat(5000);
        for line in ["quit\n", "versetak://join/x\n", "\u{0}\n", &long] {
            let mut client = loop {
                match ClientOptions::new().open(&name) {
                    Ok(client) => break client,
                    Err(_) => sleep(RETRY).await,
                }
            };
            let _ = client.write_all(line.as_bytes()).await;
            assert_eq!(read_line(&mut client).await, None, "no answer");
        }
        assert!(commands.try_recv().is_err(), "nothing passed on");

        let asking =
            tokio::spawn(async move { deliver(&file, &mut Request::Again, |_| false).await });
        match commands.recv().await {
            Some(Command::Request(Request::Again, answer)) => {
                let _ = answer.send(Answer::Done);
            }
            other => panic!("{other:?}"),
        }
        assert_eq!(asking.await.expect("sent"), Delivery::Done);
        serving.abort();
    }

    #[tokio::test]
    async fn with_nobody_in_the_tray_only_a_join_is_a_question() {
        let (_dir, name) = place();
        let link = |text| Request::Link(Link::parse(text).expect("a link"));
        let never = |_: &Question| -> bool { panic!("no question") };
        let mut request = Request::Again;
        let delivery = deliver(&name, &mut request, never).await;
        assert_eq!(delivery, Delivery::Nobody(None));
        for text in ["versetak://leave", "versetak://open"] {
            let delivery = deliver(&name, &mut link(text), never).await;
            assert_eq!(delivery, Delivery::Done);
        }
        let text = "versetak://join/K7QM2XPA9RTD?n=nonce-12";
        let mut request = link(text);
        let refused = deliver(&name, &mut request, |question| {
            assert_eq!(question.title, "Join op K7QM-2XPA-9RTD?");
            false
        });
        assert_eq!(refused.await, Delivery::Done);
        let mut request = link(text);
        let Some(Link::Join(join)) = Link::parse(text) else {
            panic!("a join link");
        };
        let agreed = deliver(&name, &mut request, |_| true).await;
        assert_eq!(agreed, Delivery::Nobody(Some(join.clone())));
        let again = deliver(&name, &mut request, never).await;
        assert_eq!(
            again,
            Delivery::Nobody(Some(join.clone())),
            "asked once only"
        );

        // The program quit after the person agreed to another browser for its op: that was no yes
        // to sharing again.
        let mut request = Request::Agreed {
            leaving: Some(join.op.clone()),
            join: join.clone(),
        };
        let refused = deliver(&name, &mut request, |question| {
            assert_eq!(question.title, "Join op K7QM-2XPA-9RTD?");
            false
        });
        assert_eq!(refused.await, Delivery::Done);
    }
}
