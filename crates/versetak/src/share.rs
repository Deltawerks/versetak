//! A sharing session: reads the game and shares the player's status with one op, from
//! [`Share::start`] to [`Share::stop`].
//!
//! Nothing touches the game, its log or the network before `start`, and nothing after `stop` has
//! returned. The session runs on the caller's runtime and says how it is through a `watch`
//! channel; what it prints to stderr is only for a console.

use std::fmt;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use tokio::sync::{Notify, mpsc, watch};
use tokio::task::JoinHandle;
use tokio::time::timeout;
use vt_core::Status;
use vt_hub::{
    About, End, HubConfig, HubError, HubState, IdentityNews, IdentityStore, IoCode, NoGame, OpCode,
    OpState, Session, publish,
};

use crate::command::{SIGNED_OUT, hub_sentence, identity_refusal, sign_in};
use crate::config;
use crate::game_dir::{Installs, Look, Reading, on_disk};
use crate::log::{Event, Log};
use crate::recording::Recorder;
pub use crate::run::GameLink;
use crate::run::{AGENT_VERSION, AbortOnDrop, Feed, LiveConfig, Recording, folder_line, run};
use crate::terminal::Stop;

/// The longest that [`Share::stop`] waits for the session to end by itself. Leaving the op takes
/// 3 s at most; the rest is for finishing a recording.
const STOP_LIMIT: Duration = Duration::from_secs(5);
/// How long an aborted session may take to let go.
const ABORT_LIMIT: Duration = Duration::from_millis(500);
/// How long a session that failed waits for its upload to leave the op.
const LEAVE_WAIT: Duration = Duration::from_secs(4);
const BROKEN: &str = "VerseTAK stopped sharing because of an error in the program.";
/// How many recordings may start in the same second.
const SAME_SECOND: u32 = 100;

/// What to share, and with which op. No `Debug`: it can hold the passphrase.
pub struct ShareOptions {
    pub op: OpCode,
    /// The join link's nonce, by which the browser that made the link recognises this player.
    pub nonce: Option<String>,
    /// Where to look for the game. The install that is running is followed.
    pub installs: Installs,
    /// Overrides the passphrase from the environment or the game's profile.
    pub passphrase: Option<String>,
    /// The folder to write a recording of the session to; `None` for no recording. It is made
    /// when it is missing.
    pub record: Option<PathBuf>,
    pub log: Log,
}

/// Where the session finds the hub, its identity and the game's telemetry.
pub struct ShareSetup {
    pub hub: HubConfig,
    pub identity: PathBuf,
    pub telemetry_port: u16,
}

impl ShareSetup {
    /// The built-in hub, the player's own identity file and the game's port.
    pub fn standard() -> Result<ShareSetup, HubError> {
        Ok(ShareSetup {
            hub: HubConfig::embedded()?,
            identity: IdentityStore::default_path(),
            telemetry_port: config::telemetry_port(),
        })
    }
}

/// How the session is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShareState {
    /// Signing in, checking the op, reading the log so far, writing the first record.
    Starting,
    Sharing {
        game: GameLink,
        /// The name of the install that is read, such as `HOTFIX`; `None` when there is none.
        channel: Option<String>,
        hub: HubLink,
    },
    /// The last state, however the session ended; nothing runs any more.
    Ended(EndReason),
}

/// How the connection to the hub is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HubLink {
    /// What is shared reaches it.
    Taking,
    /// It answers, and does not take what is shared, or not from this player.
    Refusing,
    /// It is not reached, or has trouble of its own.
    Silent,
}

/// What is wrong with the stored identity.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct IdentityTrouble {
    /// It could not be stored, so the next run is somebody new.
    pub unsaved: bool,
    /// It is new although somebody was stored before.
    pub replaced: bool,
}

/// Why a session ended. Its `Display` is a sentence for the player.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EndReason {
    /// It was stopped, and the player's status is gone from the op.
    Left,
    /// It was stopped, and the hub did not confirm that the player's status is gone.
    LeftUnconfirmed,
    /// The op's creator ended it, before or during the session.
    OpEnded,
    /// There never was an op with this code.
    NoSuchOp,
    /// Holds the sentence to show.
    Failed(String),
}

impl fmt::Display for EndReason {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            EndReason::Left => "VerseTAK left the op.",
            EndReason::LeftUnconfirmed => {
                "VerseTAK stopped sharing, but the hub did not confirm it. Your last status stays \
                 in the op: the board shows you as offline and hides you after 10 minutes."
            }
            EndReason::OpEnded => "That op has ended. VerseTAK stopped sharing.",
            EndReason::NoSuchOp => "There is no such op. Check the link with whoever sent it.",
            EndReason::Failed(sentence) => sentence,
        })
    }
}

/// What is known once signed in: the op's two addresses and who the player is.
struct Links {
    board: String,
    invite: String,
    uid: String,
    new: bool,
}

/// A running session.
///
/// Dropping it without [`Share::stop`] also makes it leave, but in the background. A session
/// started for the same op in the meantime would have its records removed by that leave and be
/// missing from the board for up to 10 s, so whoever joins an op again awaits `stop` first.
pub struct Share {
    op: OpCode,
    state: watch::Receiver<ShareState>,
    links: Arc<OnceLock<Links>>,
    about: watch::Sender<About>,
    /// Makes the session look for the game at once.
    again: Arc<Notify>,
    identity_trouble: watch::Receiver<IdentityTrouble>,
    reading: watch::Receiver<Reading>,
    marks: mpsc::UnboundedSender<String>,
    recording: watch::Receiver<Option<String>>,
    stop: Stop,
    task: JoinHandle<()>,
}

impl Share {
    /// Starts sharing. Returns at once; [`Share::state`] says how it goes.
    pub fn start(runtime: &tokio::runtime::Handle, options: ShareOptions) -> Share {
        Share::begin(runtime, options, ShareSetup::standard())
    }

    /// [`Share::start`] with another hub, identity file or telemetry port, for tests.
    pub fn start_with(
        runtime: &tokio::runtime::Handle,
        options: ShareOptions,
        setup: ShareSetup,
    ) -> Share {
        Share::begin(runtime, options, Ok(setup))
    }

    /// [`Share::start_with`], when finding the hub may have failed; that ends the session.
    pub(crate) fn begin(
        runtime: &tokio::runtime::Handle,
        options: ShareOptions,
        setup: Result<ShareSetup, HubError>,
    ) -> Share {
        let (state_tx, state) = watch::channel(ShareState::Starting);
        let about = watch::Sender::new(About {
            nonce: options.nonce.clone(),
            ..About::default()
        });
        let again = Arc::new(Notify::new());
        let (trouble_tx, identity_trouble) = watch::channel(IdentityTrouble::default());
        let (reading_tx, reading) = watch::channel(Reading::default());
        let log = options.log.clone();
        log.note(&Event::State(&ShareState::Starting));
        let (marks, marks_rx) = mpsc::unbounded_channel();
        let (uploading, upload_ended) = watch::channel(());
        let (recording_tx, recording) = watch::channel(None);
        let links = Arc::new(OnceLock::new());
        let stop = Stop::new();
        let session = SharingSession {
            stop: stop.clone(),
            links: links.clone(),
            state: state_tx.clone(),
            about: about.clone(),
            again: again.clone(),
            identity_trouble: trouble_tx,
            reading: reading_tx,
            uploading,
            recording: recording_tx,
            log: log.clone(),
        };
        let op = options.op.clone();
        let body = async move {
            match setup {
                Ok(setup) => session.share(options, setup, marks_rx).await,
                Err(error) => {
                    session.log.note(&Event::SignInFailed(&error));
                    EndReason::Failed(hub_sentence(&error))
                }
            }
        };
        let ending = Ending {
            state: state_tx,
            stop: stop.clone(),
            reason: None,
            log,
        };
        let task = runtime.spawn(supervise(body, upload_ended, ending));
        Share {
            op,
            state,
            links,
            about,
            again,
            identity_trouble,
            reading,
            marks,
            recording,
            stop,
            task,
        }
    }

    /// Follows the session. The last value is always an [`ShareState::Ended`], after which the
    /// channel closes: `changed` then returns an error, which means that nothing more will come
    /// and not that there is news.
    pub fn state(&self) -> watch::Receiver<ShareState> {
        self.state.clone()
    }

    pub fn op(&self) -> &OpCode {
        &self.op
    }

    /// The board with this player marked as "me"; `None` until signed in.
    pub fn board_link(&self) -> Option<String> {
        self.links.get().map(|links| links.board.clone())
    }

    /// The link to give to others; `None` until signed in.
    pub fn invite_link(&self) -> Option<String> {
        self.links.get().map(|links| links.invite.clone())
    }

    /// Takes the nonce of a later link for the same op, which the person has agreed to: the next write of the slow record, a
    /// second later at most while the hub answers, has it.
    pub fn set_nonce(&self, nonce: String) {
        self.about.send_modify(|about| about.nonce = Some(nonce));
    }

    /// The nonce of the link this op was joined with, or of a later one that was agreed to.
    pub fn nonce(&self) -> Option<String> {
        self.about.borrow().nonce.clone()
    }

    /// Looks for the game again now, because the person chose a folder. A connection to the game
    /// goes on only when the install to read is still the same.
    pub fn look_again(&self) {
        self.again.notify_one();
    }

    /// The player's id and whether it was made in this session; `None` until signed in.
    pub fn identity(&self) -> Option<(&str, bool)> {
        self.links.get().map(|links| (&*links.uid, links.new))
    }

    /// Says when something is wrong with the identity.
    pub fn identity_trouble(&self) -> watch::Receiver<IdentityTrouble> {
        self.identity_trouble.clone()
    }

    /// Which install is read.
    pub fn reading(&self) -> watch::Receiver<Reading> {
        self.reading.clone()
    }

    /// Adds a mark to the recording, if there is one.
    pub fn mark(&self, text: String) {
        let _ = self.marks.send(text);
    }

    /// Gets a sentence for the player when the session was to be recorded and cannot be, or not to
    /// its end. Sharing goes on without the recording.
    pub fn recording_trouble(&self) -> watch::Receiver<Option<String>> {
        self.recording.clone()
    }

    /// Leaves the op and returns when the session has ended, 5 s later at most.
    pub async fn stop(mut self) {
        self.stop.now();
        if timeout(STOP_LIMIT, &mut self.task).await.is_err() {
            self.task.abort();
            let _ = timeout(ABORT_LIMIT, &mut self.task).await;
        }
    }
}

impl Drop for Share {
    fn drop(&mut self) {
        self.stop.now();
    }
}

/// Sets the last state when it is dropped, so that there is one whatever becomes of the session:
/// done, cut off by [`Share::stop`], or lost with its runtime.
struct Ending {
    state: watch::Sender<ShareState>,
    stop: Stop,
    reason: Option<EndReason>,
    log: Log,
}

impl Drop for Ending {
    fn drop(&mut self) {
        let reason = self.reason.take().unwrap_or_else(|| {
            if self.stop.is_set() {
                EndReason::LeftUnconfirmed
            } else {
                EndReason::Failed(BROKEN.to_owned())
            }
        });
        let ended = ShareState::Ended(reason);
        self.log.note(&Event::State(&ended));
        self.state.send_replace(ended);
    }
}

/// Runs the session. Should it panic, its upload is told to stop, which makes it leave the op,
/// and is waited for before the end is announced. `upload_ended` closes when nothing uploads.
async fn supervise(
    body: impl Future<Output = EndReason> + Send + 'static,
    upload_ended: watch::Receiver<()>,
    mut ending: Ending,
) {
    let mut body = AbortOnDrop(tokio::spawn(body));
    let reason = match (&mut body.0).await {
        Ok(reason) => reason,
        Err(_) => {
            ending.stop.now();
            let _ = timeout(LEAVE_WAIT, closed(upload_ended)).await;
            EndReason::Failed(BROKEN.to_owned())
        }
    };
    ending.reason = Some(reason);
}

/// Resolves when the channel's sender is gone.
async fn closed(mut channel: watch::Receiver<()>) {
    while channel.changed().await.is_ok() {}
}

/// The session's side of a [`Share`].
struct SharingSession {
    stop: Stop,
    links: Arc<OnceLock<Links>>,
    state: watch::Sender<ShareState>,
    about: watch::Sender<About>,
    again: Arc<Notify>,
    identity_trouble: watch::Sender<IdentityTrouble>,
    reading: watch::Sender<Reading>,
    /// Goes away when the upload has ended, whichever way.
    uploading: watch::Sender<()>,
    recording: watch::Sender<Option<String>>,
    log: Log,
}

impl SharingSession {
    async fn share(
        self,
        options: ShareOptions,
        setup: ShareSetup,
        marks: mpsc::UnboundedReceiver<String>,
    ) -> EndReason {
        let port = setup.telemetry_port;
        let joining = async {
            let look = self.find_game(&options.installs).await;
            let reading = look.as_ref().map(Look::reading).unwrap_or_default();
            if look.is_some() {
                say!("{}", folder_line(&reading));
            }
            let session = self
                .join(&options.op, reading.dir.as_deref(), setup)
                .await?;
            Ok((session, look, reading))
        };
        let joined = tokio::select! {
            biased;
            () = self.stop.clone().wait() => return EndReason::Left,
            joined = joining => joined,
        };
        let (session, look, reading) = match joined {
            Ok(joined) => joined,
            Err(reason) => return reason,
        };
        let _ = self.links.set(Links {
            board: session.board_link(&options.op),
            invite: session.invite_link(&options.op),
            uid: session.uid().to_owned(),
            new: session.is_new(),
        });

        let recording = options.record.as_deref().and_then(|folder| {
            let recorder = match create_recording(folder, reading.dir.as_deref()) {
                Ok(recorder) => recorder,
                Err(error) => {
                    let sentence = format!("This session is not recorded: {error}.");
                    say!("{sentence}");
                    self.recording.send_replace(Some(sentence));
                    return None;
                }
            };
            Some(Recording {
                recorder,
                marks,
                all_log_lines: true,
                required: false,
            })
        });
        let live = LiveConfig {
            installs: options.installs,
            look,
            port,
            passphrase: config::passphrase_source(options.passphrase),
            log: self.log.clone(),
            again: self.again.clone(),
        };
        self.play(live, recording, session, options.op).await
    }

    /// What there is to begin with. `None` when the folders have not answered yet; they are asked
    /// again before each attempt to reach the game.
    async fn find_game(&self, installs: &Installs) -> Option<Look> {
        let installs = installs.clone();
        let look = on_disk(move || installs.look()).await;
        let Some(look) = look.filter(Look::is_settled) else {
            self.log.note(&Event::FoldersHang);
            return None;
        };
        self.log.note(&Event::Installs {
            look: &look,
            before: None,
        });
        Some(look)
    }

    /// Checks where the identity file is, signs in and makes sure the op is there. Uploads nothing.
    async fn join(
        &self,
        op: &OpCode,
        game_dir: Option<&Path>,
        setup: ShareSetup,
    ) -> Result<Session, EndReason> {
        if let Some(reason) = identity_refusal(&setup.identity, game_dir) {
            self.log.note(&Event::IdentityRefused);
            return Err(EndReason::Failed(reason));
        }
        let (log, trouble) = (self.log.clone(), self.identity_trouble.clone());
        let store = IdentityStore::at(&setup.identity).telling(move |news| {
            log.note(&Event::Identity(&news));
            match news {
                IdentityNews::NotSaved(_) => trouble.send_modify(|trouble| trouble.unsaved = true),
                IdentityNews::Replaced => trouble.send_modify(|trouble| trouble.replaced = true),
                _ => {}
            }
        });
        let hub = |error: HubError| EndReason::Failed(hub_sentence(&error));
        let signed_in = sign_in(setup.hub, &store).await;
        let mut session = signed_in.map_err(|error| {
            self.log.note(&Event::SignInFailed(&error));
            hub(error)
        })?;
        let answer = session.op_state(op).await;
        let asked = Event::Op {
            op,
            answer: &answer,
        };
        self.log.note(&asked);
        match answer.map_err(hub)? {
            OpState::Open => Ok(session),
            OpState::Ended => Err(EndReason::OpEnded),
            OpState::Missing => Err(EndReason::NoSuchOp),
        }
    }

    /// Runs the live loop and the upload side by side until the upload ends, which is when the
    /// player leaves or the op is gone, and then finishes the recording.
    async fn play(
        self,
        live: LiveConfig,
        recording: Option<Recording>,
        session: Session,
        op: OpCode,
    ) -> EndReason {
        let (status_tx, status) = watch::channel(Status::default());
        let found_none = live
            .look
            .as_ref()
            .is_some_and(|look| look.active().is_none());
        let (game_tx, mut game) = watch::channel(if found_none {
            GameLink::NoGame
        } else {
            GameLink::Waiting
        });
        let first = live.look.as_ref().map(Look::reading);
        self.reading.send_replace(first.unwrap_or_default());
        let mut reading = self.reading.subscribe();
        self.about.send_modify(|about| {
            about.no_game = no_game(*game.borrow());
            about.channel = reading.borrow().channel();
            about.new_identity = session.is_new();
        });
        // `None` until the first write has had an outcome.
        let (hub_tx, mut hub) = watch::channel(None);
        let upload_ended = self.uploading.subscribe();
        let mut leaving = session.clone();
        let upload = upload(
            session,
            op.clone(),
            status,
            self.about.subscribe(),
            self.stop.clone(),
            hub_tx.clone(),
            self.log.clone(),
        );
        // A task of its own, because reading a long log keeps the live loop busy for seconds, and
        // because it has to leave the op even when the live loop fails. It ends by `stop` alone.
        let uploading = self.uploading;
        let upload = tokio::spawn(async move {
            let _uploading = uploading;
            upload.await
        });
        let feed = Feed {
            status: status_tx,
            game: game_tx.clone(),
            reading: self.reading.clone(),
            recording: self.recording,
        };
        let out = None::<io::Stdout>;
        let live = run(live, out, recording, Some(feed), closed(upload_ended));
        let mut live = std::pin::pin!(live);
        let result = loop {
            tokio::select! {
                biased;
                result = &mut live => break result,
                // The senders are held here until the loop has ended.
                _ = game.changed() => {}
                _ = reading.changed() => {}
                _ = hub.changed() => {}
            }
            let now_game = *game.borrow_and_update();
            let now_channel = reading.borrow_and_update().channel();
            self.about.send_if_modified(|about| {
                let why = no_game(now_game);
                let changed = about.no_game != why || about.channel != now_channel;
                about.no_game = why;
                about.channel.clone_from(&now_channel);
                changed
            });
            if let Some(now_hub) = *hub.borrow_and_update() {
                let now = ShareState::Sharing {
                    game: now_game,
                    channel: now_channel,
                    hub: now_hub,
                };
                let changed = *self.state.borrow() != now;
                if changed {
                    self.log.note(&Event::State(&now));
                    self.state.send_replace(now);
                }
            }
        };
        // Also leave when the live loop ended by itself.
        self.stop.now();
        let end = upload.await;
        if end.is_err() {
            // The upload failed without leaving.
            let _ = timeout(LEAVE_WAIT, leaving.leave(&op)).await;
        }
        drop((game_tx, hub_tx));
        if let Err(error) = &result {
            self.log.note(&Event::Broken(IoCode::from(error)));
        }
        match (end, result) {
            (Ok(End::OpEnded), _) => EndReason::OpEnded,
            (Ok(End::NoSuchOp), _) => EndReason::NoSuchOp,
            (Ok(End::SignedOut), _) => EndReason::Failed(SIGNED_OUT.to_owned()),
            (Ok(End::Left), Ok(())) => EndReason::Left,
            (Ok(End::LeftUnconfirmed), Ok(())) => EndReason::LeftUnconfirmed,
            (Ok(End::Left | End::LeftUnconfirmed), Err(error)) => {
                EndReason::Failed(format!("VerseTAK stopped sharing: {error}."))
            }
            (Err(_), _) => EndReason::Failed(BROKEN.to_owned()),
        }
    }
}

/// How the slow record says that the game is not connected.
fn no_game(game: GameLink) -> Option<NoGame> {
    match game {
        GameLink::Live => None,
        GameLink::Waiting => Some(NoGame::Silent),
        GameLink::NoPassphrase => Some(NoGame::TelemetryOff),
        GameLink::Refused => Some(NoGame::Refused),
        GameLink::NoGame => Some(NoGame::NotFound),
    }
}

async fn upload(
    session: Session,
    op: OpCode,
    mut status: watch::Receiver<Status>,
    about: watch::Receiver<About>,
    stop: Stop,
    hub: watch::Sender<Option<HubLink>>,
    log: Log,
) -> End {
    // The first status comes when the log so far has been read; before it there is no name to show.
    tokio::select! {
        biased;
        () = stop.clone().wait() => return End::Left,
        _ = status.changed() => {}
    }
    let report = |state| {
        say!("{}", hub_line(&state));
        log.note(&Event::Hub(&state));
        match state {
            HubState::Connected => hub.send_replace(Some(HubLink::Taking)),
            HubState::Retrying(error) => hub.send_replace(Some(if error.is_rejection() {
                HubLink::Refusing
            } else {
                HubLink::Silent
            })),
            HubState::LeaveFailed(_) => None,
        };
    };
    let end = publish(
        session,
        op,
        status,
        about,
        AGENT_VERSION,
        stop.wait(),
        report,
    )
    .await;
    log.note(&Event::Left(end));
    end
}

/// The line printed when the hub connection changes.
pub(crate) fn hub_line(state: &HubState) -> String {
    match state {
        HubState::Connected => "hub: connected".to_owned(),
        HubState::Retrying(HubError::Offline(_) | HubError::TimedOut) => {
            "hub: no connection, retrying".to_owned()
        }
        HubState::Retrying(error) => format!("hub: {error}, retrying"),
        HubState::LeaveFailed(error) => format!("hub: could not leave: {error}"),
    }
}

/// Creates this session's recording in `folder`.
fn create_recording(folder: &Path, game_dir: Option<&Path>) -> io::Result<Recorder> {
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
    // A file in the folder, so that a link straight to a game folder counts too.
    let file = folder.join("session.jsonl");
    if let Some(reason) = config::game_folder_refusal("the recording", &file, game_dir)? {
        return Err(io::Error::other(reason));
    }
    let (recorder, path) = new_recording(folder, &stamp)?;
    say!("Recording to {}", path.display());
    Ok(recorder)
}

/// `session-<stamp>.jsonl`, or with `-2`, `-3`, ... when that is taken.
fn new_recording(folder: &Path, stamp: &str) -> io::Result<(Recorder, PathBuf)> {
    let mut n = 1;
    loop {
        let name = match n {
            1 => format!("session-{stamp}.jsonl"),
            n => format!("session-{stamp}-{n}.jsonl"),
        };
        let path = folder.join(name);
        match Recorder::create(&path) {
            Ok(recorder) => return Ok((recorder, path)),
            // Also what a *file* in the folder's place gives, so this has to end.
            Err(error) if error.kind() == ErrorKind::AlreadyExists && n < SAME_SECOND => n += 1,
            Err(error) => return Err(error),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ending() -> (Ending, watch::Receiver<ShareState>, Stop) {
        let sharing = ShareState::Sharing {
            game: GameLink::Live,
            channel: None,
            hub: HubLink::Taking,
        };
        let (state, states) = watch::channel(sharing);
        let stop = Stop::new();
        let ending = Ending {
            state,
            stop: stop.clone(),
            reason: None,
            log: Log::default(),
        };
        (ending, states, stop)
    }

    #[tokio::test(start_paused = true)]
    async fn a_session_that_panics_leaves_and_then_says_that_it_failed() {
        let (ending, mut states, stop) = ending();
        let (uploading, upload_ended) = watch::channel(());
        let (left, mut has_left) = watch::channel(false);
        tokio::spawn(async move {
            let _uploading = uploading;
            stop.wait().await;
            tokio::time::sleep(Duration::from_secs(2)).await;
            left.send_replace(true);
        });
        let body = async { panic!("invented for this test") };
        tokio::spawn(supervise(body, upload_ended, ending));
        states.changed().await.expect("a last state");
        let last = states.borrow_and_update().clone();
        assert_eq!(last, ShareState::Ended(EndReason::Failed(BROKEN.into())));
        assert!(*has_left.borrow_and_update(), "the upload left first");
        assert!(states.changed().await.is_err(), "nothing after the last");
    }

    #[tokio::test]
    async fn a_session_that_is_cut_off_still_has_a_last_state() {
        for stopped in [true, false] {
            let (ending, mut states, stop) = ending();
            let (_uploading, upload_ended) = watch::channel(());
            let task = tokio::spawn(supervise(std::future::pending(), upload_ended, ending));
            tokio::task::yield_now().await;
            if stopped {
                stop.now();
            }
            task.abort();
            states.changed().await.expect("a last state");
            let reason = if stopped {
                EndReason::LeftUnconfirmed
            } else {
                EndReason::Failed(BROKEN.into())
            };
            assert_eq!(*states.borrow(), ShareState::Ended(reason));
        }
    }

    #[test]
    fn a_taken_recording_name_gets_the_next_number() {
        let dir = tempfile::tempdir().expect("temp dir");
        let folder = dir.path().join("recordings");
        for name in [
            "session-20261222-200000.jsonl",
            "session-20261222-200000-2.jsonl",
            "session-20261222-200000-3.jsonl",
        ] {
            let (_, path) = new_recording(&folder, "20261222-200000").expect("a new file");
            assert_eq!(path, folder.join(name));
        }
    }

    #[test]
    fn a_recordings_folder_that_cannot_be_made_is_an_error() {
        let dir = tempfile::tempdir().expect("temp dir");
        let folder = dir.path().join("recordings");
        std::fs::write(&folder, "a file").expect("file");
        assert!(new_recording(&folder, "20261222-200000").is_err());
    }

    #[test]
    fn hub_lines() {
        assert_eq!(hub_line(&HubState::Connected), "hub: connected");
        for lost in [HubError::Offline("x".into()), HubError::TimedOut] {
            let line = hub_line(&HubState::Retrying(lost));
            assert_eq!(line, "hub: no connection, retrying");
        }
        let refused = HubState::Retrying(HubError::Refused);
        assert_eq!(
            hub_line(&refused),
            "hub: the hub refused the request, retrying"
        );
    }
}
