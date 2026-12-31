//! The game's local telemetry stream, read with the player's passphrase.
//!
//! Only `TelemetryStream` is called, on loopback only: `127.0.0.1` first, then `[::1]` (the game
//! can bind the port on `::` alone). Each call sends `authorization: Bearer <passphrase>`, marked
//! sensitive. The passphrase is never logged, printed, or put in an error.

use std::{
    error::Error as StdError,
    fmt, io,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    time::Duration,
};

use sc_telemetry_proto::v1::{
    TelemetryStreamRequest, TelemetryStreamResponse,
    game_telemetry_service_client::GameTelemetryServiceClient,
};
use tokio_stream::{Stream, StreamExt};
use tonic::{
    Code, Request, Status,
    metadata::{Ascii, MetadataValue},
    transport::{Channel, Endpoint},
};

/// The game's telemetry port, on loopback.
pub const PORT: u16 = 2942;

/// How long one loopback address may take to accept the connection. A refused loopback connect
/// takes about 2 s per address on Windows; this must outlast that, or "game not running" would be
/// reported as `Other`.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);

/// How long the game may take, once connected, to send response headers plus the first frame.
const FIRST_FRAME_TIMEOUT: Duration = Duration::from_secs(10);

/// What the client needs to read telemetry. Host and port are fixed (loopback, [`PORT`]).
#[derive(Clone)]
pub struct TelemetryConfig {
    /// The passphrase the game shows in its options. `Debug` never shows it.
    pub passphrase: String,
}

impl fmt::Debug for TelemetryConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("TelemetryConfig")
            .field("passphrase", &"<redacted>")
            .finish()
    }
}

/// Why telemetry could not be read. The same mapping applies at connect time and mid-stream.
#[derive(Debug, Clone, PartialEq)]
pub enum ConnectError {
    /// Connection refused on both loopback addresses: the game is not running.
    NotRunning,
    /// gRPC `UNAVAILABLE`: telemetry is off, or the game has not generated a passphrase yet.
    TelemetryOff,
    /// gRPC `UNAUTHENTICATED`: wrong or missing passphrase.
    BadPassphrase,
    /// Anything else, including `RESOURCE_EXHAUSTED` (the game locks out for up to a second after
    /// wrong passphrases; the caller's retry delay covers it). Never contains the passphrase.
    Other(String),
}

/// Connects to the game on [`PORT`]. See [`connect_at`].
pub async fn connect(
    cfg: &TelemetryConfig,
) -> Result<
    impl Stream<Item = Result<TelemetryStreamResponse, ConnectError>> + Send + Unpin + use<>,
    ConnectError,
> {
    connect_at(PORT, cfg).await
}

/// Tries `127.0.0.1:<port>` then `[::1]:<port>` and opens the telemetry stream.
///
/// Waits for the stream's first message, so a refused passphrase is an `Err` here rather than
/// the stream's first item. If headers plus the first message take longer than 10 s, returns
/// `Other("no telemetry received")`. On success yields raw responses until the stream ends (`None`); a
/// clean end is not an error.
pub async fn connect_at(
    port: u16,
    cfg: &TelemetryConfig,
) -> Result<
    impl Stream<Item = Result<TelemetryStreamResponse, ConnectError>> + Send + Unpin + use<>,
    ConnectError,
> {
    connect_with(port, cfg, FIRST_FRAME_TIMEOUT).await
}

/// [`connect_at`] with the bound on response headers plus first frame passed in, so tests can
/// use a short one.
async fn connect_with(
    port: u16,
    cfg: &TelemetryConfig,
    first_frame_timeout: Duration,
) -> Result<
    impl Stream<Item = Result<TelemetryStreamResponse, ConnectError>> + Send + Unpin + use<>,
    ConnectError,
> {
    let authorization = bearer(&cfg.passphrase)?;
    let mut client = GameTelemetryServiceClient::new(dial(port).await?);

    let mut request = Request::new(TelemetryStreamRequest {});
    request
        .metadata_mut()
        .insert("authorization", authorization);
    let (streaming, first) = tokio::time::timeout(first_frame_timeout, async {
        let mut streaming = client
            .telemetry_stream(request)
            .await
            .map_err(from_status)?
            .into_inner();
        let first = streaming.message().await.map_err(from_status)?;
        Ok::<_, ConnectError>((streaming, first))
    })
    .await
    .map_err(|_| ConnectError::Other("no telemetry received".into()))??;

    // The closure owns the client, so the channel lives exactly as long as the stream.
    let rest = streaming.map(move |item| {
        let _keep_channel = &client;
        item.map_err(from_status)
    });
    Ok(tokio_stream::iter(first.map(Ok)).chain(rest))
}

fn bearer(passphrase: &str) -> Result<MetadataValue<Ascii>, ConnectError> {
    let mut value = MetadataValue::try_from(format!("Bearer {passphrase}"))
        .map_err(|_| ConnectError::Other("the passphrase is not valid header text".to_owned()))?;
    value.set_sensitive(true);
    Ok(value)
}

async fn dial(port: u16) -> Result<Channel, ConnectError> {
    let mut last_other = None;
    for ip in [
        IpAddr::V4(Ipv4Addr::LOCALHOST),
        IpAddr::V6(Ipv6Addr::LOCALHOST),
    ] {
        let endpoint = Endpoint::from_shared(format!("http://{}", SocketAddr::new(ip, port)))
            .map_err(|error| ConnectError::Other(describe(&error)))?
            .connect_timeout(CONNECT_TIMEOUT);
        match endpoint.connect().await {
            Ok(channel) => return Ok(channel),
            Err(error) if is_refused(&error) => {}
            Err(error) => last_other = Some(describe(&error)),
        }
    }
    Err(last_other.map_or(ConnectError::NotRunning, ConnectError::Other))
}

fn from_status(status: Status) -> ConnectError {
    match status.code() {
        Code::Unavailable => ConnectError::TelemetryOff,
        Code::Unauthenticated => ConnectError::BadPassphrase,
        code => ConnectError::Other(format!("{code:?}: {}", status.message())),
    }
}

fn is_refused(error: &(dyn StdError + 'static)) -> bool {
    let mut cause = Some(error);
    while let Some(error) = cause {
        if error
            .downcast_ref::<io::Error>()
            .is_some_and(|io| io.kind() == io::ErrorKind::ConnectionRefused)
        {
            return true;
        }
        cause = error.source();
    }
    false
}

fn describe(error: &(dyn StdError + 'static)) -> String {
    let mut text = error.to_string();
    let mut cause = error.source();
    while let Some(error) = cause {
        text.push_str(": ");
        text.push_str(&error.to_string());
        cause = error.source();
    }
    text
}

#[cfg(test)]
mod tests {
    use std::{net::Ipv4Addr, pin::Pin, time::Instant};

    use sc_telemetry_proto::v1::{
        ListTriggerableActionsRequest, ListTriggerableActionsResponse, TriggerGameActionRequest,
        TriggerGameActionResponse,
        game_telemetry_service_server::{GameTelemetryService, GameTelemetryServiceServer},
    };
    use tokio::{net::TcpListener, sync::oneshot};
    use tokio_stream::wrappers::TcpListenerStream;
    use tonic::{Response, transport::Server};

    use super::*;

    /// Accepts the stream, then never sends a frame.
    struct Silent;

    type FrameStream = Pin<Box<dyn Stream<Item = Result<TelemetryStreamResponse, Status>> + Send>>;

    #[tonic::async_trait]
    impl GameTelemetryService for Silent {
        type TelemetryStreamStream = FrameStream;

        async fn telemetry_stream(
            &self,
            _request: Request<TelemetryStreamRequest>,
        ) -> Result<Response<FrameStream>, Status> {
            Ok(Response::new(Box::pin(tokio_stream::pending())))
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

    #[tokio::test]
    async fn silent_stream_times_out_with_a_defined_error() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .expect("bind");
        let port = listener.local_addr().expect("addr").port();
        assert_ne!(port, PORT);
        let (_stop, stopped) = oneshot::channel::<()>();
        tokio::spawn(
            Server::builder()
                .add_service(GameTelemetryServiceServer::new(Silent))
                .serve_with_incoming_shutdown(TcpListenerStream::new(listener), async {
                    let _ = stopped.await;
                }),
        );

        let cfg = TelemetryConfig {
            passphrase: "invented-test-words".to_owned(),
        };
        let bound = Duration::from_millis(300);
        let started = Instant::now();
        let result = tokio::time::timeout(Duration::from_secs(10), connect_with(port, &cfg, bound))
            .await
            .expect("connect_with returns instead of hanging");
        assert_eq!(
            result.err(),
            Some(ConnectError::Other("no telemetry received".into()))
        );
        assert!(started.elapsed() >= bound);
    }

    #[test]
    fn the_real_bound_is_ten_seconds() {
        assert_eq!(FIRST_FRAME_TIMEOUT, Duration::from_secs(10));
    }
}
