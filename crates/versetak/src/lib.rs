//! The VerseTAK program. `src/bin` holds its two front doors: `versetak`, the tray program, which
//! is [`tray`], and `versetak-cli`, the command line. The work lives in these modules so the
//! integration tests can drive it.
//!
//! It only reads: the game's telemetry stream on loopback and its `Game.log`. It never calls the
//! game's action endpoints, presses keys, writes to the game folder or reads game memory. What
//! leaves the PC goes through [`share`], to the op the player joined, and through the developer's
//! commands in [`sim`] and [`ops`], which send made-up members and empty ops. [`update`] asks for
//! newer versions and tells nobody anything.

#[macro_use]
mod say;

mod access;
mod command;
pub mod config;
pub mod console;
pub mod game_dir;
pub mod join;
pub mod log;
pub mod ops;
pub mod recording;
pub mod release;
pub mod replay;
pub mod run;
pub mod script;
pub mod share;
pub mod sim;
mod telemetry;
pub mod terminal;
mod text;
pub mod tray;
pub mod update;
