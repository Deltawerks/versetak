//! What the tray program says: its menu, its tooltip, its question and its notices.

use std::borrow::Cow;
use std::path::Path;

use vt_hub::OpCode;

use super::link::Join;
use super::overlay::Trouble;
use crate::run::AGENT_VERSION;
use crate::share::{GameLink, HubLink};
use crate::update::{UpdateError, Version};

pub(crate) const WELCOME: &str = "VerseTAK is running in the tray, next to the clock. To share \
your status, open your invite link and press SHARE MY STATUS.";
pub(crate) const NOT_A_LINK: &str = "That is not a VerseTAK link.";
pub(crate) const ALREADY_RUNNING: &str = "VerseTAK is already running in the tray";
pub(crate) const IDENTITY_NEW: &str = "VerseTAK had to start over with a new ID. You may show up \
twice on the board for a few minutes.";
pub(crate) const NO_GAME: &str = "VerseTAK could not find Star Citizen. Right-click the icon \
\u{203a} Find the game folder\u{2026}.";
pub(crate) const GAME_CHOSEN: &str = "Game folder set. VerseTAK follows whichever version of the \
game you start from there (LIVE, PTU, HOTFIX).";
pub(crate) const SLOW_FOLDER: &str = "That folder is not responding. If it is on another drive or \
PC, check that it is connected, then try again.";
pub(crate) const PICKER_TITLE: &str = "Find the game folder (the one with Game.log in it)";
pub(crate) const NO_PICKER: &str = "Windows could not open the folder picker. Try again.";
pub(crate) const NO_BOARD: &str = "The board could not be opened in your browser. Copy the \
invite link from the menu and open it there.";
/// Without an op there is no invite link in the menu.
pub(crate) const NO_LAST_BOARD: &str = "The board could not be opened in your browser. Try again.";
/// Nothing reached the hub for a while.
pub(crate) const HUB_SILENT: &str = "VerseTAK cannot reach the hub right now, so the board may not \
show your current status. It keeps trying. Check your internet connection.";
/// The hub answers, and does not take what is shared.
pub(crate) const HUB_REFUSES: &str = "The hub is not accepting your status right now, so the board \
may not show it. VerseTAK keeps trying. If this goes on, look for an update in VerseTAK's menu.";
/// The op was left because of a link, which any web page can hold.
const LEFT_BY_LINK: &str = "You left the op because a link asked VerseTAK to stop sharing. STOP \
SHARING on the board does that.";

/// The same, and how to go back when the menu offers this op.
pub(crate) fn left_by_link(offered: bool) -> String {
    let back = " To go back: right-click the icon \u{203a} Rejoin last op.";
    format!("{LEFT_BY_LINK}{}", if offered { back } else { "" })
}
pub(crate) const UNSAVED: &str = "VerseTAK could not save its settings, so after you quit it will \
not remember your last op or whether Record sessions was on.";
pub(crate) const COPIED: &str = "Diagnostics copied. Paste them to whoever is helping you.";
pub(crate) const IDENTITY_UNSAVED: &str = "VerseTAK could not save its ID. You may show up twice \
on the board after a restart.";
pub(crate) const UNREGISTERED: &str = "Windows no longer opens VerseTAK links with this program. \
Starting VerseTAK sets them up again.";
pub(crate) const NOT_REGISTERED: &str = "VerseTAK could not set up its links in Windows, so \
SHARE MY STATUS on the web page will not reach it. If its folder has a % in the name, move it to \
another one.";
pub(crate) const NO_ANSWER: &str = "VerseTAK is running but not responding. Quit it from its \
icon next to the clock, then try again.";
pub(crate) const FOREIGN: &str = "A program from another Windows account on this PC is in the way \
of your VerseTAK. Nothing was sent to it. Quit VerseTAK from its icon next to the clock and \
start it again.";
pub(crate) const DENIED: &str = "Windows blocked this from reaching the VerseTAK that is already \
running. Quit VerseTAK from its icon next to the clock and start it again.";

pub(crate) const OVERLAY_ON: &str =
    "Overlay on. To move it: right-click the icon \u{203a} Move overlay.";
const NO_WEBVIEW: &str = "The overlay needs Microsoft Edge WebView2, which this PC does not have. \
Windows 11 has it built in. On Windows 10, install the WebView2 Runtime from Microsoft.";
const NO_OVERLAY: &str = "The overlay could not be shown. Try again.";

/// Why there is no overlay.
pub(crate) fn overlay_failed(trouble: Trouble) -> &'static str {
    match trouble {
        Trouble::NoRuntime => NO_WEBVIEW,
        // Which of these it was is for the log.
        Trouble::Folder
        | Trouble::Window(_)
        | Trouble::WebView(_)
        | Trouble::Silent
        | Trouble::Ended => NO_OVERLAY,
    }
}

fn is_off(channel: Option<&str>) -> String {
    let place = channel.map_or(String::new(), |name| format!(" in {name}"));
    format!("Game Telemetry is off{place}")
}

const EVERYONE_SEES: &str = "Anyone with the op's link can see your status while VerseTAK is sharing. \
                             If the op is run for an org, the org keeps a record of it: who was in it and \
                             in what role, for how long, how often each went down or died and \
                             how long they were down, and the squads' contracts. The org keeps that after you leave. \
                             Whoever runs the hub also keeps a log of who used it.";
/// A link that a board made ties that board to the person who joins by it, so the question asks
/// for the one thing the person knows: whether the press was theirs.
const OWN_PRESS: &str = "If you did not just press SHARE MY STATUS on the board, press Cancel.";
/// The same for a link that does not say which board made it.
const OWN_LINK: &str = "If you did not open this link yourself, press Cancel.";
const PRESSED_AGAIN: &str = "Did you just press SHARE MY STATUS?";

/// What the question says when the button was pressed for an op that is shared with already.
fn pressed_again(op: &OpCode) -> String {
    format!(
        "You are already sharing in op {op}. If you pressed SHARE MY STATUS on the board again, \
         press Yes. If that was not you, press Cancel."
    )
}

/// Telemetry is off in the install with this name.
pub(crate) fn telemetry_off(channel: Option<&str>) -> String {
    format!(
        "{}. Turn it on in that game (Options \u{203a} Comms, FOIP, VR & \
         Head Tracking), then restart the game.",
        is_off(channel)
    )
}

/// The game is read from a folder that nobody named.
pub(crate) fn found_by_searching(folder: &Path) -> String {
    format!(
        "VerseTAK found Star Citizen in {} and is using it. Right-click the icon \u{203a} Find \
         the game folder\u{2026} to change that.",
        folder.display()
    )
}

/// Whether to read the folder that the game seems to run from.
pub(crate) fn read_other(other: &Path, trusted: &Path) -> String {
    format!(
        "Star Citizen seems to be running from {}, not from {}. Should VerseTAK use that folder \
         instead?",
        other.display(),
        trusted.display()
    )
}

/// What the answers to [`read_other`] mean.
pub(crate) const READ_OTHER_ANSWERS: &str = "No: VerseTAK will not ask about that folder again. \
Not now: it asks again the next time it starts.";
/// The same for a box that has only OK and Cancel.
pub(crate) const READ_OTHER_OK_CANCEL: &str = "OK uses that folder. Cancel asks again the next \
time VerseTAK starts.";

/// The game is not in the folder that the person chose.
pub(crate) fn not_where_chosen(folder: &Path) -> String {
    format!(
        "Star Citizen is not in the folder you chose ({}) right now. VerseTAK is checking the \
         usual install folders instead.",
        folder.display()
    )
}

pub(crate) const UPDATE_QUESTION: &str = "Update now?";
pub(crate) const UPDATE_LEAVES: &str =
    "You will drop out of the op for a moment and rejoin automatically.";

pub(crate) fn newer(version: Version) -> String {
    format!("VerseTAK {version} is out. Right-click the icon \u{203a} Update to {version}.")
}

pub(crate) fn newest() -> String {
    format!("VerseTAK {AGENT_VERSION} is the newest version.")
}

pub(crate) fn updated() -> String {
    format!("VerseTAK is now {AGENT_VERSION}.")
}

/// Why there was no check, or no update when it was already `fetching`.
pub(crate) fn update_failed(error: &UpdateError, fetching: bool) -> String {
    match error {
        UpdateError::Offline
        | UpdateError::TimedOut
        | UpdateError::Http(_)
        | UpdateError::Certificate(_) => {
            // The number is for the log.
            let why = match error {
                UpdateError::Certificate(_) => "the server's certificate is not trusted".to_owned(),
                error => error.to_string(),
            };
            if fetching {
                format!("VerseTAK could not download the update: {why}. Try again later.")
            } else {
                format!("VerseTAK could not check for updates: {why}.")
            }
        }
        UpdateError::Redirect | UpdateError::Redirects => {
            format!("The update could not be verified and was not installed: {error}.")
        }
        UpdateError::TooLarge
        | UpdateError::Signature
        | UpdateError::Description
        | UpdateError::Size
        | UpdateError::Hash => "The update could not be verified and was not installed.".to_owned(),
        UpdateError::GameFolder => cannot_here("it is part of the game folder"),
        UpdateError::ReadOnly(_) => cannot_here("Windows does not let it write there"),
        UpdateError::Name => cannot_here("its file is not named versetak.exe"),
        // What is wrong here helps nobody but whoever reads the log.
        UpdateError::Link | UpdateError::Unknown => CANNOT_HERE.to_owned(),
        UpdateError::Downloads => "VerseTAK has no folder it can download the update into. Get \
             the new version from the download page."
            .to_owned(),
        UpdateError::Crashed => {
            "The update stopped because of a bug in VerseTAK and was not installed. Try again."
                .to_owned()
        }
        UpdateError::Stopped(new) => stopped(*new),
        // A file that Windows refused or that is gone is not blamed on a full disk.
        UpdateError::Disk(code) if !code.looks_blocked() => {
            "The update could not be saved on this PC and was not installed. \
             Check that the disk is not full, then try again."
                .to_owned()
        }
        UpdateError::NotPutBack(_) => NOT_PUT_BACK.to_owned(),
        UpdateError::Disk(_) | UpdateError::Swap(_) | UpdateError::Start(_) => {
            NOT_INSTALLED.to_owned()
        }
    }
}

fn cannot_here(why: &str) -> String {
    format!(
        "VerseTAK cannot update itself in this folder: {why}. Get the new version from the \
         download page."
    )
}

const CANNOT_HERE: &str =
    "VerseTAK cannot update itself in this folder. Get the new version from the download page.";

const NOT_INSTALLED: &str = "The update could not be installed. VerseTAK is still on the version \
you had. Try again, or get the new version from the download page.";

/// The new program did not stay up.
fn stopped(new: Version) -> String {
    format!(
        "VerseTAK {new} stopped right after it started, so {AGENT_VERSION} is running again. \
         Try the update again, or get the new version from the download page."
    )
}

const NOT_PUT_BACK: &str = "The update failed and left VerseTAK without its versetak.exe. It \
keeps running until you quit it. Download VerseTAK again from the download page.";

pub(crate) fn now_sharing(op: &OpCode) -> String {
    format!("Sharing your status with op {op}")
}

/// What the icon and the menu show.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct View {
    pub sharing: Option<Sharing>,
    pub last_op: Option<OpCode>,
    /// Whether sessions are recorded.
    pub record: bool,
    pub overlay: OverlayView,
    pub update: Update,
}

/// What the menu shows about the overlay.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct OverlayView {
    /// Whether it is switched on.
    pub on: bool,
    /// Whether it is on the screen.
    pub shown: bool,
    /// Whether it can be dragged.
    pub moving: bool,
}

/// What the menu offers about updates.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Update {
    #[default]
    Unknown,
    /// This newer version is out.
    Out(Version),
    /// It is being fetched and put in place.
    Running,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sharing {
    pub op: OpCode,
    /// Whether the hub has had the first record. Until then it is only joining.
    pub joined: bool,
    pub game: GameLink,
    /// The install that is read, such as `HOTFIX`.
    pub channel: Option<String>,
    pub hub: HubLink,
    /// Whether nothing has got to the hub for so long that the person is told.
    pub cut_off: bool,
    /// Whether the op's addresses are known, which takes a moment after joining.
    pub links: bool,
}

impl Sharing {
    /// The install's name as it follows the op's code. While the game is waited for there is none:
    /// it can be started from any install.
    fn channel(&self) -> String {
        let name = self.channel.as_ref();
        name.filter(|_| self.game != GameLink::Waiting)
            .map_or(String::new(), |name| format!(" \u{b7} {name}"))
    }

    /// The install, and how the game in it is, as they follow the op's code.
    fn game(&self) -> String {
        let name = self.channel.as_deref();
        match self.game {
            GameLink::Live => self.channel(),
            GameLink::Waiting => " \u{b7} waiting for the game".to_owned(),
            GameLink::NoPassphrase => format!(" \u{b7} {}", is_off(name)),
            GameLink::Refused => {
                format!(" \u{b7} {} needs a restart", name.unwrap_or("the game"))
            }
            GameLink::NoGame => " \u{b7} Star Citizen not found".to_owned(),
        }
    }
}

/// What a line of the menu does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    OpenBoard = 1,
    CopyInvite,
    Rejoin,
    Leave,
    Record,
    Quit,
    FindGame,
    Diagnostics,
    Update,
    OpenLast,
    ShowOverlay,
    MoveOverlay,
    OverlayToTop,
}

impl Action {
    pub(crate) const ALL: [Action; 13] = [
        Action::OpenBoard,
        Action::CopyInvite,
        Action::Rejoin,
        Action::Leave,
        Action::Record,
        Action::Quit,
        Action::FindGame,
        Action::Diagnostics,
        Action::Update,
        Action::OpenLast,
        Action::ShowOverlay,
        Action::MoveOverlay,
        Action::OverlayToTop,
    ];
}

/// One line of the menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Item {
    /// Text that cannot be clicked.
    Status(String),
    Separator,
    Button {
        action: Action,
        label: Cow<'static, str>,
        enabled: bool,
        ticked: bool,
    },
}

impl View {
    pub fn menu(&self) -> Vec<Item> {
        let button = |action, label: &'static str| Item::Button {
            action,
            label: label.into(),
            enabled: true,
            ticked: false,
        };
        let mut items = vec![Item::Status(self.status()), Item::Separator];
        if let Some(sharing) = &self.sharing {
            for (action, label) in [
                (Action::OpenBoard, "Open the board"),
                (Action::CopyInvite, "Copy invite link"),
            ] {
                items.push(Item::Button {
                    action,
                    label: label.into(),
                    enabled: sharing.links,
                    ticked: false,
                });
            }
            let overlay = &self.overlay;
            for (action, label, enabled, ticked) in [
                (
                    Action::ShowOverlay,
                    "Show overlay",
                    sharing.joined,
                    overlay.on,
                ),
                (
                    Action::MoveOverlay,
                    "Move overlay",
                    overlay.shown,
                    overlay.moving,
                ),
            ] {
                items.push(Item::Button {
                    action,
                    label: label.into(),
                    enabled,
                    ticked,
                });
            }
            if overlay.shown {
                items.push(button(Action::OverlayToTop, "Move overlay to top"));
            }
            items.push(button(Action::Leave, "Leave op"));
        } else if self.last_op.is_some() {
            items.push(button(Action::Rejoin, "Rejoin last op"));
            items.push(button(Action::OpenLast, "Open my last board"));
        }
        items.push(button(Action::FindGame, "Find the game folder\u{2026}"));
        items.push(Item::Button {
            action: Action::Record,
            label: "Record sessions".into(),
            enabled: true,
            ticked: self.record,
        });
        items.push(button(Action::Diagnostics, "Copy diagnostics"));
        items.push(Item::Button {
            action: Action::Update,
            label: match self.update {
                Update::Out(version) => format!("Update to {version}").into(),
                Update::Unknown | Update::Running => "Check for updates".into(),
            },
            enabled: self.update != Update::Running,
            ticked: false,
        });
        items.push(Item::Separator);
        items.push(button(Action::Quit, "Quit VerseTAK"));
        items
    }

    fn status(&self) -> String {
        if self.update == Update::Running {
            return "Updating\u{2026}".to_owned();
        }
        let Some(sharing) = &self.sharing else {
            return "Not sharing".to_owned();
        };
        let hub = match sharing.hub {
            HubLink::Taking => "",
            HubLink::Refusing => " \u{b7} not accepted by the hub",
            HubLink::Silent => " \u{b7} no connection",
        };
        if sharing.joined {
            format!("Sharing: {}{}{hub}", sharing.op, sharing.game())
        } else {
            format!("Joining {}\u{2026}{hub}", sharing.op)
        }
    }

    /// Whether the live icon is right: the player's status is in an op, and what is new gets there.
    pub fn is_live(&self) -> bool {
        let sharing = self.sharing.as_ref();
        sharing.is_some_and(|sharing| sharing.joined && !sharing.cut_off)
    }

    pub fn tooltip(&self) -> String {
        match &self.sharing {
            None => "VerseTAK: not sharing".to_owned(),
            Some(sharing) if sharing.cut_off => {
                let what = match sharing.hub {
                    HubLink::Refusing => "the hub is not accepting your status",
                    _ => "cannot reach the hub",
                };
                format!("VerseTAK: {what} \u{b7} {}", sharing.op)
            }
            Some(sharing) if !sharing.joined => format!("VerseTAK: Joining {}\u{2026}", sharing.op),
            Some(sharing) => format!("VerseTAK: sharing {}{}", sharing.op, sharing.channel()),
        }
    }
}

/// The question before joining, or before another page may act for the person in an op that is
/// joined. Its other button is Cancel.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Question {
    pub title: String,
    pub op: OpCode,
    pub leaving: Option<OpCode>,
    pub text: Cow<'static, str>,
    /// The button that agrees.
    pub yes: &'static str,
}

impl Question {
    /// Whether to share with the link's op, and to leave `leaving` for it. When both are the same op, the
    /// program is in it already, and the question is whether the page that made the link may take
    /// the place of the one that acts for the person now.
    pub fn new(join: &Join, leaving: Option<&OpCode>) -> Question {
        let op = &join.op;
        if leaving == Some(op) {
            return Question {
                title: PRESSED_AGAIN.to_owned(),
                op: op.clone(),
                leaving: leaving.cloned(),
                text: pressed_again(op).into(),
                yes: "Yes",
            };
        }
        Question {
            title: match leaving {
                None => format!("Join op {op}?"),
                Some(leaving) => format!("Leave {leaving} and join {op}?"),
            },
            op: op.clone(),
            leaving: leaving.cloned(),
            text: {
                let caution = join.nonce.as_ref().map_or(OWN_LINK, |_| OWN_PRESS);
                format!("{EVERYONE_SEES}\n{caution}").into()
            },
            yes: "Join",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn op() -> OpCode {
        OpCode::parse("K7QM2XPA9RTD").expect("a code")
    }

    fn sharing(game: GameLink, hub_ok: bool) -> View {
        View {
            sharing: Some(Sharing {
                op: op(),
                joined: true,
                game,
                channel: None,
                hub: if hub_ok {
                    HubLink::Taking
                } else {
                    HubLink::Silent
                },
                cut_off: false,
                links: true,
            }),
            last_op: Some(op()),
            record: false,
            overlay: OverlayView::default(),
            update: Update::Unknown,
        }
    }

    /// The menu as text: `-` for a line, `( )` around what cannot be clicked, `*` for a tick.
    fn shown(view: &View) -> Vec<String> {
        let line = |item: &Item| match item {
            Item::Status(text) => format!("({text})"),
            Item::Separator => "-".to_owned(),
            Item::Button {
                label,
                enabled,
                ticked,
                ..
            } => match (enabled, ticked) {
                (false, _) => format!("({label})"),
                (true, true) => format!("*{label}"),
                (true, false) => label.to_string(),
            },
        };
        view.menu().iter().map(line).collect()
    }

    #[test]
    fn the_menu_while_not_sharing() {
        let mut view = View::default();
        let end = ["-", "Quit VerseTAK"];
        let first = [
            "(Not sharing)",
            "-",
            "Find the game folder…",
            "Record sessions",
            "Copy diagnostics",
            "Check for updates",
        ];
        assert_eq!(shown(&view), [&first[..], &end].concat());
        view.last_op = Some(op());
        view.record = true;
        let first = [
            "(Not sharing)",
            "-",
            "Rejoin last op",
            "Open my last board",
            "Find the game folder…",
            "*Record sessions",
            "Copy diagnostics",
            "Check for updates",
        ];
        assert_eq!(shown(&view), [&first[..], &end].concat());
        assert_eq!(view.tooltip(), "VerseTAK: not sharing");
    }

    #[test]
    fn the_menu_while_sharing() {
        let mut view = sharing(GameLink::Live, true);
        let expected = [
            "(Sharing: K7QM-2XPA-9RTD)",
            "-",
            "Open the board",
            "Copy invite link",
            "Show overlay",
            "(Move overlay)",
            "Leave op",
            "Find the game folder…",
            "Record sessions",
            "Copy diagnostics",
            "Check for updates",
            "-",
            "Quit VerseTAK",
        ];
        assert_eq!(shown(&view), expected);
        assert_eq!(view.tooltip(), "VerseTAK: sharing K7QM-2XPA-9RTD");
        view.sharing.as_mut().expect("sharing").links = false;
        assert_eq!(
            shown(&view)[2..4],
            ["(Open the board)", "(Copy invite link)"]
        );
    }

    #[test]
    fn the_overlay_is_chosen_while_sharing_and_moved_while_it_is_shown() {
        let mut view = sharing(GameLink::Live, true);
        let lines = |view: &View| shown(view)[4..6].to_vec();
        assert_eq!(lines(&view), ["Show overlay", "(Move overlay)"]);
        view.overlay.on = true;
        assert_eq!(lines(&view), ["*Show overlay", "(Move overlay)"]);
        view.overlay.shown = true;
        assert_eq!(lines(&view), ["*Show overlay", "Move overlay"]);
        assert_eq!(shown(&view)[6], "Move overlay to top");
        view.overlay.moving = true;
        assert_eq!(lines(&view), ["*Show overlay", "*Move overlay"]);
        // Switched on in an op before, and not in this one yet.
        view.overlay = OverlayView {
            on: true,
            ..OverlayView::default()
        };
        view.sharing.as_mut().expect("sharing").joined = false;
        assert_eq!(lines(&view), ["(Show overlay)", "(Move overlay)"]);
        view.sharing = None;
        assert!(!shown(&view).iter().any(|line| line.contains("overlay")));
    }

    #[test]
    fn an_overlay_that_cannot_be_shown_is_said_in_one_of_two_ways() {
        assert_eq!(
            OVERLAY_ON,
            "Overlay on. To move it: right-click the icon › Move overlay."
        );
        assert_eq!(
            overlay_failed(Trouble::NoRuntime),
            "The overlay needs Microsoft Edge WebView2, which this PC does not have. Windows 11 \
             has it built in. On Windows 10, install the WebView2 Runtime from Microsoft."
        );
        let code = vt_hub::IoCode::from(&std::io::Error::from_raw_os_error(5));
        for other in [
            Trouble::Folder,
            Trouble::Window(code),
            Trouble::WebView(None),
            Trouble::Silent,
            Trouble::Ended,
        ] {
            let expected = "The overlay could not be shown. Try again.";
            assert_eq!(overlay_failed(other), expected);
        }
    }

    #[test]
    fn the_status_line_names_the_install_in_the_sentence() {
        let line = |game, hub_ok| {
            let mut view = sharing(game, hub_ok);
            view.sharing.as_mut().expect("sharing").channel = Some("HOTFIX".to_owned());
            view.status()
        };
        let op = "Sharing: K7QM-2XPA-9RTD";
        assert_eq!(line(GameLink::Live, true), format!("{op} · HOTFIX"));
        assert_eq!(
            line(GameLink::Waiting, true),
            format!("{op} · waiting for the game"),
            "it waits for whichever install is started"
        );
        assert_eq!(
            line(GameLink::NoPassphrase, true),
            format!("{op} · Game Telemetry is off in HOTFIX")
        );
        assert_eq!(
            line(GameLink::Refused, false),
            format!("{op} · HOTFIX needs a restart · no connection")
        );
    }

    #[test]
    fn the_status_line_says_what_is_missing() {
        let line = |game, hub_ok| sharing(game, hub_ok).status();
        let op = "Sharing: K7QM-2XPA-9RTD";
        assert_eq!(line(GameLink::Live, true), op);
        assert_eq!(
            line(GameLink::Waiting, true),
            format!("{op} · waiting for the game")
        );
        assert_eq!(
            line(GameLink::NoPassphrase, true),
            format!("{op} · Game Telemetry is off")
        );
        assert_eq!(
            line(GameLink::Refused, true),
            format!("{op} · the game needs a restart")
        );
        assert_eq!(
            line(GameLink::NoGame, true),
            format!("{op} · Star Citizen not found")
        );
        assert_eq!(line(GameLink::Live, false), format!("{op} · no connection"));
        assert_eq!(
            line(GameLink::Waiting, false),
            format!("{op} · waiting for the game · no connection")
        );
    }

    #[test]
    fn a_newer_version_is_offered_and_its_arrival_shown() {
        let version = Version::parse("0.2.2").expect("a version");
        let mut view = sharing(GameLink::Live, true);
        view.update = Update::Out(version);
        assert!(shown(&view).contains(&"Update to 0.2.2".to_owned()));
        assert!(!shown(&view).contains(&"Check for updates".to_owned()));
        assert_eq!(
            newer(version),
            "VerseTAK 0.2.2 is out. Right-click the icon › Update to 0.2.2."
        );
        view.update = Update::Running;
        assert_eq!(shown(&view)[0], "(Updating…)");
        assert!(shown(&view).contains(&"(Check for updates)".to_owned()));
    }

    #[test]
    fn a_failed_update_says_what_happened() {
        let check = |error| update_failed(&error, false);
        let offline = "VerseTAK could not check for updates: no connection.";
        assert_eq!(check(UpdateError::Offline), offline);
        let unverified = "The update could not be verified and was not installed.";
        assert_eq!(check(UpdateError::Signature), unverified);
        assert_eq!(update_failed(&UpdateError::Hash, true), unverified);
        let code = vt_hub::IoCode::from(&std::io::Error::from_raw_os_error(5));
        let mut all = std::collections::BTreeSet::new();
        for error in [
            UpdateError::Offline,
            UpdateError::Certificate(code),
            UpdateError::Redirect,
            UpdateError::Redirects,
            UpdateError::GameFolder,
            UpdateError::ReadOnly(code),
            UpdateError::Link,
            UpdateError::Name,
            UpdateError::Downloads,
            UpdateError::Crashed,
            UpdateError::Swap(code),
            UpdateError::NotPutBack(code),
        ] {
            let text = update_failed(&error, true);
            assert!(text.encode_utf16().count() < 256, "{text}");
            assert!(
                !text.contains("Windows error"),
                "that is for the log: {text}"
            );
            assert!(all.insert(text), "{error:?} is said like another");
        }
        assert!(all.contains(
            "VerseTAK cannot update itself in this folder: it is part of the game folder. Get the \
             new version from the download page."
        ));
        // Two causes that only the log can use are said alike, without a reason.
        let plain = "VerseTAK cannot update itself in this folder. Get the new version from the \
                     download page.";
        assert_eq!(update_failed(&UpdateError::Link, true), plain);
        assert_eq!(update_failed(&UpdateError::Unknown, true), plain);
        let status = update_failed(&UpdateError::Http(404), true);
        assert!(status.contains("download the update") && status.contains("HTTP 404"));
    }

    #[test]
    fn an_update_that_was_not_installed_says_so_and_what_to_do() {
        let code = |code| vt_hub::IoCode::from(&std::io::Error::from_raw_os_error(code));
        let not_saved = "The update could not be saved on this PC and was not installed. Check \
                         that the disk is not full, then try again.";
        let not_installed = "The update could not be installed. VerseTAK is still on the version \
                             you had. Try again, or get the new version from the download page.";
        type With = fn(vt_hub::IoCode) -> UpdateError;
        let cases: [(With, &str); 3] = [
            (UpdateError::Disk, not_saved),
            (UpdateError::Swap, not_installed),
            (UpdateError::Start, not_installed),
        ];
        for (error, otherwise) in cases {
            // A file that Windows refused or that is gone is not blamed on a full disk.
            for refused in [2, 5, 225, 226] {
                let error = error(code(refused));
                assert_eq!(update_failed(&error, true), not_installed);
                assert!(!error.needs_download());
            }
            for other in [32, 112] {
                assert_eq!(update_failed(&error(code(other)), true), otherwise);
            }
        }
        let stopped = UpdateError::Stopped(Version::parse("9.0.0").expect("a version"));
        assert_eq!(
            update_failed(&stopped, true),
            format!(
                "VerseTAK 9.0.0 stopped right after it started, so {AGENT_VERSION} is running \
                 again. Try the update again, or get the new version from the download page."
            )
        );
        assert!(!stopped.needs_download());
        assert_eq!(
            update_failed(&UpdateError::NotPutBack(code(5)), true),
            NOT_PUT_BACK
        );
    }

    #[test]
    fn the_install_is_named_once_it_is_known() {
        let mut view = sharing(GameLink::Live, true);
        view.sharing.as_mut().expect("sharing").channel = Some("HOTFIX".to_owned());
        assert_eq!(view.status(), "Sharing: K7QM-2XPA-9RTD · HOTFIX");
        assert_eq!(view.tooltip(), "VerseTAK: sharing K7QM-2XPA-9RTD · HOTFIX");
        view.sharing.as_mut().expect("sharing").game = GameLink::Waiting;
        assert_eq!(view.tooltip(), "VerseTAK: sharing K7QM-2XPA-9RTD");
    }

    #[test]
    fn until_the_first_record_is_accepted_it_is_joining() {
        let mut view = sharing(GameLink::Waiting, true);
        assert!(view.is_live() && !View::default().is_live());
        view.sharing.as_mut().expect("sharing").joined = false;
        assert!(!view.is_live());
        assert_eq!(view.status(), "Joining K7QM-2XPA-9RTD…");
        assert_eq!(view.tooltip(), "VerseTAK: Joining K7QM-2XPA-9RTD…");
        assert!(shown(&view).contains(&"Leave op".to_owned()));
        view.sharing.as_mut().expect("sharing").hub = HubLink::Silent;
        assert_eq!(view.status(), "Joining K7QM-2XPA-9RTD… · no connection");
    }

    #[test]
    fn without_the_hub_for_a_while_the_icon_is_idle_and_the_tooltip_says_so() {
        let mut view = sharing(GameLink::Live, false);
        assert!(view.is_live(), "not at the first failure");
        assert_eq!(view.tooltip(), "VerseTAK: sharing K7QM-2XPA-9RTD");
        for joined in [true, false] {
            let sharing = view.sharing.as_mut().expect("sharing");
            (sharing.joined, sharing.cut_off) = (joined, true);
            assert!(!view.is_live());
            assert_eq!(
                view.tooltip(),
                "VerseTAK: cannot reach the hub · K7QM-2XPA-9RTD"
            );
        }
        view.sharing.as_mut().expect("sharing").hub = HubLink::Refusing;
        assert_eq!(
            view.tooltip(),
            "VerseTAK: the hub is not accepting your status · K7QM-2XPA-9RTD"
        );
        assert_eq!(
            view.status(),
            "Joining K7QM-2XPA-9RTD… · not accepted by the hub"
        );
    }

    #[test]
    fn every_notice_fits() {
        for text in [
            ALREADY_RUNNING,
            IDENTITY_NEW,
            &telemetry_off(Some("TECH-PREVIEW")),
            &found_by_searching(Path::new(
                r"D:\Games\Roberts Space Industries\StarCitizen\HOTFIX",
            )),
            &not_where_chosen(Path::new(r"D:\Games\Roberts Space Industries\StarCitizen")),
            NO_GAME,
            GAME_CHOSEN,
            SLOW_FOLDER,
            NO_PICKER,
            NO_BOARD,
            NO_LAST_BOARD,
            HUB_SILENT,
            HUB_REFUSES,
            &left_by_link(true),
            crate::command::SIGNED_OUT,
            UNSAVED,
            COPIED,
            IDENTITY_UNSAVED,
            NOT_PUT_BACK,
            NOT_INSTALLED,
            &stopped(Version::parse("999999.999999.999999").expect("a version")),
            NOT_REGISTERED,
            OVERLAY_ON,
            NO_WEBVIEW,
            NO_OVERLAY,
        ] {
            assert!(text.encode_utf16().count() < 256, "{text}");
        }
        let expected =
            "VerseTAK could not find Star Citizen. Right-click the icon › Find the game folder….";
        assert_eq!(NO_GAME, expected);
    }

    #[test]
    fn the_question_in_each_case() {
        let other = OpCode::parse("AAAABBBBCCCC").expect("a code");
        let link = |nonce: Option<&str>| Join {
            op: op(),
            nonce: nonce.map(str::to_owned),
        };
        let everyone = "Anyone with the op's link can see your status while VerseTAK is sharing. \
                        If the op is run for an org, the org keeps a record of it: who was in it and \
                        in what role, for how long, how often each went down or died and how \
                        long they were down, and the squads' contracts. The org keeps that after you \
                        leave. Whoever runs the hub also keeps a log of who used it.";
        // A link that a board made asks whether the press was the person's own.
        let pressed = format!(
            "{everyone}\nIf you did not just press SHARE MY STATUS on the board, press Cancel."
        );
        let opened = format!("{everyone}\nIf you did not open this link yourself, press Cancel.");
        for (nonce, text) in [(None, &opened), (Some("nonce-12"), &pressed)] {
            let title = |leaving| {
                let question = Question::new(&link(nonce), leaving);
                assert_eq!((&*question.text, question.yes), (text.as_str(), "Join"));
                question.title
            };
            assert_eq!(title(None), "Join op K7QM-2XPA-9RTD?");
            assert_eq!(
                title(Some(&other)),
                "Leave AAAA-BBBB-CCCC and join K7QM-2XPA-9RTD?"
            );
        }
    }

    #[test]
    fn pressing_the_button_again_asks_whether_it_was_the_person() {
        let join = Join {
            op: op(),
            nonce: Some("nonce-12".to_owned()),
        };
        let page = Question::new(&join, Some(&op()));
        assert_eq!(page.title, "Did you just press SHARE MY STATUS?");
        assert_eq!(
            page.text,
            "You are already sharing in op K7QM-2XPA-9RTD. If you pressed SHARE MY STATUS on the \
             board again, press Yes. If that was not you, press Cancel."
        );
        assert_eq!(page.yes, "Yes");
    }

    #[test]
    fn the_answers_about_another_folder_are_named_as_the_box_names_them() {
        assert_eq!(
            READ_OTHER_ANSWERS,
            "No: VerseTAK will not ask about that folder again. Not now: it asks again the next \
             time it starts."
        );
        // The message box has only these two.
        assert_eq!(
            READ_OTHER_OK_CANCEL,
            "OK uses that folder. Cancel asks again the next time VerseTAK starts."
        );
    }

    #[test]
    fn every_action_has_its_own_number() {
        for (number, action) in (1..).zip(Action::ALL) {
            assert_eq!(action as usize, number);
        }
        assert_eq!(Action::ShowOverlay as usize, 11);
        assert_eq!(Action::MoveOverlay as usize, 12);
        assert_eq!(Action::OverlayToTop as usize, 13);
    }
}
