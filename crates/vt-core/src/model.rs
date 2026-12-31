//! The status record VerseTAK keeps for one player.

use serde::Serialize;

/// Whether the player is fighting, down (can be revived) or dead.
#[derive(Debug, Clone, PartialEq, Default, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PlayerState {
    #[default]
    Unknown,
    Up,
    Down,
    Dead,
}

/// How the player is moving.
#[derive(Debug, Clone, PartialEq, Default, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Locomotion {
    #[default]
    Unknown,
    OnFoot,
    Eva,
    Seated,
}

/// The kind of vehicle the player is seated in.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum VehicleKind {
    Spaceship,
    Ground,
    Gravlev,
    Boat,
}

/// What the player does in the vehicle they sit in.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CrewRole {
    Pilot,
    /// In a manned turret.
    Gunner,
    /// Any other crew station.
    Crew,
}

/// What the controls of the player's seat are set to.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum OperatorMode {
    Flight,
    Combat,
    Turret,
    Missile,
    Scan,
    Mining,
    #[serde(rename = "qnav")]
    QuantumNavigation,
    Refuel,
    Salvage,
}

/// Where the game is while the player is not in it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub enum OutOfGame {
    #[serde(rename = "menu")]
    Menu,
    #[serde(rename = "load")]
    Loading,
}

/// How bad an injury is.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Severity {
    Minor,
    Moderate,
    Severe,
}

/// An injury that the game's log told.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Injury {
    /// The body part, as the game words it.
    pub part: String,
    pub severity: Severity,
    /// The tier of the treatment it needs, 1..=3.
    pub tier: u8,
    /// When the log told it, Unix milliseconds.
    pub at_ms: u64,
}

/// The contract the player tracks.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Contract {
    pub id: Option<String>,
    pub title: String,
    pub giver: Option<String>,
    /// The current objective's text.
    pub objective: Option<String>,
    /// 0..=99.
    pub objectives_done: u8,
    /// 0..=99.
    pub objectives_total: u8,
    /// When the contract times out, Unix milliseconds; `None` without a time limit.
    pub ends_at_ms: Option<u64>,
}

/// How a contract ended that was not completed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ContractEnd {
    /// The player abandoned it.
    Quit,
    Failed,
}

/// A contract that the player quit or failed, as the game's log told it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct EndedContract {
    pub title: String,
    pub how: ContractEnd,
    /// When the log told it, Unix milliseconds.
    pub at_ms: u64,
}

/// What the quantum drive is doing.
#[derive(Debug, Clone, PartialEq, Default, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum QuantumState {
    /// Powered off, or the vehicle reports no drive state.
    #[default]
    Off,
    Idle,
    Aligning,
    Traveling,
    Cooldown,
}

/// What a ship is set up for.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MasterMode {
    /// Navigation.
    Nav,
    /// Combat.
    Scm,
    Stealth,
}

/// The countermeasure charges that a vehicle has left.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Countermeasures {
    /// Against infrared missiles.
    pub decoys: u32,
    /// Against radar missiles.
    pub noise: u32,
}

/// What a subsystem's warning light says. The worse one is the greater.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AlarmLevel {
    #[default]
    None,
    Minor,
    Major,
}

impl AlarmLevel {
    fn is_none(&self) -> bool {
        *self == AlarmLevel::None
    }
}

/// A vehicle's warning lights.
#[derive(Debug, Clone, PartialEq, Default, Serialize)]
pub struct Alarms {
    /// A missile is on its way.
    pub missile: bool,
    /// Something hits the vehicle.
    pub hit: bool,
    /// Something is too close.
    pub proximity: bool,
    #[serde(skip_serializing_if = "AlarmLevel::is_none")]
    pub power: AlarmLevel,
    #[serde(skip_serializing_if = "AlarmLevel::is_none")]
    pub weapons: AlarmLevel,
    #[serde(skip_serializing_if = "AlarmLevel::is_none")]
    pub thrusters: AlarmLevel,
    #[serde(skip_serializing_if = "AlarmLevel::is_none")]
    pub shields: AlarmLevel,
    #[serde(skip_serializing_if = "AlarmLevel::is_none")]
    pub cooling: AlarmLevel,
    #[serde(skip_serializing_if = "AlarmLevel::is_none")]
    pub quantum_drive: AlarmLevel,
    #[serde(skip_serializing_if = "AlarmLevel::is_none")]
    pub radar: AlarmLevel,
}

/// A snapshot from the pilot. Altitude is height above terrain, never sea level.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct DropReadings {
    pub landed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alt: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speed: Option<u16>,
    /// Signed vertical speed in m/s. Positive is climbing.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vsi: Option<i16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gear: Option<Gear>,
    /// Overall vehicle door state. The game doesn't identify individual doors.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Gear {
    Up,
    Lowering,
    Down,
    Raising,
}

/// The vehicle this player controls.
#[derive(Debug, Clone, PartialEq, Default, Serialize)]
pub struct ControlledVehicle {
    pub name: String,
    /// Whole percent, 0..=100.
    pub hull_pct: Option<u8>,
    /// 0..=100 in steps of 5, rounded down.
    pub shields_pct: Option<u8>,
    /// Whole percent of each face, 0..=100, in the game's order: front, back, left, right. One, two
    /// or four of them, or none when they are unknown.
    pub shield_faces: Vec<u8>,
    /// 0..=100 in steps of 5, rounded down.
    pub hydrogen_pct: Option<u8>,
    /// 0..=100 in steps of 5, rounded down.
    pub quantum_fuel_pct: Option<u8>,
    pub quantum: QuantumState,
    pub quantum_destination: Option<String>,
    /// Arrival, Unix milliseconds by this PC's clock; only while traveling.
    pub quantum_eta_ms: Option<u64>,
    /// Whether it rests on a surface.
    pub landed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub drop: Option<DropReadings>,
    pub master_mode: Option<MasterMode>,
    /// Each 0..=999.
    pub countermeasures: Option<Countermeasures>,
    /// Each light stays on for a while after the game cleared it.
    pub alarms: Alarms,
}

/// One player's reduced status.
#[derive(Debug, Clone, PartialEq, Default, Serialize)]
pub struct Status {
    pub handle: Option<String>,
    /// Whole percent, 0..=100; `None` when unknown.
    pub health_pct: Option<u8>,
    /// Whole percent, 0..=100; `None` when unknown.
    pub oxygen_pct: Option<u8>,
    /// Beats per minute, 0..=300; `None` when unknown, which it is whenever health is.
    pub heart_rate_bpm: Option<u16>,
    pub state: PlayerState,
    pub locomotion: Locomotion,
    /// Location path, outermost first, as display names.
    pub place: Vec<String>,
    pub ship_channel: Option<String>,
    pub seated_vehicle: Option<VehicleKind>,
    pub shard: Option<String>,
    pub in_game: bool,
    /// `None` in the game, without telemetry, and when the game does not say.
    pub out_of_game: Option<OutOfGame>,
    /// Only while seated.
    pub crew_role: Option<CrewRole>,
    /// Only while seated.
    pub operator: Option<OperatorMode>,
    /// The seat's name; only while seated.
    pub seat: Option<String>,
    /// Whether the player is inside an armistice zone.
    pub armistice: bool,
    /// The newest first, at most four.
    pub injuries: Vec<Injury>,
    pub contract: Option<Contract>,
    /// The contract this player last quit or failed since the game started.
    pub ended_contract: Option<EndedContract>,
    /// Degrees Celsius, to the nearest 0.5, 0..=100.
    pub body_temp_c: Option<f32>,
    /// Above 0 only, two significant digits, at most 1,000,000; `None` at zero.
    pub radiation_rate: Option<f32>,
    /// Outside the suit, whole degrees Celsius, -300..=2000.
    pub outside_temp_c: Option<i16>,
    /// Whether the air around the player cannot be breathed.
    pub no_air: bool,
    /// One decimal, 0..=100.
    pub pressure_atm: Option<f32>,
    /// One decimal, 0..=20.
    pub gravity_g: Option<f32>,
    /// 100 is full; steps of 5, rounded down.
    pub food_pct: Option<u8>,
    /// 100 is full; steps of 5, rounded down.
    pub water_pct: Option<u8>,
    /// 1 (mild) to 3 (overdosed); `None` when sober.
    pub intoxication: Option<u8>,
    /// Only while this player controls a vehicle.
    pub vehicle: Option<ControlledVehicle>,
    /// The game server's whole frames per second, 0..=500; only while the game sends its debug
    /// statistics, like the ping.
    pub server_fps: Option<u16>,
    /// Milliseconds to the nearest 10, 0..=5000.
    pub ping_ms: Option<u16>,
}
