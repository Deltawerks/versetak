//! Looking for an update and fetching it, against releases on this PC. Nothing here asks GitHub.
// Release builds know no other place for releases.
#![cfg(debug_assertions)]

mod support;

use std::fs;

use support::{DESCRIPTION, Releases, SIGNATURE, describe, no_game};
use tempfile::TempDir;
use versetak::update::{Source, UpdateError, Version, swap};

const NEW: &[u8] = b"new program";
const PROGRAM: &str = "/download/v0.2.2/versetak.exe";

fn running() -> Version {
    Version::parse("0.2.1").expect("a version")
}

/// The folder for downloads, and the program's own with the running one in it.
struct Folders {
    dir: TempDir,
}

impl Folders {
    fn new() -> Folders {
        let dir = tempfile::tempdir().expect("temp dir");
        for folder in ["update", "app"] {
            fs::create_dir(dir.path().join(folder)).expect("folder");
        }
        let folders = Folders { dir };
        fs::write(folders.exe(), "running").expect("file");
        folders
    }

    fn exe(&self) -> std::path::PathBuf {
        self.dir.path().join("app").join("versetak.exe")
    }

    /// Everything an update does until the new program is in place.
    async fn update(&self, releases: &Releases) -> Result<bool, UpdateError> {
        let (source, folder) = (releases.source(), self.dir.path().join("update"));
        let Some(release) = source.check(running(), &folder).await? else {
            return Ok(false);
        };
        let part = source.download(&release, &folder).await?;
        swap(&part, &release, &self.exe())?;
        Ok(true)
    }

    fn assert_untouched(&self) {
        assert_eq!(fs::read(self.exe()).expect("file"), b"running");
        let count = |name| {
            fs::read_dir(self.dir.path().join(name))
                .expect("folder")
                .count()
        };
        assert_eq!((count("app"), count("update")), (1, 0));
    }
}

/// An update from these releases ends like this and leaves everything as it was.
async fn refused(releases: &Releases, error: UpdateError) {
    let folders = Folders::new();
    assert_eq!(folders.update(releases).await, Err(error));
    folders.assert_untouched();
}

#[tokio::test]
async fn a_newer_version_is_fetched_checked_and_put_in_place() {
    let releases = Releases::with("0.2.2", NEW).await;
    let folders = Folders::new();
    let left = folders
        .dir
        .path()
        .join("update")
        .join("versetak-0.2.0.exe.part");
    fs::write(&left, "unfinished").expect("file");
    assert_eq!(folders.update(&releases).await, Ok(true));
    assert_eq!(fs::read(folders.exe()).expect("file"), NEW);
    assert!(!left.exists());
}

#[tokio::test]
async fn the_same_or_an_older_version_is_up_to_date() {
    for version in ["0.2.1", "0.2.0", "0.1.99"] {
        let releases = Releases::with(version, NEW).await;
        let folders = Folders::new();
        assert_eq!(folders.update(&releases).await, Ok(false), "{version}");
        assert_eq!(releases.requests().await, 2);
        folders.assert_untouched();
    }
}

#[tokio::test]
async fn a_description_that_is_not_signed_by_us_is_refused() {
    let releases = Releases::with("0.2.2", NEW).await;
    let good = describe("0.2.2", NEW);
    for signature in ["", "ab", &"ab".repeat(64), &"zz".repeat(64)] {
        releases.publish_signed(&good, signature).await;
        refused(&releases, UpdateError::Signature).await;
    }
    // A good signature, over other bytes.
    releases.publish(&good).await;
    let other = describe("0.2.3", NEW);
    releases.answer(DESCRIPTION, 200, other.as_bytes()).await;
    refused(&releases, UpdateError::Signature).await;
    releases.answer(SIGNATURE, 404, b"").await;
    refused(&releases, UpdateError::Http(404)).await;
}

#[tokio::test]
async fn a_signed_description_has_to_be_right_too() {
    let releases = Releases::with("0.2.2", NEW).await;
    let good = describe("0.2.2", NEW);
    for description in [
        "{}".to_owned(),
        "not json".to_owned(),
        good.replace("versetak.exe", "other.exe"),
        good.replace("versetak.exe", "../versetak.exe"),
        good.replace("0.2.2", "0.2.2-x"),
        good.replace("sha256", "sha"),
    ] {
        releases.publish(&description).await;
        refused(&releases, UpdateError::Description).await;
    }
}

#[tokio::test]
async fn a_program_that_is_not_the_described_one_is_deleted() {
    let releases = Releases::with("0.2.2", NEW).await;
    for (program, error) in [
        (&b"new program and more"[..], UpdateError::Size),
        (b"new", UpdateError::Size),
        (b"", UpdateError::Size),
        (b"bad program", UpdateError::Hash),
    ] {
        releases.answer(PROGRAM, 200, program).await;
        refused(&releases, error).await;
    }
    releases.answer(PROGRAM, 500, b"").await;
    refused(&releases, UpdateError::Http(500)).await;
}

#[tokio::test]
async fn redirects_stay_with_our_hosts_and_end() {
    let releases = Releases::with("0.2.2", NEW).await;
    let folders = Folders::new();
    let uri = releases.uri();
    releases.answer("/moved", 200, NEW).await;
    releases.redirect(PROGRAM, &format!("{uri}/moved")).await;
    assert_eq!(folders.update(&releases).await, Ok(true));

    // "localhost" is this PC too, but not the host that was named.
    let foreign = uri.replace("127.0.0.1", "localhost");
    for path in [PROGRAM, DESCRIPTION, SIGNATURE] {
        let releases = Releases::with("0.2.2", NEW).await;
        releases.redirect(path, &format!("{foreign}/moved")).await;
        refused(&releases, UpdateError::Redirect).await;
    }
    for (count, end) in [(5, Ok(true)), (6, Err(UpdateError::Redirects))] {
        let releases = Releases::with("0.2.2", NEW).await;
        let uri = releases.uri();
        releases.redirect(PROGRAM, &format!("{uri}/hop1")).await;
        for hop in 1..count {
            let (from, to) = (format!("/hop{hop}"), format!("{uri}/hop{}", hop + 1));
            releases.redirect(&from, &to).await;
        }
        releases.answer(&format!("/hop{count}"), 200, NEW).await;
        assert_eq!(Folders::new().update(&releases).await, end, "{count}");
    }
}

#[tokio::test]
async fn files_that_are_too_large_are_not_read() {
    let large = vec![b' '; 64 * 1024 + 1];
    for path in [DESCRIPTION, SIGNATURE] {
        let releases = Releases::with("0.2.2", NEW).await;
        releases.answer(path, 200, &large).await;
        refused(&releases, UpdateError::TooLarge).await;
    }
    // As large as allowed, with a good signature.
    let releases = Releases::with("0.2.2", NEW).await;
    let mut description = describe("0.2.2", NEW);
    description.push_str(&" ".repeat(64 * 1024 - description.len()));
    releases.publish(&description).await;
    assert_eq!(Folders::new().update(&releases).await, Ok(true));
}

#[tokio::test]
async fn no_connection_is_said_as_such() {
    let source = Source::at(format!("http://127.0.0.1:{}", no_game()), [1; 32]);
    let folders = Folders::new();
    let folder = folders.dir.path().join("update");
    let checked = source.check(running(), &folder).await;
    assert_eq!(checked, Err(UpdateError::Offline));
}
