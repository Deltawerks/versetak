//! The telemetry follower: connects, forwards responses, reports each loss and retries forever
//! (2 s, doubling to a 15 s ceiling, reset by a response).

use std::path::PathBuf;
use std::pin::pin;
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::{Notify, mpsc};
use tokio::task::{JoinHandle, spawn_blocking};
use tokio::time::sleep;
use tokio_stream::StreamExt;
use vt_telemetry::{ConnectError, TelemetryConfig, TelemetryStreamResponse, connect_at};

use crate::game_dir::{FOLDER_LIMIT, Install, Installs, Look, Reading};
use crate::log::{Event, Log};
use crate::run::{GameLink, Passphrase, now_ms};

/// No telemetry response for this long counts as the stream ending.
const IDLE: Duration = Duration::from_secs(10);
const BACKOFF_START: Duration = Duration::from_secs(2);
const BACKOFF_MAX: Duration = Duration::from_secs(15);

/// Why telemetry stopped.
#[derive(Debug)]
pub(crate) enum Loss {
    /// The folders have not answered yet, so nobody knows which install is active.
    Looking,
    /// The person chose a folder, and the install to read is another one now.
    Chosen,
    /// There is no game folder, so there is nothing to connect with.
    NoGame,
    /// The game's profile holds no passphrase, so there is nothing to connect with.
    NoPassphrase,
    Connect(ConnectError),
    /// The stream ended before any response arrived.
    Ended,
    Idle,
    /// The stream failed or ended after at least one response on that connection: most often
    /// the game exited or crashed, whatever error the connection reported.
    Dropped,
}

impl Loss {
    /// How a loss on a connection that has already delivered `received` responses is reported.
    fn on_connection(self, received: bool) -> Loss {
        match self {
            Loss::Connect(_) | Loss::Ended if received => Loss::Dropped,
            loss => loss,
        }
    }

    /// Which case this is; each case is reported once until telemetry comes back.
    pub(crate) fn case(&self) -> u8 {
        match self {
            Loss::Connect(ConnectError::NotRunning) => 0,
            Loss::Connect(ConnectError::TelemetryOff) => 1,
            Loss::Connect(ConnectError::BadPassphrase) => 2,
            Loss::Connect(ConnectError::Other(_)) => 3,
            Loss::Ended => 4,
            Loss::Idle => 5,
            Loss::Dropped => 6,
            Loss::NoPassphrase => 7,
            Loss::NoGame => 8,
            Loss::Looking => 9,
            Loss::Chosen => 10,
        }
    }

    /// How the connection to the game is after this loss.
    pub(crate) fn link(&self) -> GameLink {
        match self {
            Loss::NoPassphrase | Loss::Connect(ConnectError::TelemetryOff) => {
                GameLink::NoPassphrase
            }
            Loss::Connect(ConnectError::BadPassphrase) => GameLink::Refused,
            Loss::NoGame => GameLink::NoGame,
            _ => GameLink::Waiting,
        }
    }

    /// The fixed reason written to a `lost` record.
    pub(crate) fn why(&self) -> &'static str {
        match self {
            Loss::Connect(ConnectError::NotRunning) => "not_running",
            Loss::Connect(ConnectError::TelemetryOff) => "telemetry_off",
            Loss::Connect(ConnectError::BadPassphrase) => "bad_passphrase",
            Loss::Connect(ConnectError::Other(_)) => "other",
            Loss::Ended | Loss::Dropped => "ended",
            Loss::Idle => "idle",
            Loss::NoPassphrase => "no_passphrase",
            Loss::NoGame => "no_game",
            Loss::Looking => "looking",
            Loss::Chosen => "chosen",
        }
    }

    pub(crate) fn message(&self, port: u16) -> String {
        let what = match self {
            Loss::Connect(ConnectError::NotRunning) => {
                format!("game not running (nothing on loopback port {port})")
            }
            Loss::Connect(ConnectError::TelemetryOff) => {
                "telemetry is off in the game, or it has no passphrase yet".to_owned()
            }
            Loss::Connect(ConnectError::BadPassphrase) => {
                "the game refused the passphrase (check Options \u{203a} Comms)".to_owned()
            }
            // The client guarantees this text never holds the passphrase. It can come from the
            // server, so its control characters are escaped.
            Loss::Connect(ConnectError::Other(text)) => {
                crate::text::escape_control(text).into_owned()
            }
            Loss::NoPassphrase => {
                "the game has made no passphrase; turn on Game Telemetry in the game \
                 (Options \u{203a} Comms, FOIP, VR & Head Tracking), then restart the game"
                    .to_owned()
            }
            Loss::NoGame => "Star Citizen was not found".to_owned(),
            Loss::Chosen => "another game folder was chosen".to_owned(),
            Loss::Looking => "still looking for the game's folder".to_owned(),
            Loss::Ended => "the stream ended".to_owned(),
            Loss::Idle => format!("no telemetry for {} s", IDLE.as_secs()),
            Loss::Dropped => "connection to the game dropped".to_owned(),
        };
        format!("telemetry: {what}; retrying")
    }
}

pub(crate) enum TelEvent {
    /// From here on this is what is read.
    Reading {
        at_ms: u64,
        reading: Reading,
    },
    Response {
        at_ms: u64,
        response: Box<TelemetryStreamResponse>,
    },
    Lost {
        at_ms: u64,
        loss: Loss,
    },
}

/// What the follower works with.
pub(crate) struct Follower {
    pub port: u16,
    pub passphrase: Passphrase,
    pub log: Log,
    /// Cuts the wait for the next attempt short.
    pub again: Arc<Notify>,
    pub game: Game,
}

/// The install that is read, and its passphrase.
pub(crate) struct Game {
    installs: Installs,
    /// The last look that told which install is the active one, and its passphrase.
    look: Option<Look>,
    passphrase: Option<String>,
    /// A look that takes longer than it should.
    pending: Option<JoinHandle<(Look, Option<String>)>>,
}

impl Game {
    /// `look` is the one that told what is read already.
    pub(crate) fn new(installs: Installs, look: Option<Look>) -> Game {
        Game {
            installs,
            look,
            passphrase: None,
            pending: None,
        }
    }

    fn install(&self) -> Option<&Install> {
        self.look.as_ref().and_then(Look::active)
    }

    fn start_look(&self, passphrase: &Passphrase) -> JoinHandle<(Look, Option<String>)> {
        let (installs, passphrase) = (self.installs.clone(), passphrase.clone());
        spawn_blocking(move || {
            let look = installs.look();
            let active = look.active();
            let found = active.and_then(|install| passphrase.find(&install.dir));
            (look, found)
        })
    }

    /// Finds out which install is the active one now, and its passphrase. Returns whether what is
    /// read is something else than before, and [`Loss::Looking`] while nobody knows. `again` starts
    /// a look anew: the one under way may not know yet what the person chose.
    async fn look(
        &mut self,
        passphrase: &Passphrase,
        log: &Log,
        again: &Notify,
    ) -> Result<bool, Loss> {
        let pending = self.pending.take();
        let mut looking = pending.unwrap_or_else(|| self.start_look(passphrase));
        let mut limit = pin!(sleep(FOLDER_LIMIT));
        let done = loop {
            tokio::select! {
                biased;
                () = again.notified() => looking = self.start_look(passphrase),
                done = &mut looking => break done,
                () = &mut limit => {
                    // Waited for again the next time: each new look would block one more thread.
                    self.pending = Some(looking);
                    return Err(Loss::Looking);
                }
            }
        };
        let (look, found) = done.map_err(|_| Loss::Looking)?;
        if !look.is_settled() {
            return Err(Loss::Looking);
        }
        Ok(self.take(look, found, log))
    }

    /// Goes by this look from now on. Returns whether what is read is something else than before.
    fn take(&mut self, look: Look, found: Option<String>, log: &Log) -> bool {
        self.passphrase = found;
        let before = self.look.as_ref().map(Look::reading);
        let now = look.reading();
        let known = self.look.as_ref().is_some_and(|l| l.same_folders(&look));
        let changed = before.as_ref() != Some(&now);
        if changed || !known {
            log.note(&Event::Installs {
                look: &look,
                before: Some(self.install()),
            });
        }
        self.look = Some(look);
        changed
    }

    fn dir(&self) -> Option<PathBuf> {
        self.install().map(|install| install.dir.clone())
    }

    fn reading_now(&self) -> TelEvent {
        TelEvent::Reading {
            at_ms: now_ms(),
            reading: self.look.as_ref().map(Look::reading).unwrap_or_default(),
        }
    }
}

/// Finds the active install, connects, forwards responses, reports each loss, and retries forever.
/// While telemetry comes, the install stays the same unless the person chooses another folder.
/// Returns when the loop stops listening.
pub(crate) async fn follow_telemetry(follower: Follower, tx: mpsc::Sender<TelEvent>) {
    let Follower {
        port,
        passphrase,
        log,
        again,
        mut game,
    } = follower;
    let mut backoff = BACKOFF_START;
    loop {
        let looked = game.look(&passphrase, &log, &again).await;
        if matches!(looked, Ok(true)) && tx.send(game.reading_now()).await.is_err() {
            return;
        }
        let connected = match (looked, game.install(), game.passphrase.clone()) {
            (Err(loss), _, _) => Err(loss),
            (_, None, _) => Err(Loss::NoGame),
            (_, _, None) => Err(Loss::NoPassphrase),
            (_, _, Some(passphrase)) => connect_at(port, &TelemetryConfig { passphrase })
                .await
                .map_err(Loss::Connect),
        };
        let loss = match connected {
            Err(loss) => loss,
            Ok(mut stream) => {
                let mut received = false;
                // A look that the person's choice of a folder has started.
                let mut choosing: Option<JoinHandle<(Look, Option<String>)>> = None;
                loop {
                    let next = tokio::select! {
                        biased;
                        () = again.notified() => {
                            choosing = Some(game.start_look(&passphrase));
                            continue;
                        }
                        done = finished(&mut choosing) => {
                            choosing = None;
                            let before = game.dir();
                            if let Some((look, found)) = done.filter(|(look, _)| look.is_settled())
                                && game.take(look, found, &log)
                                && tx.send(game.reading_now()).await.is_err()
                            {
                                return;
                            }
                            // The passphrase may be the same for both, so the game would answer on.
                            if game.dir() != before {
                                break Loss::Chosen;
                            }
                            continue;
                        }
                        next = tokio::time::timeout(IDLE, stream.next()) => next,
                    };
                    match next {
                        Ok(Some(Ok(response))) => {
                            if !std::mem::replace(&mut received, true) {
                                let install = game.install();
                                log.note(&Event::FirstFrame { install });
                            }
                            backoff = BACKOFF_START;
                            let event = TelEvent::Response {
                                at_ms: now_ms(),
                                response: Box::new(response),
                            };
                            if tx.send(event).await.is_err() {
                                return;
                            }
                        }
                        Ok(Some(Err(error))) => break Loss::Connect(error).on_connection(received),
                        Ok(None) => break Loss::Ended.on_connection(received),
                        Err(_) => break Loss::Idle,
                    }
                }
            }
        };
        log.note(&Event::Lost {
            install: game.install(),
            passphrase: game.passphrase.is_some(),
            loss: &loss,
        });
        let chosen = matches!(loss, Loss::Chosen);
        let event = TelEvent::Lost {
            at_ms: now_ms(),
            loss,
        };
        if tx.send(event).await.is_err() {
            return;
        }
        if chosen {
            continue;
        }
        tokio::select! {
            () = tokio::time::sleep(backoff) => backoff = (backoff * 2).min(BACKOFF_MAX),
            () = again.notified() => {
                backoff = BACKOFF_START;
                game.pending = None;
            }
        }
    }
}

/// The result of the look; never resolves without one.
async fn finished(
    look: &mut Option<JoinHandle<(Look, Option<String>)>>,
) -> Option<(Look, Option<String>)> {
    match look {
        Some(look) => look.await.ok(),
        None => std::future::pending().await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_loss_after_a_response_is_a_dropped_connection_whatever_the_error() {
        for loss in [
            Loss::Connect(ConnectError::TelemetryOff),
            Loss::Connect(ConnectError::NotRunning),
            Loss::Connect(ConnectError::BadPassphrase),
            Loss::Connect(ConnectError::Other("transport error".into())),
            Loss::Ended,
        ] {
            let loss = loss.on_connection(true);
            assert_eq!(loss.why(), "ended");
            assert_eq!(
                loss.message(7),
                "telemetry: connection to the game dropped; retrying"
            );
        }
    }

    #[test]
    fn a_loss_before_any_response_keeps_its_own_reason() {
        let cases = [
            (Loss::Connect(ConnectError::NotRunning), "not_running"),
            (Loss::Connect(ConnectError::TelemetryOff), "telemetry_off"),
            (Loss::Connect(ConnectError::BadPassphrase), "bad_passphrase"),
            (Loss::Connect(ConnectError::Other("x".into())), "other"),
            (Loss::Ended, "ended"),
            (Loss::Idle, "idle"),
            (Loss::NoPassphrase, "no_passphrase"),
            (Loss::NoGame, "no_game"),
            (Loss::Looking, "looking"),
            (Loss::Chosen, "chosen"),
        ];
        for (loss, why) in cases {
            let loss = loss.on_connection(false);
            assert_eq!(loss.why(), why);
            assert!(!loss.message(7).contains("dropped"), "{}", loss.message(7));
        }
        assert!(
            Loss::Connect(ConnectError::TelemetryOff)
                .on_connection(false)
                .message(7)
                .contains("telemetry is off")
        );
    }

    #[test]
    fn each_loss_says_how_the_game_is() {
        for off in [
            Loss::NoPassphrase,
            Loss::Connect(ConnectError::TelemetryOff),
        ] {
            assert_eq!(off.link(), GameLink::NoPassphrase);
        }
        for waiting in [
            Loss::Connect(ConnectError::NotRunning),
            Loss::Looking,
            Loss::Chosen,
            Loss::Idle,
            Loss::Dropped,
        ] {
            assert_eq!(waiting.link(), GameLink::Waiting);
        }
        let refused = Loss::Connect(ConnectError::BadPassphrase);
        assert_eq!(refused.link(), GameLink::Refused);
        assert_eq!(Loss::NoGame.link(), GameLink::NoGame);
    }

    #[test]
    fn going_quiet_after_responses_is_still_idle() {
        let loss = Loss::Idle.on_connection(true);
        assert_eq!(loss.why(), "idle");
        assert!(loss.message(7).contains("no telemetry for 10 s"));
    }
}
