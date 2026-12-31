//! Finds the installs of the game and which of them is running.
//!
//! Star Citizen keeps one folder for each channel (`LIVE`, `PTU`, `HOTFIX` and so on) side by side
//! in one root folder, and each has its own `Game.log`, settings and telemetry passphrase. The one
//! that is running is the one whose log is the newest. Only files are looked at, never the game's
//! process.

use std::ffi::OsStr;
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use tokio::time::timeout;
use vt_hub::IdentityStore;

use crate::command::data_file_refusal;
use crate::{config, console};

/// The usual root folders below a drive, likeliest first.
const USUAL: [&str; 5] = [
    r"Roberts Space Industries\StarCitizen",
    r"Program Files\Roberts Space Industries\StarCitizen",
    r"Games\Roberts Space Industries\StarCitizen",
    r"Games\StarCitizen",
    "StarCitizen",
];
/// The names that the game's channels have had.
const CHANNELS: [&str; 6] = [
    "LIVE",
    "PTU",
    "EPTU",
    "HOTFIX",
    "TECH-PREVIEW",
    "4.0_PREVIEW",
];
/// How long to look at folders. One on a drive that is not connected can take minutes.
pub(crate) const FOLDER_LIMIT: Duration = Duration::from_secs(4);
/// How long a look waits for the drives to be searched. It goes on without them.
const SEARCH_WAIT: Duration = Duration::from_secs(2);
/// How soon the drives are searched again when the game was nowhere on them.
const SEARCH_AGAIN: Duration = Duration::from_secs(60);
/// A log this old says that the game is not running from its folder.
const STALE: Duration = Duration::from_secs(12 * 60 * 60);
/// A log this new says that it is, or was a moment ago.
const FRESH: Duration = Duration::from_secs(10 * 60);
/// How far ahead a log's time may be: clocks are put right while the game writes.
const AHEAD: Duration = Duration::from_secs(5 * 60);

/// One channel's folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Install {
    pub dir: PathBuf,
    /// When its `Game.log` was created or last written; `None` when there is none.
    pub log_at: Option<SystemTime>,
    /// Whether nobody named the folder it is in: it was found in one of the usual places.
    pub searched: bool,
}

impl Install {
    fn at(dir: PathBuf, searched: bool) -> Install {
        let log_at = log_time(&config::log_path(&dir));
        Install {
            dir,
            log_at,
            searched,
        }
    }

    /// The name of the folder, which is the channel's.
    pub fn channel(&self) -> Option<String> {
        let name = self.dir.file_name()?;
        Some(name.to_string_lossy().into_owned())
    }

    /// When the game last wrote its log. A time in the future says nothing about that.
    fn ran_at(&self, now: SystemTime) -> Option<SystemTime> {
        self.log_at.filter(|at| !from_the_future(*at, now))
    }

    /// Whether the game wrote its log at most this long ago.
    fn ran_within(&self, limit: Duration, now: SystemTime) -> bool {
        let ran = self.ran_at(now);
        ran.is_some_and(|at| now.duration_since(at).unwrap_or_default() <= limit)
    }
}

/// When the log was created or last written. Asked of the open file, because Windows brings a
/// folder's listing up to date late while a program keeps writing.
fn log_time(log: &Path) -> Option<SystemTime> {
    let open = File::open(log).and_then(|file| file.metadata());
    let data = open.or_else(|_| fs::metadata(log)).ok()?;
    data.modified().ok().max(data.created().ok())
}

/// Whether a file's time is further ahead than a clock that was put right explains.
pub(crate) fn from_the_future(at: SystemTime, now: SystemTime) -> bool {
    at.duration_since(now).is_ok_and(|ahead| ahead > AHEAD)
}

/// What one look at the disk found.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Look {
    pub roots: Vec<PathBuf>,
    pub installs: Vec<Install>,
    /// The place of the active install in `installs`; see [`Look::decide`].
    pub(crate) active: Option<usize>,
    /// Whether only one folder counts, because it was named.
    pub pinned: bool,
    /// The folder that the person chose, when the game is not in it at the moment.
    pub missing: Option<PathBuf>,
    /// The channel folder that the game seems to run from although another one is read. Only the
    /// person can decide to read that one: it was found by searching, and the other is trusted.
    pub elsewhere: Option<PathBuf>,
    /// Whether the drives are still being searched.
    pub searching: bool,
}

/// What a session reads, as far as the person has to know.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Reading {
    /// The channel folder; `None` when there is none.
    pub dir: Option<PathBuf>,
    /// See [`Install::searched`].
    pub searched: bool,
    /// See [`Look::missing`].
    pub missing: Option<PathBuf>,
    /// See [`Look::elsewhere`].
    pub elsewhere: Option<PathBuf>,
}

impl Reading {
    /// The channel's name.
    pub fn channel(&self) -> Option<String> {
        let name = self.dir.as_ref()?.file_name()?;
        Some(name.to_string_lossy().into_owned())
    }
}

impl Look {
    /// The install to read.
    pub fn active(&self) -> Option<&Install> {
        self.installs.get(self.active?)
    }

    /// Whether it is known which install to read, or that there is none.
    pub(crate) fn is_settled(&self) -> bool {
        self.active.is_some() || !self.searching
    }

    pub(crate) fn reading(&self) -> Reading {
        Reading {
            dir: self.active().map(|install| install.dir.clone()),
            searched: self.active().is_some_and(|install| install.searched),
            missing: self.missing.clone(),
            elsewhere: self.elsewhere.clone(),
        }
    }

    /// Whether both looks found the same folders.
    pub(crate) fn same_folders(&self, other: &Look) -> bool {
        let folders =
            |look: &Look| -> Vec<PathBuf> { look.installs.iter().map(|i| i.dir.clone()).collect() };
        folders(self) == folders(other)
    }

    /// Picks the install to read: the trusted one whose log is the newest, else the first trusted
    /// one. One that was found by searching is picked only when there is no trusted one. When the
    /// game ran from it just now and from no trusted one for hours, as after moving it to another
    /// drive, it is noted as `elsewhere`.
    pub(crate) fn decide(mut self, now: SystemTime) -> Look {
        let pick = |searched: bool| {
            let all = self.installs.iter().enumerate();
            all.filter(|(_, install)| install.searched == searched)
                .reduce(|best, next| {
                    if next.1.ran_at(now) > best.1.ran_at(now) {
                        next
                    } else {
                        best
                    }
                })
        };
        let (trusted, searched) = (pick(false), pick(true));
        self.elsewhere = trusted
            .zip(searched)
            .and_then(|((_, trusted), (_, other))| {
                let moved = !trusted.ran_within(STALE, now) && other.ran_within(FRESH, now);
                moved.then(|| other.dir.clone())
            });
        self.active = trusted.or(searched).map(|(n, _)| n);
        self
    }
}

fn installs_in(roots: &[PathBuf], searched: bool) -> Vec<Install> {
    let folders = roots.iter().flat_map(|root| channels(root));
    folders.map(|dir| Install::at(dir, searched)).collect()
}

type Roots = Arc<dyn Fn() -> Vec<PathBuf> + Send + Sync>;

/// Where to look for the game, each time it is needed.
#[derive(Clone)]
pub struct Installs(Places);

#[derive(Clone)]
enum Places {
    Pinned(PathBuf),
    Among(Roots),
    Search(Arc<Search>),
}

impl Installs {
    /// Only the folder `named`, or else the one in `VERSETAK_GAME_DIR`. Without either: every
    /// channel in the root the person chose and in the stock one, and under the conditions of
    /// [`Look::decide`] those in the usual places on the fixed drives.
    pub fn standard(named: Option<PathBuf>) -> Installs {
        if let Some(dir) = config::named_game_dir(named) {
            return Installs::pinned(dir);
        }
        let stock = Path::new(config::DEFAULT_GAME_DIR);
        let stock = stock.parent().unwrap_or(stock).to_path_buf();
        let usual = || all_candidates(console::fixed_drives());
        Installs::searching(memory(), stock, usual)
    }

    /// This folder and no other.
    pub fn pinned(dir: PathBuf) -> Installs {
        Installs(Places::Pinned(dir))
    }

    /// The channels in the root folders that `roots` names when it is asked.
    pub fn among(roots: impl Fn() -> Vec<PathBuf> + Send + Sync + 'static) -> Installs {
        Installs(Places::Among(Arc::new(roots)))
    }

    /// The root remembered in `memory`, the `stock` one and, when needed, the `usual` ones.
    pub fn searching(
        memory: PathBuf,
        stock: PathBuf,
        usual: impl Fn() -> Vec<PathBuf> + Send + Sync + 'static,
    ) -> Installs {
        Installs(Places::Search(Arc::new(Search {
            record: memory.with_file_name("game-dir-found.txt"),
            memory,
            stock,
            usual: Arc::new(usual),
            drives: Arc::default(),
        })))
    }

    /// Looks at the disk, which can take long.
    pub fn look(&self) -> Look {
        let look = match &self.0 {
            Places::Pinned(dir) => {
                let there = dir.is_dir().then(|| Install::at(dir.clone(), false));
                Look {
                    installs: there.into_iter().collect(),
                    pinned: true,
                    ..Look::default()
                }
            }
            Places::Among(roots) => {
                let roots = distinct(roots());
                Look {
                    installs: installs_in(&roots, false),
                    roots,
                    ..Look::default()
                }
            }
            Places::Search(search) => search.look(),
        };
        // The time is taken last: the game may have written meanwhile.
        look.decide(SystemTime::now())
    }
}

/// Looks for the game on a PC where the folder is not pinned.
struct Search {
    /// Where the root that the person chose is remembered. Only choosing writes it.
    memory: PathBuf,
    /// Where the root is noted that a search found the game in. It saves the next search and
    /// makes that root no more trusted.
    record: PathBuf,
    stock: PathBuf,
    usual: Roots,
    drives: Arc<Mutex<Drives>>,
}

/// What is known about the usual places.
#[derive(Default)]
struct Drives {
    /// Whether a thread is looking there. There is one at most, because one that waits for a
    /// disk that does not answer can wait for long.
    busy: bool,
    /// The usual roots with the game in them, once they were searched, and when that was.
    roots: Option<(Vec<PathBuf>, Instant)>,
    installs: Vec<Install>,
}

impl Search {
    fn look(&self) -> Look {
        let chosen = recall(&self.memory);
        let trusted: Vec<PathBuf> = chosen.iter().chain([&self.stock]).cloned().collect();
        let roots = distinct(trusted);
        let mut look = Look {
            installs: installs_in(&roots, false),
            missing: chosen.filter(|root| channels(root).is_empty()),
            roots,
            ..Look::default()
        };
        // A disk that sleeps stays asleep while the game runs from a trusted folder.
        let now = SystemTime::now();
        if look.installs.iter().any(|i| i.ran_within(STALE, now)) {
            return look;
        }
        let Some(found) = self.searched(&look.roots) else {
            look.searching = true;
            return look;
        };
        for install in &found {
            if let Some(root) = install.dir.parent() {
                look.roots.push(root.to_path_buf());
            }
        }
        look.roots = distinct(look.roots);
        look.installs.extend(found);
        let decided = look.clone().decide(SystemTime::now());
        if let Some(active) = decided.active().filter(|active| active.searched)
            && let Some(root) = active.dir.parent()
            && recall(&self.record).as_deref() != Some(root)
            && let Err(reason) = remember(&self.record, root)
        {
            say!("cannot note where the game was found: {reason}");
        }
        look
    }

    /// The installs in the usual places, without the ones in the `trusted` roots. `None` when that
    /// takes too long; the search goes on and a later look has its result.
    fn searched(&self, trusted: &[PathBuf]) -> Option<Vec<Install>> {
        let state = || self.drives.lock().unwrap_or_else(PoisonError::into_inner);
        if !std::mem::replace(&mut state().busy, true) {
            let (drives, usual) = (self.drives.clone(), self.usual.clone());
            let record = self.record.clone();
            std::thread::spawn(move || {
                let state = || drives.lock().unwrap_or_else(PoisonError::into_inner);
                let known = state().roots.clone();
                let (roots, installs) = search(&record, known, &*usual);
                let mut state = state();
                state.roots = roots;
                state.installs = installs;
                state.busy = false;
            });
        }
        let started = Instant::now();
        while state().busy {
            if started.elapsed() > SEARCH_WAIT {
                return None;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        let mut installs = state().installs.clone();
        installs.retain(|install| {
            !trusted
                .iter()
                .any(|root| install.dir.parent() == Some(root))
        });
        Some(installs)
    }
}

/// Looks into the usual places: only into the one on `record` when the game runs from there, else
/// into those that had the game when all were searched, and into all when that was never done or
/// found nothing a while ago.
fn search(
    record: &Path,
    known: Option<(Vec<PathBuf>, Instant)>,
    usual: &dyn Fn() -> Vec<PathBuf>,
) -> (Option<(Vec<PathBuf>, Instant)>, Vec<Install>) {
    let noted: Vec<PathBuf> = recall(record).into_iter().collect();
    let installs = installs_in(&noted, true);
    let now = SystemTime::now();
    if installs.iter().any(|i| i.ran_within(FRESH, now)) {
        return (known, installs);
    }
    let known = known.filter(|(roots, at)| !roots.is_empty() || at.elapsed() < SEARCH_AGAIN);
    let (roots, at) = known.unwrap_or_else(|| {
        let mut roots = distinct([noted, usual()].concat());
        roots.retain(|root| !channels(root).is_empty());
        (roots, Instant::now())
    });
    let installs = installs_in(&roots, true);
    (Some((roots, at)), installs)
}

/// The folders without those that are there already, in any letter case.
fn distinct(folders: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut seen = Vec::new();
    let mut kept = folders;
    kept.retain(|folder| {
        let name = folder.to_string_lossy().to_lowercase();
        let new = !seen.contains(&name);
        seen.push(name);
        new
    });
    kept
}

/// The channel folders directly in `root`: `LIVE` first, then by name. A folder with a name of its
/// own counts too when the game is in it, but a link with such a name is not followed: the root may
/// be a crowded folder, and what a link leads to may not answer.
fn channels(root: &Path) -> Vec<PathBuf> {
    let entries = fs::read_dir(root).into_iter().flatten().flatten();
    let mut folders: Vec<PathBuf> = entries
        .filter(|entry| {
            let is_folder = entry.file_type().is_ok_and(|kind| kind.is_dir());
            is_folder || is_channel_name(&entry.file_name())
        })
        .map(|entry| entry.path())
        .filter(|folder| config::holds_game(folder))
        .collect();
    folders.sort_by_key(|folder| (!folder.ends_with("LIVE"), folder.clone()));
    folders
}

fn is_channel_name(name: &OsStr) -> bool {
    CHANNELS
        .iter()
        .any(|known| name.eq_ignore_ascii_case(known))
}

/// Every usual root on these drives, drive by drive.
fn all_candidates(drives: Vec<char>) -> Vec<PathBuf> {
    let below = |drive: char| USUAL.map(|folder| PathBuf::from(format!(r"{drive}:\{folder}")));
    drives.into_iter().flat_map(below).collect()
}

/// Does slow work with folders, but waits no longer than [`FOLDER_LIMIT`] for it.
pub(crate) async fn on_disk<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Option<T> {
    let work = tokio::task::spawn_blocking(work);
    timeout(FOLDER_LIMIT, work).await.ok()?.ok()
}

/// Where the root that the person chose is remembered. Nothing else is ever written there.
pub(crate) fn memory() -> PathBuf {
    IdentityStore::default_path().with_file_name("game-folder.txt")
}

/// Remembers in `memory` the root that the person chose, by itself or by one of its channels. The
/// error is a sentence for them.
pub(crate) fn choose(memory: &Path, dir: &Path) -> Result<(), String> {
    if config::named_game_dir(None).is_some() {
        return Err(format!(
            "The environment variable {} names the game folder. Remove it to choose another one.",
            config::GAME_DIR_ENV
        ));
    }
    if !config::holds_game(dir) && channels(dir).is_empty() {
        return Err(
            "That is not Star Citizen's folder: it has neither Game.log nor Data.p4k in it. \
             Choose the channel folder, such as StarCitizen\\LIVE, or the StarCitizen folder."
                .to_owned(),
        );
    }
    remember(memory, root_of(dir))
        .map_err(|reason| format!("VerseTAK could not remember the game folder: {reason}."))
}

/// The root on the first line of `memory`, whether it is there at the moment or not. A line may
/// also name a channel in it.
fn recall(memory: &Path) -> Option<PathBuf> {
    let text = fs::read_to_string(memory).ok()?;
    let line = text.lines().next()?.trim();
    let dir = Path::new(Some(line).filter(|line| !line.is_empty())?);
    Some(root_of(dir).to_path_buf())
}

/// The root that a folder stands for: the one it is in when it is a channel's, else itself.
fn root_of(dir: &Path) -> &Path {
    let is_channel = config::holds_game(dir) || dir.file_name().is_some_and(is_channel_name);
    dir.parent().filter(|_| is_channel).unwrap_or(dir)
}

/// Keeps `dir` in `memory`, unless that lies where the program never writes.
fn remember(memory: &Path, dir: &Path) -> Result<(), String> {
    if let Some(reason) = data_file_refusal("the note of it", memory, Some(dir)) {
        return Err(reason);
    }
    let folder = memory.parent().map_or(Ok(()), fs::create_dir_all);
    folder
        .and_then(|()| fs::write(memory, dir.display().to_string()))
        .map_err(|error| format!("{}: {error}", memory.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    use tempfile::TempDir;

    struct Folders {
        dir: TempDir,
    }

    impl Folders {
        fn new() -> Folders {
            let dir = tempfile::tempdir().expect("temp dir");
            Folders { dir }
        }

        fn at(&self, name: &str) -> PathBuf {
            self.dir.path().join(name)
        }

        /// Makes a channel folder, with a log that is `age` seconds old or without one.
        fn channel(&self, name: &str, age: Option<u64>) {
            fs::create_dir_all(self.at(name)).expect("folder");
            fs::write(self.at(name).join("Data.p4k"), "").expect("file");
            if let Some(age) = age {
                self.log(name, age);
            }
        }

        fn log(&self, name: &str, age: u64) {
            use std::os::windows::fs::FileTimesExt;

            let log = File::create(self.at(name).join("Game.log")).expect("log");
            let time = SystemTime::now() - Duration::from_secs(age);
            let times = fs::FileTimes::new().set_modified(time).set_created(time);
            log.set_times(times).expect("times");
        }

        fn among(&self, roots: &[&str]) -> Installs {
            let roots: Vec<PathBuf> = roots.iter().map(|root| self.at(root)).collect();
            Installs::among(move || roots.clone())
        }

        fn remembered(&self, name: &str) -> Option<PathBuf> {
            choose(&self.at("game-folder.txt"), &self.at(name)).expect("chosen");
            recall(&self.at("game-folder.txt"))
        }
    }

    fn active(installs: &Installs) -> Option<String> {
        installs.look().active().and_then(Install::channel)
    }

    #[test]
    fn the_candidates_on_a_drive_in_order() {
        let paths = all_candidates(vec!['D', 'E']);
        let expected = [
            r"D:\Roberts Space Industries\StarCitizen",
            r"D:\Program Files\Roberts Space Industries\StarCitizen",
            r"D:\Games\Roberts Space Industries\StarCitizen",
            r"D:\Games\StarCitizen",
            r"D:\StarCitizen",
        ];
        assert_eq!(paths[..5], expected.map(PathBuf::from));
        assert_eq!(paths.len(), 10);
        assert!(paths[5..].iter().all(|path| path.starts_with(r"E:\")));
    }

    #[test]
    fn the_install_with_the_newest_log_is_the_active_one() {
        let f = Folders::new();
        f.channel(r"SC\LIVE", Some(3000));
        f.channel(r"SC\PTU", Some(9000));
        f.channel(r"SC\HOTFIX", Some(20));
        f.channel(r"other\LIVE", Some(500));
        fs::create_dir(f.at(r"SC\notes")).expect("folder");
        let installs = f.among(&["SC", "other", "missing", "sc"]);
        let look = installs.look();
        let names: Vec<_> = look.installs.iter().filter_map(Install::channel).collect();
        assert_eq!(names, ["LIVE", "HOTFIX", "PTU", "LIVE"]);
        assert_eq!(look.roots.len(), 3, "the same root twice is one");
        assert_eq!(active(&installs).as_deref(), Some("HOTFIX"));
        // The game starts from another folder.
        f.log(r"SC\PTU", 1);
        assert_eq!(active(&installs).as_deref(), Some("PTU"));
        assert!(installs.look().same_folders(&look));
    }

    #[test]
    fn a_log_counts_as_new_when_it_was_created_or_written_last() {
        use std::os::windows::fs::FileTimesExt;

        let f = Folders::new();
        f.channel("LIVE", Some(100));
        f.channel("PTU", Some(200));
        let now = SystemTime::now();
        let log = |name: &str| {
            let mut options = fs::OpenOptions::new();
            let path = f.at(name).join("Game.log");
            options.append(true).open(path).expect("log")
        };
        let created = fs::FileTimes::new().set_created(now);
        log("PTU").set_times(created).expect("times");
        assert_eq!(active(&f.among(&[""])).as_deref(), Some("PTU"));
        // Written to and still open, as by a running game.
        let mut live = log("LIVE");
        std::thread::sleep(Duration::from_millis(50));
        std::io::Write::write_all(&mut live, b"a line\n").expect("write");
        assert_eq!(active(&f.among(&[""])).as_deref(), Some("LIVE"));
    }

    #[test]
    fn without_a_log_it_is_the_first_channel_and_without_a_channel_none() {
        let f = Folders::new();
        assert_eq!(f.among(&[""]).look().active(), None);
        f.channel("HOTFIX", None);
        f.channel("LIVE", None);
        assert_eq!(active(&f.among(&[""])).as_deref(), Some("LIVE"));
        f.log("HOTFIX", 90_000);
        assert_eq!(active(&f.among(&[""])).as_deref(), Some("HOTFIX"));
    }

    #[test]
    fn a_pinned_folder_is_the_only_one() {
        let f = Folders::new();
        f.channel("LIVE", Some(3000));
        f.channel("HOTFIX", Some(1));
        let pinned = Installs::standard(Some(f.at("LIVE")));
        assert_eq!(active(&pinned).as_deref(), Some("LIVE"));
        assert_eq!(pinned.look().installs.len(), 1);
        let missing = Installs::pinned(f.at("missing")).look();
        assert!(missing.active().is_none() && missing.is_settled() && missing.pinned);
    }

    #[test]
    fn a_chosen_channel_stands_for_its_root_and_a_chosen_root_for_itself() {
        let f = Folders::new();
        f.channel(r"SC\LIVE", Some(5));
        f.channel(r"SC\PTU", None);
        f.channel(r"SC\my own", None);
        for chosen in ["SC", r"SC\LIVE", r"SC\PTU", r"SC\my own"] {
            assert_eq!(f.remembered(chosen), Some(f.at("SC")), "{chosen}");
        }
        // A drive that is not connected.
        fs::remove_dir_all(f.at("SC")).expect("remove");
        assert_eq!(recall(&f.at("game-folder.txt")), Some(f.at("SC")));
    }

    #[test]
    fn a_folder_without_the_game_cannot_be_chosen() {
        let f = Folders::new();
        fs::create_dir_all(f.at(r"chosen\deep")).expect("folder");
        let memory = f.at("game-folder.txt");
        for wrong in ["chosen", "missing"] {
            let reason = choose(&memory, &f.at(wrong)).expect_err("no game");
            assert!(reason.contains("neither Game.log nor Data.p4k"), "{reason}");
            assert!(reason.contains(r"StarCitizen\LIVE"), "{reason}");
        }
        assert!(!memory.exists());
        assert_eq!(recall(&memory), None);
    }

    #[test]
    fn nothing_is_remembered_in_a_game_folder_or_in_the_current_one() {
        let f = Folders::new();
        f.channel(r"SC\LIVE", None);
        f.channel("other", None);
        for folder in [r"SC\LIVE", "SC", "other"] {
            let memory = f.at(folder).join("VerseTAK").join("game-folder.txt");
            assert!(choose(&memory, &f.at("SC")).is_err());
            assert!(!f.at(folder).join("VerseTAK").exists());
        }
        let relative = Path::new("VerseTAK").join("game-folder.txt");
        assert!(remember(&relative, &f.at("SC")).is_err());
        assert!(!relative.exists());
    }

    #[test]
    fn only_the_first_remembered_line_counts_and_the_folder_is_made() {
        let f = Folders::new();
        f.channel(r"SC\LIVE", None);
        let memory = f.at("new").join("game-folder.txt");
        remember(&memory, &f.at(r"SC\LIVE")).expect("remember");
        assert_eq!(recall(&memory), Some(f.at("SC")));
        let text = format!("{}\r\nmore\r\n", f.at("SC").display());
        fs::write(&memory, text).expect("write");
        assert_eq!(recall(&memory), Some(f.at("SC")));
        fs::write(&memory, "").expect("write");
        assert_eq!(recall(&memory), None);
    }

    /// A PC with a stock root, a place for the choice and two usual places.
    fn search(f: &Folders) -> Installs {
        let usual = [f.at("usual"), f.at("other")];
        Installs::searching(f.at("game-folder.txt"), f.at("stock"), move || {
            usual.to_vec()
        })
    }

    const HOURS: u64 = 60 * 60;

    #[test]
    fn a_searched_place_counts_when_there_is_no_other() {
        let f = Folders::new();
        let installs = search(&f);
        let nothing = installs.look();
        assert!(nothing.active().is_none() && nothing.is_settled());
        let installs = search(&f);
        f.channel(r"usual\PTU", Some(50 * HOURS));
        f.channel(r"other\LIVE", Some(90 * HOURS));
        let look = installs.look();
        let active = look.active().expect("found");
        assert_eq!(active.dir, f.at(r"usual\PTU"));
        assert!(active.searched);
        // Noted for the next search, and not as a choice.
        assert_eq!(recall(&f.at("game-dir-found.txt")), Some(f.at("usual")));
        assert!(!f.at("game-folder.txt").exists());
        // The note gives no more trust: with an install in the stock root, that one is read.
        f.channel(r"stock\LIVE", Some(200 * HOURS));
        let look = search(&f).look();
        assert_eq!(look.active().expect("found").dir, f.at(r"stock\LIVE"));
    }

    #[test]
    fn a_game_that_seems_to_run_elsewhere_is_noted_and_not_read() {
        let f = Folders::new();
        f.channel(r"stock\LIVE", Some(13 * HOURS));
        f.channel(r"usual\LIVE", Some(11 * 60));
        let elsewhere = || {
            let look = search(&f).look();
            let active = look.active().expect("the trusted one");
            assert_eq!(active.dir, f.at(r"stock\LIVE"));
            assert!(!f.at("game-dir-found.txt").exists());
            look.elsewhere
        };
        assert_eq!(elsewhere(), None, "it ran too long ago");
        f.log(r"usual\LIVE", 60);
        assert_eq!(elsewhere(), Some(f.at(r"usual\LIVE")));
        f.log(r"stock\LIVE", 11 * HOURS);
        assert_eq!(elsewhere(), None, "the trusted one ran lately");
        // A leftover without a log is as old as any.
        fs::remove_file(f.at(r"stock\LIVE\Game.log")).expect("remove");
        assert_eq!(elsewhere(), Some(f.at(r"usual\LIVE")));

        // The person says yes: from then on it is a choice like any other.
        choose(&f.at("game-folder.txt"), &f.at(r"usual\LIVE")).expect("chosen");
        let look = search(&f).look();
        let active = look.active().expect("chosen");
        assert_eq!(active.dir, f.at(r"usual\LIVE"));
        assert!(!active.searched && look.elsewhere.is_none());
    }

    #[test]
    fn only_the_file_for_choices_makes_a_folder_trusted() {
        let f = Folders::new();
        assert!(memory().ends_with(r"VerseTAK\game-folder.txt"));
        f.channel(r"usual\LIVE", Some(60));
        f.channel(r"stock\LIVE", Some(9 * HOURS));
        let other = f.at("game-dir.txt");
        fs::write(&other, f.at("usual").display().to_string()).expect("file");
        let look = search(&f).look();
        assert_eq!(look.active().expect("stock").dir, f.at(r"stock\LIVE"));
        assert_eq!(look.roots, [f.at("stock")]);
        assert!(other.exists());
    }

    #[test]
    fn a_choice_that_is_not_there_stays_chosen() {
        let f = Folders::new();
        f.channel(r"usual\LIVE", Some(60));
        f.channel(r"away\LIVE", Some(5));
        choose(&f.at("game-folder.txt"), &f.at("away")).expect("chosen");
        let line = fs::read_to_string(f.at("game-folder.txt")).expect("the choice");
        fs::rename(f.at("away"), f.at("unplugged")).expect("move");
        let look = search(&f).look();
        assert_eq!(look.missing, Some(f.at("away")));
        assert_eq!(look.active().expect("found").dir, f.at(r"usual\LIVE"));
        let kept = fs::read_to_string(f.at("game-folder.txt")).expect("the choice");
        assert_eq!(kept, line);
        fs::rename(f.at("unplugged"), f.at("away")).expect("move");
        let look = search(&f).look();
        assert_eq!(look.missing, None);
        assert_eq!(look.active().expect("found").dir, f.at(r"away\LIVE"));
    }

    #[test]
    fn a_disk_that_does_not_answer_holds_nothing_up() {
        let f = Folders::new();
        let (hold, held) = std::sync::mpsc::channel::<()>();
        let held = Mutex::new(held);
        let place = f.at("usual");
        let installs = Installs::searching(f.at("game-folder.txt"), f.at("stock"), move || {
            let _ = held.lock().expect("held").recv();
            vec![place.clone()]
        });
        let look = installs.look();
        assert!(
            look.active().is_none() && !look.is_settled(),
            "nobody knows yet"
        );
        f.channel(r"stock\LIVE", Some(20 * HOURS));
        assert!(installs.look().is_settled());
        f.log(r"stock\LIVE", 1);
        let started = Instant::now();
        assert!(installs.look().active().is_some());
        assert!(started.elapsed() < SEARCH_WAIT, "nothing is searched");
        f.log(r"stock\LIVE", 20 * HOURS);
        f.channel(r"usual\PTU", Some(1));
        drop(hold);
        assert_eq!(installs.look().elsewhere, Some(f.at(r"usual\PTU")));
    }

    #[test]
    fn a_link_is_followed_only_when_it_has_a_channel_s_name() {
        let f = Folders::new();
        f.channel("far", Some(5));
        f.channel(r"SC\Own Name", Some(500));
        for name in ["PTU", "notes"] {
            let made = std::process::Command::new("cmd")
                .args(["/c", "mklink", "/J"])
                .args([f.at("SC").join(name), f.at("far")])
                .output()
                .expect("run mklink");
            assert!(made.status.success());
        }
        let look = f.among(&["SC"]).look();
        let names: Vec<_> = look.installs.iter().filter_map(Install::channel).collect();
        assert_eq!(names, ["Own Name", "PTU"]);
        for link in ["PTU", "notes"] {
            fs::remove_dir(f.at("SC").join(link)).expect("remove the link only");
        }
    }

    #[test]
    fn a_log_from_the_future_is_ignored() {
        use std::os::windows::fs::FileTimesExt;

        let f = Folders::new();
        f.channel("LIVE", Some(3000));
        f.channel("PTU", Some(9000));
        let dated = |ahead: u64| {
            let path = f.at("PTU").join("Game.log");
            let log = fs::OpenOptions::new().append(true).open(path);
            let time = SystemTime::now() + Duration::from_secs(ahead);
            let times = fs::FileTimes::new().set_modified(time).set_created(time);
            log.expect("log").set_times(times).expect("times");
        };
        dated(330);
        assert_eq!(active(&f.among(&[""])).as_deref(), Some("LIVE"));
        // The clock was put back a little while the game writes.
        dated(270);
        assert_eq!(active(&f.among(&[""])).as_deref(), Some("PTU"));
    }
}
