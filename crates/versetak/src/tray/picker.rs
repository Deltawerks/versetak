//! Windows' own folder picker. `windows-sys` has only the bare functions of the Windows API, so
//! the few methods of the picker's COM objects are called by their place in the documented tables.

use std::ffi::{OsString, c_void};
use std::os::windows::ffi::OsStringExt;
use std::path::PathBuf;
use std::ptr::null_mut;

use windows_sys::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, CoTaskMemFree};
use windows_sys::Win32::UI::Shell::{
    FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS, FileOpenDialog, SIGDN_FILESYSPATH,
};
use windows_sys::core::{GUID, HRESULT, PCWSTR};

use crate::console::{wide, with_com};

/// `IFileOpenDialog`.
const FILE_OPEN_DIALOG: GUID = GUID::from_u128(0xd57c7288_d4ad_4768_be02_9d969532d960);
/// `HRESULT_FROM_WIN32(ERROR_CANCELLED)`.
const CANCELLED: HRESULT = 0x8007_04c7_u32 as HRESULT;

/// The places of the methods: `IUnknown` comes first, then `IModalWindow` and `IFileDialog`, and
/// in the other table `IShellItem`.
const RELEASE: usize = 2;
const DIALOG_SHOW: usize = 3;
const DIALOG_SET_OPTIONS: usize = 9;
const DIALOG_GET_OPTIONS: usize = 10;
const DIALOG_SET_TITLE: usize = 17;
const DIALOG_GET_RESULT: usize = 20;
const ITEM_GET_DISPLAY_NAME: usize = 5;

/// Lets the person pick a folder and waits until they have. `Ok(None)` when they cancel; an error
/// when Windows cannot show the picker. Needs a thread of its own.
pub(super) fn pick_folder(title: &str) -> Result<Option<PathBuf>, HRESULT> {
    with_com(|| pick(&wide(title)))
}

fn pick(title: &[u16]) -> Result<Option<PathBuf>, HRESULT> {
    let mut dialog = null_mut();
    // SAFETY: each method is called with the parameters that its interface documents, on an object
    // that was handed out successfully and is released once; `title` is NUL-terminated.
    unsafe {
        done(CoCreateInstance(
            &FileOpenDialog,
            null_mut(),
            CLSCTX_INPROC_SERVER,
            &FILE_OPEN_DIALOG,
            &raw mut dialog,
        ))?;
        let dialog = Object(dialog);
        let options: unsafe extern "system" fn(*mut c_void, *mut u32) -> HRESULT =
            std::mem::transmute(dialog.method(DIALOG_GET_OPTIONS));
        let mut chosen = 0;
        done(options(dialog.0, &raw mut chosen))?;
        let set_options: unsafe extern "system" fn(*mut c_void, u32) -> HRESULT =
            std::mem::transmute(dialog.method(DIALOG_SET_OPTIONS));
        chosen |= FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM;
        done(set_options(dialog.0, chosen))?;
        let set_title: unsafe extern "system" fn(*mut c_void, PCWSTR) -> HRESULT =
            std::mem::transmute(dialog.method(DIALOG_SET_TITLE));
        done(set_title(dialog.0, title.as_ptr()))?;
        let show: unsafe extern "system" fn(*mut c_void, *mut c_void) -> HRESULT =
            std::mem::transmute(dialog.method(DIALOG_SHOW));
        match show(dialog.0, null_mut()) {
            CANCELLED => return Ok(None),
            result => done(result)?,
        }
        let get_result: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> HRESULT =
            std::mem::transmute(dialog.method(DIALOG_GET_RESULT));
        let mut item = null_mut();
        done(get_result(dialog.0, &raw mut item))?;
        let item = Object(item);
        let name: unsafe extern "system" fn(*mut c_void, i32, *mut *mut u16) -> HRESULT =
            std::mem::transmute(item.method(ITEM_GET_DISPLAY_NAME));
        let mut path = null_mut();
        done(name(item.0, SIGDN_FILESYSPATH, &raw mut path))?;
        let length = (0..).take_while(|&at| *path.add(at) != 0).count();
        let folder = OsString::from_wide(std::slice::from_raw_parts(path, length));
        CoTaskMemFree(path.cast());
        Ok(Some(PathBuf::from(folder)))
    }
}

fn done(result: HRESULT) -> Result<(), HRESULT> {
    if result < 0 { Err(result) } else { Ok(()) }
}

/// A COM object that is released when this goes.
struct Object(*mut c_void);

impl Object {
    /// The method at this place of the object's table.
    ///
    /// # Safety
    /// The object has to be alive and its table to have such a place.
    unsafe fn method(&self, place: usize) -> *const c_void {
        // SAFETY: a COM object starts with a pointer to the table of its methods.
        unsafe { *(*self.0.cast::<*const *const c_void>()).add(place) }
    }
}

impl Drop for Object {
    fn drop(&mut self) {
        // SAFETY: every COM object has `Release` at this place, and this is the only owner.
        unsafe {
            let release: unsafe extern "system" fn(*mut c_void) -> u32 =
                std::mem::transmute(self.method(RELEASE));
            release(self.0);
        }
    }
}
