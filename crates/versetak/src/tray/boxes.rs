//! The program's boxes. Each waits until the person has answered it.

use std::path::Path;
use std::ptr::{null, null_mut};

use windows_sys::Win32::System::LibraryLoader::{
    GetModuleHandleW, GetProcAddress, LOAD_LIBRARY_SEARCH_SYSTEM32, LoadLibraryExW,
};
use windows_sys::Win32::UI::Controls::{
    PFTASKDIALOGCALLBACK, TASKDIALOG_BUTTON, TASKDIALOGCONFIG, TASKDIALOGCONFIG_0,
    TDF_ALLOW_DIALOG_CANCELLATION, TDF_CALLBACK_TIMER, TDM_ENABLE_BUTTON, TDN_CREATED, TDN_TIMER,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    IDCANCEL, IDNO, IDOK, IDYES, MB_DEFBUTTON2, MB_ICONINFORMATION, MB_ICONQUESTION, MB_OK,
    MB_OKCANCEL, MB_SETFOREGROUND, MESSAGEBOX_STYLE, MessageBoxW, SendMessageW,
    SetForegroundWindow,
};
use windows_sys::core::HRESULT;

use super::program::FolderChoice;
use super::switches;
use super::window::{ICON_PROGRAM, numbered};
use super::words::{self, Question};
use crate::console::wide;

const TITLE: &str = "VerseTAK";
/// How long the question is there, in milliseconds, before the button that agrees and the one whose
/// No is remembered can be pressed: a click that was meant for the page under it must not land there.
const ANSWERS_AFTER: usize = 500;

/// Shows a text with an OK button.
pub(super) fn show(text: &str) {
    if !switches::noted("box", text) {
        message(text, MB_OK | MB_ICONINFORMATION);
    }
}

/// Asks whether to join, or to let another page act for the person. Cancel is the default button, so
/// that a key pressed while the box comes up shares nothing.
pub(super) fn ask(question: &Question) -> bool {
    if let Some(answer) = switches::answer() {
        let shown = if answer { question.yes } else { "Cancel" };
        switches::noted("question", &format!("{} -> {shown}", question.title));
        return answer;
    }
    let buttons = [(IDYES, question.yes), (IDCANCEL, "Cancel")];
    let text = &question.text;
    put(&question.title, text, text, &buttons) == IDYES
}

/// Asks whether to update although that interrupts the sharing.
pub(super) fn ask_update() -> bool {
    if let Some(answer) = switches::answer() {
        switches::noted("question", words::UPDATE_QUESTION);
        return answer;
    }
    let buttons = [(IDYES, "Update"), (IDCANCEL, "Cancel")];
    let text = words::UPDATE_LEAVES;
    put(words::UPDATE_QUESTION, text, text, &buttons) == IDYES
}

/// Asks whether to read the folder `other`, which nobody named, instead of `trusted`.
/// Only a click on No is a No: Enter, Esc and the close button mean Not now.
pub(super) fn ask_folder(other: &Path, trusted: &Path) -> FolderChoice {
    let question = words::read_other(other, trusted);
    if let Some(answer) = switches::answer() {
        switches::noted("question", &question);
        return if answer {
            FolderChoice::Use
        } else {
            FolderChoice::NotNow
        };
    }
    let buttons = [(IDYES, "Use it"), (IDNO, "No"), (IDCANCEL, "Not now")];
    let (text, plain) = (words::READ_OTHER_ANSWERS, words::READ_OTHER_OK_CANCEL);
    match put(&question, text, plain, &buttons) {
        IDYES => FolderChoice::Use,
        IDNO => FolderChoice::No,
        _ => FolderChoice::NotNow,
    }
}

/// Puts a question with these buttons and returns the number of the pressed one. `IDYES` agrees.
/// `IDCANCEL` is the default, and what Esc and the close button give. Where Windows cannot show
/// the buttons, the box has only OK for `IDYES` and Cancel for `IDCANCEL`, and the text `plain`.
fn put(title: &str, text: &str, plain: &str, buttons: &[(i32, &str)]) -> i32 {
    with_own_buttons(title, text, buttons).unwrap_or_else(|| {
        let text = format!("{title}\n\n{plain}");
        match message(&text, MB_OKCANCEL | MB_ICONQUESTION | MB_DEFBUTTON2) {
            IDOK => IDYES,
            _ => IDCANCEL,
        }
    })
}

fn message(text: &str, style: MESSAGEBOX_STYLE) -> i32 {
    let (text, title) = (wide(text), wide(TITLE));
    // SAFETY: both strings are NUL-terminated and outlive the call; the owner may be null.
    unsafe {
        MessageBoxW(
            null_mut(),
            text.as_ptr(),
            title.as_ptr(),
            style | MB_SETFOREGROUND,
        )
    }
}

type TaskDialogIndirect =
    unsafe extern "system" fn(*const TASKDIALOGCONFIG, *mut i32, *mut i32, *mut i32) -> HRESULT;

/// The question with buttons of these numbers and texts, and the number of the pressed one; `None`
/// when Windows cannot show it.
fn with_own_buttons(title: &str, text: &str, buttons: &[(i32, &str)]) -> Option<i32> {
    let library = wide("comctl32.dll");
    // Only the version that `versetak.exe`'s manifest asks for has this function, and a program
    // that were linked to it would not start with the other one.
    // SAFETY: the names are NUL-terminated, and the type is the documented one of the function.
    let show: TaskDialogIndirect = unsafe {
        let library = LoadLibraryExW(library.as_ptr(), null_mut(), LOAD_LIBRARY_SEARCH_SYSTEM32);
        if library.is_null() {
            return None;
        }
        let function = GetProcAddress(library, c"TaskDialogIndirect".as_ptr().cast())?;
        std::mem::transmute(function)
    };
    let (caption, heading, text) = (wide(TITLE), wide(title), wide(text));
    let texts: Vec<Vec<u16>> = buttons.iter().map(|(_, text)| wide(text)).collect();
    let buttons: Vec<TASKDIALOG_BUTTON> = buttons
        .iter()
        .zip(&texts)
        .map(|((id, _), text)| TASKDIALOG_BUTTON {
            nButtonID: *id,
            pszButtonText: text.as_ptr(),
        })
        .collect();
    let callback: PFTASKDIALOGCALLBACK = Some(on_question);
    let config = TASKDIALOGCONFIG {
        cbSize: size_of::<TASKDIALOGCONFIG>() as u32,
        // SAFETY: null stands for this program.
        hInstance: unsafe { GetModuleHandleW(null()) },
        dwFlags: TDF_ALLOW_DIALOG_CANCELLATION | TDF_CALLBACK_TIMER,
        pszWindowTitle: caption.as_ptr(),
        Anonymous1: TASKDIALOGCONFIG_0 {
            pszMainIcon: numbered(ICON_PROGRAM),
        },
        pszMainInstruction: heading.as_ptr(),
        pszContent: text.as_ptr(),
        cButtons: buttons.len() as u32,
        pButtons: buttons.as_ptr(),
        nDefaultButton: IDCANCEL,
        pfCallback: callback,
        ..TASKDIALOGCONFIG::default()
    };
    let mut pressed = 0;
    // SAFETY: everything `config` points to outlives the call, and the unused results may be null.
    let result = unsafe { show(&raw const config, &raw mut pressed, null_mut(), null_mut()) };
    (result >= 0).then_some(pressed)
}

/// Brings the question in front of the browser whose link started this process, and lets the
/// buttons that change something be pressed a moment later.
unsafe extern "system" fn on_question(
    dialog: windows_sys::Win32::Foundation::HWND,
    message: u32,
    wparam: usize,
    _: isize,
    _: isize,
) -> HRESULT {
    let enable = |enabled: isize| {
        // Most questions have no button No, and then nothing comes of it.
        for button in [IDYES, IDNO] {
            // SAFETY: the system passes the dialog's own handle.
            unsafe { SendMessageW(dialog, TDM_ENABLE_BUTTON as u32, button as usize, enabled) };
        }
    };
    match message as i32 {
        TDN_CREATED => {
            enable(0);
            // SAFETY: as above.
            unsafe { SetForegroundWindow(dialog) };
        }
        // Comes about every 200 ms, with the time since the start.
        TDN_TIMER if wparam >= ANSWERS_AFTER => enable(1),
        _ => {}
    }
    0
}
