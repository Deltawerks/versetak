//! The overlay without its window: what is to be shown and where, what the page in it may load,
//! and the order in which windows are opened and closed.

use std::cell::{Cell, RefCell};
use std::path::PathBuf;

use reqwest::Url;
use serde::{Deserialize, Serialize};
use vt_hub::IoCode;

/// The size at a scale of 100 %.
const WIDTH: i32 = 260;
const HEIGHT: i32 = 340;
/// So much of it, in both directions, has to be on a screen for a place to count, at 100 %.
const LEAST: i32 = 40;
/// The dots per inch of a scale of 100 %.
const PLAIN_DPI: i32 = 96;

/// The overlay's upper left corner, in the pixels of the whole desktop.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Spot {
    pub x: i32,
    pub y: i32,
}

/// An overlay that is to be shown.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Overlay {
    /// Which one it is. What its window reports comes with this number.
    pub number: u64,
    /// The address of the view it shows.
    pub link: String,
    /// Where the person put it, if they ever did.
    pub place: Option<Spot>,
    /// The folder that the WebView keeps its data in.
    pub folder: PathBuf,
}

/// What an overlay's window reports.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OverlayNews {
    Shown,
    /// The person has dragged it here.
    Moved(Spot),
    /// It could not be shown, or is gone by itself.
    Failed(Trouble),
}

/// Why there is no overlay.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Trouble {
    /// This PC has no WebView2.
    NoRuntime,
    /// Its data would be in a game folder or in the current one.
    Folder,
    /// Windows made no window.
    Window(IoCode),
    /// The WebView could not be made, with the number that Windows gave for it.
    WebView(Option<i32>),
    /// The WebView did not answer in time.
    Silent,
    /// The WebView's own program ended.
    Ended,
}

/// A screen: its edges in the pixels of the whole desktop, and its dots per inch.
#[derive(Debug, Clone, Copy)]
pub(super) struct Screen {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
    pub dpi: i32,
    pub main: bool,
}

/// Where a window is, in the pixels of the whole desktop.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Area {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

fn scaled(length: i32, dpi: i32) -> i32 {
    length * dpi / PLAIN_DPI
}

/// The overlay with its corner here, in the size that belongs to a screen with so many dots per
/// inch. The size it had before counts for nothing.
pub(super) fn sized(corner: Spot, dpi: i32) -> Area {
    Area {
        x: corner.x,
        y: corner.y,
        width: scaled(WIDTH, dpi),
        height: scaled(HEIGHT, dpi),
    }
}

impl Screen {
    /// The area moved so far that all of it is on this screen, as far as it fits.
    fn inside(&self, area: Area) -> Area {
        Area {
            x: area.x.min(self.right - area.width).max(self.left),
            y: area.y.min(self.bottom - area.height).max(self.top),
            ..area
        }
    }

    /// The width and the height of what of the area is on this screen. Below zero there is none.
    fn common(&self, area: Area) -> (i64, i64) {
        // Wide numbers, because a place in the settings can be any number.
        let common = |start: i32, length: i32, from: i32, to: i32| {
            let end = i64::from(start) + i64::from(length);
            end.min(i64::from(to)) - i64::from(start.max(from))
        };
        let width = common(area.x, area.width, self.left, self.right);
        let height = common(area.y, area.height, self.top, self.bottom);
        (width, height)
    }

    /// How much of the area is on this screen.
    fn share(&self, area: Area) -> i64 {
        let (width, height) = self.common(area);
        width.max(0) * height.max(0)
    }

    /// The same, or `None` when that is too little to be found.
    fn seen(&self, area: Area) -> Option<i64> {
        let (width, height) = self.common(area);
        let least = i64::from(scaled(LEAST, self.dpi));
        (width >= least && height >= least).then(|| width * height)
    }
}

/// Where the overlay goes: to its `place`, or, when that is on no screen, to the left edge of the
/// main screen, a quarter of the way down. Its size is in the scale of the screen that most of it
/// is on, which is the one that Windows says it is on.
pub(super) fn area(place: Option<Spot>, screens: &[Screen]) -> Area {
    let there = place.and_then(|spot| {
        let on = screens.iter().filter_map(|screen| {
            let area = sized(spot, screen.dpi);
            let seen = screen.seen(area)?;
            let fits = screens.iter().all(|other| other.share(area) <= seen);
            Some((fits, seen, screen, area))
        });
        let (fits, _, screen, area) = on.max_by_key(|(fits, seen, ..)| (*fits, *seen))?;
        // Between two scales it can be mostly on the other screen in the size of either one.
        Some(if fits { area } else { screen.inside(area) })
    });
    there.unwrap_or_else(|| {
        let main = screens.iter().find(|screen| screen.main);
        let main = main.or(screens.first()).copied().unwrap_or(Screen {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
            dpi: PLAIN_DPI,
            main: true,
        });
        let corner = Spot {
            x: main.left,
            y: main.top + (main.bottom - main.top) / 4,
        };
        sized(corner, main.dpi)
    })
}

/// Commit a drag on the screen containing the largest part of the overlay.
/// Let the pointer cross monitors freely during a drag. On release, keep the
/// whole bar reachable and snap the last 12 logical pixels to the top edge.
pub(super) fn placement(current: Area, screens: &[Screen], top: bool) -> Area {
    let Some(screen) = screens
        .iter()
        .max_by_key(|s| s.share(current))
        .filter(|s| s.share(current) > 0)
    else {
        let first = area(None, screens);
        return if top && !screens.is_empty() {
            Area {
                y: screens.iter().find(|s| s.main).unwrap_or(&screens[0]).top,
                ..first
            }
        } else {
            first
        };
    };
    let mut next = screen.inside(sized(
        Spot {
            x: current.x,
            y: current.y,
        },
        screen.dpi,
    ));
    if top || next.y - screen.top <= scaled(12, screen.dpi) {
        next.y = screen.top;
    }
    next
}

/// The address of the overlay's view, made from the one that "Open the board" opens.
pub(super) fn view_link(board: &str) -> String {
    format!("{board}&v=ov")
}

/// Whether the overlay that shows `link` may load `other`: only what is on the same site.
pub(super) fn may_load(link: &str, other: &str) -> bool {
    let (Ok(link), Ok(other)) = (Url::parse(link), Url::parse(other)) else {
        return false;
    };
    // The origin of a `blob:` address is that of the site it was made on.
    other.scheme() == link.scheme() && other.origin() == link.origin()
}

/// Whether a frame inside the page that shows `link` may load `other`: what the page itself may, and
/// the two addresses that fetch nothing. The hub's library makes an empty frame where a network
/// blocks its WebSocket.
pub(super) fn may_frame(link: &str, other: &str) -> bool {
    matches!(other, "about:blank" | "about:srcdoc") || may_load(link, other)
}

/// The overlay's window, if it is open. Opening one takes a moment in which the program's other
/// messages go on being handled, so what is wanted can change while it opens.
pub(super) struct Stage<W> {
    wanted: RefCell<Option<Overlay>>,
    open: RefCell<Option<(u64, W)>>,
    busy: Cell<bool>,
    /// The overlay whose window is being opened.
    opening: Cell<Option<u64>>,
}

impl<W> Default for Stage<W> {
    fn default() -> Self {
        Stage {
            wanted: RefCell::default(),
            open: RefCell::default(),
            busy: Cell::default(),
            opening: Cell::default(),
        }
    }
}

impl<W> Stage<W> {
    /// From the next [`Stage::settle`] on this overlay is shown, or none.
    pub fn want(&self, overlay: Option<Overlay>) {
        self.wanted.replace(overlay);
    }

    fn wants(&self) -> Option<u64> {
        self.wanted.borrow().as_ref().map(|overlay| overlay.number)
    }

    /// Closes and opens windows until the one that is wanted is there, and says with `tell` what
    /// came of opening it. When this is called while a window opens, the call that opens it does
    /// the rest; `cancel` makes it stop waiting when that window is not wanted any more.
    pub fn settle(
        &self,
        open: impl Fn(&Overlay) -> Result<W, Trouble>,
        tell: impl Fn(u64, Result<(), Trouble>),
        cancel: impl Fn(),
    ) {
        if self.busy.replace(true) {
            let opening = self.opening.get();
            if opening.is_some() && opening != self.wants() {
                cancel();
            }
            return;
        }
        loop {
            let there = self.open.borrow().as_ref().map(|(number, _)| *number);
            if there == self.wants() {
                break;
            }
            // Out of its cell first, because closing it can bring messages too.
            let before = self.open.take();
            drop(before);
            let wanted = self.wanted.borrow().clone();
            let Some(overlay) = wanted else { continue };
            self.opening.set(Some(overlay.number));
            let opened = open(&overlay);
            self.opening.set(None);
            if self.wants() != Some(overlay.number) {
                continue;
            }
            match opened {
                Ok(window) => {
                    self.open.replace(Some((overlay.number, window)));
                    tell(overlay.number, Ok(()));
                }
                Err(trouble) => {
                    self.want(None);
                    tell(overlay.number, Err(trouble));
                }
            }
        }
        self.busy.set(false);
    }

    /// Whether the overlay with this number is still the one that is wanted. If so, it is not any
    /// more, because its window has nothing to show.
    pub fn is_lost(&self, number: u64) -> bool {
        let wanted = self.wants() == Some(number);
        if wanted {
            self.want(None);
        }
        wanted
    }

    /// Does this with the window, if one is open.
    pub fn with(&self, body: impl FnOnce(&W)) {
        if let Some((_, window)) = &*self.open.borrow() {
            body(window);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAIN: Screen = Screen {
        left: 0,
        top: 0,
        right: 5120,
        bottom: 1440,
        dpi: 192,
        main: true,
    };
    const LEFT: Screen = Screen {
        left: -1920,
        top: 200,
        right: 0,
        bottom: 1280,
        dpi: 96,
        main: false,
    };
    const FIRST: Area = Area {
        x: 0,
        y: 360,
        width: 520,
        height: 680,
    };

    fn at(x: i32, y: i32) -> Option<Spot> {
        Some(Spot { x, y })
    }

    #[test]
    fn drop_snaps_to_the_top_at_screen_scale_and_keeps_the_bar_reachable() {
        let screens = [LEFT, MAIN];
        let place = |x, y, top| placement(Area { x, y, ..FIRST }, &screens, top);
        assert_eq!(place(380, 24, false).y, 0);
        assert_eq!(place(380, 25, false).y, 25);
        assert_eq!(place(380, -200, false).y, 0);
        assert_eq!(
            place(5000, 1300, false),
            Area {
                x: 4600,
                y: 760,
                ..FIRST
            }
        );
        assert_eq!(
            place(420, 450, true),
            Area {
                x: 420,
                y: 0,
                ..FIRST
            }
        );
        assert_eq!(
            place(-1000, 590, true),
            sized(Spot { x: -1000, y: 200 }, 96)
        );
        assert_eq!(place(-1000, 211, false).y, 200);
        assert_eq!(place(-1000, 213, false).y, 213);
        assert_eq!(place(10000, 600, true).y, 0);
    }

    #[test]
    fn it_starts_at_the_left_edge_of_the_main_screen_a_quarter_down() {
        assert_eq!(area(None, &[LEFT, MAIN]), FIRST);
        // Windows named no screen at all.
        let nowhere = area(None, &[]);
        assert_eq!((nowhere.width, nowhere.height), (260, 340));
    }

    #[test]
    fn it_goes_back_to_its_place_in_the_scale_of_the_screen_there() {
        let screens = [LEFT, MAIN];
        let there = area(at(3000, 500), &screens);
        assert_eq!(
            there,
            Area {
                x: 3000,
                y: 500,
                ..FIRST
            }
        );
        let left = Area {
            x: -1000,
            y: 300,
            width: 260,
            height: 340,
        };
        assert_eq!(area(at(-1000, 300), &screens), left);
        // Partly beyond the edge is where the person put it.
        assert_eq!(area(at(5000, 1300), &screens).x, 5000);
    }

    #[test]
    fn a_place_that_is_on_no_screen_any_more_is_the_first_one_again() {
        assert_eq!(area(at(-1000, 300), &[MAIN]), FIRST, "the screen is gone");
        for (x, y) in [
            (5119, 500),
            (5100, 500),
            (300, 1439),
            (300, -680),
            (i32::MAX, i32::MAX),
            (i32::MIN, i32::MIN),
        ] {
            assert_eq!(area(at(x, y), &[MAIN]), FIRST, "{x}, {y}");
        }
    }

    #[test]
    fn the_size_is_that_of_the_screen_s_scale_in_both_directions() {
        let corner = Spot { x: 10, y: 20 };
        let size = |dpi| {
            let area = sized(corner, dpi);
            assert_eq!((area.x, area.y), (10, 20));
            (area.width, area.height)
        };
        assert_eq!(size(96), (260, 340));
        assert_eq!(size(192), (520, 680));
        assert_eq!(size(144), (390, 510));

        // Put back from the screen at 100 % to the one at 200 % and the other way round: what
        // Windows then says about the scale changes nothing.
        let there = at(-1000, 300);
        for (screens, dpi) in [(&[MAIN][..], MAIN.dpi), (&[LEFT, MAIN][..], LEFT.dpi)] {
            let area = area(there, screens);
            let corner = Spot {
                x: area.x,
                y: area.y,
            };
            assert_eq!(area, sized(corner, dpi));
        }
    }

    /// Windows gives a window the scale of the screen that most of it is on, so a size in another
    /// scale would not be left alone.
    #[test]
    fn most_of_it_is_always_on_the_screen_whose_scale_it_has() {
        let screens = [LEFT, MAIN];
        for x in -600..100 {
            let area = area(at(x, 500), &screens);
            let on = screens.iter().max_by_key(|screen| screen.share(area));
            let dpi = on.expect("a screen").dpi;
            assert_eq!(area, sized(Spot { x: area.x, y: 500 }, dpi), "{x}");
            assert!((area.x - x).abs() <= 260, "{x} became {}", area.x);
        }
    }

    #[test]
    fn only_the_board_s_own_site_is_loaded() {
        let link = view_link("https://board.test/#r=K7QM2XPA9RTD&me=uid1");
        assert_eq!(link, "https://board.test/#r=K7QM2XPA9RTD&me=uid1&v=ov");
        for own in [&*link, "https://board.test/", "https://BOARD.test:443/x?y"] {
            assert!(may_load(&link, own), "{own}");
        }
        for other in [
            "http://board.test/",
            "https://board.test:8443/",
            "https://board.test.evil.test/",
            "https://board.test@evil.test/",
            "https://evil.test/#https://board.test/",
            "https://www.board.test/",
            "blob:https://board.test/1234",
            "file:///C:/Windows/win.ini",
            "data:text/html,x",
            "javascript:alert(1)",
            "about:blank",
            "edge://settings",
            "",
        ] {
            assert!(!may_load(&link, other), "{other}");
        }
        // The hub of a developer's own.
        let local = view_link("http://localhost:5000/#r=K7QM2XPA9RTD&me=uid1");
        assert!(may_load(&local, "http://localhost:5000/"));
        assert!(!may_load(&local, "http://localhost:5001/"));
    }

    #[test]
    fn a_frame_loads_the_board_s_own_site_or_nothing_at_all() {
        let link = view_link("https://board.test/#r=K7QM2XPA9RTD&me=uid1");
        for own in ["https://board.test/", "https://board.test/x?y#z"] {
            assert!(may_frame(&link, own), "{own}");
        }
        for empty in ["about:blank", "about:srcdoc"] {
            assert!(may_frame(&link, empty), "{empty}");
            assert!(
                !may_load(&link, empty),
                "{empty} is not for the page itself"
            );
        }
        for other in [
            "https://evil.test/",
            "http://board.test/",
            "https://evil.test/about:blank",
            "file:///C:/Windows/win.ini",
            "data:text/html,x",
            "blob:https://board.test/1234",
            "javascript:alert(1)",
            "versetak://join/K7QM2XPA9RTD",
            "about:config",
            "edge://settings",
            "",
        ] {
            assert!(!may_frame(&link, other), "{other}");
        }
    }

    fn overlay(number: u64) -> Option<Overlay> {
        Some(Overlay {
            number,
            link: String::new(),
            place: None,
            folder: PathBuf::new(),
        })
    }

    /// Writes down when it is closed.
    struct Window<'a>(u64, &'a RefCell<Vec<String>>);

    impl Drop for Window<'_> {
        fn drop(&mut self) {
            self.1.borrow_mut().push(format!("close {}", self.0));
        }
    }

    /// Settles with a stand-in for the windows, during whose opening `meanwhile` happens.
    fn settle<'a>(
        stage: &Stage<Window<'a>>,
        seen: &'a RefCell<Vec<String>>,
        meanwhile: &dyn Fn(u64),
    ) {
        let note = |line| seen.borrow_mut().push(line);
        stage.settle(
            |overlay| {
                note(format!("open {}", overlay.number));
                meanwhile(overlay.number);
                Ok(Window(overlay.number, seen))
            },
            |number, result| note(format!("tell {number} {}", result.is_ok())),
            || note("cancel".to_owned()),
        );
    }

    #[test]
    fn one_window_is_open_at_a_time() {
        let seen = RefCell::default();
        let stage = Stage::default();
        stage.want(overlay(1));
        settle(&stage, &seen, &|_| ());
        settle(&stage, &seen, &|_| ());
        stage.want(overlay(2));
        settle(&stage, &seen, &|_| ());
        assert!(!stage.is_lost(1), "that one is gone already");
        assert!(stage.is_lost(2));
        settle(&stage, &seen, &|_| ());
        let lines = ["open 1", "tell 1 true", "close 1", "open 2", "tell 2 true"];
        assert_eq!(*seen.borrow(), [&lines[..], &["close 2"]].concat());
    }

    #[test]
    fn what_changes_while_a_window_opens_counts() {
        let seen = RefCell::default();
        let stage = Stage::default();
        stage.want(overlay(1));
        settle(&stage, &seen, &|_| {
            stage.want(None);
            // As the message that brings it does, in the middle of the first call.
            settle(&stage, &seen, &|_| panic!("a second window at once"));
        });
        let lines = ["open 1", "cancel", "close 1"];
        assert_eq!(*seen.borrow(), lines, "nothing is told");

        seen.borrow_mut().clear();
        stage.want(overlay(2));
        settle(&stage, &seen, &|number| {
            // Nothing has changed at first.
            settle(&stage, &seen, &|_| ());
            if number == 2 {
                stage.want(overlay(3));
                settle(&stage, &seen, &|_| ());
            }
        });
        let lines = ["open 2", "cancel", "close 2", "open 3", "tell 3 true"];
        assert_eq!(*seen.borrow(), lines);
    }

    #[test]
    fn a_window_that_cannot_be_opened_is_told_once_and_not_tried_again() {
        let stage: Stage<()> = Stage::default();
        let (tries, told) = (Cell::new(0), RefCell::new(Vec::new()));
        stage.want(overlay(1));
        for _ in 0..2 {
            stage.settle(
                |_| {
                    tries.set(tries.get() + 1);
                    Err(Trouble::NoRuntime)
                },
                |number, result| told.borrow_mut().push((number, result)),
                || panic!("nothing to cancel"),
            );
        }
        assert_eq!(tries.get(), 1);
        assert_eq!(*told.borrow(), [(1, Err(Trouble::NoRuntime))]);
    }

    #[test]
    fn after_an_opening_that_was_cancelled_the_next_one_works() {
        let stage = Stage::default();
        let (cancelled, told) = (Cell::new(false), RefCell::new(Vec::new()));
        let open = |overlay: &Overlay| {
            if overlay.number == 1 {
                // The WebView never answers, and the program gives up.
                stage.want(None);
                stage.settle(|_| Ok(()), |_, _| (), || cancelled.set(true));
                return Err(Trouble::WebView(None));
            }
            Ok(())
        };
        for number in [1, 2] {
            stage.want(overlay(number));
            stage.settle(
                open,
                |number, result| told.borrow_mut().push((number, result)),
                || (),
            );
        }
        assert!(cancelled.get());
        assert_eq!(*told.borrow(), [(2, Ok(()))]);
    }
}
