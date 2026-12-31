//! The telemetry client against local test servers, and passphrase discovery against fixture
//! profiles. No test here touches port 2942 except `live_game_smoke`, which is `#[ignore]`d.

use std::{
    fs,
    future::Future,
    net::{Ipv4Addr, Ipv6Addr, SocketAddr},
    path::{Path, PathBuf},
    pin::Pin,
    time::{Duration, Instant, SystemTime},
};

use sc_telemetry_mock::{MockServer, sample_frame_heart_rate, sample_frames};
use sc_telemetry_proto::v1::{
    ListTriggerableActionsRequest, ListTriggerableActionsResponse, TelemetryStreamRequest,
    TriggerGameActionRequest, TriggerGameActionResponse,
    game_telemetry_service_server::{GameTelemetryService, GameTelemetryServiceServer},
};
use tokio::{net::TcpListener, sync::oneshot};
use tokio_stream::{Stream, StreamExt, wrappers::TcpListenerStream};
use tonic::{Code, Request, Response, Status, transport::Server};
use vt_telemetry::{
    ConnectError, PORT, TelemetryConfig, TelemetryStreamResponse, connect, connect_at,
    discover_passphrase,
};

/// Invented for these tests; not anyone's real passphrase.
const PASS: &str = "invented-test-words";
/// The invented passphrase inside `tests\fixtures\attributes.xml`.
const FIXTURE_PASS: &str = "invented-fixture-words";
const GUARD: Duration = Duration::from_secs(15);

fn cfg(passphrase: &str) -> TelemetryConfig {
    TelemetryConfig {
        passphrase: passphrase.to_owned(),
    }
}

/// Fails the test instead of hanging it.
async fn guarded<T>(what: &str, fut: impl Future<Output = T>) -> T {
    tokio::time::timeout(GUARD, fut)
        .await
        .unwrap_or_else(|_| panic!("{what} did not finish within {GUARD:?}"))
}

/// A port that nothing listens on, on either loopback address.
fn free_port() -> u16 {
    loop {
        let v4 = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("bind v4");
        let port = v4.local_addr().expect("v4 addr").port();
        if port != PORT && std::net::TcpListener::bind((Ipv6Addr::LOCALHOST, port)).is_ok() {
            return port;
        }
    }
}

fn rates(frames: &[TelemetryStreamResponse]) -> Vec<f32> {
    frames.iter().filter_map(sample_frame_heart_rate).collect()
}

// ---- a minimal scripted server, for what the mock cannot express ----
// (the mock binds 127.0.0.1 only and always opens the stream before refusing)

#[derive(Clone)]
enum Script {
    Frames(Vec<TelemetryStreamResponse>),
    Refuse(Code),
}

struct Scripted(Script);

type FrameStream = Pin<Box<dyn Stream<Item = Result<TelemetryStreamResponse, Status>> + Send>>;

#[tonic::async_trait]
impl GameTelemetryService for Scripted {
    type TelemetryStreamStream = FrameStream;

    async fn telemetry_stream(
        &self,
        _request: Request<TelemetryStreamRequest>,
    ) -> Result<Response<FrameStream>, Status> {
        match &self.0 {
            Script::Frames(frames) => Ok(Response::new(Box::pin(tokio_stream::iter(
                frames.clone().into_iter().map(Ok),
            )))),
            Script::Refuse(code) => Err(Status::new(*code, "scripted refusal")),
        }
    }

    async fn trigger_game_action(
        &self,
        _request: Request<TriggerGameActionRequest>,
    ) -> Result<Response<TriggerGameActionResponse>, Status> {
        Err(Status::unimplemented("not used by VerseTAK"))
    }

    async fn list_triggerable_actions(
        &self,
        _request: Request<ListTriggerableActionsRequest>,
    ) -> Result<Response<ListTriggerableActionsResponse>, Status> {
        Err(Status::unimplemented("not used by VerseTAK"))
    }
}

/// Serves `script` on an ephemeral port of `ip`; the server stops when the sender drops.
async fn serve(ip: std::net::IpAddr, script: Script) -> (u16, oneshot::Sender<()>) {
    let listener = TcpListener::bind(SocketAddr::new(ip, 0))
        .await
        .expect("bind scripted server");
    let port = listener.local_addr().expect("scripted addr").port();
    let (stop, stopped) = oneshot::channel::<()>();
    tokio::spawn(
        Server::builder()
            .add_service(GameTelemetryServiceServer::new(Scripted(script)))
            .serve_with_incoming_shutdown(TcpListenerStream::new(listener), async {
                let _ = stopped.await;
            }),
    );
    (port, stop)
}

// ---- client ----

#[tokio::test]
async fn connects_and_receives_frames() {
    let mock = MockServer::builder()
        .frames(sample_frames(3))
        .interval(Duration::from_millis(1))
        .end_stream()
        .passphrase(PASS)
        .start()
        .await;
    let stream = guarded("connect", connect_at(mock.addr().port(), &cfg(PASS)))
        .await
        .expect("connects with the right passphrase");
    let frames: Vec<_> = guarded("read", stream.collect::<Vec<_>>()).await;
    let frames: Vec<_> = frames
        .into_iter()
        .map(|f| f.expect("no stream error"))
        .collect();
    assert_eq!(rates(&frames), vec![60.0, 61.0, 62.0]);
}

#[tokio::test]
async fn wrong_passphrase_is_bad_passphrase() {
    let mock = MockServer::builder()
        .frames(sample_frames(1))
        .interval(Duration::from_millis(1))
        .passphrase(PASS)
        .start()
        .await;
    let result = guarded(
        "connect",
        connect_at(mock.addr().port(), &cfg("wrong-words")),
    )
    .await;
    assert_eq!(result.err(), Some(ConnectError::BadPassphrase));
}

#[tokio::test]
async fn nothing_listening_is_not_running() {
    let port = free_port();
    let result = guarded("connect", connect_at(port, &cfg(PASS))).await;
    assert_eq!(result.err(), Some(ConnectError::NotRunning));
}

#[tokio::test]
async fn server_only_on_ipv6_loopback_is_reached() {
    let (port, _stop) = serve(Ipv6Addr::LOCALHOST.into(), Script::Frames(sample_frames(2))).await;
    assert!(
        std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_ok(),
        "IPv4 loopback must be free for this test"
    );
    let stream = guarded("connect", connect_at(port, &cfg(PASS)))
        .await
        .expect("falls back to [::1]");
    let frames: Vec<_> = guarded("read", stream.collect::<Vec<_>>()).await;
    let frames: Vec<_> = frames
        .into_iter()
        .map(|f| f.expect("no stream error"))
        .collect();
    assert_eq!(rates(&frames), vec![60.0, 61.0]);
}

#[tokio::test]
async fn stream_end_is_reported_as_end_not_panic() {
    let mock = MockServer::builder()
        .frames(sample_frames(2))
        .interval(Duration::from_millis(1))
        .end_stream()
        .passphrase(PASS)
        .start()
        .await;
    let mut stream = guarded("connect", connect_at(mock.addr().port(), &cfg(PASS)))
        .await
        .expect("connects");
    assert!(matches!(guarded("1st", stream.next()).await, Some(Ok(_))));
    assert!(matches!(guarded("2nd", stream.next()).await, Some(Ok(_))));
    assert!(guarded("end", stream.next()).await.is_none());
    assert!(guarded("after end", stream.next()).await.is_none());
}

#[tokio::test]
async fn stream_that_ends_before_any_frame_is_empty_not_error() {
    let mock = MockServer::builder().end_stream().start().await;
    let stream = guarded("connect", connect_at(mock.addr().port(), &cfg(PASS)))
        .await
        .expect("a clean end is not an error");
    assert_eq!(guarded("read", stream.collect::<Vec<_>>()).await, vec![]);
}

#[tokio::test]
async fn unavailable_is_telemetry_off() {
    let (port, _stop) = serve(
        Ipv4Addr::LOCALHOST.into(),
        Script::Refuse(Code::Unavailable),
    )
    .await;
    let result = guarded("connect", connect_at(port, &cfg(PASS))).await;
    assert_eq!(result.err(), Some(ConnectError::TelemetryOff));
}

#[tokio::test]
async fn unauthenticated_at_call_is_bad_passphrase() {
    let (port, _stop) = serve(
        Ipv4Addr::LOCALHOST.into(),
        Script::Refuse(Code::Unauthenticated),
    )
    .await;
    let result = guarded("connect", connect_at(port, &cfg(PASS))).await;
    assert_eq!(result.err(), Some(ConnectError::BadPassphrase));
}

#[tokio::test]
async fn resource_exhausted_is_other() {
    let (port, _stop) = serve(
        Ipv4Addr::LOCALHOST.into(),
        Script::Refuse(Code::ResourceExhausted),
    )
    .await;
    let result = guarded("connect", connect_at(port, &cfg(PASS))).await;
    assert!(
        matches!(result.err(), Some(ConnectError::Other(_))),
        "RESOURCE_EXHAUSTED maps to Other"
    );
}

#[tokio::test]
async fn error_mid_stream_uses_the_same_mapping() {
    let mock = MockServer::builder()
        .frames(sample_frames(1))
        .interval(Duration::from_millis(1))
        .abort()
        .passphrase(PASS)
        .start()
        .await;
    let mut stream = guarded("connect", connect_at(mock.addr().port(), &cfg(PASS)))
        .await
        .expect("connects");
    assert!(matches!(guarded("frame", stream.next()).await, Some(Ok(_))));
    assert_eq!(
        guarded("error", stream.next()).await,
        Some(Err(ConnectError::TelemetryOff))
    );
}

#[tokio::test]
async fn passphrase_is_sent_and_never_in_errors_or_debug() {
    let mock = MockServer::builder()
        .frames(sample_frames(1))
        .passphrase(PASS)
        .start()
        .await;
    let wrong = "leaky-canary-words";
    let error = guarded("connect", connect_at(mock.addr().port(), &cfg(wrong)))
        .await
        .err()
        .expect("refused");
    assert!(!format!("{error:?}").contains(wrong));
    assert!(!format!("{:?}", cfg(wrong)).contains(wrong));

    let not_header_text = cfg("bad\nwords");
    let error = guarded("connect", connect_at(mock.addr().port(), &not_header_text))
        .await
        .err()
        .expect("a passphrase that is not header text is refused");
    assert!(!format!("{error:?}").contains("words"));
}

// ---- passphrase discovery ----

/// A throwaway channel folder under the system temp dir, removed on drop.
struct GameDir(PathBuf);

impl GameDir {
    fn new(name: &str) -> Self {
        let dir =
            std::env::temp_dir().join(format!("versetak-passphrase-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("temp dir");
        Self(dir)
    }

    /// Writes `user\client\<client>\Profiles\default\attributes.xml`, aged `age_secs`.
    fn profile(&self, client: &str, xml: &str, age_secs: u64) -> PathBuf {
        let dir = self
            .0
            .join("user")
            .join("client")
            .join(client)
            .join("Profiles")
            .join("default");
        fs::create_dir_all(&dir).expect("profile dir");
        let file = dir.join("attributes.xml");
        fs::write(&file, xml).expect("write profile");
        fs::File::options()
            .write(true)
            .open(&file)
            .and_then(|f| f.set_modified(SystemTime::now() - Duration::from_secs(age_secs)))
            .expect("set mtime");
        file
    }
}

impl Drop for GameDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn fixture() -> String {
    fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/attributes.xml"))
        .expect("fixture")
}

fn row(value: &str) -> String {
    format!(
        "<Attributes Version=\"35\">\n <Attr name=\"GameTelemetryPassphrase\" value=\"{value}\"/>\n</Attributes>\n"
    )
}

#[test]
fn discovers_passphrase_from_profile_fixture() {
    let game = GameDir::new("fixture");
    game.profile("0", &fixture(), 0);
    assert_eq!(discover_passphrase(&game.0).as_deref(), Some(FIXTURE_PASS));
}

#[test]
fn missing_profile_is_none() {
    let game = GameDir::new("missing");
    assert_eq!(discover_passphrase(&game.0), None);
    assert_eq!(discover_passphrase(&game.0.join("no-such-channel")), None);
}

#[test]
fn malformed_profile_is_none() {
    let game = GameDir::new("malformed");
    game.profile("0", "<Attributes><Attr name=\"GameTelemetryPass", 0);
    assert_eq!(discover_passphrase(&game.0), None);
}

#[test]
fn empty_or_unprintable_value_is_none() {
    let game = GameDir::new("unprintable");
    game.profile("0", &row("   "), 0);
    assert_eq!(discover_passphrase(&game.0), None);
    game.profile("0", &row("pilot-\u{e9}"), 0);
    assert_eq!(discover_passphrase(&game.0), None);
}

#[test]
fn value_is_unescaped_and_trimmed() {
    let game = GameDir::new("escaped");
    game.profile("0", &row(" pilot&amp;wing "), 0);
    assert_eq!(discover_passphrase(&game.0).as_deref(), Some("pilot&wing"));
}

#[test]
fn newest_profile_with_a_valid_passphrase_wins() {
    let game = GameDir::new("newest");
    game.profile("0", &row("older-words"), 600);
    game.profile("1", &row("newer-words"), 60);
    game.profile("2", &row("pilot-\u{e9}"), 0);
    assert_eq!(discover_passphrase(&game.0).as_deref(), Some("newer-words"));
}

// ---- manual check against the real game ----

/// The stock LIVE channel folder; `VERSETAK_GAME_DIR` overrides it.
const DEFAULT_GAME_DIR: &str = r"C:\Program Files\Roberts Space Industries\StarCitizen\LIVE";

/// The error's variant name only: `Other` carries the game's free text, which is not printed.
fn variant(error: &ConnectError) -> &'static str {
    match error {
        ConnectError::NotRunning => "NotRunning",
        ConnectError::TelemetryOff => "TelemetryOff",
        ConnectError::BadPassphrase => "BadPassphrase",
        ConnectError::Other(_) => "Other",
    }
}

#[tokio::test]
#[ignore = "talks to the running game on this PC; run by hand"]
async fn live_game_smoke() {
    let (game_dir, which) = match std::env::var_os("VERSETAK_GAME_DIR") {
        Some(dir) => (PathBuf::from(dir), "override"),
        None => (PathBuf::from(DEFAULT_GAME_DIR), "default"),
    };
    println!("game dir: {which}");
    let Some(passphrase) = discover_passphrase(&game_dir) else {
        println!("passphrase found: no");
        return;
    };
    println!("passphrase found: yes (length {})", passphrase.len());

    let answers = |ip: std::net::IpAddr| {
        std::net::TcpStream::connect_timeout(&SocketAddr::new(ip, PORT), Duration::from_secs(2))
            .is_ok()
    };
    println!(
        "listening: 127.0.0.1:{PORT} {} / [::1]:{PORT} {}",
        if answers(Ipv4Addr::LOCALHOST.into()) {
            "yes"
        } else {
            "no"
        },
        if answers(Ipv6Addr::LOCALHOST.into()) {
            "yes"
        } else {
            "no"
        },
    );

    let mut stream = match connect(&TelemetryConfig { passphrase }).await {
        Ok(stream) => stream,
        Err(error) => {
            println!("connect: {}", variant(&error));
            return;
        }
    };
    let deadline = Instant::now() + Duration::from_secs(2);
    let mut count = 0usize;
    let mut first: Option<TelemetryStreamResponse> = None;
    let mut ended = None;
    while let Ok(next) = tokio::time::timeout_at(deadline.into(), stream.next()).await {
        match next {
            Some(Ok(frame)) => {
                count += 1;
                first.get_or_insert(frame);
            }
            Some(Err(error)) => {
                ended = Some(variant(&error).to_owned());
                break;
            }
            None => {
                ended = Some("end of stream".to_owned());
                break;
            }
        }
    }
    println!("frames in 2 s: {count}");
    if let Some(error) = ended {
        println!("stream stopped early: {error}");
    }
    if let Some(frame) = first {
        let actor = frame.actor.as_ref();
        let state = actor.and_then(|a| a.state.as_ref());
        println!(
            "first frame: actor {}, vitals {}, location {}",
            actor.is_some(),
            actor.and_then(|a| a.vitals.as_ref()).is_some(),
            state.and_then(|s| s.location.as_ref()).is_some(),
        );
    }
}
