//! The console window, the default browser and the drives, through the Windows API. Everything
//! here is best effort: a failure never stops the command.

use std::io;
use std::ptr::null;

use windows_sys::Win32::Storage::FileSystem::{GetDriveTypeW, GetLogicalDrives};
use windows_sys::Win32::System::Com::{
    COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize,
};
use windows_sys::Win32::System::Console::{
    ENABLE_EXTENDED_FLAGS, ENABLE_QUICK_EDIT_MODE, GetConsoleMode, GetConsoleProcessList,
    GetStdHandle, STD_INPUT_HANDLE, SetConsoleMode, SetConsoleTitleW,
};
use windows_sys::Win32::System::Diagnostics::Debug::{SEM_FAILCRITICALERRORS, SetErrorMode};
use windows_sys::Win32::System::WindowsProgramming::DRIVE_FIXED;
use windows_sys::Win32::UI::Shell::{
    SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW, ShellExecuteExW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

/// Keeps Windows from asking for a disk in a dialog when an empty drive is looked at.
pub(crate) fn no_disk_questions() {
    // SAFETY: a call that only takes a number.
    unsafe { SetErrorMode(SEM_FAILCRITICALERRORS) };
}

/// Sets the window title, turns QuickEdit off, so that a click cannot pause the output, and
/// calls [`no_disk_questions`].
pub(crate) fn prepare(title: &str) {
    no_disk_questions();
    let title = wide(title);
    // SAFETY: `title` is NUL-terminated and outlives the call; `mode` is a valid place to write
    // to; the standard handle is only passed to calls that fail on a handle that is no console.
    unsafe {
        SetConsoleTitleW(title.as_ptr());
        let input = GetStdHandle(STD_INPUT_HANDLE);
        let mut mode = 0;
        if GetConsoleMode(input, &raw mut mode) != 0 {
            let mode = (mode & !ENABLE_QUICK_EDIT_MODE) | ENABLE_EXTENDED_FLAGS;
            SetConsoleMode(input, mode);
        }
    }
}

/// After a fatal message: when the window closes with this process (it was started by
/// double-click), waits for Enter so the message can be read.
pub fn hold_own_window() {
    let mut processes = [0u32; 2];
    // SAFETY: the length passed is the array's own.
    let attached = unsafe { GetConsoleProcessList(processes.as_mut_ptr(), 2) };
    if attached == 1 {
        say!("Press Enter to close");
        let _ = io::stdin().read_line(&mut String::new());
    }
}

/// Opens a web page in the default browser; false when that failed. Can take seconds.
pub(crate) fn open_page(link: &str) -> bool {
    let (verb, link) = (wide("open"), wide(link));
    let mut request = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        // The calling thread may end right afterwards, and the caller reports a failure.
        fMask: SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
        lpVerb: verb.as_ptr(),
        lpFile: link.as_ptr(),
        nShow: SW_SHOWNORMAL,
        ..SHELLEXECUTEINFOW::default()
    };
    // SAFETY: both strings are NUL-terminated and outlive the call; what is null may be null.
    with_com(|| unsafe { ShellExecuteExW(&raw mut request) != 0 })
}

/// Runs `body` with COM started on this thread, as the shell wants it: a browser, or a part of
/// the shell itself, may be a COM object.
pub(crate) fn with_com<T>(body: impl FnOnce() -> T) -> T {
    let kind = COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE;
    // SAFETY: only a start that succeeded is undone, on the same thread and after `body`.
    unsafe {
        let started = CoInitializeEx(null(), kind as u32) >= 0;
        let result = body();
        if started {
            CoUninitialize();
        }
        result
    }
}

/// The letters of the fixed local drives from C to Z. Others are left out: a network drive that
/// cannot be reached would hold up each look at it.
pub(crate) fn fixed_drives() -> Vec<char> {
    // SAFETY: a call without arguments.
    let present = unsafe { GetLogicalDrives() };
    keep_drives(present, |letter| {
        let root = wide(&format!(r"{letter}:\"));
        // SAFETY: `root` is NUL-terminated and outlives the call.
        unsafe { GetDriveTypeW(root.as_ptr()) == DRIVE_FIXED }
    })
}

/// The letters from C to Z whose bit is set in `present` (bit 0 is A) and that are `fixed`.
fn keep_drives(present: u32, fixed: impl Fn(char) -> bool) -> Vec<char> {
    ('C'..='Z')
        .filter(|&letter| present & (1 << (u32::from(letter) - u32::from('A'))) != 0)
        .filter(|&letter| fixed(letter))
        .collect()
}

/// The text as Windows takes it, with a NUL at the end.
pub(crate) fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_that_cannot_be_opened_is_said() {
        let dir = tempfile::tempdir().expect("temp dir");
        let missing = dir.path().join("missing.html").display().to_string();
        let opened = std::thread::spawn(move || open_page(&missing)).join();
        assert!(!opened.expect("no panic"));
    }

    #[test]
    fn only_present_fixed_drives_from_c_on_are_kept() {
        // A, C, D, E and Z are present; D is not fixed.
        let present = 1 | 1 << 2 | 1 << 3 | 1 << 4 | 1 << 25;
        assert_eq!(
            keep_drives(present, |letter| letter != 'D'),
            ['C', 'E', 'Z']
        );
        assert!(keep_drives(present, |_| false).is_empty());
        assert!(keep_drives(0, |_| true).is_empty());
    }
}
