//! Everything the reducer can be fed: telemetry frames and log events.

use crate::model::{
    Alarms, ContractEnd, Countermeasures, CrewRole, DropReadings, Locomotion, MasterMode,
    OperatorMode, OutOfGame, QuantumState, Severity, VehicleKind,
};

/// A raw gauge reading as the game reports it.
#[derive(Debug, Clone, PartialEq)]
pub struct Gauge {
    pub current: f32,
    pub max: f32,
}

/// One-shot events carried by a telemetry frame.
#[derive(Debug, Clone, PartialEq)]
pub enum GameEvent {
    Spawn,
    Dead,
    EnterSeat,
    LeaveSeat,
    Respawn,
    Downed,
}

/// The tracked contract as one frame reports it.
#[derive(Debug, Clone, PartialEq)]
pub struct ContractReport {
    /// Changes whenever anything in the details changes.
    pub revision: u32,
    /// The game sends these once per revision on each connection; `None` in every other frame.
    pub details: Option<ContractDetails>,
}

/// A contract's details, as the game words them. Empty text means the contract has none.
#[derive(Debug, Clone, PartialEq)]
pub struct ContractDetails {
    pub id: String,
    pub title: String,
    pub giver: String,
    /// The current objective's text.
    pub objective: String,
    pub objectives_done: u32,
    pub objectives_total: u32,
    /// Unix milliseconds.
    pub ends_at_ms: Option<u64>,
}

/// The vehicle the player controls, as one frame reports it. Levels are ratios, 1.0 = full.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct VehicleReport {
    pub name: String,
    pub hull: Option<f32>,
    pub shields: Option<f32>,
    /// One for each shield face, in the game's order: front, back, left, right.
    pub shield_faces: Vec<f32>,
    pub hydrogen: Option<f32>,
    pub quantum_fuel: Option<f32>,
    /// `None` without a quantum drive.
    pub quantum: Option<QuantumReport>,
    /// Whether it rests on a surface.
    pub landed: bool,
    pub drop: Option<DropReadings>,
    pub master_mode: Option<MasterMode>,
    /// The warning lights that are on in this frame.
    pub alarms: Alarms,
}

/// The quantum drive as one frame reports it.
#[derive(Debug, Clone, PartialEq)]
pub struct QuantumReport {
    pub state: QuantumState,
    /// Empty when there is no named target.
    pub destination: String,
    /// Seconds until arrival, while traveling.
    pub eta_seconds: Option<f32>,
}

/// One snapshot of the game's local telemetry.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct TelemetryFrame {
    pub in_game: bool,
    /// `None` in the game, and when the game does not say.
    pub out_of_game: Option<OutOfGame>,
    /// `None` until the server supplies it; never clears a known handle.
    pub handle: Option<String>,
    pub health: Option<Gauge>,
    pub oxygen: Option<Gauge>,
    /// Whole beats per minute, 0..=300.
    pub heart_rate_bpm: Option<u16>,
    pub locomotion: Locomotion,
    /// Location path, outermost first, as display names.
    pub place: Vec<String>,
    pub vehicle: Option<VehicleKind>,
    pub events: Vec<GameEvent>,
    pub crew_role: Option<CrewRole>,
    /// What the seat's controls are set to.
    pub operator: Option<OperatorMode>,
    pub seat_name: Option<String>,
    /// Whether the player is inside an armistice zone.
    pub armistice: bool,
    /// `None` while the player tracks no contract.
    pub contract: Option<ContractReport>,
    /// Degrees Celsius in `current`.
    pub body_temperature: Option<Gauge>,
    /// Exposure rate at the player's position; 0 when there is none.
    pub radiation_rate: Option<f32>,
    /// Outside the suit, degrees Celsius.
    pub outside_temperature: Option<f32>,
    /// Whether the air can be breathed without a helmet.
    pub breathable: Option<bool>,
    /// Atmospheres.
    pub pressure: Option<f32>,
    /// 1.0 is the Earth's.
    pub gravity: Option<f32>,
    /// Full at `max`, falling over time.
    pub food: Option<Gauge>,
    /// Full at `max`, falling over time.
    pub water: Option<Gauge>,
    /// 0 (sober) to 3 (overdosed).
    pub intoxication: i32,
    /// `None` while the player controls no vehicle.
    pub controlled: Option<VehicleReport>,
    /// What is left in all the pods; `None` without any.
    pub countermeasures: Option<Countermeasures>,
    /// The game server's frames per second. This and the ping come only while the player has the
    /// game send its debug statistics.
    pub server_fps: Option<f32>,
    /// Round-trip time to the game server, milliseconds.
    pub ping_ms: Option<f32>,
}

/// A fact parsed from `Game.log`.
#[derive(Debug, Clone, PartialEq)]
pub enum LogEvent {
    ChannelJoined(String),
    ChannelLeft(String),
    Shard(String),
    Handle(String),
    Injury {
        severity: Severity,
        part: String,
        tier: u8,
    },
    Incapacitated,
    /// What the contract of a mission is called, told when it is accepted or shared.
    ContractTitle {
        /// The mission's id.
        id: String,
        title: String,
    },
    /// A mission ended for a player without being completed.
    ContractEnded {
        /// The mission's id.
        id: String,
        /// The handle of the player it ended for.
        player: String,
        how: ContractEnd,
    },
}

/// A single input to the reducer.
#[derive(Debug, Clone, PartialEq)]
#[allow(
    clippy::large_enum_variant,
    reason = "inputs are made one at a time and used up at once; none are stored"
)]
pub enum Input {
    Telemetry(TelemetryFrame),
    Log(LogEvent),
    TelemetryLost,
    LogReset,
}
