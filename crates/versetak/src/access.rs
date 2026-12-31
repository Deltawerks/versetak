//! Who may open what: the Windows user this program runs as, security descriptors, and files that
//! only that user can open.

use std::fs::File;
use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle};
use std::path::Path;
use std::ptr::null_mut;

use windows_sys::Win32::Foundation::{
    CloseHandle, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE, LocalFree,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertSecurityDescriptorToStringSecurityDescriptorW, ConvertSidToStringSidW,
    ConvertStringSecurityDescriptorToSecurityDescriptorW, GetSecurityInfo, SDDL_REVISION_1,
    SE_FILE_OBJECT,
};
use windows_sys::Win32::Security::{
    DACL_SECURITY_INFORMATION, GetTokenInformation, PSECURITY_DESCRIPTOR, PSID,
    SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER, TokenUser,
};
use windows_sys::Win32::Storage::FileSystem::{
    CREATE_NEW, CreateFileW, FILE_ATTRIBUTE_NORMAL, READ_CONTROL,
};
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

use crate::console::wide;

/// Creates a file that is not there yet and that, from its first moment, only this Windows user can
/// open.
pub(crate) fn create_private(path: &Path) -> io::Result<File> {
    use std::os::windows::ffi::OsStrExt;

    let descriptor = Descriptor::parse(&format!("D:P(A;;FA;;;{})", user()?))?;
    let attributes = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: descriptor.0,
        bInheritHandle: 0,
    };
    let path: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    // SAFETY: the path is NUL-terminated, and the attributes and the descriptor they point to are
    // valid until after the call. An open handle is ours alone, so the file may own it.
    unsafe {
        let handle = CreateFileW(
            path.as_ptr(),
            GENERIC_WRITE | READ_CONTROL,
            0,
            &raw const attributes,
            CREATE_NEW,
            FILE_ATTRIBUTE_NORMAL,
            null_mut(),
        );
        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        Ok(File::from_raw_handle(handle))
    }
}

/// Whether the file's access list lets in this Windows user and nobody else. A file on a drive that
/// keeps no such lists is open to everybody.
pub(crate) fn is_private(file: &File) -> io::Result<bool> {
    let mut descriptor = null_mut();
    // SAFETY: the handle is open, `descriptor` is a place to write to, and the rest may be null.
    let error = unsafe {
        GetSecurityInfo(
            file.as_raw_handle() as HANDLE,
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            null_mut(),
            null_mut(),
            &raw mut descriptor,
        )
    };
    if error != 0 {
        return Err(io::Error::from_raw_os_error(error as i32));
    }
    let list = access_list(&Descriptor(descriptor))?;
    // Written by the system too, because it has short names for some users.
    let mine = access_list(&Descriptor::parse(&format!("D:P(A;;FA;;;{})", user()?))?)?;
    Ok(lets_in_only(&list, trustee(&mine).unwrap_or_default()))
}

/// Whether every entry of the list that allows anything is for `user`. A list that is missing, and
/// one with an entry of an unknown kind, lets in others.
fn lets_in_only(list: &str, user: &str) -> bool {
    let entries: Vec<&str> = list.split('(').skip(1).collect();
    let allowed = entries.iter().filter(|entry| !entry.starts_with("D;"));
    let mine = |entry: &&&str| entry.starts_with("A;") && trustee(entry) == Some(user);
    !entries.is_empty() && allowed.clone().count() == allowed.filter(mine).count()
}

/// Whom the last entry of the list is for.
fn trustee(list: &str) -> Option<&str> {
    let entry = list.rsplit('(').next()?;
    entry.split(';').nth(5)?.strip_suffix(')')
}

/// The descriptor's access list in the system's own notation.
pub(crate) fn access_list(descriptor: &Descriptor) -> io::Result<String> {
    let mut text = null_mut();
    // SAFETY: the descriptor is valid; after success `text` is a NUL-terminated string that is ours
    // to free. The length may be left out.
    unsafe {
        succeeded(ConvertSecurityDescriptorToStringSecurityDescriptorW(
            descriptor.0,
            SDDL_REVISION_1,
            DACL_SECURITY_INFORMATION,
            &raw mut text,
            null_mut(),
        ))?;
        let length = (0..).take_while(|&at| *text.add(at) != 0).count();
        let copy = String::from_utf16_lossy(std::slice::from_raw_parts(text, length));
        LocalFree(text.cast());
        Ok(copy)
    }
}

/// A security descriptor that the system allocated.
pub(crate) struct Descriptor(pub(crate) PSECURITY_DESCRIPTOR);

impl Descriptor {
    pub(crate) fn parse(text: &str) -> io::Result<Descriptor> {
        let mut descriptor = null_mut();
        // SAFETY: the text is NUL-terminated, `descriptor` is a place to write to, and the size
        // may be left out.
        let done = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                wide(text).as_ptr(),
                SDDL_REVISION_1,
                &raw mut descriptor,
                null_mut(),
            )
        };
        succeeded(done)?;
        Ok(Descriptor(descriptor))
    }
}

impl Drop for Descriptor {
    fn drop(&mut self) {
        // SAFETY: the system allocated it for us with LocalAlloc, and nothing uses it any more.
        unsafe { LocalFree(self.0.cast()) };
    }
}

/// The security identifier of the Windows user this program runs as.
pub(crate) fn user() -> io::Result<String> {
    let mut token: HANDLE = null_mut();
    // SAFETY: the process handle is a constant, and `token` is a place to write to.
    succeeded(unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw mut token) })?;
    // Room for the structure and the longest SID, aligned for the pointer in it.
    let mut buffer = [0u64; 32];
    let mut length = 0;
    // SAFETY: the length passed is the buffer's own, and the token is open until it is closed here.
    let done = unsafe {
        let done = GetTokenInformation(
            token,
            TokenUser,
            buffer.as_mut_ptr().cast(),
            size_of_val(&buffer) as u32,
            &raw mut length,
        );
        CloseHandle(token);
        done
    };
    succeeded(done)?;
    // SAFETY: the call filled the buffer with a TOKEN_USER, whose SID lies in the buffer too.
    unsafe {
        let user = &*buffer.as_ptr().cast::<TOKEN_USER>();
        sid_text(user.User.Sid)
    }
}

/// # Safety
/// `sid` has to be a valid SID.
pub(crate) unsafe fn sid_text(sid: PSID) -> io::Result<String> {
    let mut text = null_mut();
    // SAFETY: the caller vouches for `sid`; after success `text` is a NUL-terminated string that
    // is ours to free.
    unsafe {
        succeeded(ConvertSidToStringSidW(sid, &raw mut text))?;
        let length = (0..).take_while(|&at| *text.add(at) != 0).count();
        let copy = String::from_utf16_lossy(std::slice::from_raw_parts(text, length));
        LocalFree(text.cast());
        Ok(copy)
    }
}

fn succeeded(result: i32) -> io::Result<()> {
    if result == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_private_file_is_mine_alone_and_an_ordinary_one_is_not() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("private");
        let file = create_private(&path).expect("created");
        assert!(is_private(&file).expect("its access list"));
        drop(file);
        let again = File::open(&path).expect("I can open it");
        assert!(is_private(&again).expect("its access list"));
        let taken = create_private(&path).expect_err("it is there");
        assert_eq!(taken.kind(), io::ErrorKind::AlreadyExists);
    }

    #[test]
    fn anybody_else_on_the_list_counts() {
        assert!(lets_in_only("D:P(A;;FA;;;S-1-5-21-1)", "S-1-5-21-1"));
        assert!(lets_in_only("D:P(D;;FA;;;WD)(A;ID;FA;;;ME)", "ME"));
        for open in [
            "",
            "D:NO_ACCESS_CONTROL",
            "D:P(A;;FA;;;ME)(A;;FR;;;WD)",
            "D:(A;ID;FA;;;SY)(A;ID;FA;;;ME)",
            "D:P(XA;;FA;;;ME)",
        ] {
            assert!(!lets_in_only(open, "ME"), "{open}");
        }
    }
}
