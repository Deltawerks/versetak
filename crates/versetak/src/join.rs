//! `join`: shares the live status with an op from a console window.

use std::path::PathBuf;
use std::process::ExitCode;

use tokio::sync::{mpsc, watch};
use vt_hub::OpCode;

use crate::command::{Fatal, finish, with_runtime};
use crate::game_dir::Installs;
use crate::log::Log;
use crate::share::{EndReason, GameLink, HubLink, Share, ShareOptions, ShareState};
use crate::terminal::{Stop, read_marks};
use crate::{config, console};

const SHARED: &str = "Shared with anyone who has the op's link: callsign, health, heart rate, \
oxygen, body temperature, radiation, food, water, intoxication, injuries, up/down/dead and when your \
state last changed, on foot / EVA / seated, the name of your seat, crew seat and what it is set to, \
place names, armistice zone, the temperature, air, pressure and gravity around you, ship channel (it \
names the ship's model and its owner), vehicle and its hull, shields, fuel, quantum drive, master \
mode, countermeasures, warning lights and whether it is landed, approach height above terrain, speed, \
climb or descent rate, gear and door state, tracked contract, the contract you last quit or failed, \
server shard, the server's frame rate and your ping when the game reports them; whether the game is \
in its menu or loading; why the game is not connected, when it is not; which install of the game \
VerseTAK reads (LIVE, PTU, HOTFIX); VerseTAK's version; the link you joined by; and an id that \
VerseTAK made for you, the same from op to op.";
/// Printed on the first stop signal.
pub(crate) const LEAVING: &str = "Leaving the op…";

/// What the command line asked for. No `Debug`: it can hold the passphrase.
pub struct Options {
    pub op: OpCode,
    pub nonce: Option<String>,
    pub game_dir: Option<PathBuf>,
    pub passphrase: Option<String>,
    /// Record the session to `recordings\` in the current folder.
    pub record: bool,
}

/// The `join` command.
pub fn join(options: Options) -> ExitCode {
    console::prepare("VerseTAK");
    finish(with_runtime(|runtime| {
        let named = config::named_game_dir(options.game_dir);
        if let Some(missing) = named.as_ref().filter(|dir| !dir.is_dir()) {
            return Err(Fatal::setup(config::missing_game_dir_help(missing)));
        }
        let recordings = std::path::absolute("recordings")
            .map_err(|error| Fatal::setup(format!("cannot find the current folder: {error}")))?;
        let stop = Stop::on_signal(runtime, Some(LEAVING));
        let share = Share::start(
            runtime.handle(),
            ShareOptions {
                op: options.op,
                nonce: options.nonce,
                installs: Installs::standard(named),
                passphrase: options.passphrase,
                record: options.record.then_some(recordings),
                log: Log::default(),
            },
        );
        match runtime.block_on(watch(share, stop, options.record)) {
            EndReason::Left => Ok(()),
            // The person asked for it, and it is as done as it can be.
            reason @ EndReason::LeftUnconfirmed => {
                say!("{reason}");
                Ok(())
            }
            reason => Err(Fatal::failure(reason.to_string())),
        }
    }))
}

/// Shows the session until it ends, by itself or by `stop`.
async fn watch(share: Share, stop: Stop, marks: bool) -> EndReason {
    say!("Joining op {}…", share.op());
    let marks = marks.then(read_marks);
    let state = share.state();
    let ended = tokio::select! {
        biased;
        () = stop.wait() => None,
        reason = follow(state.clone(), || share.board_link(), marks, |mark| share.mark(mark)) => {
            Some(reason)
        }
    };
    // Also after an end of its own, when this has nothing left to do.
    share.stop().await;
    ended.unwrap_or_else(|| last_word(&state.borrow()))
}

/// Prints a line for each state until the last one, and passes on what is typed.
async fn follow(
    mut state: watch::Receiver<ShareState>,
    board_link: impl Fn() -> Option<String>,
    mut marks: Option<mpsc::UnboundedReceiver<String>>,
    mark: impl Fn(String),
) -> EndReason {
    let mut shown_link = false;
    loop {
        let now = state.borrow_and_update().clone();
        match &now {
            ShareState::Starting => {}
            ShareState::Sharing { game, channel, hub } => {
                if !std::mem::replace(&mut shown_link, true) {
                    if let Some(link) = board_link() {
                        say!("Board: {link}");
                    }
                    say!("{SHARED}");
                    say!("Leave this window open while you play. Ctrl+C to leave the op.");
                }
                say!("{}", sharing_line(*game, channel.as_deref(), *hub));
            }
            ShareState::Ended(reason) => return reason.clone(),
        }
        loop {
            tokio::select! {
                biased;
                news = state.changed() => match news {
                    Ok(()) => break,
                    // Nothing more will come.
                    Err(_) => return last_word(&now),
                },
                typed = next_mark(&mut marks) => mark(typed),
            }
        }
    }
}

/// The end that a session's last state tells. Anything else than an end means that the session
/// is gone without a word.
fn last_word(state: &ShareState) -> EndReason {
    match state {
        ShareState::Ended(reason) => reason.clone(),
        _ => EndReason::Failed("VerseTAK stopped sharing for an unknown reason.".to_owned()),
    }
}

/// The next line typed; never resolves when nothing is read or stdin has ended.
async fn next_mark(marks: &mut Option<mpsc::UnboundedReceiver<String>>) -> String {
    if let Some(typed) = marks
        && let Some(mark) = typed.recv().await
    {
        return mark;
    }
    std::future::pending().await
}

fn sharing_line(game: GameLink, channel: Option<&str>, hub: HubLink) -> String {
    let words = match game {
        GameLink::Waiting => "waiting for the game",
        GameLink::NoPassphrase => {
            "Game Telemetry is off; turn it on in the game (Options \u{203a} Comms, FOIP, VR & \
             Head Tracking), then restart the game"
        }
        GameLink::Refused => "the game refused the passphrase",
        GameLink::NoGame => {
            "Star Citizen not found; pass its channel folder with --game-dir <path>"
        }
        GameLink::Live => "receiving from the game",
    };
    let hub = match hub {
        HubLink::Taking => "sharing",
        HubLink::Refusing => "the hub is not accepting your status, retrying",
        HubLink::Silent => "no connection to the hub, retrying",
    };
    // It waits for whichever install is started.
    let channel = channel.filter(|_| game != GameLink::Waiting);
    let channel = channel.map_or(String::new(), |name| format!(" ({name})"));
    format!("{hub}; {words}{channel}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn a_state_channel_that_closes_is_the_end() {
        let failed = |reason: &EndReason| matches!(reason, EndReason::Failed(_));
        let sharing = ShareState::Sharing {
            game: GameLink::Live,
            channel: None,
            hub: HubLink::Taking,
        };
        for last in [ShareState::Starting, sharing] {
            let (sender, state) = watch::channel(last);
            drop(sender);
            let end = follow(state, || None, None, |_| {});
            let end = tokio::time::timeout(std::time::Duration::from_secs(1), end).await;
            assert!(failed(&end.expect("an end")));
        }
        let (sender, state) = watch::channel(ShareState::Ended(EndReason::OpEnded));
        drop(sender);
        assert_eq!(
            follow(state, || None, None, |_| {}).await,
            EndReason::OpEnded
        );
    }

    #[test]
    fn the_line_says_how_the_game_and_the_hub_are() {
        assert_eq!(
            sharing_line(GameLink::Live, Some("HOTFIX"), HubLink::Taking),
            "sharing; receiving from the game (HOTFIX)"
        );
        assert_eq!(
            sharing_line(GameLink::Waiting, Some("HOTFIX"), HubLink::Silent),
            "no connection to the hub, retrying; waiting for the game"
        );
        for (game, words) in [
            (GameLink::NoPassphrase, "Game Telemetry is off"),
            (GameLink::Refused, "refused the passphrase"),
            (GameLink::NoGame, "not found"),
        ] {
            assert!(sharing_line(game, None, HubLink::Taking).contains(words));
        }
        let refused = sharing_line(GameLink::Live, None, HubLink::Refusing);
        assert!(refused.starts_with("the hub is not accepting your status, retrying; "));
    }

    #[test]
    fn what_is_shared_names_the_install_and_why_there_is_no_connection() {
        assert!(SHARED.contains("why the game is not connected"));
        for item in [
            "the name of your seat",
            "VerseTAK's version",
            "when your state last changed",
            "the link you joined by",
            "an id that VerseTAK made for you, the same from op to op",
        ] {
            assert!(SHARED.contains(item), "{item}");
        }
        assert!(SHARED.contains("which install of the game VerseTAK reads (LIVE, PTU, HOTFIX)"));
    }
}
