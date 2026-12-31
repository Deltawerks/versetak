//! `update-keygen` and `update-sign`: for whoever makes a release that programs update to.

use std::fs::{self, File};
use std::io::{self, Read as _, Write as _};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use ed25519_dalek::{Signer as _, SigningKey};
use serde_json::json;

use crate::access::{create_private, is_private};
use crate::command::{Fatal, finish};
use crate::run::AGENT_VERSION;
use crate::update::{LARGEST, PROGRAM, from_hex, measure, to_hex, tool_file_refusal};

/// Makes a new key pair, keeps the private key in `out` and prints the public one.
pub fn keygen(out: &Path) -> ExitCode {
    finish(new_key(out).map(|public| tell!("{public}")))
}

fn new_key(out: &Path) -> Result<String, Fatal> {
    if let Some(reason) = tool_file_refusal("the private key", out) {
        return Err(Fatal::setup(reason));
    }
    let absolute = std::path::absolute(out)
        .map_err(|error| Fatal::setup(format!("cannot use {}: {error}", out.display())))?;
    // Also by way of a link: where the folder really is counts.
    let folder = absolute.parent().map(fs::canonicalize);
    let folder = folder
        .and_then(Result::ok)
        .ok_or_else(|| Fatal::setup("The folder for the private key does not exist."))?;
    if folder.ancestors().any(|dir| dir.join(".git").exists()) {
        return Err(Fatal::setup(
            "The private key must not be inside a repository. Choose a folder outside.",
        ));
    }
    let mut secret = [0; 32];
    getrandom::fill(&mut secret)
        .map_err(|_| Fatal::failure("The operating system supplies no random bytes."))?;
    let key = SigningKey::from_bytes(&secret);
    let failed =
        |error: io::Error| Fatal::failure(format!("cannot create {}: {error}", absolute.display()));
    let mut file = create_private(&absolute).map_err(failed)?;
    let written = file
        .write_all(to_hex(&secret).as_bytes())
        .and_then(|()| file.sync_all())
        .and_then(|()| is_private(&file));
    drop(file);
    if !matches!(written, Ok(true)) {
        let _ = fs::remove_file(&absolute);
    }
    if !written.map_err(failed)? {
        return Err(Fatal::failure(
            "The private key was deleted again: others could read it there. Choose a folder on a \
             drive that keeps access rights, such as your user folder.",
        ));
    }
    Ok(to_hex(&key.verifying_key().to_bytes()))
}

/// What `update-sign` is to sign.
pub struct SignOptions {
    pub key: PathBuf,
    pub exe: PathBuf,
    pub version: String,
    pub out_dir: PathBuf,
}

/// Writes `update.json` and `update.json.sig` for a program, and prints the public key and the
/// description.
pub fn sign(options: &SignOptions) -> ExitCode {
    finish(signed(options).map(|(public, manifest)| {
        tell!("public key: {public}");
        tell!("{manifest}");
    }))
}

fn signed(options: &SignOptions) -> Result<(String, String), Fatal> {
    if options.version != AGENT_VERSION {
        return Err(Fatal::setup(format!(
            "This is version {AGENT_VERSION}, so it does not sign {}. Use the versetak-cli that \
             was built with the program.",
            options.version
        )));
    }
    let unread = |error: io::Error| Fatal::setup(format!("cannot read the key file: {error}"));
    let mut file = File::open(&options.key).map_err(unread)?;
    if !is_private(&file).map_err(unread)? {
        return Err(Fatal::setup(
            "Others can read the key file, so it signs nothing. Let only yourself open it, or make \
             a new key with update-keygen.",
        ));
    }
    let mut text = String::new();
    file.read_to_string(&mut text).map_err(unread)?;
    let secret = from_hex(text.trim())
        .ok_or_else(|| Fatal::setup("The key file holds no key of update-keygen's."))?;
    let key = SigningKey::from_bytes(&secret);

    let exe = &options.exe;
    let (size, sha256) = measure(exe)
        .map_err(|error| Fatal::setup(format!("cannot read {}: {error}", exe.display())))?;
    if !(1..=LARGEST).contains(&size) {
        return Err(Fatal::setup(format!(
            "The program has {size} bytes; an update has 1 to {LARGEST}."
        )));
    }
    let manifest = json!({
        "version": options.version, "exe": PROGRAM, "size": size, "sha256": to_hex(&sha256),
    })
    .to_string();
    let signature = to_hex(&key.sign(manifest.as_bytes()).to_bytes());
    let write = |name: &str, text: &str| {
        let path = options.out_dir.join(name);
        if let Some(reason) = tool_file_refusal(name, &path) {
            return Err(Fatal::setup(reason));
        }
        fs::create_dir_all(&options.out_dir)
            .and_then(|()| fs::write(&path, text))
            .map_err(|error| Fatal::failure(format!("cannot write {}: {error}", path.display())))
    };
    write("update.json", &manifest)?;
    write("update.json.sig", &signature)?;
    Ok((to_hex(&key.verifying_key().to_bytes()), manifest))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_is_made_once_and_never_shown() {
        let dir = tempfile::tempdir().expect("temp dir");
        let out = dir.path().join("update.key");
        let public = new_key(&out).expect("a key");
        let private = fs::read_to_string(&out).expect("the key file");
        assert_eq!((public.len(), private.len()), (64, 64));
        let file = File::open(&out).expect("the key file");
        assert!(is_private(&file).expect("its access list"));
        assert_ne!(public, private);
        let again = new_key(&out).expect_err("it is there already");
        assert!(!again.message.contains(&private));
        assert_eq!(fs::read_to_string(&out).expect("the key file"), private);
        let other = new_key(&dir.path().join("other.key")).expect("a key");
        assert_ne!(other, public);
    }

    #[test]
    fn no_key_goes_into_a_repository_or_a_game_folder() {
        let dir = tempfile::tempdir().expect("temp dir");
        for (folder, mark) in [("repo", ".git"), ("LIVE", "Data.p4k")] {
            let inside = dir.path().join(folder).join("deep");
            fs::create_dir_all(&inside).expect("folder");
            fs::write(dir.path().join(folder).join(mark), "").expect("file");
            new_key(&inside.join("update.key")).expect_err("refused");
            assert_eq!(fs::read_dir(&inside).expect("folder").count(), 0);
        }
        let own = Path::new(env!("CARGO_MANIFEST_DIR")).join("update.key");
        new_key(&own).expect_err("this repository");
        assert!(!own.exists());
        new_key(&dir.path().join("missing").join("update.key")).expect_err("no folder");
    }

    #[test]
    fn only_this_version_is_signed_and_a_bad_key_file_is_not_quoted() {
        let dir = tempfile::tempdir().expect("temp dir");
        let at = |name: &str| dir.path().join(name);
        fs::write(at("program"), "program").expect("file");
        let public = new_key(&at("update.key")).expect("a key");
        let mut options = SignOptions {
            key: at("update.key"),
            exe: at("program"),
            version: "9.9.9".to_owned(),
            out_dir: at("out"),
        };
        signed(&options).expect_err("another version");
        assert!(!at("out").exists());
        options.version = AGENT_VERSION.to_owned();
        let (shown, manifest) = signed(&options).expect("signed");
        assert_eq!(shown, public);
        let written = fs::read_to_string(at("out").join("update.json")).expect("the description");
        assert_eq!(written, manifest);
        let signature = fs::read(at("out").join("update.json.sig")).expect("the signature");
        assert_eq!(signature.len(), 128);

        // The same key where others can read it, as every ordinary file.
        let private = fs::read(at("update.key")).expect("the key file");
        options.key = at("open.key");
        fs::write(&options.key, private).expect("file");
        let error = signed(&options).expect_err("others can read it");
        assert!(error.message.starts_with("Others can read the key file"));

        fs::write(at("update.key"), "canary").expect("file");
        options.key = at("update.key");
        let error = signed(&options).expect_err("no key");
        assert!(!error.message.contains("canary"));
    }
}
