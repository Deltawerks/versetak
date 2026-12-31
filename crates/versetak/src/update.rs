//! Updates: finding a newer version, proving that it is ours, and putting it in the place of the
//! running program.
//!
//! A release has two small files beside the program: `update.json` says which version it is, how
//! large and with which SHA-256, and `update.json.sig` is an Ed25519 signature over those bytes.
//! Nothing from the network is believed before the signature is checked against
//! [`PUBLIC_KEY`], and no program is put in place that is not the one the signed file names.

use std::error::Error;
use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read as _, Write as _};
use std::os::windows::fs::OpenOptionsExt as _;
use std::path::{Path, PathBuf};
use std::time::Duration;

use ed25519_dalek::{Signature, VerifyingKey};
use reqwest::redirect::{Attempt, Policy};
use reqwest::{Client, Response, StatusCode, Url};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use vt_hub::IoCode;
use windows_sys::Win32::Storage::FileSystem::DELETE;

use crate::command::data_file_refusal;
use crate::config;

/// Stands for the key until there is one. Nothing is signed with it.
const PLACEHOLDER: [u8; 32] = [0; 32];
/// The key that every update has to be signed with, as `versetak-cli update-keygen` prints it.
const PUBLIC_KEY: [u8; 32] =
    key_from_hex(b"24e86b7c7380758bff954241bf87308a45c38070d7e96d78d91ad25801a0ef42");

/// A release without the real key could never be updated again.
#[cfg(not(debug_assertions))]
const _: () = assert!(
    !is_placeholder(&PUBLIC_KEY),
    "put the real update key into PUBLIC_KEY in crates/versetak/src/update.rs"
);

const RELEASES: &str = "https://github.com/Deltawerks/versetak/releases";
/// For tests, in debug builds only: another place for the releases, and the key that goes with it.
#[cfg(debug_assertions)]
const URL_ENV: &str = "VERSETAK_UPDATE_URL";
#[cfg(debug_assertions)]
const KEY_ENV: &str = "VERSETAK_UPDATE_KEY";

/// The program's name in a release.
pub(crate) const PROGRAM: &str = "versetak.exe";
/// The running program's name after it made room for the new one.
const OLD: &str = "versetak.old.exe";
/// The new program's name in the running one's folder until it takes its place.
const NEW: &str = "versetak.new.exe";
/// The most bytes of `update.json` and of its signature.
const SMALL: usize = 64 * 1024;
/// The most bytes of a program.
pub(crate) const LARGEST: u64 = 64 * 1024 * 1024;
const REDIRECTS: usize = 5;
const CONNECT_LIMIT: Duration = Duration::from_secs(10);
/// How long the server may be silent in the middle of an answer.
const SILENCE_LIMIT: Duration = Duration::from_secs(30);
const SMALL_LIMIT: Duration = Duration::from_secs(20);
const PROGRAM_LIMIT: Duration = Duration::from_secs(15 * 60);
/// How often a file is moved that a scanner may be looking at, and the pause in between.
const MOVE_TRIES: u32 = 8;
const MOVE_RETRY: Duration = Duration::from_millis(250);

/// Reads the key as it is printed. Anything but 64 hex digits does not compile.
const fn key_from_hex(text: &[u8; 64]) -> [u8; 32] {
    const fn digit(digit: u8) -> u8 {
        match digit {
            b'0'..=b'9' => digit - b'0',
            b'a'..=b'f' => digit - b'a' + 10,
            _ => panic!("the update key is 64 hex digits"),
        }
    }
    let mut key = [0; 32];
    let mut at = 0;
    while at < key.len() {
        key[at] = digit(text[2 * at]) << 4 | digit(text[2 * at + 1]);
        at += 1;
    }
    key
}

const fn is_placeholder(key: &[u8; 32]) -> bool {
    let mut at = 0;
    while at < key.len() {
        if key[at] != PLACEHOLDER[at] {
            return false;
        }
        at += 1;
    }
    true
}

/// A version as three numbers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Version([u32; 3]);

impl Version {
    /// Reads `1.2.3`, and nothing else that a version may look like.
    pub fn parse(text: &str) -> Option<Version> {
        let mut parts = text.split('.');
        let mut next = || {
            let part = parts.next()?;
            let digits = (1..=6).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_digit());
            let plain = part == "0" || !part.starts_with('0');
            (digits && plain).then(|| part.parse().ok())?
        };
        let version = Version([next()?, next()?, next()?]);
        parts.next().is_none().then_some(version)
    }

    /// The running program's.
    pub(crate) fn own() -> Option<Version> {
        Version::parse(crate::run::AGENT_VERSION)
    }
}

impl fmt::Display for Version {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let [major, minor, patch] = self.0;
        write!(f, "{major}.{minor}.{patch}")
    }
}

/// A newer version, as the signed file describes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Release {
    pub version: Version,
    size: u64,
    sha256: [u8; 32],
}

#[derive(Deserialize)]
struct Manifest {
    version: String,
    exe: String,
    size: u64,
    sha256: String,
}

impl Release {
    fn read(manifest: &[u8]) -> Option<Release> {
        let manifest: Manifest = serde_json::from_slice(manifest).ok()?;
        if manifest.exe != PROGRAM || !(1..=LARGEST).contains(&manifest.size) {
            return None;
        }
        Some(Release {
            version: Version::parse(&manifest.version)?,
            size: manifest.size,
            sha256: from_hex(&manifest.sha256)?,
        })
    }

    /// Whether the file is exactly the signed program.
    fn is_in(&self, file: &Path) -> Result<(), UpdateError> {
        let (size, sha256) = measure(file)?;
        if size != self.size {
            return Err(UpdateError::Size);
        }
        if sha256 != self.sha256 {
            return Err(UpdateError::Hash);
        }
        Ok(())
    }
}

/// Exactly `N` bytes, written as hex digits.
pub(crate) fn from_hex<const N: usize>(text: &str) -> Option<[u8; N]> {
    if text.len() != 2 * N || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut bytes = [0; N];
    for (n, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[2 * n..2 * n + 2], 16).ok()?;
    }
    Some(bytes)
}

pub(crate) fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The size and the SHA-256 of a file.
pub(crate) fn measure(file: &Path) -> io::Result<(u64, [u8; 32])> {
    let mut file = File::open(file)?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 64 * 1024];
    let mut size = 0;
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            return Ok((size, hash.finalize().into()));
        }
        size += read as u64;
        hash.update(&buffer[..read]);
    }
}

/// Why there is no update. Holds no text of anybody else's.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateError {
    Offline,
    TimedOut,
    Http(u16),
    /// Sent on to a host that is not GitHub's.
    Redirect,
    /// Sent on more often than GitHub does.
    Redirects,
    /// The server cannot prove who it is.
    Certificate(IoCode),
    /// The description or its signature is larger than it can be.
    TooLarge,
    /// The description is not signed with our key.
    Signature,
    /// The description is signed and still not usable.
    Description,
    /// The program is not as large as described.
    Size,
    /// The program is not the one described.
    Hash,
    /// Windows does not say where the program is.
    Unknown,
    /// The program is in a game folder.
    GameFolder,
    /// The program's file, or one that the update writes beside it, is a link.
    Link,
    /// The program has a name that the update needs for something else.
    Name,
    /// The program's folder cannot be written to.
    ReadOnly(IoCode),
    /// The download would be in a game folder, or in whatever folder is the current one.
    Downloads,
    /// The update failed because of an error in the program.
    Crashed,
    /// The new program could not be kept on the disk.
    Disk(IoCode),
    /// The new program could not be put in place. The old one is where it was.
    Swap(IoCode),
    /// The new program could not be put in place, and the old one not back. The new one is still
    /// beside it, under the name it had until then.
    NotPutBack(IoCode),
    /// The new program is in place and did not start.
    Start(IoCode),
    /// The new program, of this version, did not stay up. The old one is back.
    Stopped(Version),
}

impl UpdateError {
    /// Whether trying again here cannot help, so that the person has to fetch the program.
    pub(crate) fn needs_download(&self) -> bool {
        matches!(
            self,
            UpdateError::Unknown
                | UpdateError::GameFolder
                | UpdateError::Link
                | UpdateError::Name
                | UpdateError::ReadOnly(_)
                | UpdateError::Downloads
                | UpdateError::NotPutBack(_)
        )
    }
}

impl From<io::Error> for UpdateError {
    fn from(error: io::Error) -> UpdateError {
        UpdateError::Disk(IoCode::from(&error))
    }
}

/// The server sent the program on more than [`REDIRECTS`] times.
#[derive(Debug)]
struct TooOften;

impl fmt::Display for TooOften {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("sent on too often")
    }
}

impl Error for TooOften {}

/// The error and everything that is behind it.
fn causes<'a>(error: &'a (dyn Error + 'static)) -> impl Iterator<Item = &'a (dyn Error + 'static)> {
    std::iter::successors(Some(error), |error| {
        let error: &'a (dyn Error + 'static) = *error;
        // Such an error names only the cause of what it holds as its own.
        let held = error
            .downcast_ref::<io::Error>()
            .and_then(io::Error::get_ref);
        held.map(|held| held as &(dyn Error + 'static))
            .or_else(|| error.source())
    })
}

/// Windows' reason for not trusting a server's certificate, if this is one.
fn certificate_code(error: &(dyn Error + 'static)) -> Option<IoCode> {
    let code = os_code(error)?;
    // CERT_E_*, TRUST_E_*, CRYPT_E_REVOKED and its neighbours, and then SEC_E_WRONG_PRINCIPAL,
    // SEC_E_UNTRUSTED_ROOT, SEC_E_CERT_UNKNOWN and SEC_E_CERT_EXPIRED.
    let is_certificate = matches!(
        code as u32,
        0x800b_0000..=0x800b_ffff
            | 0x8009_2010..=0x8009_2013
            | 0x8009_0322
            | 0x8009_0325
            | 0x8009_0327
            | 0x8009_0328
    );
    is_certificate.then(|| IoCode::from(&io::Error::from_raw_os_error(code)))
}

/// Windows' number for the error. The TLS library gives it only at the end of its text.
fn os_code(error: &(dyn Error + 'static)) -> Option<i32> {
    if let Some(error) = error.downcast_ref::<io::Error>() {
        return error.raw_os_error();
    }
    let text = error.to_string();
    let (_, number) = text.strip_suffix(')')?.rsplit_once("(os error ")?;
    number.parse().ok()
}

impl From<reqwest::Error> for UpdateError {
    /// The error's own text holds the address, so only its kind counts.
    fn from(error: reqwest::Error) -> UpdateError {
        if causes(&error).any(|cause| cause.is::<TooOften>()) {
            UpdateError::Redirects
        } else if error.is_redirect() {
            UpdateError::Redirect
        } else if let Some(code) = causes(&error).find_map(certificate_code) {
            UpdateError::Certificate(code)
        } else if error.is_timeout() {
            UpdateError::TimedOut
        } else {
            UpdateError::Offline
        }
    }
}

impl fmt::Display for UpdateError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            UpdateError::Offline => f.write_str("no connection"),
            UpdateError::TimedOut => f.write_str("the server took too long to answer"),
            UpdateError::Http(status) => write!(f, "the server answered with HTTP {status}"),
            UpdateError::Redirect => {
                f.write_str("the download was redirected to a site that is not ours")
            }
            UpdateError::Redirects => f.write_str("the download was redirected too many times"),
            UpdateError::Certificate(code) => {
                write!(f, "the server's certificate is not trusted: {code}")
            }
            UpdateError::TooLarge => f.write_str("the description is too large"),
            UpdateError::Signature => f.write_str("the signature is not ours"),
            UpdateError::Description => f.write_str("the description is not usable"),
            UpdateError::Size => f.write_str("the program has another size than described"),
            UpdateError::Hash => f.write_str("the program is another one than described"),
            UpdateError::Unknown => f.write_str("Windows does not say where the program is"),
            UpdateError::GameFolder => f.write_str("the program is in a game folder"),
            UpdateError::Link => f.write_str("the program's file, or one beside it, is a link"),
            UpdateError::Name => f.write_str("the program has a name that the update needs"),
            UpdateError::ReadOnly(code) => {
                write!(f, "the program's folder cannot be written to: {code}")
            }
            UpdateError::Downloads => f.write_str("the folder for downloads is refused"),
            UpdateError::Crashed => f.write_str("an error in the program"),
            UpdateError::Disk(code) => write!(f, "the program could not be saved: {code}"),
            UpdateError::Swap(code) => write!(f, "the program could not be put in place: {code}"),
            UpdateError::NotPutBack(code) => write!(
                f,
                "the program could not be put in place, and the old one not back: {code}"
            ),
            UpdateError::Start(code) => write!(f, "the new program did not start: {code}"),
            UpdateError::Stopped(version) => {
                write!(f, "the new program, {version}, did not stay up")
            }
        }
    }
}

/// Where releases are, and the key that signs them.
#[derive(Clone)]
pub struct Source {
    base: String,
    key: [u8; 32],
}

impl Source {
    /// Our releases on GitHub. In a debug build, tests can name another place and key.
    pub fn standard() -> Source {
        #[cfg(debug_assertions)]
        if let (Ok(base), Ok(key)) = (std::env::var(URL_ENV), std::env::var(KEY_ENV)) {
            return Source::at(base, from_hex(&key).unwrap_or(PLACEHOLDER));
        }
        Source {
            base: RELEASES.to_owned(),
            key: PUBLIC_KEY,
        }
    }

    /// Releases at another place, signed with another key.
    #[cfg(debug_assertions)]
    pub fn at(base: String, key: [u8; 32]) -> Source {
        Source { base, key }
    }

    /// The page with the newest release, for people.
    pub(crate) fn page(&self) -> String {
        format!("{}/latest", self.base)
    }

    fn client(&self) -> Result<Client, UpdateError> {
        let base = self.base.clone();
        let policy = Policy::custom(move |attempt: Attempt| {
            // The address asked for first is among the previous ones.
            if !is_allowed(attempt.url(), &base) {
                attempt.error("not allowed")
            } else if attempt.previous().len() > REDIRECTS {
                attempt.error(TooOften)
            } else {
                attempt.follow()
            }
        });
        let client = Client::builder()
            .user_agent("VerseTAK")
            .redirect(policy)
            .referer(false)
            .connect_timeout(CONNECT_LIMIT)
            .read_timeout(SILENCE_LIMIT)
            .build()?;
        Ok(client)
    }

    async fn get(
        &self,
        client: &Client,
        path: &str,
        limit: Duration,
    ) -> Result<Response, UpdateError> {
        let url = Url::parse(&format!("{}/{path}", self.base)).map_err(|_| UpdateError::Offline)?;
        if !is_allowed(&url, &self.base) {
            return Err(UpdateError::Redirect);
        }
        let response = client.get(url).timeout(limit).send().await?;
        match response.status() {
            StatusCode::OK => Ok(response),
            status => Err(UpdateError::Http(status.as_u16())),
        }
    }

    async fn small(&self, client: &Client, path: &str) -> Result<Vec<u8>, UpdateError> {
        let mut response = self.get(client, path, SMALL_LIMIT).await?;
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            if body.len() + chunk.len() > SMALL {
                return Err(UpdateError::TooLarge);
            }
            body.extend_from_slice(&chunk);
        }
        Ok(body)
    }

    /// The newest release if it is newer than `running`. Clears up what an earlier download left
    /// in `folder`.
    pub async fn check(
        &self,
        running: Version,
        folder: &Path,
    ) -> Result<Option<Release>, UpdateError> {
        remove_parts(folder);
        let client = self.client()?;
        let manifest = self.small(&client, "latest/download/update.json").await?;
        let signature = self
            .small(&client, "latest/download/update.json.sig")
            .await?;
        if !is_signed(&manifest, &signature, &self.key) {
            return Err(UpdateError::Signature);
        }
        let release = Release::read(&manifest).ok_or(UpdateError::Description)?;
        Ok(Some(release).filter(|release| release.version > running))
    }

    /// Fetches the program into `folder` and returns where it is. What is not exactly the signed
    /// program is deleted.
    pub async fn download(&self, release: &Release, folder: &Path) -> Result<PathBuf, UpdateError> {
        let part = folder.join(part_name(release.version));
        if data_file_refusal("the download", &part, None).is_some() {
            return Err(UpdateError::Downloads);
        }
        fs::create_dir_all(folder)?;
        let checked = match self.fetch(release, &part).await {
            Ok(file) => {
                let (release, part) = (release.clone(), part.clone());
                // Takes its time with a large file on a slow disk.
                let checking = tokio::task::spawn_blocking(move || {
                    file.sync_all()?;
                    drop(file);
                    release.is_in(&part)
                });
                checking.await.unwrap_or(Err(UpdateError::Crashed))
            }
            Err(error) => Err(error),
        };
        if let Err(error) = checked {
            let _ = fs::remove_file(&part);
            return Err(error);
        }
        Ok(part)
    }

    /// Writes what the server sends to `part`. Nothing of it is checked but that it is not too long.
    async fn fetch(&self, release: &Release, part: &Path) -> Result<File, UpdateError> {
        let client = self.client()?;
        let path = format!("download/v{}/{PROGRAM}", release.version);
        let mut response = self.get(&client, &path, PROGRAM_LIMIT).await?;
        let mut file = File::create(part)?;
        let mut size = 0;
        while let Some(chunk) = response.chunk().await? {
            size += chunk.len() as u64;
            if size > release.size {
                return Err(UpdateError::Size);
            }
            file.write_all(&chunk)?;
        }
        Ok(file)
    }
}

/// Whether the program may ask this address: GitHub and where it keeps its files, over HTTPS.
fn is_allowed(url: &Url, base: &str) -> bool {
    if is_local_test(url, base) {
        return true;
    }
    let host = url.host_str().unwrap_or_default();
    let ours = host == "github.com" || host.ends_with(".githubusercontent.com");
    url.scheme() == "https" && ours && url.port().is_none()
}

/// Whether a test serves the releases from this PC, and the address is there too.
#[cfg(debug_assertions)]
fn is_local_test(url: &Url, base: &str) -> bool {
    base.starts_with("http://127.0.0.1:") && url.as_str().starts_with("http://127.0.0.1:")
}

#[cfg(not(debug_assertions))]
fn is_local_test(_url: &Url, _base: &str) -> bool {
    false
}

/// Whether `signature`, in hex digits, is the key's over exactly these bytes.
fn is_signed(bytes: &[u8], signature: &[u8], key: &[u8; 32]) -> bool {
    if is_placeholder(key) {
        return false;
    }
    let signature = std::str::from_utf8(signature).ok();
    let signature = signature.and_then(|text| from_hex::<64>(text.trim_ascii()));
    let (Some(signature), Ok(key)) = (signature, VerifyingKey::from_bytes(key)) else {
        return false;
    };
    // The strict way refuses keys that signatures can be made up for.
    key.verify_strict(bytes, &Signature::from_bytes(&signature))
        .is_ok()
}

/// The name of the file that the download of this version is written to.
pub(crate) fn part_name(version: Version) -> String {
    format!("versetak-{version}.exe.part")
}

/// Deletes what an unfinished download left.
fn remove_parts(folder: &Path) {
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with("versetak-") && name.ends_with(".exe.part") {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// Checks that the program `exe` can be replaced: the files that this writes are in no game folder,
/// and the folder can be written to.
pub fn check_place(exe: &Path) -> Result<(), UpdateError> {
    let named = |other: &str| {
        let name = exe.file_name();
        name.is_none_or(|name| name.eq_ignore_ascii_case(other))
    };
    if named(OLD) || named(NEW) {
        return Err(UpdateError::Name);
    }
    let (new, old) = (exe.with_file_name(NEW), exe.with_file_name(OLD));
    let written = [exe, &new, &old];
    // The check for game folders looks at where a link leads, if that is there, and the update
    // writes where the link is.
    let is_link = |path: &&Path| {
        let data = fs::symlink_metadata(path);
        data.is_ok_and(|data| data.file_type().is_symlink())
    };
    if written.iter().any(is_link) {
        return Err(UpdateError::Link);
    }
    let refused = |path: &Path| data_file_refusal("the new program", path, None).is_some();
    if written.into_iter().any(refused) {
        return Err(UpdateError::GameFolder);
    }
    let written = File::create(&new).and_then(|_| fs::remove_file(&new));
    written.map_err(|error| UpdateError::ReadOnly(IoCode::from(&error)))
}

/// A new program in the place of the running one, which is still beside it.
#[derive(Debug)]
pub struct Swapped {
    exe: PathBuf,
    old: PathBuf,
}

/// Puts the checked download in the place of the running program `exe`. After an error everything
/// is as it was, except after [`UpdateError::NotPutBack`].
pub fn swap(part: &Path, release: &Release, exe: &Path) -> Result<Swapped, UpdateError> {
    swap_with(part, release, exe, || {})
}

/// `between` runs at the moment when there is no program under the name of `exe`, for tests.
fn swap_with(
    part: &Path,
    release: &Release,
    exe: &Path,
    between: impl FnOnce(),
) -> Result<Swapped, UpdateError> {
    let swapped = put_in_place(part, release, exe, between);
    let _ = fs::remove_file(part);
    // What could not be put back may be the only whole program there.
    if !matches!(swapped, Ok(_) | Err(UpdateError::NotPutBack(_))) && check_place(exe).is_ok() {
        let _ = fs::remove_file(exe.with_file_name(NEW));
    }
    swapped
}

/// `between` is that of [`swap_with`].
fn put_in_place(
    part: &Path,
    release: &Release,
    exe: &Path,
    between: impl FnOnce(),
) -> Result<Swapped, UpdateError> {
    check_place(exe)?;
    let (new, old) = (exe.with_file_name(NEW), exe.with_file_name(OLD));
    let failed = |error: io::Error| UpdateError::Swap(IoCode::from(&error));
    // Copied first, because the download may be on another drive, and checked again where it will
    // run.
    fs::copy(part, &new).map_err(failed)?;
    release.is_in(&new)?;
    // It may still be there from the update before.
    remove_patiently(&old).map_err(failed)?;
    exchange(&new, exe, &old, between)?;
    Ok(Swapped {
        exe: exe.to_path_buf(),
        old,
    })
}

/// Makes `exe` into `old` and `new` into `exe`.
fn exchange(new: &Path, exe: &Path, old: &Path, between: impl FnOnce()) -> Result<(), UpdateError> {
    let failed = |error: io::Error| UpdateError::Swap(IoCode::from(&error));
    // All the waiting is done while the running program has its name: whatever ends this program
    // between the two moves leaves the person without one.
    wait_until_movable(new).map_err(failed)?;
    move_file(exe, old).map_err(failed)?;
    between();
    let Err(error) = fs::rename(new, exe) else {
        return Ok(());
    };
    Err(match put_back(old, exe) {
        Ok(()) => failed(error),
        Err(error) => UpdateError::NotPutBack(IoCode::from(&error)),
    })
}

/// Gives the old program its name again: at once, or else as soon as that works, or else as a copy.
fn put_back(old: &Path, exe: &Path) -> io::Result<()> {
    move_file(old, exe).or_else(|error| {
        if exe.exists() {
            return Err(error);
        }
        fs::copy(old, exe).map(drop)
    })
}

/// Waits, for two seconds at most, until nobody holds the file in a way that keeps it from being
/// moved, as a scanner does with a program that is new to it.
fn wait_until_movable(file: &Path) -> io::Result<()> {
    let mut tries = 1;
    loop {
        match OpenOptions::new().access_mode(DELETE).open(file) {
            Err(_) if tries < MOVE_TRIES => {
                tries += 1;
                std::thread::sleep(MOVE_RETRY);
            }
            result => return result.map(drop),
        }
    }
}

impl Swapped {
    /// Puts the old program back in place of the new one, which must not be running.
    pub fn undo(self) -> io::Result<()> {
        put_back(&self.old, &self.exe)
    }
}

/// Renames a file, replacing the other one. A scanner that looks at a new program holds it for a
/// moment, so this tries for two seconds.
fn move_file(from: &Path, to: &Path) -> io::Result<()> {
    let mut tries = 1;
    loop {
        match fs::rename(from, to) {
            Err(error) if tries < MOVE_TRIES && error.kind() != io::ErrorKind::NotFound => {
                tries += 1;
                std::thread::sleep(MOVE_RETRY);
            }
            result => return result,
        }
    }
}

/// Removes a file if it is there. A scanner may hold it for a moment, so this tries for two seconds.
fn remove_patiently(file: &Path) -> io::Result<()> {
    let mut tries = 1;
    loop {
        match fs::remove_file(file) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(_) if tries < MOVE_TRIES => {
                tries += 1;
                std::thread::sleep(MOVE_RETRY);
            }
            result => return result,
        }
    }
}

/// Removes the program that `exe` took the place of, once it has ended. Returns whether it is
/// gone, or `None` when there was none to remove.
pub(crate) fn remove_old(exe: &Path) -> Option<bool> {
    let old = exe.with_file_name(OLD);
    // Somebody may run the old program itself, after it could not be put back.
    let is_running = exe
        .file_name()
        .is_none_or(|name| name.eq_ignore_ascii_case(OLD));
    if is_running || data_file_refusal("the old program", &old, None).is_some() {
        return None;
    }
    for tried in 0..40 {
        match fs::remove_file(&old) {
            Ok(()) => return Some(true),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return (tried > 0).then_some(true);
            }
            Err(_) => std::thread::sleep(MOVE_RETRY),
        }
    }
    Some(false)
}

/// Why a file that the release tools write must not be at `path`, if so.
pub(crate) fn tool_file_refusal(what: &str, path: &Path) -> Option<String> {
    match config::game_folder_refusal(what, path, None) {
        Ok(refusal) => refusal,
        Err(error) => Some(format!("cannot check where {what} would go: {error}")),
    }
}

#[cfg(test)]
mod tests {
    use ed25519_dalek::{Signer as _, SigningKey};

    use super::*;

    #[test]
    fn versions_are_three_plain_numbers_and_compare_as_such() {
        let version = |text| Version::parse(text).expect("a version");
        assert_eq!(version("0.2.1").to_string(), "0.2.1");
        assert!(version("0.2.10") > version("0.2.9"));
        assert!(version("0.10.0") > version("0.9.99"));
        assert!(version("1.0.0") > version("0.99.99"));
        for wrong in [
            "",
            "1",
            "1.2",
            "1.2.3.4",
            "1.2.x",
            "v1.2.3",
            "1.2.3 ",
            "+1.2.3",
            "01.2.3",
            "1..3",
            "1.2.3-beta",
            "1.2.1234567",
            "../1.2",
        ] {
            assert_eq!(Version::parse(wrong), None, "{wrong}");
        }
        assert!(Version::own().is_some());
    }

    fn manifest(field: &str, value: &str) -> Vec<u8> {
        let mut manifest = serde_json::json!({
            "version": "0.2.2", "exe": "versetak.exe", "size": 5, "sha256": "ab".repeat(32),
            "note": "ignored",
        });
        let value: serde_json::Value = serde_json::from_str(value).expect("json");
        if value.is_null() {
            manifest.as_object_mut().expect("object").remove(field);
        } else {
            manifest[field] = value;
        }
        manifest.to_string().into_bytes()
    }

    #[test]
    fn every_field_of_the_description_has_to_be_right() {
        let release = Release::read(&manifest("note", "1")).expect("a release");
        assert_eq!(release.version, Version([0, 2, 2]));
        assert_eq!((release.size, release.sha256), (5, [0xab; 32]));
        let most = LARGEST.to_string();
        assert!(Release::read(&manifest("size", &most)).is_some());
        let more = (LARGEST + 1).to_string();
        for (field, value) in [
            ("version", "null"),
            ("version", "\"0.2\""),
            ("version", "2"),
            ("exe", "null"),
            ("exe", "\"VERSETAK.EXE\""),
            ("exe", "\"other.exe\""),
            ("exe", r#""..\\versetak.exe""#),
            ("exe", "\"a/versetak.exe\""),
            ("size", "null"),
            ("size", "0"),
            ("size", "-1"),
            ("size", "\"5\""),
            ("size", &more),
            ("sha256", "null"),
            ("sha256", "\"abcd\""),
            ("sha256", &format!("\"{}\"", "zz".repeat(32))),
        ] {
            assert_eq!(
                Release::read(&manifest(field, value)),
                None,
                "{field} {value}"
            );
        }
        for text in ["", "[]", "{", "\"0.2.2\""] {
            assert_eq!(Release::read(text.as_bytes()), None);
        }
    }

    #[test]
    fn a_key_is_read_as_it_is_printed() {
        let key: [u8; 32] = std::array::from_fn(|n| n as u8 * 8 + 3);
        let printed = to_hex(&key);
        let printed: &[u8; 64] = printed.as_bytes().try_into().expect("64 digits");
        assert_eq!(key_from_hex(printed), key);
    }

    #[test]
    fn only_our_signature_over_these_bytes_counts() {
        let pair = SigningKey::from_bytes(&[7; 32]);
        let key = pair.verifying_key().to_bytes();
        let sign = |bytes: &[u8]| to_hex(&pair.sign(bytes).to_bytes()).into_bytes();
        let signature = sign(b"bytes");
        assert!(is_signed(b"bytes", &signature, &key));
        let with_line_end = [&signature[..], b"\r\n"].concat();
        assert!(is_signed(b"bytes", &with_line_end, &key));
        assert!(!is_signed(b"bytes ", &signature, &key));
        assert!(!is_signed(b"bytes", &sign(b"other"), &key));
        let other = SigningKey::from_bytes(&[8; 32]).verifying_key().to_bytes();
        assert!(!is_signed(b"bytes", &signature, &other));
        for wrong in [&b""[..], b"zz", &signature[..126], &[0xff; 128]] {
            assert!(!is_signed(b"bytes", wrong, &key));
        }
        // With this key anybody can make up a signature, and the usual way of checking takes it.
        let mut weak = [0; 32];
        weak[0] = 1;
        let mut forged = [0; 64];
        forged[0] = 1;
        let key = VerifyingKey::from_bytes(&weak).expect("a key all the same");
        let signature = Signature::from_bytes(&forged);
        ed25519_dalek::Verifier::verify(&key, b"bytes", &signature).expect("taken");
        assert!(!is_signed(b"bytes", to_hex(&forged).as_bytes(), &weak));
        assert!(!is_signed(
            b"bytes",
            to_hex(&forged).as_bytes(),
            &PLACEHOLDER
        ));
    }

    #[test]
    fn only_github_is_asked() {
        let allowed = |url: &str| is_allowed(&Url::parse(url).expect("an address"), RELEASES);
        for url in [
            "https://github.com/Deltawerks/versetak/releases/latest/download/update.json",
            "https://release-assets.githubusercontent.com/x?sig=1",
            "https://objects.githubusercontent.com/x",
        ] {
            assert!(allowed(url), "{url}");
        }
        for url in [
            "http://github.com/x",
            "https://github.com.evil.test/x",
            "https://evilgithubusercontent.com/x",
            "https://githubusercontent.com/x",
            "https://github.com@evil.test/x",
            "https://github.com:8443/x",
            "https://gist.github.com/x",
            "http://127.0.0.1:80/x",
        ] {
            assert!(!allowed(url), "{url}");
        }
    }

    #[test]
    fn a_swap_can_be_undone_and_a_failed_one_changes_nothing() {
        let dir = tempfile::tempdir().expect("temp dir");
        let at = |name: &str| dir.path().join(name);
        let (exe, part) = (at("My VerseTAK.exe"), at("x.part"));
        fs::create_dir(at("app")).expect("folder");
        let release = |bytes: &[u8]| Release {
            version: Version([0, 2, 2]),
            size: bytes.len() as u64,
            sha256: Sha256::digest(bytes).into(),
        };
        let files = || {
            let mut names: Vec<_> = fs::read_dir(dir.path())
                .expect("folder")
                .map(|entry| entry.expect("entry").file_name())
                .collect();
            names.sort();
            names
        };
        fs::write(&exe, "running").expect("file");
        let before = files();

        // The download changed after it was checked.
        fs::write(&part, "changed").expect("file");
        let refused = swap(&part, &release(b"program"), &exe).expect_err("another program");
        assert_eq!(refused, UpdateError::Hash);
        assert_eq!(files(), before);

        // Something in the way of the old program.
        fs::write(&part, "program").expect("file");
        fs::create_dir(at(OLD)).expect("folder");
        let refused = swap(&part, &release(b"program"), &exe).expect_err("no room");
        assert!(matches!(refused, UpdateError::Swap(_)));
        fs::remove_dir(at(OLD)).expect("remove");
        assert_eq!(files(), before);
        assert_eq!(fs::read(&exe).expect("file"), b"running");

        for undo in [true, false] {
            fs::write(&part, "program").expect("file");
            // Left by an update before.
            fs::write(at(OLD), "older").expect("file");
            let swapped = swap(&part, &release(b"program"), &exe).expect("swapped");
            assert_eq!(fs::read(&exe).expect("file"), b"program");
            assert_eq!(fs::read(at(OLD)).expect("file"), b"running");
            if undo {
                swapped.undo().expect("undone");
                assert_eq!(fs::read(&exe).expect("file"), b"running");
            } else {
                assert_eq!(remove_old(&exe), Some(true));
                assert_eq!(remove_old(&exe), None, "there is none any more");
                assert_eq!(fs::read(&exe).expect("file"), b"program");
            }
            assert_eq!(files(), before);
        }
    }

    #[test]
    fn an_old_program_stays_when_it_is_the_running_one_or_in_a_game_folder() {
        let dir = tempfile::tempdir().expect("temp dir");
        let old = dir.path().join(OLD);
        fs::write(&old, "running").expect("file");
        assert_eq!(remove_old(&old), None);
        fs::write(dir.path().join("Data.p4k"), "").expect("file");
        assert_eq!(remove_old(&dir.path().join(PROGRAM)), None);
        assert!(old.exists());
    }

    #[test]
    fn a_copied_log_in_the_folder_beside_the_program_does_not_stop_updates() {
        let dir = tempfile::tempdir().expect("temp dir");
        let (exe, old) = (dir.path().join(PROGRAM), dir.path().join(OLD));
        let beside = dir.path().join("bug report");
        fs::create_dir(&beside).expect("folder");
        for file in [&exe, &old, &beside.join("Game.log")] {
            fs::write(file, "x").expect("file");
        }
        assert_eq!(check_place(&exe), Ok(()));
        assert_eq!(remove_old(&exe), Some(true));

        // The game itself does.
        fs::write(&old, "x").expect("file");
        fs::write(beside.join("Data.p4k"), "").expect("file");
        assert_eq!(check_place(&exe), Err(UpdateError::GameFolder));
        assert_eq!(remove_old(&exe), None);
        assert!(old.exists());
    }

    /// A folder with a running program, and a download that is ready to take its place.
    struct App {
        dir: tempfile::TempDir,
        release: Release,
    }

    impl App {
        fn new() -> App {
            let app = App {
                dir: tempfile::tempdir().expect("temp dir"),
                release: Release {
                    version: Version([0, 2, 2]),
                    size: 7,
                    sha256: Sha256::digest(b"program").into(),
                },
            };
            fs::write(app.at(PROGRAM), "running").expect("file");
            fs::write(app.at("x.part"), "program").expect("file");
            app
        }

        fn at(&self, name: &str) -> PathBuf {
            self.dir.path().join(name)
        }

        fn put_in_place(&self, between: impl FnOnce()) -> Result<Swapped, UpdateError> {
            let part = self.at("x.part");
            put_in_place(&part, &self.release, &self.at(PROGRAM), between)
        }
    }

    #[test]
    fn a_program_that_cannot_take_its_place_gives_it_back() {
        let app = App::new();
        // Taken away at the last moment, as a scanner does.
        let failed = app.put_in_place(|| fs::remove_file(app.at(NEW)).expect("remove"));
        assert!(matches!(failed, Err(UpdateError::Swap(_))), "{failed:?}");
        assert_eq!(fs::read(app.at(PROGRAM)).expect("file"), b"running");
        assert!(!app.at(OLD).exists());
    }

    #[test]
    fn a_program_that_cannot_be_put_back_is_said_and_the_new_one_kept() {
        let app = App::new();
        let in_the_way = || fs::create_dir(app.at(PROGRAM)).expect("folder");
        let failed = app.put_in_place(in_the_way);
        assert!(
            matches!(failed, Err(UpdateError::NotPutBack(_))),
            "{failed:?}"
        );
        assert_eq!(fs::read(app.at(OLD)).expect("file"), b"running");
        assert_eq!(fs::read(app.at(NEW)).expect("file"), b"program");
    }

    #[test]
    fn what_could_not_be_put_back_keeps_the_new_file() {
        let app = App::new();
        let (part, exe) = (app.at("x.part"), app.at(PROGRAM));
        let in_the_way = || fs::create_dir(&exe).expect("folder");
        let failed = swap_with(&part, &app.release, &exe, in_the_way);
        assert!(
            matches!(failed, Err(UpdateError::NotPutBack(_))),
            "{failed:?}"
        );
        assert_eq!(fs::read(app.at(NEW)).expect("file"), b"program");
        assert_eq!(fs::read(app.at(OLD)).expect("file"), b"running");
        assert!(!part.exists(), "the download is cleared up");
    }

    #[test]
    fn an_undo_copies_the_old_program_when_it_cannot_be_moved_and_its_name_is_free() {
        let app = App::new();
        let (exe, old) = (app.at(PROGRAM), app.at(OLD));
        for gone in [true, false] {
            fs::write(&exe, "running").expect("file");
            let swapped = app.put_in_place(|| {}).expect("in place");
            // Readable for others, and not movable.
            let held = OpenOptions::new().read(true).share_mode(1).open(&old);
            let held = held.expect("the old program");
            if gone {
                fs::remove_file(&exe).expect("remove");
            }
            assert_eq!(swapped.undo().is_ok(), gone);
            let there = fs::read(&exe).expect("file");
            assert_eq!(there, if gone { &b"running"[..] } else { b"program" });
            assert_eq!(fs::read(&old).expect("file"), b"running");
            drop(held);
        }
    }

    #[test]
    fn a_name_that_is_held_for_a_moment_is_given_back() {
        let app = App::new();
        let old = app.at(OLD);
        let release = std::cell::RefCell::new(None);
        let failed = app.put_in_place(|| {
            fs::remove_file(app.at(NEW)).expect("remove");
            // Readable for others, and not movable.
            let held = OpenOptions::new().read(true).share_mode(1).open(&old);
            let held = held.expect("the old program");
            *release.borrow_mut() = Some(std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(600));
                drop(held);
            }));
        });
        assert!(matches!(failed, Err(UpdateError::Swap(_))), "{failed:?}");
        assert_eq!(fs::read(app.at(PROGRAM)).expect("file"), b"running");
        release.take().expect("a thread").join().expect("released");
    }

    #[test]
    fn a_scanner_is_waited_for_while_the_program_has_its_name() {
        let app = App::new();
        let (new, exe, old) = (app.at(NEW), app.at(PROGRAM), app.at(OLD));
        fs::write(&new, "program").expect("file");
        // Others may read and write it, and nobody may move it.
        let held = OpenOptions::new().read(true).share_mode(3).open(&new);
        let held = held.expect("the new program");
        let running = exe.clone();
        let scanner = std::thread::spawn(move || {
            let mut there = true;
            for _ in 0..10 {
                std::thread::sleep(Duration::from_millis(50));
                there &= fs::read(&running).is_ok_and(|text| text == b"running");
            }
            drop(held);
            there
        });
        exchange(&new, &exe, &old, || {}).expect("in place in the end");
        assert!(scanner.join().expect("no panic"), "always a program there");
        assert_eq!(fs::read(&exe).expect("file"), b"program");
    }

    #[test]
    fn no_link_leads_a_new_program_into_a_game_folder() {
        use std::os::windows::fs::symlink_file;

        let app = App::new();
        let live = app.at("LIVE");
        fs::create_dir(&live).expect("folder");
        fs::write(live.join("Game.log"), "").expect("file");
        let files = || fs::read_dir(&live).expect("folder").count();

        // The program is started by way of a link in a game folder.
        let link = live.join(PROGRAM);
        symlink_file(app.at(PROGRAM), &link)
            .expect("links need developer mode or an administrator");
        let refused = swap(&app.at("x.part"), &app.release, &link);
        assert_eq!(refused.expect_err("a link"), UpdateError::Link);
        assert_eq!(files(), 2);
        assert_eq!(fs::read(app.at(PROGRAM)).expect("file"), b"running");

        // A name that the update writes to leads there.
        for name in [NEW, OLD] {
            let inside = live.join("planted.exe");
            symlink_file(&inside, app.at(name)).expect("link");
            assert_eq!(
                check_place(&app.at(PROGRAM)),
                Err(UpdateError::Link),
                "{name}"
            );
            assert!(!inside.exists());
            fs::remove_file(app.at(name)).expect("remove");
        }
    }

    #[test]
    fn a_certificate_is_told_apart_from_no_connection() {
        /// Shows what it holds and does not hand it out, as the TLS library's error does.
        #[derive(Debug)]
        struct Closed(io::Error);
        impl fmt::Display for Closed {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                self.0.fmt(f)
            }
        }
        impl Error for Closed {}

        let windows = |code: u32| io::Error::from_raw_os_error(code as i32);
        let found = |error: io::Error| causes(&error).find_map(certificate_code);
        for certificate in [0x800b_0109, 0x800b_010f, 0x8009_0325, 0x8009_0322] {
            let open = io::Error::other(windows(certificate));
            let closed = io::Error::other(Closed(windows(certificate)));
            let code = Some(IoCode::from(&windows(certificate)));
            assert_eq!((found(open), found(closed)), (code, code));
        }
        for other in [10061, 11001, 0x8009_0326] {
            assert_eq!(found(io::Error::other(Closed(windows(other)))), None);
        }
        let error = UpdateError::Certificate(IoCode::from(&windows(0x800b_0109)));
        let shown = error.to_string();
        assert!(shown.starts_with("the server's certificate is not trusted: "));
        assert!(shown.contains("Windows error -2146762487"), "{shown}");
    }

    #[test]
    fn no_program_is_replaced_in_a_game_folder_or_where_nothing_can_be_written() {
        let dir = tempfile::tempdir().expect("temp dir");
        let exe = dir.path().join("LIVE").join("tools").join(PROGRAM);
        let missing = check_place(&exe);
        assert!(
            matches!(missing, Err(UpdateError::ReadOnly(_))),
            "{missing:?}"
        );
        fs::create_dir_all(exe.parent().expect("folder")).expect("folder");
        assert_eq!(check_place(&exe), Ok(()));
        for name in [OLD, NEW] {
            let named = exe.with_file_name(name);
            assert_eq!(check_place(&named), Err(UpdateError::Name), "{name}");
        }
        fs::write(dir.path().join("LIVE").join("Data.p4k"), "").expect("file");
        assert_eq!(check_place(&exe), Err(UpdateError::GameFolder));
        let left = fs::read_dir(exe.parent().expect("folder")).expect("folder");
        assert_eq!(left.count(), 0);
    }
}
