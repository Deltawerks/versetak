//! `versetak-cli`: the developer's command line. The work lives in the library modules.

use std::io::{self, BufWriter, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use clap::{Args, CommandFactory, Parser, Subcommand, ValueEnum};
use versetak::config;
use versetak::game_dir::{Installs, Look};
use versetak::join;
use versetak::ops::{self, CreateOptions};
use versetak::recording::{RecordReader, Recorder};
use versetak::release;
use versetak::replay::{self, format_record, format_replay_line};
use versetak::run::{LiveConfig, Recording, run};
use versetak::sim::{self, Target};
use versetak::terminal::{Stop, read_marks};
use vt_hub::{Assign, Lead, OpCode, Role, Shape};

/// How many more times to look for the game while the drives are searched, for 2 s each time.
const SEARCH_TRIES: u32 = 10;

/// VerseTAK: reads Star Citizen's local telemetry and Game.log and shares your status with the
/// op you join. It never changes anything in the game, and every command listed here but `join`
/// stays on this PC.
// No `Debug` on these: they can hold the passphrase.
#[derive(Parser)]
#[command(name = "versetak-cli", version)]
struct Cli {
    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand)]
enum Command {
    /// Join an op and share your status with it while you play.
    Join(JoinArgs),
    /// Put one simulated member in an op (for testing).
    #[command(hide = true)]
    Sim(SimArgs),
    /// Create an op, or take one, and fill it with simulated members (for testing).
    #[command(hide = true)]
    SimOp(SimOpArgs),
    /// Create an op and print its code and its invite link (for testing).
    #[command(hide = true)]
    OpCreate {
        /// What the op is for.
        #[arg(long)]
        shape: ShapeArg,
        #[command(flatten)]
        size: SizeArgs,
        /// Whose op it is (default: identity.json in %LOCALAPPDATA%\VerseTAK).
        #[arg(long, value_name = "FILE")]
        identity: Option<PathBuf>,
    },
    /// End an op this identity created (for testing).
    #[command(hide = true)]
    OpEnd {
        /// The op's code, XXXX-XXXX-XXXX.
        #[arg(value_parser = op_code)]
        code: OpCode,
        /// The identity that created it (default: identity.json in %LOCALAPPDATA%\VerseTAK).
        #[arg(long, value_name = "FILE")]
        identity: Option<PathBuf>,
    },
    /// Make the key pair that updates are signed with, and print the public key.
    #[command(hide = true)]
    UpdateKeygen {
        /// The new file for the private key, outside of any repository.
        #[arg(long, value_name = "FILE")]
        out: PathBuf,
    },
    /// Write update.json and update.json.sig for a program of this version.
    #[command(hide = true)]
    UpdateSign {
        /// The private key's file.
        #[arg(long, value_name = "FILE")]
        key: PathBuf,
        /// The program to sign for.
        #[arg(long, value_name = "FILE")]
        exe: PathBuf,
        /// The program's version, which has to be this tool's own.
        #[arg(long = "version", id = "release_version", value_name = "X.Y.Z")]
        version: String,
        #[arg(long, value_name = "DIR")]
        out_dir: PathBuf,
    },
    /// Print one JSON status line to stdout each time the status changes.
    Watch {
        #[command(flatten)]
        game: GameArgs,
    },
    /// Record the session to a new file; status lines are printed only with --print.
    Record {
        #[command(flatten)]
        record: RecordArgs,
        #[command(flatten)]
        game: GameArgs,
    },
    /// Feed a recording through the reducer and print each status change.
    Replay { file: PathBuf },
    /// Print every record of a recording.
    Dump { file: PathBuf },
}

#[derive(Args)]
struct JoinArgs {
    /// The op's code, XXXX-XXXX-XXXX.
    #[arg(value_parser = op_code)]
    code: OpCode,
    /// The nonce of the link that asked for this, by which its page recognises you.
    #[arg(long, value_parser = nonce)]
    nonce: Option<String>,
    /// Record the session to recordings\ in the current folder.
    #[arg(long)]
    record: bool,
    #[command(flatten)]
    game: GameArgs,
}

#[derive(Args)]
struct SimArgs {
    /// The op to join.
    #[arg(long, value_name = "CODE", value_parser = op_code)]
    op: OpCode,
    /// The member is shown as `SIM <name>`.
    #[arg(long)]
    name: String,
    /// The squad to be in, such as s2.
    #[arg(long, value_name = "ID", value_parser = squad_id)]
    squad: Option<String>,
    #[arg(long)]
    role: Option<RoleArg>,
    #[arg(long)]
    lead: Option<LeadArg>,
    /// What the member does.
    #[arg(long, default_value = "grunt")]
    script: ScriptArg,
    /// Seconds into the script to start at.
    #[arg(long, value_name = "SECONDS", default_value_t = 0)]
    offset: u64,
    /// The identity file (default: sim-<name>.json in %LOCALAPPDATA%\VerseTAK).
    #[arg(long, value_name = "FILE")]
    identity: Option<PathBuf>,
}

#[derive(Args)]
struct SimOpArgs {
    /// What the new op is for.
    #[arg(long, required_unless_present = "op")]
    shape: Option<ShapeArg>,
    #[command(flatten)]
    size: SizeArgs,
    /// How many members each squad gets.
    #[arg(long, value_name = "N", default_value_t = 8, value_parser = clap::value_parser!(u8).range(1..=50))]
    members: u8,
    /// Fill this op instead of a new one, and leave it standing at the end.
    #[arg(
        long,
        value_name = "CODE",
        value_parser = op_code,
        conflicts_with_all = ["shape", "platoons", "squads", "name"]
    )]
    op: Option<OpCode>,
    /// The folder with the members' identity files
    /// (default: sim\ in %LOCALAPPDATA%\VerseTAK).
    #[arg(long, value_name = "DIR")]
    identities: Option<PathBuf>,
}

#[derive(Args)]
struct SizeArgs {
    /// The platoons of a company, 2 to 6 (default 2).
    #[arg(long, value_name = "N")]
    platoons: Option<u8>,
    /// The squads in each platoon, 2 to 8 (default 3).
    #[arg(long, value_name = "N")]
    squads: Option<u8>,
    /// The op's name.
    #[arg(long, value_name = "TEXT")]
    name: Option<String>,
}

#[derive(Clone, Copy, ValueEnum)]
enum ShapeArg {
    Squad,
    Platoon,
    Company,
}

#[derive(Clone, Copy, ValueEnum)]
enum RoleArg {
    Member,
    Medic,
    Marine,
    Heavy,
    Sniper,
    Pilot,
    Copilot,
    Gunner,
    Engineer,
    Miner,
    Salvager,
}

#[derive(Clone, Copy, ValueEnum)]
enum LeadArg {
    Squad,
    Platoon,
    Company,
}

#[derive(Clone, Copy, ValueEnum)]
enum ScriptArg {
    /// Fights on foot, goes down and is revived.
    Grunt,
    /// Flies the ship.
    Pilot,
    /// Sits in the ship's turret.
    Gunner,
}

fn op_code(text: &str) -> Result<OpCode, String> {
    OpCode::parse(text).ok_or_else(|| "a code looks like K7QM-2XPA-9RTD".to_owned())
}

fn nonce(text: &str) -> Result<String, String> {
    if vt_hub::is_nonce(text) {
        Ok(text.to_owned())
    } else {
        Err("a nonce is 8 to 32 of A-Z a-z 0-9 _ -".to_owned())
    }
}

fn squad_id(text: &str) -> Result<String, String> {
    let number = text.strip_prefix('s').and_then(|n| n.parse::<u8>().ok());
    match number {
        Some(1..=48) if !text.starts_with("s0") && !text.starts_with("s+") => Ok(text.to_owned()),
        _ => Err("a squad's id is s1 to s48".to_owned()),
    }
}

#[derive(Args)]
struct RecordArgs {
    /// The recording to create (missing folders are created); never overwritten.
    #[arg(long)]
    out: PathBuf,
    /// Also print the JSON status lines to stdout, as `watch` does.
    #[arg(long)]
    print: bool,
    /// Record every new Game.log line (written after start-up), not only the lines VerseTAK
    /// looks for. The log as it stood at start-up is recorded by those lines only.
    #[arg(long)]
    all_log_lines: bool,
}

#[derive(Args, Default)]
struct GameArgs {
    /// The game's channel folder (default: VERSETAK_GAME_DIR, else whichever install is running).
    #[arg(long)]
    game_dir: Option<PathBuf>,
    /// The telemetry passphrase (default: VERSETAK_PASSPHRASE, else the game's profile).
    // A value may start with `-`; without this, clap would echo it in a parse error.
    #[arg(long, allow_hyphen_values = true)]
    passphrase: Option<String>,
}

fn main() -> ExitCode {
    let Some(command) = Cli::parse().command else {
        return help();
    };
    match command {
        Command::Join(args) => join::join(join::Options {
            op: args.code,
            nonce: args.nonce,
            game_dir: args.game.game_dir,
            passphrase: args.game.passphrase,
            record: args.record,
        }),
        Command::Sim(args) => sim::sim(sim_options(args)),
        Command::SimOp(args) => sim_op(args),
        Command::OpCreate {
            shape,
            size,
            identity,
        } => ops::create(create_options(shape, size, identity)),
        Command::OpEnd { code, identity } => ops::end(&code, identity),
        Command::UpdateKeygen { out } => release::keygen(&out),
        Command::UpdateSign {
            key,
            exe,
            version,
            out_dir,
        } => release::sign(&release::SignOptions {
            key,
            exe,
            version,
            out_dir,
        }),
        Command::Watch { game } => live(game, None),
        Command::Record { record, game } => live(game, Some(record)),
        Command::Replay { file } => replay_file(&file),
        Command::Dump { file } => dump_file(&file),
    }
}

/// With no command: the help, readable even in a window that closes with the program.
fn help() -> ExitCode {
    let printed = Cli::command().print_help();
    versetak::console::hold_own_window();
    if printed.is_ok() {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}

fn create_options(shape: ShapeArg, size: SizeArgs, identity: Option<PathBuf>) -> CreateOptions {
    CreateOptions {
        shape: match shape {
            ShapeArg::Squad => Shape::Squad,
            ShapeArg::Platoon => Shape::Platoon,
            ShapeArg::Company => Shape::Company,
        },
        platoons: size.platoons,
        squads: size.squads,
        name: size.name,
        identity,
    }
}

fn sim_options(args: SimArgs) -> sim::Options {
    sim::Options {
        op: args.op,
        name: args.name,
        assign: Assign {
            unit: args.squad,
            role: args.role.map(|role| match role {
                RoleArg::Member => Role::Member,
                RoleArg::Medic => Role::Medic,
                RoleArg::Marine => Role::Marine,
                RoleArg::Heavy => Role::Heavy,
                RoleArg::Sniper => Role::Sniper,
                RoleArg::Pilot => Role::Pilot,
                RoleArg::Copilot => Role::Copilot,
                RoleArg::Gunner => Role::Gunner,
                RoleArg::Engineer => Role::Engineer,
                RoleArg::Miner => Role::Miner,
                RoleArg::Salvager => Role::Salvager,
            }),
            lead: args.lead.map(|lead| match lead {
                LeadArg::Squad => Lead::Squad,
                LeadArg::Platoon => Lead::Platoon,
                LeadArg::Company => Lead::Company,
            }),
        },
        script: match args.script {
            ScriptArg::Grunt => sim::Script::Grunt,
            ScriptArg::Pilot => sim::Script::Pilot,
            ScriptArg::Gunner => sim::Script::Gunner,
        },
        offset: args.offset,
        identity: args.identity,
    }
}

fn sim_op(args: SimOpArgs) -> ExitCode {
    // The command line allows exactly one of the two.
    let target = match (args.op, args.shape) {
        (Some(op), _) => Target::Existing(op),
        (None, Some(shape)) => Target::New(create_options(shape, args.size, None)),
        (None, None) => return help(),
    };
    sim::sim_op(sim::OpOptions {
        target,
        members: usize::from(args.members),
        identities: args.identities,
    })
}

/// The installs on this PC. The drives may take a few seconds to be searched.
fn look(installs: &Installs) -> Look {
    let mut look = installs.look();
    for _ in 0..SEARCH_TRIES {
        if look.active().is_some() || !look.searching {
            break;
        }
        look = installs.look();
    }
    look
}

fn live(game: GameArgs, record: Option<RecordArgs>) -> ExitCode {
    let named = config::named_game_dir(game.game_dir);
    let installs = Installs::standard(named.clone());
    let look = look(&installs);
    let Some(game_dir) = look.active().map(|install| install.dir.clone()) else {
        let missing = named.unwrap_or_else(|| PathBuf::from(config::DEFAULT_GAME_DIR));
        eprintln!("{}", config::missing_game_dir_help(&missing));
        return ExitCode::from(2);
    };
    if let Some(args) = &record {
        match config::game_folder_refusal("the recording", &args.out, Some(&game_dir)) {
            Ok(None) => {}
            Ok(Some(reason)) => {
                eprintln!("refusing to start: {reason}");
                return ExitCode::from(2);
            }
            Err(error) => {
                eprintln!(
                    "cannot check where {} would go: {error}",
                    args.out.display()
                );
                return ExitCode::from(2);
            }
        }
    }
    if config::passphrase(game.passphrase.clone(), &game_dir).is_none() {
        eprintln!("{}", config::NO_PASSPHRASE_HELP);
        return ExitCode::from(2);
    }

    let print = record.as_ref().is_none_or(|args| args.print);
    let recording = match record {
        None => None,
        Some(args) => match Recorder::create(&args.out) {
            Ok(recorder) => {
                announce_recording(&args);
                Some(Recording {
                    recorder,
                    marks: read_marks(),
                    all_log_lines: args.all_log_lines,
                    required: true,
                })
            }
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {
                eprintln!("refusing to overwrite {}", args.out.display());
                return ExitCode::FAILURE;
            }
            Err(error) => {
                eprintln!("cannot create {}: {error}", args.out.display());
                return ExitCode::FAILURE;
            }
        },
    };

    let log = config::log_path(&game_dir);
    let cfg = LiveConfig::following(installs, look, game.passphrase);
    eprintln!(
        "watching {} and telemetry on loopback port {}; Ctrl+C, Ctrl+Break or closing the window stops",
        log.display(),
        cfg.port
    );

    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("cannot start: {error}");
            return ExitCode::FAILURE;
        }
    };
    let stop = Stop::on_signal(&runtime, None);
    let out = print.then(io::stdout);
    match runtime.block_on(run(cfg, out, recording, None, stop.wait())) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("versetak-cli: {error}");
            ExitCode::FAILURE
        }
    }
}

/// The `record` start-up text: where, how big, what is kept, and how to mark.
fn announce_recording(args: &RecordArgs) {
    eprintln!(
        "recording to {} (roughly 30 MB an hour or more, much more with --all-log-lines)",
        args.out.display()
    );
    if args.all_log_lines {
        eprintln!(
            "log lines: recording every NEW Game.log line (--all-log-lines); the log so far only by the lines VerseTAK looks for"
        );
    } else {
        eprintln!(
            "log lines: recording only the lines VerseTAK looks for (--all-log-lines records every new line)"
        );
    }
    if args.print {
        eprintln!("status lines: printed to stdout (--print)");
    } else {
        eprintln!("status lines: not printed (add --print to see them)");
    }
    eprintln!(
        "run this in Windows Terminal, or avoid clicking inside a classic console window (a click pauses console output)"
    );
    eprintln!("type a line and press Enter to add a mark");
}

fn open(path: &Path) -> Result<RecordReader, ExitCode> {
    RecordReader::open(path).map_err(|error| {
        eprintln!("cannot open {}: {error}", path.display());
        ExitCode::FAILURE
    })
}

fn finish(reader: &RecordReader, result: Result<(), String>) -> ExitCode {
    if reader.truncated() {
        eprintln!("the last line was cut short and was skipped");
    }
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("versetak-cli: {error}");
            ExitCode::FAILURE
        }
    }
}

fn replay_file(path: &Path) -> ExitCode {
    let mut reader = match open(path) {
        Ok(reader) => reader,
        Err(code) => return code,
    };
    let mut out = BufWriter::new(io::stdout().lock());
    let result = replay::replay(&mut reader, |line| {
        writeln!(out, "{}", format_replay_line(&line))
    })
    .map_err(|e| e.to_string())
    .and_then(|()| out.flush().map_err(|e| e.to_string()));
    finish(&reader, result)
}

fn dump_file(path: &Path) -> ExitCode {
    let mut reader = match open(path) {
        Ok(reader) => reader,
        Err(code) => return code,
    };
    let mut out = BufWriter::new(io::stdout().lock());
    let result = (|| {
        for record in &mut reader {
            let record = record.map_err(|e| e.to_string())?;
            writeln!(out, "{}", format_record(&record)).map_err(|e| e.to_string())?;
        }
        out.flush().map_err(|e| e.to_string())
    })();
    finish(&reader, result)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What `sim <option> <value>` puts in the op, or None when it is refused.
    fn assign(option: &str, value: &str) -> Option<Assign> {
        let line = [
            "versetak-cli",
            "sim",
            "--op",
            "K7QM-2XPA-9RTD",
            "--name",
            "x",
            option,
            value,
        ];
        match Cli::try_parse_from(line).ok()?.command? {
            Command::Sim(args) => Some(sim_options(args).assign),
            _ => None,
        }
    }

    fn role(value: &str) -> Option<Role> {
        assign("--role", value)?.role
    }

    #[test]
    fn sim_takes_each_lead_by_its_value() {
        let lead = |value| assign("--lead", value).and_then(|assign| assign.lead);
        assert_eq!(lead("squad"), Some(Lead::Squad));
        assert_eq!(lead("platoon"), Some(Lead::Platoon));
        assert_eq!(lead("company"), Some(Lead::Company));
        assert_eq!(lead("fleet"), None);
    }

    #[test]
    fn sim_takes_each_of_the_eleven_roles_by_its_value() {
        let roles = [
            ("member", Role::Member),
            ("medic", Role::Medic),
            ("marine", Role::Marine),
            ("heavy", Role::Heavy),
            ("sniper", Role::Sniper),
            ("pilot", Role::Pilot),
            ("copilot", Role::Copilot),
            ("gunner", Role::Gunner),
            ("engineer", Role::Engineer),
            ("miner", Role::Miner),
            ("salvager", Role::Salvager),
        ];
        for (value, expected) in roles {
            assert_eq!(role(value), Some(expected), "{value}");
        }
    }

    #[test]
    fn sim_refuses_a_role_that_is_not_one_of_them() {
        for value in ["leader", "co-pilot", "co_pilot", "Pilot", "boss", ""] {
            assert_eq!(role(value), None, "{value}");
        }
    }
}
