//! VerseTAK telemetry: reads the game's local telemetry stream and turns it into `vt_core`
//! frames.
//!
//! Only the `TelemetryStream` call is made. The service's action calls (`TriggerGameAction`,
//! `ListTriggerableActions`) are never wrapped, and the generated client is not re-exported.

mod client;
mod convert;
mod passphrase;

pub use client::{ConnectError, PORT, TelemetryConfig, connect, connect_at};
pub use convert::frame_from_proto;
pub use passphrase::discover_passphrase;
/// One raw telemetry frame, as the game sends it. Re-exported so callers can record its bytes.
pub use sc_telemetry_proto::v1::TelemetryStreamResponse;
