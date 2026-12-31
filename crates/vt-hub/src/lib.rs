//! Shares one player's status with a VerseTAK op: the anonymous identity, the REST client for
//! the op database, and the loop that keeps the player's records current.

mod client;
mod code;
mod config;
mod identity;
mod op;
mod publish;
mod record;
mod usage;

pub use client::{HubError, OpState, Session};
pub use code::OpCode;
pub use config::HubConfig;
pub use identity::{IdentityNews, IdentityStore, IoCode};
pub use op::{Assign, Lead, OpMeta, OpPlan, Role, Shape, Unit, UnitKind};
pub use publish::{End, HubState, publish};
pub use record::{About, BriefRecord, NoGame, RosterRecord, VitalsRecord, is_nonce};
