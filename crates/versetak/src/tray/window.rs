//! The icon by the clock, its menu and the program's hidden window, which receives what happens to
//! them.

use std::cell::{Cell, RefCell};
use std::io;
use std::path::PathBuf;
use std::ptr::{null, null_mut};
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::{Duration, Instant};

use tokio::runtime::Runtime;
use tokio::sync::mpsc::UnboundedSender;
use windows_sys::Win32::Foundation::{GlobalFree, HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock};
use windows_sys::Win32::System::Ole::CF_UNICODETEXT;
use windows_sys::Win32::UI::HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi};
use windows_sys::Win32::UI::Shell::{
    NIF_ICON, NIF_INFO, NIF_MESSAGE, NIF_SHOWTIP, NIF_TIP, NIIF_NONE, NIM_ADD, NIM_DELETE,
    NIM_MODIFY, NIM_SETVERSION, NIN_SELECT, NOTIFYICON_VERSION_4, NOTIFYICONDATAW,
    NOTIFYICONDATAW_0, Shell_NotifyIconW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, ChangeWindowMessageFilterEx, CreatePopupMenu, CreateWindowExW, DefWindowProcW,
    DestroyIcon, DestroyMenu, DestroyWindow, DispatchMessageW, FindWindowW, GetMessageW,
    GetSystemMetrics, HICON, IMAGE_ICON, KillTimer, LR_DEFAULTCOLOR, LoadImageW, MF_CHECKED,
    MF_DISABLED, MF_GRAYED, MF_SEPARATOR, MF_STRING, MSG, MSGFLT_ALLOW, PM_REMOVE, PeekMessageW,
    PostMessageW, PostQuitMessage, RegisterClassW, RegisterWindowMessageW, SM_CXSMICON,
    SM_CYSMICON, SM_MENUDROPALIGNMENT, SetForegroundWindow, SetTimer, TPM_BOTTOMALIGN,
    TPM_LEFTALIGN, TPM_RIGHTALIGN, TPM_RIGHTBUTTON, TrackPopupMenu, TranslateMessage, WM_APP,
    WM_CLOSE, WM_COMMAND, WM_CONTEXTMENU, WM_DESTROY, WM_DISPLAYCHANGE, WM_DPICHANGED,
    WM_ENDSESSION, WM_NULL, WM_QUIT, WM_TIMER, WNDCLASSW, WS_EX_TOOLWINDOW, WS_OVERLAPPED,
};
use windows_sys::core::PCWSTR;

use super::overlay::{Overlay, OverlayNews, Stage, Trouble};
use super::overlay_window::Frame;
use super::pipe::Door;
use super::program::{Command, Desk, Place, run};
use super::words::{Action, Item, View};
use super::{boxes, picker, switches, words};
use crate::console::{open_page, wide};

/// The numbers that `build.rs` gives the pictures.
pub(super) const ICON_PROGRAM: u16 = 1;
const ICON_IDLE: u16 = 2;
const ICON_LIVE: u16 = 3;

/// There are [`Event`]s to take.
const WM_NEWS: u32 = WM_APP;
/// Something happened to the icon.
const WM_ICON: u32 = WM_APP + 1;
/// The program of the overlay's WebView has ended. With it comes the overlay's number.
const WM_OVERLAY_LOST: u32 = WM_APP + 2;
/// `NIN_KEYSELECT`: the icon was chosen with the keyboard.
const KEY_SELECT: u32 = NIN_SELECT + 1;
/// How long the program may hold up Windows logging off. Windows itself waits 5 s.
const LAST_MOMENT: Duration = Duration::from_millis(4500);
/// How often to try for the clipboard, which another program may have open.
const CLIPBOARD_TRIES: u32 = 10;

/// The timer that tries again to add the icon, how often it does so in milliseconds, and how many
/// times. After that only a taskbar that starts anew brings the icon.
const ICON_TIMER: usize = 1;
const ICON_RETRY: u32 = 1000;
const ICON_TRIES: u32 = 60;

/// Whether the folder picker is open.
static PICKING: AtomicBool = AtomicBool::new(false);

/// What the program has for the window.
enum Event {
    Show(View),
    Notice(String),
    Copy(String, Option<&'static str>),
    /// Shows this overlay, or none.
    Overlay(Option<Overlay>),
    /// Whether the overlay can be dragged.
    MoveOverlay(bool),
    /// It has ended, whether it left the op or failed.
    Ended {
        failed: bool,
    },
}

/// The program's way to the window, from any thread.
#[derive(Clone)]
struct Mail {
    /// An `HWND`, which is a number to every thread but its own.
    window: usize,
    events: Sender<Event>,
    commands: UnboundedSender<Command>,
}

impl Mail {
    fn send(&self, event: Event) {
        let _ = self.events.send(event);
        // SAFETY: a message without pointers; a window that is gone only makes the call fail.
        unsafe { PostMessageW(self.window as HWND, WM_NEWS, 0, 0) };
    }
}

impl Desk for Mail {
    fn show(&self, view: View) {
        self.send(Event::Show(view));
    }

    fn notice(&self, text: &str) {
        self.send(Event::Notice(text.to_owned()));
    }

    fn ask_update(&self) {
        let commands = self.commands.clone();
        std::thread::spawn(move || {
            let agreed = boxes::ask_update();
            let _ = commands.send(Command::UpdateAnswer { agreed });
        });
    }

    fn ask_folder(&self, other: PathBuf, trusted: PathBuf) {
        let commands = self.commands.clone();
        std::thread::spawn(move || {
            let choice = boxes::ask_folder(&other, &trusted);
            let _ = commands.send(Command::FolderAnswer { dir: other, choice });
        });
    }

    fn open_page(&self, link: &str, board: bool) {
        let link = link.to_owned();
        let commands = self.commands.clone();
        // On its own thread, because starting a browser can take seconds.
        std::thread::spawn(move || {
            if !open_page(&link) && board {
                let _ = commands.send(Command::BoardFailed);
            }
        });
    }

    fn show_box(&self, text: &'static str) {
        std::thread::spawn(move || boxes::show(text));
    }

    fn copy(&self, text: &str, done: Option<&'static str>) {
        self.send(Event::Copy(text.to_owned(), done));
    }

    fn show_overlay(&self, overlay: Overlay) {
        self.send(Event::Overlay(Some(overlay)));
    }

    fn hide_overlay(&self) {
        self.send(Event::Overlay(None));
    }

    fn move_overlay(&self, on: bool) {
        self.send(Event::MoveOverlay(on));
    }
}

/// The window's side.
struct Ui {
    window: HWND,
    events: Receiver<Event>,
    commands: UnboundedSender<Command>,
    view: RefCell<View>,
    icon: Cell<HICON>,
    /// Sent to every window when the taskbar starts, also after it crashed.
    taskbar_created: u32,
    menu_open: Cell<bool>,
    /// How many more times to try to add the icon.
    icon_tries: Cell<u32>,
    overlay: Stage<Frame>,
    /// Whether the window is gone and the program is to end.
    gone: Cell<bool>,
}

thread_local! {
    static UI: RefCell<Option<Rc<Ui>>> = const { RefCell::new(None) };
}

/// Puts the icon by the clock and runs the program until it is told to quit. `first` is what to do
/// at the start.
pub(super) fn show(
    runtime: &Runtime,
    door: Door,
    place: Place,
    first: Vec<Command>,
) -> io::Result<()> {
    let window = create_window()?;
    let (events, received) = channel();
    let (commands, orders) = tokio::sync::mpsc::unbounded_channel();
    for command in first {
        let _ = commands.send(command);
    }
    let name = wide("TaskbarCreated");
    // SAFETY: the name is NUL-terminated, and the window is this thread's own.
    let taskbar_created = unsafe {
        let message = RegisterWindowMessageW(name.as_ptr());
        // For a program that runs as administrator, unlike the taskbar.
        ChangeWindowMessageFilterEx(window, message, MSGFLT_ALLOW, null_mut());
        message
    };
    let ui = Rc::new(Ui {
        window,
        events: received,
        commands: commands.clone(),
        view: RefCell::default(),
        icon: Cell::new(null_mut()),
        taskbar_created,
        menu_open: Cell::new(false),
        icon_tries: Cell::new(0),
        overlay: Stage::default(),
        gone: Cell::new(false),
    });
    ui.start_icon();
    UI.set(Some(ui.clone()));

    let mail = Mail {
        window: window as usize,
        events,
        commands: commands.clone(),
    };
    let program = runtime.spawn(run(place, Arc::new(mail.clone()), orders));
    let serving = runtime.spawn(door.serve(commands));
    runtime.spawn(async move {
        let failed = program.await.is_err();
        // From here on another start becomes the tray program itself.
        serving.abort();
        let _ = serving.await;
        mail.send(Event::Ended { failed });
    });
    pump();
    UI.set(None);
    Ok(())
}

/// Handles messages until the window is gone.
fn pump() {
    let mut message = MSG::default();
    // SAFETY: `message` is a valid place to write to, and is only read after a message came.
    unsafe {
        while GetMessageW(&raw mut message, null_mut(), 0, 0) > 0 {
            TranslateMessage(&raw const message);
            DispatchMessageW(&raw const message);
        }
    }
}

/// Takes a message to quit out of the queue, if there is one.
fn take_quit() {
    let mut message = MSG::default();
    // SAFETY: `message` is a valid place to write to.
    unsafe { PeekMessageW(&raw mut message, null_mut(), WM_QUIT, WM_QUIT, PM_REMOVE) };
}

/// A window that is never shown. It is not a message-only window, because those hear neither of
/// the taskbar starting nor of Windows ending.
fn create_window() -> io::Result<HWND> {
    let (class, title) = (wide("VerseTAK.Tray"), wide("VerseTAK"));
    // SAFETY: the strings are NUL-terminated and outlive the calls; `on_message` has the right
    // signature; everything else may be null.
    let window = unsafe {
        let instance = GetModuleHandleW(null());
        let definition = WNDCLASSW {
            lpfnWndProc: Some(on_message),
            hInstance: instance,
            lpszClassName: class.as_ptr(),
            ..WNDCLASSW::default()
        };
        RegisterClassW(&raw const definition);
        CreateWindowExW(
            WS_EX_TOOLWINDOW,
            class.as_ptr(),
            title.as_ptr(),
            WS_OVERLAPPED,
            0,
            0,
            0,
            0,
            null_mut(),
            null_mut(),
            instance,
            null(),
        )
    };
    if window.is_null() {
        Err(io::Error::last_os_error())
    } else {
        Ok(window)
    }
}

unsafe extern "system" fn on_message(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    // A copy, because a menu that is open handles messages too.
    let ui = UI.with_borrow(Clone::clone);
    if ui.is_some_and(|ui| ui.handle(message, wparam, lparam)) {
        return 0;
    }
    // SAFETY: the system's own arguments, passed on.
    unsafe { DefWindowProcW(window, message, wparam, lparam) }
}

impl Ui {
    /// Whether the message needs nothing more.
    fn handle(&self, message: u32, wparam: WPARAM, lparam: LPARAM) -> bool {
        match message {
            WM_NEWS => {
                while let Ok(event) = self.events.try_recv() {
                    self.take(event);
                }
            }
            WM_ICON => {
                if let WM_CONTEXTMENU | NIN_SELECT | KEY_SELECT = low(lparam as usize) {
                    // Where the icon is; a screen left of the main one has negative numbers.
                    let side = |number: u32| i32::from(number as u16 as i16);
                    self.open_menu(side(low(wparam)), side(low(wparam >> 16)));
                }
            }
            WM_COMMAND => self.choose(low(wparam) as usize),
            WM_CLOSE => self.order(Command::Quit),
            // Windows logs off or shuts down, and may end the program as soon as this returns.
            WM_ENDSESSION if wparam != 0 => {
                self.order(Command::WindowsEnds);
                self.wait_for_the_end();
                self.set_overlay(None);
                self.remove_icon();
                // SAFETY: the window is this thread's own.
                unsafe { DestroyWindow(self.window) };
            }
            WM_DISPLAYCHANGE | WM_DPICHANGED => self.update_icon(),
            WM_DESTROY => {
                self.gone.set(true);
                // SAFETY: a call that only takes a number.
                unsafe { PostQuitMessage(0) };
            }
            WM_OVERLAY_LOST => {
                let number = wparam as u64;
                if self.overlay.is_lost(number) {
                    self.settle_overlay();
                    self.report(number, Err(Trouble::Ended));
                }
            }
            WM_TIMER if wparam == ICON_TIMER => self.add_icon(),
            _ if message == self.taskbar_created => self.start_icon(),
            _ => return false,
        }
        true
    }

    fn order(&self, command: Command) {
        let _ = self.commands.send(command);
    }

    fn set_overlay(&self, overlay: Option<Overlay>) {
        self.overlay.want(overlay);
        self.settle_overlay();
    }

    fn settle_overlay(&self) {
        self.overlay.settle(
            |overlay| {
                let commands = self.commands.clone();
                let opened = Frame::open(overlay, commands, self.window, WM_OVERLAY_LOST);
                // One that came too late to cancel must not end the program.
                take_quit();
                opened
            },
            |number, result| self.report(number, result),
            // The WebView handles this thread's messages while it opens, without an end when it
            // never answers. This message is what makes it stop.
            // SAFETY: a call that only takes a number.
            || unsafe { PostQuitMessage(0) },
        );
        if self.gone.get() {
            // The message that ends the program is lost when it comes while the WebView opens.
            // SAFETY: a call that only takes a number.
            unsafe { PostQuitMessage(0) };
        }
    }

    fn report(&self, number: u64, result: Result<(), Trouble>) {
        let news = result.map_or_else(OverlayNews::Failed, |()| OverlayNews::Shown);
        self.order(Command::Overlay { number, news });
    }

    fn take(&self, event: Event) {
        match event {
            Event::Show(view) => {
                self.view.replace(view);
                self.update_icon();
            }
            Event::Notice(text) => self.notify(&text),
            Event::Copy(text, done) => self.copy(&text, done),
            Event::Overlay(overlay) => self.set_overlay(overlay),
            Event::MoveOverlay(on) => self.overlay.with(|frame| frame.set_moving(on)),
            Event::Ended { failed } => {
                // It is there still when the program failed.
                self.set_overlay(None);
                self.remove_icon();
                if failed {
                    boxes::show("VerseTAK stopped because of an error in the program.");
                }
                // SAFETY: the window is this thread's own.
                unsafe { DestroyWindow(self.window) };
            }
        }
    }

    /// Waits, for as long as Windows allows, until the op is left.
    fn wait_for_the_end(&self) {
        let deadline = Instant::now() + LAST_MOMENT;
        while let Some(left) = deadline.checked_duration_since(Instant::now()) {
            match self.events.recv_timeout(left) {
                Ok(Event::Ended { .. }) | Err(_) => return,
                Ok(_) => {}
            }
        }
    }

    fn choose(&self, number: usize) {
        let chosen = Action::ALL.into_iter().find(|a| *a as usize == number);
        let Some(action) = chosen else { return };
        self.order(match action {
            Action::OpenBoard => Command::OpenBoard,
            Action::CopyInvite => Command::CopyInvite,
            Action::Rejoin => Command::Rejoin,
            Action::OpenLast => Command::OpenLast,
            Action::Leave => Command::Leave,
            Action::Record => Command::ToggleRecord,
            Action::Quit => Command::Quit,
            Action::Update => Command::Update,
            Action::Diagnostics => Command::CopyDiagnostics,
            Action::ShowOverlay => Command::ToggleOverlay,
            Action::MoveOverlay => Command::ToggleMove,
            Action::OverlayToTop => return self.overlay.with(Frame::to_top),
            Action::FindGame => return self.find_game(),
        });
    }

    /// Lets the person pick the game's folder, on a thread of its own.
    fn find_game(&self) {
        if PICKING.swap(true, Ordering::Relaxed) {
            return;
        }
        self.order(Command::FindGame);
        let commands = self.commands.clone();
        std::thread::spawn(move || {
            let picked = picker::pick_folder(words::PICKER_TITLE);
            PICKING.store(false, Ordering::Relaxed);
            let command = match picked {
                Ok(Some(folder)) => Command::GameFolder(folder),
                Ok(None) => return,
                Err(_) => Command::Notice(words::NO_PICKER),
            };
            let _ = commands.send(command);
        });
    }

    /// Shows the menu at the icon. The choice arrives as a `WM_COMMAND`.
    fn open_menu(&self, x: i32, y: i32) {
        if self.menu_open.replace(true) {
            return;
        }
        let items = self.view.borrow().menu();
        // SAFETY: the menu is made, used and destroyed here; each text is NUL-terminated and
        // copied by the call.
        unsafe {
            let menu = CreatePopupMenu();
            for item in &items {
                let (flags, number, text) = match item {
                    Item::Status(text) => (MF_STRING | MF_DISABLED | MF_GRAYED, 0, text.as_str()),
                    Item::Separator => (MF_SEPARATOR, 0, ""),
                    Item::Button {
                        action,
                        label,
                        enabled,
                        ticked,
                    } => {
                        let mut flags = MF_STRING;
                        if !enabled {
                            flags |= MF_DISABLED | MF_GRAYED;
                        }
                        if *ticked {
                            flags |= MF_CHECKED;
                        }
                        (flags, *action as usize, &**label)
                    }
                };
                AppendMenuW(menu, flags, number, wide(text).as_ptr());
            }
            let side = if GetSystemMetrics(SM_MENUDROPALIGNMENT) == 0 {
                TPM_LEFTALIGN
            } else {
                TPM_RIGHTALIGN
            };
            let flags = side | TPM_BOTTOMALIGN | TPM_RIGHTBUTTON;
            // Without the window in front, a click elsewhere would not close the menu, and
            // without the empty message it would close at once the next time.
            SetForegroundWindow(self.window);
            TrackPopupMenu(menu, flags, x, y, 0, self.window, null());
            PostMessageW(self.window, WM_NULL, 0, 0);
            DestroyMenu(menu);
        }
        self.menu_open.set(false);
    }

    fn start_icon(&self) {
        self.icon_tries.set(ICON_TRIES);
        self.add_icon();
    }

    /// Adds the icon. When the taskbar refuses, because it is busy or not there yet, a timer comes
    /// back to it.
    fn add_icon(&self) {
        let mut data = self.icon_data(NIF_MESSAGE);
        data.uCallbackMessage = WM_ICON;
        // SAFETY: `data` is complete and only read during the calls.
        let added = unsafe {
            // One that is there already cannot be added, but changed.
            let added = Shell_NotifyIconW(NIM_ADD, &raw const data) != 0
                || Shell_NotifyIconW(NIM_MODIFY, &raw const data) != 0;
            data.Anonymous = NOTIFYICONDATAW_0 {
                uVersion: NOTIFYICON_VERSION_4,
            };
            Shell_NotifyIconW(NIM_SETVERSION, &raw const data);
            added
        };
        let left = self.icon_tries.get();
        // SAFETY: the window is this thread's own; setting the timer again only restarts it, and
        // one that is not set cannot be stopped, which is harmless.
        unsafe {
            if added || left == 0 {
                KillTimer(self.window, ICON_TIMER);
            } else {
                self.icon_tries.set(left - 1);
                SetTimer(self.window, ICON_TIMER, ICON_RETRY, None);
            }
        }
        self.update_icon();
    }

    /// Shows the picture and the tooltip that go with the view.
    fn update_icon(&self) {
        let mut data = self.icon_data(NIF_ICON | NIF_TIP | NIF_SHOWTIP);
        let live = {
            let view = self.view.borrow();
            fill(&mut data.szTip, &view.tooltip());
            view.is_live()
        };
        data.hIcon = load_icon(if live { ICON_LIVE } else { ICON_IDLE });
        // SAFETY: `data` is complete and only read during the call. The taskbar has a copy of the
        // picture, so the one before can go; destroying none is harmless.
        unsafe {
            Shell_NotifyIconW(NIM_MODIFY, &raw const data);
            DestroyIcon(self.icon.replace(data.hIcon));
        }
    }

    fn remove_icon(&self) {
        let data = self.icon_data(0);
        // SAFETY: as in `update_icon`.
        unsafe {
            Shell_NotifyIconW(NIM_DELETE, &raw const data);
            DestroyIcon(self.icon.replace(null_mut()));
        }
    }

    fn notify(&self, text: &str) {
        if switches::noted("notice", text) {
            return;
        }
        let mut data = self.icon_data(NIF_INFO);
        fill(&mut data.szInfoTitle, "VerseTAK");
        fill(&mut data.szInfo, text);
        data.dwInfoFlags = NIIF_NONE;
        // SAFETY: `data` is complete and only read during the call.
        unsafe { Shell_NotifyIconW(NIM_MODIFY, &raw const data) };
    }

    fn icon_data(&self, flags: u32) -> NOTIFYICONDATAW {
        NOTIFYICONDATAW {
            cbSize: size_of::<NOTIFYICONDATAW>() as u32,
            hWnd: self.window,
            uID: 1,
            uFlags: flags,
            ..NOTIFYICONDATAW::default()
        }
    }

    fn copy(&self, text: &str, done: Option<&str>) {
        let copied = (0..CLIPBOARD_TRIES).any(|n| {
            if n > 0 {
                std::thread::sleep(Duration::from_millis(20));
            }
            to_clipboard(self.window, text)
        });
        if !copied {
            self.notify("Windows did not take the copy. Try again.");
        } else if let Some(done) = done {
            self.notify(done);
        }
    }
}

fn to_clipboard(window: HWND, text: &str) -> bool {
    let text = wide(text);
    // SAFETY: the memory is as long as the text and is written while it is locked. The clipboard
    // owns it after `SetClipboardData` succeeded; otherwise it is freed here.
    unsafe {
        if OpenClipboard(window) == 0 {
            return false;
        }
        EmptyClipboard();
        let memory = GlobalAlloc(GMEM_MOVEABLE, size_of_val(&text[..]));
        let place = GlobalLock(memory).cast::<u16>();
        let mut copied = false;
        if !place.is_null() {
            place.copy_from_nonoverlapping(text.as_ptr(), text.len());
            GlobalUnlock(memory);
            copied = !SetClipboardData(u32::from(CF_UNICODETEXT), memory).is_null();
        }
        if !copied && !memory.is_null() {
            GlobalFree(memory);
        }
        CloseClipboard();
        copied
    }
}

/// The picture in the size that small icons have on the taskbar's screen.
fn load_icon(number: u16) -> HICON {
    let taskbar = wide("Shell_TrayWnd");
    // SAFETY: the name is NUL-terminated. The calls take a missing window or picture and then
    // return zero, which stands for the main screen's size and for no picture.
    unsafe {
        let dpi = GetDpiForWindow(FindWindowW(taskbar.as_ptr(), null()));
        let size = |metric| match dpi {
            0 => GetSystemMetrics(metric),
            dpi => GetSystemMetricsForDpi(metric, dpi),
        };
        LoadImageW(
            GetModuleHandleW(null()),
            numbered(number),
            IMAGE_ICON,
            size(SM_CXSMICON),
            size(SM_CYSMICON),
            LR_DEFAULTCOLOR,
        )
        .cast()
    }
}

/// What the Windows API takes in place of a name for a resource that has a number.
pub(super) fn numbered(number: u16) -> PCWSTR {
    usize::from(number) as PCWSTR
}

/// The lower 16 bits.
fn low(value: usize) -> u32 {
    (value & 0xffff) as u32
}

/// Copies as much of the text as fits in front of the NUL, whole characters only. Text that was
/// cut ends in an ellipsis.
fn fill(place: &mut [u16], text: &str) {
    let room = place.len() - 1;
    let mut end = 0;
    let fits = text.encode_utf16().count() <= room;
    let limit = if fits { room } else { room - 1 };
    for c in text.chars() {
        let mut units = [0; 2];
        let units = c.encode_utf16(&mut units);
        if end + units.len() > limit {
            break;
        }
        place[end..end + units.len()].copy_from_slice(units);
        end += units.len();
    }
    if !fits {
        place[end] = '\u{2026}' as u16;
        end += 1;
    }
    place[end..].fill(0);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_is_cut_to_what_fits() {
        let filled = |text| {
            let mut place = [7; 6];
            fill(&mut place, text);
            assert_eq!(place[5], 0, "a NUL at the end");
            let end = place.iter().position(|&unit| unit == 0).expect("a NUL");
            String::from_utf16(&place[..end]).expect("whole characters")
        };
        assert_eq!(filled(""), "");
        assert_eq!(filled("abcde"), "abcde");
        assert_eq!(filled("abcdef"), "abcd…");
        assert_eq!(filled("abc\u{1f600}x"), "abc…");
        assert_eq!(filled("abc\u{1f600}"), "abc\u{1f600}");
    }
}
