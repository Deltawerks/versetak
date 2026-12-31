//! The overlay's window: see-through, on top of everything, never in front, and with a WebView in
//! it that shows the board's overlay view. Except while it is moved the mouse goes through it.

use std::cell::{Cell, RefCell};
use std::io;
use std::num::NonZeroIsize;
use std::ptr::{null, null_mut};
use std::rc::Rc;

use raw_window_handle::{
    HandleError, HasWindowHandle, RawWindowHandle, Win32WindowHandle, WindowHandle,
};
use tokio::sync::mpsc::UnboundedSender;
use vt_hub::IoCode;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
    COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED,
};
use webview2_com::{
    NavigationCompletedEventHandler, NavigationStartingEventHandler, ProcessFailedEventHandler,
    take_pwstr,
};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    EnableWindow, GetAsyncKeyState, ReleaseCapture, SetCapture, VK_LBUTTON, VK_RBUTTON,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, GW_CHILD, GWL_EXSTYLE, GetCursorPos, GetWindow,
    GetWindowLongPtrW, GetWindowRect, HWND_TOPMOST, IDC_SIZEALL, KillTimer, LoadCursorW,
    MA_NOACTIVATE, MONITORINFOF_PRIMARY, PostMessageW, RegisterClassW, SW_SHOWNOACTIVATE,
    SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SetTimer,
    SetWindowLongPtrW, SetWindowPos, ShowWindow, WM_CAPTURECHANGED, WM_DISPLAYCHANGE,
    WM_DPICHANGED, WM_ERASEBKGND, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEACTIVATE, WM_MOUSEMOVE,
    WM_TIMER, WNDCLASSW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_NOREDIRECTIONBITMAP,
    WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_SWAPBUTTON};
use windows_sys::core::BOOL;
use wry::{
    NewWindowResponse, PermissionResponse, WebContext, WebView, WebViewBuilder,
    WebViewBuilderExtWindows, WebViewExtWindows,
};

use super::overlay::{
    Area, Overlay, OverlayNews, Screen, Spot, Trouble, area, may_frame, may_load, placement, sized,
};
use super::program::Command;
use crate::console::wide;

/// The timer that loads the page again after it could not be loaded, and its milliseconds.
const LOAD_TIMER: usize = 1;
const LOAD_AGAIN: u32 = 10_000;
// A non-activating window can miss movement and button-up outside its bounds.
// Only while dragging, follow the pointer even across gaps and monitor edges.
const DRAG_TIMER: usize = 2;

/// Draws the outline over whatever the page shows, and takes it away.
const OUTLINE: &str = "(() => {
  if (document.getElementById('versetak-outline')) return;
  const outline = document.createElement('div');
  outline.id = 'versetak-outline';
  outline.style.cssText = 'position:fixed;inset:0;box-sizing:border-box;pointer-events:none;' +
    'z-index:2147483647;border:2px solid var(--gold-bright, #e5cb99)';
  document.documentElement.append(outline);
})()";
const NO_OUTLINE: &str = "document.getElementById('versetak-outline')?.remove()";

thread_local! {
    /// The window that is open. There is one at most.
    static FRAME: RefCell<Option<Rc<Inner>>> = const { RefCell::new(None) };
}

/// The open overlay. It closes when this is dropped.
pub(super) struct Frame(Rc<Inner>);

struct Inner {
    window: HWND,
    number: u64,
    commands: UnboundedSender<Command>,
    /// The WebView goes before what it was made with.
    web: RefCell<Option<(WebView, WebContext)>>,
    /// Where the person wants it, if they ever said so.
    place: Cell<Option<Spot>>,
    moving: Cell<bool>,
    /// While it is dragged: how far the mouse is from the window's corner.
    grab: Cell<Option<(i32, i32)>>,
}

impl Frame {
    /// Opens the overlay. This takes a moment, and handles this thread's messages meanwhile. When
    /// the WebView's program ends later, the window `tray` gets the message `lost` with the
    /// overlay's number.
    pub fn open(
        overlay: &Overlay,
        commands: UnboundedSender<Command>,
        tray: HWND,
        lost: u32,
    ) -> Result<Frame, Trouble> {
        if wry::webview_version().map_or(true, |version| version.is_empty()) {
            return Err(Trouble::NoRuntime);
        }
        let window = create_window(overlay.place)?;
        // From here on whatever goes wrong closes the window.
        let frame = Frame(Rc::new(Inner {
            window,
            number: overlay.number,
            commands,
            web: RefCell::default(),
            place: Cell::new(overlay.place),
            moving: Cell::new(false),
            grab: Cell::new(None),
        }));
        FRAME.set(Some(frame.0.clone()));
        // Again, now that it hears which scale Windows has given it.
        frame.0.put_back();
        // SAFETY: the window is this thread's own. Nothing is seen of it until the page is drawn.
        unsafe { ShowWindow(window, SW_SHOWNOACTIVATE) };
        let mut context = WebContext::new(Some(overlay.folder.clone()));
        let web = build(&frame.0, &mut context, &overlay.link).map_err(|e| trouble(&e))?;
        // SAFETY: the window is this thread's own; a child that is not there only makes the call
        // fail. Without the page's own window the mouse comes to `on_message`.
        unsafe { EnableWindow(GetWindow(window, GW_CHILD), 0) };
        let loaded = prepare(&web, &overlay.link, window, tray, lost, overlay.number)
            .map_err(|code| Trouble::WebView(Some(code)))
            .and_then(|()| web.load_url(&overlay.link).map_err(|e| trouble(&e)));
        frame.0.web.replace(Some((web, context)));
        loaded.map(|()| frame)
    }

    /// Dock on the current display, even when the game has captured the pointer.
    pub fn to_top(&self) {
        let inner = &self.0;
        inner.end_drag();
        inner.place_here(true);
        if inner.moving.get() {
            let _ = inner.commands.send(Command::ToggleMove);
        }
    }

    /// Lets the person drag the overlay, or locks it in place.
    pub fn set_moving(&self, moving: bool) {
        let inner = &self.0;
        inner.end_drag();
        inner.moving.set(moving);
        // SAFETY: the window is this thread's own.
        unsafe {
            let style = GetWindowLongPtrW(inner.window, GWL_EXSTYLE);
            // During placement use rectangular hit testing, including zero-alpha
            // pixels. Restore both click-through flags together when locked.
            let through = (WS_EX_TRANSPARENT | WS_EX_LAYERED) as isize;
            let style = if moving {
                style & !through
            } else {
                style | through
            };
            SetWindowLongPtrW(inner.window, GWL_EXSTYLE, style);
            let only_style = SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_FRAMECHANGED;
            let flags = only_style | SWP_NOACTIVATE;
            SetWindowPos(inner.window, null_mut(), 0, 0, 0, 0, flags);
        }
        inner.draw_outline();
    }
}

impl Drop for Frame {
    fn drop(&mut self) {
        let web = self.0.web.take();
        drop(web);
        FRAME.set(None);
        // SAFETY: the window is this thread's own, and the WebView in it is gone.
        unsafe { DestroyWindow(self.0.window) };
    }
}

fn build(inner: &Inner, context: &mut WebContext, link: &str) -> wry::Result<WebView> {
    let own = link.to_owned();
    WebViewBuilder::new_with_web_context(context)
        .with_transparent(true)
        .with_focused(false)
        .with_navigation_handler(move |other| may_load(&own, &other))
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_download_started_handler(|_, _| false)
        .with_permission_handler(|_| PermissionResponse::Deny)
        .with_devtools(false)
        .with_default_context_menus(false)
        .with_browser_accelerator_keys(false)
        .build(inner)
}

/// Has a page that cannot be loaded leave the overlay empty and tried again, instead of the
/// browser's page about it, and hears when the WebView's program ends. Also keeps the page from
/// showing boxes and its frames from other sites. The error is Windows' number.
fn prepare(
    web: &WebView,
    link: &str,
    window: HWND,
    tray: HWND,
    lost: u32,
    number: u64,
) -> Result<(), i32> {
    let web = web.webview();
    let own = link.to_owned();
    // SAFETY: calls on this thread's own WebView with places to write to that outlive them. The
    // timer and the message only name windows, and one that is gone makes them fail.
    let prepared = unsafe {
        let load_again = move || {
            SetTimer(window, LOAD_TIMER, LOAD_AGAIN, None);
        };
        let completed = NavigationCompletedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let (mut loaded, mut status) = Default::default();
            args.IsSuccess(&raw mut loaded)?;
            args.WebErrorStatus(&raw mut status)?;
            if loaded.as_bool() {
                if let Some(inner) = FRAME.with_borrow(Clone::clone) {
                    inner.draw_outline();
                }
            } else if status != COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED {
                // One that was cancelled is another address, and the page from before is still there.
                load_again();
            }
            Ok(())
        }));
        let framed = NavigationStartingEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            // Refused until its address is known to be a good one.
            args.SetCancel(true)?;
            let mut other = Default::default();
            args.Uri(&raw mut other)?;
            args.SetCancel(!may_frame(&own, &take_pwstr(other)))
        }));
        let failed = ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = Default::default();
            args.ProcessFailedKind(&raw mut kind)?;
            if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED {
                // Not here: the WebView must not be closed while it calls.
                PostMessageW(tray, lost, number as WPARAM, 0);
            } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                load_again();
            }
            Ok(())
        }));
        let mut token = 0;
        web.Settings()
            .and_then(|settings| {
                settings.SetIsBuiltInErrorPageEnabled(false)?;
                settings.SetAreDefaultScriptDialogsEnabled(false)
            })
            .and_then(|()| web.add_FrameNavigationStarting(&framed, &raw mut token))
            .and_then(|()| web.add_NavigationCompleted(&completed, &raw mut token))
            .and_then(|()| web.add_ProcessFailed(&failed, &raw mut token))
    };
    prepared.map_err(|error| error.code().0)
}

fn trouble(error: &wry::Error) -> Trouble {
    Trouble::WebView(match error {
        wry::Error::WebView2Error(webview2_com::Error::WindowsError(error)) => Some(error.code().0),
        _ => None,
    })
}

impl HasWindowHandle for Inner {
    fn window_handle(&self) -> Result<WindowHandle<'_>, HandleError> {
        let window = NonZeroIsize::new(self.window as isize).ok_or(HandleError::Unavailable)?;
        let handle = RawWindowHandle::Win32(Win32WindowHandle::new(window));
        // SAFETY: the window is there for as long as the overlay is.
        Ok(unsafe { WindowHandle::borrow_raw(handle) })
    }
}

impl Inner {
    /// Whether the message needs nothing more, and with what answer.
    fn handle(&self, message: u32, wparam: WPARAM, lparam: LPARAM) -> Option<LRESULT> {
        match message {
            WM_LBUTTONDOWN if self.moving.get() => {
                self.grab();
                // SAFETY: the timer and capture belong to this thread's window.
                unsafe {
                    SetCapture(self.window);
                    SetTimer(self.window, DRAG_TIMER, 16, None);
                }
            }
            WM_MOUSEMOVE if self.grab.get().is_some() => self.drag(),
            WM_TIMER if wparam == DRAG_TIMER && self.grab.get().is_some() => {
                // SAFETY: query only the physical button for this active drag.
                let down = unsafe {
                    let primary = if GetSystemMetrics(SM_SWAPBUTTON) != 0 {
                        VK_RBUTTON
                    } else {
                        VK_LBUTTON
                    };
                    GetAsyncKeyState(i32::from(primary)) < 0
                };
                if down {
                    self.drag();
                } else {
                    self.end_drag();
                }
            }
            WM_LBUTTONUP => self.end_drag(),
            WM_CAPTURECHANGED => self.drop_here(),
            WM_DISPLAYCHANGE => self.put_back(),
            WM_DPICHANGED if self.grab.get().is_some() => {
                // SAFETY: with this message comes the rectangle that Windows wants the window to
                // have.
                if let Some(rect) = unsafe { (lparam as *const RECT).as_ref() } {
                    self.fit(rect, (wparam & 0xffff) as i32);
                }
            }
            // Windows' own rectangle would scale a size again that is right already.
            WM_DPICHANGED => self.put_back(),
            WM_TIMER if wparam == LOAD_TIMER => {
                // SAFETY: the window is this thread's own.
                unsafe { KillTimer(self.window, LOAD_TIMER) };
                if let Some((web, _)) = &*self.web.borrow() {
                    let _ = web.reload();
                }
            }
            _ => return None,
        }
        Some(0)
    }

    fn bounds(&self) -> Area {
        let mut rect = RECT::default();
        // SAFETY: `rect` is a valid place to write to.
        unsafe { GetWindowRect(self.window, &raw mut rect) };
        Area {
            x: rect.left,
            y: rect.top,
            width: rect.right - rect.left,
            height: rect.bottom - rect.top,
        }
    }

    fn grab(&self) {
        let (mouse, corner) = (mouse(), self.bounds());
        self.grab
            .set(Some((mouse.x - corner.x, mouse.y - corner.y)));
    }

    fn drag(&self) {
        let Some((x, y)) = self.grab.get() else {
            return;
        };
        let (mouse, flags) = (mouse(), SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
        // SAFETY: the window is this thread's own.
        unsafe {
            SetWindowPos(
                self.window,
                null_mut(),
                mouse.x - x,
                mouse.y - y,
                0,
                0,
                flags,
            );
        }
    }

    fn end_drag(&self) {
        if self.grab.get().is_some() {
            self.drag();
            // SAFETY: this thread started the capture. WM_CAPTURECHANGED
            // normally commits the drop synchronously.
            unsafe { ReleaseCapture() };
            self.drop_here();
        }
    }

    fn drop_here(&self) {
        if self.grab.take().is_none() {
            return;
        }
        // SAFETY: the timer is on this thread's own window.
        unsafe { KillTimer(self.window, DRAG_TIMER) };
        self.place_here(false);
    }

    fn place_here(&self, top: bool) {
        let next = placement(self.bounds(), &screens(), top);
        let corner = Spot {
            x: next.x,
            y: next.y,
        };
        if self.place.replace(Some(corner)) != Some(corner) {
            let (number, news) = (self.number, OverlayNews::Moved(corner));
            let _ = self.commands.send(Command::Overlay { number, news });
        }
        self.cover(next);
    }

    /// Goes to its place again after the screens have changed, as far as that is on one now.
    fn put_back(&self) {
        if self.grab.get().is_some() {
            return;
        }
        self.cover(area(self.place.get(), &screens()));
    }

    /// Takes the size that belongs to the scale of the screen it was dragged to. The corner is
    /// where Windows wants it: at the place before, it could belong to the first screen again.
    fn fit(&self, rect: &RECT, dpi: i32) {
        let corner = Spot {
            x: rect.left,
            y: rect.top,
        };
        self.cover(sized(corner, dpi));
        self.grab();
    }

    fn cover(&self, area: Area) {
        // SAFETY: the window is this thread's own.
        unsafe {
            SetWindowPos(
                self.window,
                HWND_TOPMOST,
                area.x,
                area.y,
                area.width,
                area.height,
                SWP_NOACTIVATE,
            );
        }
    }

    fn draw_outline(&self) {
        if let Some((web, _)) = &*self.web.borrow() {
            let script = if self.moving.get() {
                OUTLINE
            } else {
                NO_OUTLINE
            };
            let _ = web.evaluate_script(script);
        }
    }
}

fn mouse() -> POINT {
    let mut point = POINT::default();
    // SAFETY: `point` is a valid place to write to.
    unsafe { GetCursorPos(&raw mut point) };
    point
}

fn create_window(place: Option<Spot>) -> Result<HWND, Trouble> {
    let class = wide("VerseTAK.Overlay");
    let area = area(place, &screens());
    // A layered window is the only kind that lets the mouse through to other programs.
    let style = WS_EX_TOPMOST
        | WS_EX_TOOLWINDOW
        | WS_EX_NOACTIVATE
        | WS_EX_NOREDIRECTIONBITMAP
        | WS_EX_LAYERED
        | WS_EX_TRANSPARENT;
    // SAFETY: the name is NUL-terminated and outlives the calls; `on_message` has the right
    // signature; everything else may be null.
    let window = unsafe {
        let instance = GetModuleHandleW(null());
        let definition = WNDCLASSW {
            lpfnWndProc: Some(on_message),
            hInstance: instance,
            hCursor: LoadCursorW(null_mut(), IDC_SIZEALL),
            lpszClassName: class.as_ptr(),
            ..WNDCLASSW::default()
        };
        RegisterClassW(&raw const definition);
        CreateWindowExW(
            style,
            class.as_ptr(),
            class.as_ptr(),
            WS_POPUP,
            area.x,
            area.y,
            area.width,
            area.height,
            null_mut(),
            null_mut(),
            instance,
            null(),
        )
    };
    if window.is_null() {
        let error = io::Error::last_os_error();
        return Err(Trouble::Window(IoCode::from(&error)));
    }
    Ok(window)
}

unsafe extern "system" fn on_message(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match message {
        // Nothing is behind the page.
        WM_ERASEBKGND => return 1,
        WM_MOUSEACTIVATE => return MA_NOACTIVATE as LRESULT,
        _ => {}
    }
    // A copy, because the message can close the overlay.
    let inner = FRAME.with_borrow(Clone::clone);
    let inner = inner.filter(|inner| inner.window == window);
    if let Some(answer) = inner.and_then(|inner| inner.handle(message, wparam, lparam)) {
        return answer;
    }
    // SAFETY: the system's own arguments, passed on.
    unsafe { DefWindowProcW(window, message, wparam, lparam) }
}

fn screens() -> Vec<Screen> {
    let mut screens: Vec<Screen> = Vec::new();
    // SAFETY: `add_screen` has the right signature and is only called during this call, with the
    // address of `screens`.
    unsafe {
        let list = &raw mut screens as LPARAM;
        EnumDisplayMonitors(null_mut(), null(), Some(add_screen), list);
    }
    screens
}

unsafe extern "system" fn add_screen(
    monitor: HMONITOR,
    _: HDC,
    _: *mut RECT,
    list: LPARAM,
) -> BOOL {
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..MONITORINFO::default()
    };
    let (mut dpi, mut same) = (0, 0);
    // SAFETY: valid places to write to, and `list` is the address that `screens` gave.
    unsafe {
        if GetMonitorInfoW(monitor, &raw mut info) != 0
            && GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &raw mut dpi, &raw mut same) == 0
        {
            let edges = info.rcMonitor;
            (*(list as *mut Vec<Screen>)).push(Screen {
                left: edges.left,
                top: edges.top,
                right: edges.right,
                bottom: edges.bottom,
                dpi: dpi as i32,
                main: info.dwFlags & MONITORINFOF_PRIMARY != 0,
            });
        }
    }
    1
}
